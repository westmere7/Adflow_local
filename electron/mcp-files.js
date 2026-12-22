// ============================================================================
// electron/mcp-files.js — the only way AI agents (MCP) touch files
// ============================================================================
// Agents never get the file system. They name a path; this module decides.
//
//   * Allowed folders: the user picks them in Settings ▸ AI Agents (kept in
//     mcp.json "folders"). Every path an agent gives is resolved (relative
//     paths against the first allowed folder), symlinks included, and refused
//     unless it lies inside one of them.
//   * Reading (open a .flow, import a CSV or an image): the main process reads
//     the file and hands the bytes to the page under a one-time token; the page
//     takes them over IPC (adflow:mcp-take-bytes). Bytes are never pasted into
//     script source.
//   * Writing (save a .flow, exports): the page puts the bytes under a token
//     (adflow:mcp-put-bytes) and returns { writeFiles: [{ path, token }] }; this
//     module checks each path and writes it. Existing files are only replaced
//     when the tool call said overwrite:true.
// ============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_READ = 512 * 1024 * 1024;   // 512 MB: the largest .flow we accept
const TOKEN_TTL_MS = 10 * 60 * 1000;

function createFileBroker({ getFolders }) {
  const pending = new Map();   // token -> { data: Buffer, at, kind: 'in'|'out', name }

  function sweep() {
    const now = Date.now();
    for (const [t, v] of pending) if (now - v.at > TOKEN_TTL_MS) pending.delete(t);
  }
  const newToken = () => crypto.randomBytes(18).toString('hex');

  const folders = () => (getFolders() || []).filter(f => typeof f === 'string' && f && path.isAbsolute(f));

  function realOrSelf(p) {
    try { return fs.realpathSync.native(p); } catch (e) { return path.resolve(p); }
  }
  function within(child, parent) {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  }

  // Resolve an agent-supplied path. Returns { abs } or throws with a message
  // the agent can act on.
  function resolvePath(p, { mustExist = false } = {}) {
    const roots = folders();
    if (!roots.length) {
      throw new Error('No folder is shared with AI agents yet. Ask the user to add one in Adflow ▸ Settings ▸ AI Agents ▸ Folders.');
    }
    if (typeof p !== 'string' || !p.trim()) throw new Error('A file path is required.');
    if (/[\u0000-\u001f]/.test(p)) throw new Error('The path contains control characters.');
    const abs = path.resolve(path.isAbsolute(p) ? p : path.join(roots[0], p));
    // Check the real location: the file itself if it exists, else its folder.
    const exists = fs.existsSync(abs);
    if (mustExist && !exists) throw new Error(`No file at ${abs}.`);
    // A path that does not exist yet: resolve its nearest existing folder (so a
    // link inside a shared folder cannot lead a new file outside it).
    let real;
    if (exists) real = realOrSelf(abs);
    else {
      let base = path.dirname(abs);
      const rest = [path.basename(abs)];
      while (!fs.existsSync(base) && path.dirname(base) !== base) { rest.unshift(path.basename(base)); base = path.dirname(base); }
      real = path.join(realOrSelf(base), ...rest);
    }
    const okRoot = roots.find(r => within(real, realOrSelf(r)));
    if (!okRoot) {
      throw new Error(`${abs} is outside the folders shared with AI agents (${roots.join('; ')}). Use a path inside one of them.`);
    }
    return { abs: real, root: okRoot };
  }

  // ---- Reading: path → token the page takes ------------------------------------
  function stageRead(p, { exts } = {}) {
    sweep();
    const { abs } = resolvePath(p, { mustExist: true });
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error(`${abs} is not a file.`);
    if (st.size > MAX_READ) throw new Error(`${abs} is larger than ${MAX_READ / 1024 / 1024} MB.`);
    if (exts && !exts.includes(path.extname(abs).toLowerCase())) {
      throw new Error(`${path.basename(abs)} is not a ${exts.join(' / ')} file.`);
    }
    const token = newToken();
    pending.set(token, { data: fs.readFileSync(abs), at: Date.now(), kind: 'in', name: path.basename(abs) });
    return { token, name: path.basename(abs), path: abs, size: st.size };
  }
  function take(token) {
    const v = pending.get(String(token));
    if (!v || v.kind !== 'in') return null;
    pending.delete(String(token));
    return v.data;
  }

  // ---- Writing: page puts bytes, main writes ---------------------------------------
  function put(data) {
    sweep();
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    const token = newToken();
    pending.set(token, { data: buf, at: Date.now(), kind: 'out' });
    return token;
  }
  // Check every target first; write only if all are fine (no half-written sets).
  function writeAll(files, { overwrite = false } = {}) {
    const plan = files.map(f => {
      const v = pending.get(String(f.token));
      if (!v || v.kind !== 'out') throw new Error(`Internal: the bytes for ${f.path} were not found.`);
      const { abs } = resolvePath(f.path);
      if (fs.existsSync(abs) && !overwrite) {
        throw new Error(`${abs} already exists. Nothing was written. Call again with overwrite: true to replace it, or use another name.`);
      }
      return { abs, data: v.data, token: f.token };
    });
    const seen = new Set();
    plan.forEach(x => { if (seen.has(x.abs.toLowerCase())) throw new Error(`Two files would be written to ${x.abs}.`); seen.add(x.abs.toLowerCase()); });
    const written = [];
    for (const x of plan) {
      fs.mkdirSync(path.dirname(x.abs), { recursive: true });
      fs.writeFileSync(x.abs, x.data);
      pending.delete(String(x.token));
      written.push({ path: x.abs, bytes: x.data.length });
    }
    return written;
  }
  // Before a long export: would these paths be accepted? (Same checks as writeAll.)
  function checkTargets(paths, { overwrite = false } = {}) {
    const out = (paths || []).map(p => {
      const { abs } = resolvePath(p);
      if (fs.existsSync(abs) && !overwrite) throw new Error(`${abs} already exists. Nothing was written. Call again with overwrite: true to replace it, or use another name.`);
      return abs;
    });
    const seen = new Set();
    out.forEach(a => { if (seen.has(a.toLowerCase())) throw new Error(`Two files would be written to ${a}.`); seen.add(a.toLowerCase()); });
    return out;
  }
  function drop(tokens) { (tokens || []).forEach(t => pending.delete(String(t))); }

  return { resolvePath, stageRead, take, put, writeAll, checkTargets, drop, folders };
}

module.exports = { createFileBroker };
