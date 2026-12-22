// ============================================================================
// electron/mcp-server.js — Adflow's MCP server (desktop app, main process)
// ============================================================================
// Lets AI agents (Claude Desktop, Claude Code, any MCP client) use Adflow
// through tools. Design: MCP-SERVER-RESEARCH.md. In short:
//
//   client ──stdio──▶ electron/mcp-stdio-bridge.js ──HTTP──▶ this server
//   client ─────────────── Streamable HTTP ───────────────▶ this server
//                                                   │ executeJavaScript
//                                                   ▼
//                                     page: window.AdflowAPI.call(name, args)
//
// Protocol: MCP over Streamable HTTP, stateless, JSON responses only (no SSE,
// no sessions — matching the 2026-07-28 direction while speaking 2024-11-05 …
// 2025-11-25 to today's clients). Tools only. No dependencies: the protocol
// surface a tools-only local server needs is small, and Adflow ships none.
//
// Security (spec "Streamable HTTP ▸ Security"):
//   * off until the user turns it on (Settings ▸ AI Agents);
//   * bound to 127.0.0.1 only; Host must be 127.0.0.1/localhost:<port> (blocks
//     DNS rebinding); any request carrying an Origin header — i.e. from a web
//     page — is refused with 403;
//   * every request needs "Authorization: Bearer <token>", a random per-install
//     token kept in mcp.json in the app's user-data folder (renewable);
//   * pictures of ads leave the machine only while "Allow pictures" is on.
//
// KEEP IN STEP WITH THE APP: tools are defined in scripts/mcp-tools.js.
// ============================================================================

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { MCP_TOOL_DEFS, MCP_SERVER_INSTRUCTIONS, mcpListedTools, mcpCheckToolArgs } = require('../scripts/mcp-tools.js');
const { createFileBroker } = require('./mcp-files.js');

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const PREFERRED_MCP_PORT = 47621;
const MAX_BODY = 4 * 1024 * 1024;
const CALL_TIMEOUT_MS = 180000;

