// ============================================================================
// electron/preload.js — the only bridge between the app and Electron.
// ============================================================================
// Deliberately small. Adflow is an ordinary web app and needs no Node APIs; the
// page gets no general file-system access from here.
//
// Published:
//   isDesktop / platform / electronVersion — read-only markers, so page code can
//     tell it is in the desktop build (export-pipeline.js reads isDesktop).
//   mcp — status / setEnabled / setAllowImages / newToken for the AI Agents
//     settings (electron/mcp-server.js holds the server and the token).
//   Export to a folder — three calls that let an export of several files land in
//     a folder directly instead of inside a zip:
//       pickExportFolder(title)            the system folder dialog → { token, folder } | null
//       writeExportFile(token, path, data) one file, into that folder only
//       finishExportFolder(token, reveal)  done; optionally open the folder
//     The main process owns the dialog and the writing (electron/main.js). The page
//     can only write inside a folder the user just picked, by the token it got back,
//     and file names are cleaned there — no absolute paths, no "..".
// ============================================================================

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('adflowDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,          // 'win32' | 'darwin' | 'linux'
  electronVersion: process.versions.electron,
  pickExportFolder: (title) => ipcRenderer.invoke('adflow:pick-export-folder', String(title || '')),
  writeExportFile: (token, relPath, data) => ipcRenderer.invoke('adflow:write-export-file', String(token), String(relPath), data),
  finishExportFolder: (token, reveal) => ipcRenderer.invoke('adflow:finish-export-folder', String(token), !!reveal),
  // AI agents (MCP) — the Settings ▸ AI Agents panel and the activity Stop button.
  // The server itself lives in the main process (electron/mcp-server.js); the
  // page only turns it on or off and reads how to connect.
  mcp: Object.freeze({
    status: () => ipcRenderer.invoke('adflow:mcp-status'),
    setEnabled: (on) => ipcRenderer.invoke('adflow:mcp-set-enabled', !!on),
    setAllowImages: (on) => ipcRenderer.invoke('adflow:mcp-set-allow-images', !!on),
    newToken: () => ipcRenderer.invoke('adflow:mcp-new-token'),
    addFolder: () => ipcRenderer.invoke('adflow:mcp-add-folder'),
    removeFolder: (folder) => ipcRenderer.invoke('adflow:mcp-remove-folder', String(folder)),
    // File bytes for agent tools (electron/mcp-files.js): only by one-time token.
    takeBytes: (token) => ipcRenderer.invoke('adflow:mcp-take-bytes', String(token)),
    putBytes: (data) => ipcRenderer.invoke('adflow:mcp-put-bytes', data),
    checkPaths: (paths, overwrite) => ipcRenderer.invoke('adflow:mcp-check-paths', paths, !!overwrite)
  })
}));
