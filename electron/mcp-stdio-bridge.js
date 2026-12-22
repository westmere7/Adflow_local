#!/usr/bin/env node
// ============================================================================
// electron/mcp-stdio-bridge.js — stdio ⇄ Adflow MCP endpoint
// ============================================================================
// MCP clients that launch local servers over stdio (Claude Desktop, and Claude
// Code with a "command" entry) run this. It relays each JSON-RPC message to the
// running Adflow app's local endpoint (electron/mcp-server.js) and writes the
// reply back. No dependencies; run it with Adflow's own executable in Node mode
// so nothing else has to be installed:
//
//   "command": "<path to RMIT Adflow.exe>",
//   "args":    ["<…>/resources/app/electron/mcp-stdio-bridge.js", "--config", "<user data>/mcp.json"],
//   "env":     { "ELECTRON_RUN_AS_NODE": "1" }
//
// Settings ▸ AI Agents in Adflow shows that block with the right paths.
//
// The port and token are read from mcp.json on every message, so restarting
// Adflow, or renewing the token, needs no change here. When Adflow is closed or
// agent access is off, the bridge still answers initialize and tools/list (so
// the client shows the tools) and every tool call explains what to do.
// stdout carries protocol messages only; diagnostics go to stderr.
// ============================================================================

const fs = require('fs');
const path = require('path');
const http = require('http');
const readline = require('readline');
const { MCP_SERVER_INSTRUCTIONS, mcpListedTools } = require('../scripts/mcp-tools.js');

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}
const configPath = argValue('--config');
if (!configPath) {
  process.stderr.write('adflow-mcp: --config <path to mcp.json> is required (Adflow ▸ Settings ▸ AI Agents shows it).\n');
}

let negotiatedVersion = null;

function readConfig() {
  try { return JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (e) { return null; }
}

function write(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

const NOT_RUNNING = 'Adflow is not running, or AI agent access is off. Ask the user to open Adflow and turn on Settings ▸ AI Agents ▸ "Allow AI agents to use Adflow", then try again.';

// Answers when the app cannot be reached.
function offline(msg) {
  if (msg.id === undefined || msg.id === null) return null;
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize': {
      const wanted = msg.params && msg.params.protocolVersion;
      negotiatedVersion = SUPPORTED_VERSIONS.includes(wanted) ? wanted : SUPPORTED_VERSIONS[0];
      return reply({
        protocolVersion: negotiatedVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'adflow', title: 'RMIT Adflow', version: 'bridge' },
        instructions: MCP_SERVER_INSTRUCTIONS
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: mcpListedTools() });
    case 'tools/call': return reply({ content: [{ type: 'text', text: NOT_RUNNING }], isError: true });
    default: return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

function post(cfg, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1',
      port: cfg.port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'Content-Length': data.length,
        'Authorization': `Bearer ${cfg.token}`,
        ...(negotiatedVersion ? { 'MCP-Protocol-Version': negotiatedVersion } : {})
      },
      timeout: 200000
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

async function relay(msg) {
  const cfg = readConfig();
  if (!cfg || !cfg.port || !cfg.token) return offline(msg);
  let res;
  try { res = await post(cfg, msg); }
  catch (e) { return offline(msg); }
  if (res.status === 202 || !res.text) return null;
  let parsed;
  try { parsed = JSON.parse(res.text); } catch (e) { parsed = null; }
  if (res.status === 200 && parsed) {
    if (msg.method === 'initialize' && parsed.result && parsed.result.protocolVersion) negotiatedVersion = parsed.result.protocolVersion;
    return parsed;
  }
  if (msg.id === undefined || msg.id === null) return null;
  const why = parsed && parsed.error && parsed.error.message ? parsed.error.message : `HTTP ${res.status}`;
  if (res.status === 401) return { jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: `Adflow refused the connection (${why}). The token may have been renewed: copy the connection settings again from Adflow ▸ Settings ▸ AI Agents.` } };
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: why } };
}

// One message at a time, in order (Adflow runs tool calls one at a time anyway).
let chain = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  chain = chain.then(async () => {
    let msg;
    try { msg = JSON.parse(trimmed); }
    catch (e) { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    const out = await relay(msg);
    if (out) write(out);
  }).catch(e => process.stderr.write(`adflow-mcp: ${e && e.stack ? e.stack : e}\n`));
});
rl.on('close', () => { chain.then(() => process.exit(0)); });