function createMcpController({ app, ipcMain, dialog, getWindow, getOrigin }) {
  const configPath = path.join(app.getPath('userData'), 'mcp.json');
  let config = readConfig();
  let server = null;
  let port = null;

  function readConfig() {
    let c = {};
    try { c = JSON.parse(fs.readFileSync(configPath, 'utf8')) || {}; } catch (e) { c = {}; }
    if (typeof c.token !== 'string' || c.token.length < 32) c.token = crypto.randomBytes(32).toString('hex');
    c.enabled = c.enabled === true;
    c.allowImages = c.allowImages !== false;
    // Folders the user shared with agents (Settings ▸ AI Agents ▸ Folders).
    c.folders = Array.isArray(c.folders) ? c.folders.filter(f => typeof f === 'string' && path.isAbsolute(f)) : [];
    return c;
  }
  const files = createFileBroker({ getFolders: () => config.folders });
  function writeConfig() {
    const out = { ...config, port: port || null, pid: server ? process.pid : null, updatedAt: new Date().toISOString() };
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(out, null, 2), { mode: 0o600 });
  }

  // ---- Tools ---------------------------------------------------------------
  const listedTools = mcpListedTools();
  const defByName = new Map(MCP_TOOL_DEFS.map(d => [d.name, d]));

  const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true });

  function toMcpResult(r) {
    if (!r || typeof r !== 'object') return toolError('Adflow returned nothing.');
    const content = [];
    const text = r.text != null ? String(r.text) : (r.structured !== undefined ? JSON.stringify(r.structured, null, 2) : '');
    if (text) content.push({ type: 'text', text });
    (r.images || []).forEach(img => content.push({ type: 'image', data: img.data, mimeType: img.mimeType || 'image/png' }));
    if (r.text != null && r.structured !== undefined && !r.isError) {
      // The JSON as text too, for clients that do not read structuredContent.
      content.push({ type: 'text', text: JSON.stringify(r.structured, null, 2) });
    }
    const out = { content: content.length ? content : [{ type: 'text', text: 'Done.' }] };
    if (r.structured !== undefined && !r.isError) out.structuredContent = r.structured;
    if (r.isError) out.isError = true;
    return out;
  }

  // While agents may call, the Adflow window usually sits behind the agent's own
  // app. Chromium throttles timers in background windows (about one per second),
  // which made every render take ~2 s. Throttling is off only while agent access
  // is on, and back on the moment it is turned off.
  function setThrottling(on) {
    const { BrowserWindow } = require('electron');
    BrowserWindow.getAllWindows().forEach(w => { try { if (!w.isDestroyed()) w.webContents.setBackgroundThrottling(on); } catch (e) { /* closing */ } });
  }

  async function callInPage(name, args, def) {
    const win = getWindow();
    if (!win || win.isDestroyed()) return toolError('The Adflow window is not open.');
    win.webContents.setBackgroundThrottling(false);
    // A tool that reads a file: check the path against the shared folders and
    // stage the bytes; the page takes them by token (never via script source).
    let pageArgs = args || {};
    if (def.readsFile && pageArgs[def.readsFile.arg] !== undefined) {
      try {
        const staged = files.stageRead(pageArgs[def.readsFile.arg], { exts: def.readsFile.exts });
        pageArgs = { ...pageArgs, __file: staged };
      } catch (e) { return toolError(e.message); }
    }
    const timeout = def.timeoutMs || CALL_TIMEOUT_MS;
    const js = `(window.AdflowAPI && window.AdflowAPI.ready)
      ? window.AdflowAPI.call(${JSON.stringify(name)}, ${JSON.stringify(pageArgs)})
      : { isError: true, text: 'Adflow is still starting. Try again in a moment.' }`;
    let timer;
    let r;
    try {
      r = await Promise.race([
        win.webContents.executeJavaScript(js, true),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), timeout); })
      ]);
    } catch (e) {
      return toolError(e && e.message === 'timeout' ? `${name} took longer than ${timeout / 1000}s and was abandoned.` : `Adflow could not run ${name}: ${e && e.message ? e.message : e}`);
    } finally { clearTimeout(timer); }
    if (r && pageArgs.__file) files.drop([pageArgs.__file.token]);
    // A tool that writes files: the page staged the bytes; write them here.
    if (r && Array.isArray(r.writeFiles) && r.writeFiles.length) {
      if (r.isError) { files.drop(r.writeFiles.map(f => f.token)); return toMcpResult(r); }
      try {
        const written = files.writeAll(r.writeFiles, { overwrite: !!(args && args.overwrite) });
        const list = written.map(w => `${w.path} (${Math.round(w.bytes / 1024)} KB)`).join('\n');
        r = { ...r, text: `${r.text || 'Done.'}\n${list}`, structured: { ...(r.structured || {}), written } };
        // Tell the page the files are on disk (e.g. a saved project is now clean).
        if (r.afterWrite) {
          try { await win.webContents.executeJavaScript(`window.AdflowAPI && window.AdflowAPI.afterWrite(${JSON.stringify(r.afterWrite)}, ${JSON.stringify(written)})`, true); }
          catch (e) { /* the files are written; the page note is best effort */ }
        }
      } catch (e) {
        files.drop(r.writeFiles.map(f => f.token));
        return toolError(e.message);
      }
    }
    return toMcpResult(r);
  }

  async function callInMain(name, args) {
    if (name === 'adflow_render_editor') {
      const win = getWindow();
      if (!win || win.isDestroyed()) return toolError('The Adflow window is not open.');
      // A window that is covered, in the background or minimized stops painting,
      // and a capture would return its last (stale) frame. Ask for a full repaint
      // and give it a moment, then capture: verified current even when minimized.
      win.webContents.invalidate();
      await new Promise(r => setTimeout(r, 250));
      let img = await win.webContents.capturePage();
      const maxWidth = (args && args.maxWidth) || 1600;
      const { width } = img.getSize();
      if (width > maxWidth) img = img.resize({ width: maxWidth, quality: 'good' });
      const size = img.getSize();
      return {
        content: [
          { type: 'text', text: `Adflow window, ${size.width}×${size.height}.` },
          { type: 'image', data: img.toPNG().toString('base64'), mimeType: 'image/png' }
        ],
        structuredContent: { width: size.width, height: size.height }
      };
    }
    return toolError(`Unknown tool "${name}".`);
  }

  async function callTool(params) {
    const name = params && params.name;
    const def = defByName.get(name);
    if (!def) return { rpcError: { code: -32602, message: `Unknown tool: ${name}` } };
    const args = (params && params.arguments) != null ? params.arguments : {};
    // Same checker as the page: bad arguments are a tool error the model can fix.
    const argError = mcpCheckToolArgs(def, args);
    if (argError) return toolError(argError);
    if (def.returnsImage && !config.allowImages) {
      return toolError('Pictures of ads are switched off in Adflow (Settings ▸ AI Agents ▸ Allow pictures). Ask the user to turn it on, or use adflow_list_layers and adflow_validate instead.');
    }
    if (def.where === 'main') return callInMain(name, args);
    return callInPage(name, args, def);
  }

  // ---- JSON-RPC ---------------------------------------------------------------
  async function handleMessage(msg) {
    const isRequest = msg && typeof msg === 'object' && typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null;
    if (!isRequest) return null;   // notifications and responses: nothing to answer
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
    try {
      switch (msg.method) {
        case 'initialize': {
          const wanted = msg.params && msg.params.protocolVersion;
          return reply({
            protocolVersion: SUPPORTED_VERSIONS.includes(wanted) ? wanted : SUPPORTED_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'adflow', title: 'RMIT Adflow', version: app.getVersion() },
            instructions: MCP_SERVER_INSTRUCTIONS
          });
        }
        case 'ping': return reply({});
        case 'tools/list': return reply({ tools: listedTools });
        case 'tools/call': {
          const r = await callTool(msg.params);
          return r.rpcError ? fail(r.rpcError.code, r.rpcError.message) : reply(r);
        }
        default: return fail(-32601, `Method not found: ${msg.method}`);
      }
    } catch (e) {
      return fail(-32603, `Internal error: ${e && e.message ? e.message : e}`);
    }
  }

  function send(res, status, body, extraHeaders = {}) {
    const headers = { 'Cache-Control': 'no-store', ...extraHeaders };
    if (body === undefined) { res.writeHead(status, headers); res.end(); return; }
    const data = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers });
    res.end(data);
  }
  const rpcErr = (code, message) => ({ jsonrpc: '2.0', id: null, error: { code, message } });

  function tokenOk(header) {
    const m = /^Bearer\s+(.+)$/i.exec(header || '');
    if (!m) return false;
    const a = Buffer.from(m[1].trim());
    const b = Buffer.from(config.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async function onRequest(req, res) {
    const url = (req.url || '').split('?')[0];
    if (url !== '/mcp') return send(res, 404, rpcErr(-32000, 'Not found. The MCP endpoint is /mcp.'));
    // DNS-rebinding and browser protection.
    const host = String(req.headers.host || '').toLowerCase();
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)) return send(res, 403, rpcErr(-32000, 'Forbidden host.'));
    if (req.headers.origin) return send(res, 403, rpcErr(-32000, 'Requests from web pages are not accepted.'));
    if (!tokenOk(req.headers.authorization)) {
      return send(res, 401, rpcErr(-32001, 'Missing or wrong token. Copy the connection settings from Adflow ▸ Settings ▸ AI Agents.'), { 'WWW-Authenticate': 'Bearer' });
    }
    if (req.method !== 'POST') return send(res, 405, rpcErr(-32000, 'Method not allowed: this server is stateless and answers POST only.'), { Allow: 'POST' });
    const pv = req.headers['mcp-protocol-version'];
    if (pv && !SUPPORTED_VERSIONS.includes(String(pv))) {
      return send(res, 400, rpcErr(-32600, `Unsupported MCP-Protocol-Version ${pv}. Supported: ${SUPPORTED_VERSIONS.join(', ')}.`));
    }

    let size = 0;
    const chunks = [];
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return;
      size += c.length;
      if (size > MAX_BODY) {
        // Answer 413, then drop the connection rather than read the rest.
        tooBig = true;
        res.on('finish', () => req.destroy());
        send(res, 413, rpcErr(-32600, `Request too large (over ${MAX_BODY / 1024 / 1024} MB).`), { Connection: 'close' });
      } else chunks.push(c);
    });
    req.on('end', async () => {
      if (tooBig) return;
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch (e) { return send(res, 400, rpcErr(-32700, 'Parse error: the body is not JSON.')); }
      const batch = Array.isArray(parsed);
      const msgs = batch ? parsed : [parsed];
      if (!msgs.length) return send(res, 400, rpcErr(-32600, 'Empty batch.'));
      const replies = [];
      for (const m of msgs) {
        const r = await handleMessage(m);
        if (r) replies.push(r);
      }
      if (!replies.length) return send(res, 202);
      send(res, 200, batch ? replies : replies[0]);
    });
  }

  // ---- Start / stop ---------------------------------------------------------------
  function listenOn(p) {
    return new Promise((resolve, reject) => {
      const s = http.createServer((req, res) => { onRequest(req, res).catch(() => { try { send(res, 500, rpcErr(-32603, 'Internal error')); } catch (e) { /* closed */ } }); });
      s.once('error', reject);
      s.listen(p, '127.0.0.1', () => resolve(s));
    });
  }

  async function start() {
    if (server) return;
    try { server = await listenOn(PREFERRED_MCP_PORT); }
    catch (e) { server = await listenOn(0); }
    port = server.address().port;
    setThrottling(false);
    writeConfig();
  }
  async function stop() {
    if (!server) return;
    await new Promise(r => server.close(() => r()));
    server = null;
    port = null;
    setThrottling(true);
    writeConfig();
  }

  // ---- Settings bridge (page ⇄ main) ------------------------------------------------
  const fromApp = (event) => {
    const origin = getOrigin();
    const url = (event.senderFrame && event.senderFrame.url) || '';
    return !!(origin && url.startsWith(origin));
  };

  function status() {
    // The bridge runs with this executable in Node mode, so nothing else needs installing.
    const bridgePath = path.join(__dirname, 'mcp-stdio-bridge.js');
    return {
      enabled: config.enabled,
      running: !!server,
      port,
      url: port ? `http://127.0.0.1:${port}/mcp` : null,
      token: config.token,
      allowImages: config.allowImages,
      folders: config.folders.slice(),
      configPath,
      bridgePath,
      execPath: process.execPath,
      supportedVersions: SUPPORTED_VERSIONS.slice(),
      toolCount: listedTools.length
    };
  }

  ipcMain.handle('adflow:mcp-status', (event) => (fromApp(event) ? status() : null));
  ipcMain.handle('adflow:mcp-set-enabled', async (event, on) => {
    if (!fromApp(event)) return null;
    config.enabled = !!on;
    if (config.enabled) await start(); else await stop();
    writeConfig();
    return status();
  });
  ipcMain.handle('adflow:mcp-set-allow-images', (event, on) => {
    if (!fromApp(event)) return null;
    config.allowImages = !!on;
    writeConfig();
    return status();
  });
  // Bytes between page and main (file-reading and file-writing tools).
  ipcMain.handle('adflow:mcp-take-bytes', (event, token) => {
    if (!fromApp(event)) return null;
    const b = files.take(token);
    return b ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null;
  });
  ipcMain.handle('adflow:mcp-put-bytes', (event, data) => {
    if (!fromApp(event)) return null;
    return files.put(data);
  });
  ipcMain.handle('adflow:mcp-check-paths', (event, paths, overwrite) => {
    if (!fromApp(event)) return null;
    try { return { ok: true, paths: files.checkTargets(Array.isArray(paths) ? paths.map(String) : [], { overwrite: !!overwrite }) }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  // Folders shared with agents.
  ipcMain.handle('adflow:mcp-add-folder', async (event) => {
    if (!fromApp(event)) return null;
    const win = getWindow();
    const res = await dialog.showOpenDialog(win, { title: 'Share a folder with AI agents', properties: ['openDirectory', 'createDirectory'] });
    if (!res.canceled && res.filePaths && res.filePaths[0]) {
      const f = res.filePaths[0];
      if (!config.folders.some(x => x.toLowerCase() === f.toLowerCase())) config.folders.push(f);
      writeConfig();
    }
    return status();
  });
  ipcMain.handle('adflow:mcp-remove-folder', (event, folder) => {
    if (!fromApp(event)) return null;
    config.folders = config.folders.filter(f => f !== folder);
    writeConfig();
    return status();
  });
  ipcMain.handle('adflow:mcp-new-token', (event) => {
    if (!fromApp(event)) return null;
    config.token = crypto.randomBytes(32).toString('hex');
    writeConfig();
    return status();
  });

  return {
    async init() {
      writeConfig();
      if (config.enabled) {
        try { await start(); } catch (e) { console.error('[mcp] could not start:', e); }
      }
    },
    stop,
    status
  };
}

module.exports = { createMcpController, PREFERRED_MCP_PORT, SUPPORTED_VERSIONS };
