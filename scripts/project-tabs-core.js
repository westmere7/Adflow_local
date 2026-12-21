// ============================================================================
// Project tabs — the shared core (editor, preview portal, batch portal)
// ============================================================================
// A project can hold several tabs, like the sheets of a workbook. Each tab is a
// complete, independent ad set: its own canvases, frames, link groups, data
// sheet, guides, clickTag, asset library, selection, view and undo history.
// Nothing connects one tab to another. Switching tabs is like opening another
// project; only the file, the project name and settings, and the stored image
// data (state.assets, keyed by unique ids) are shared.
//
// "Tab swap" model — the whole rest of the app keeps working unchanged:
//   * The tab on screen keeps its content in the usual top-level state fields
//     (state.canvases, state.frames, …) and its undo history in the usual
//     `history` / `historyIndex`.
//   * Every other tab is parked in state.tabs[i].data (+ .history,
//     .historyIndex, .view). The tab on screen has a record too, holding only
//     { id, name }, so the order of the tabs is the order of state.tabs.
//   * A project that never had a second tab has no state.tabs at all, so its
//     file, its history snapshots and its exports are exactly what they were
//     before tabs existed.
// ============================================================================

// What belongs to a tab. Everything else in `state` belongs to the project.
const PROJECT_TAB_FIELDS = [
  'canvases', 'activeCanvasId', 'frames', 'activeFrameId',
  'linkGroups', 'dataMerge', 'guides', 'clickTag',
  'assetLibrary', 'assetFolders',
  'selectedElementId', 'layerSelection', 'canvasSelection'
];

function defaultTabDataMerge() {
  return {
    enabled: false, columns: [], rows: [], keyColumn: null,
    activeVersion: null, locked: false, mappings: {}, skipHeaders: false
  };
}

// Fill whatever a parked tab is missing with what a fresh project would have,
// so loading it can never leave a top-level field undefined.
function completeTabData(d) {
  const out = d || {};
  if (!Array.isArray(out.canvases)) out.canvases = [];
  if (!Array.isArray(out.frames) || !out.frames.length) out.frames = [{ id: 1, duration: 2 }];
  if (!out.frames.some(f => f && f.id === out.activeFrameId)) out.activeFrameId = out.frames[0].id;
  if (!out.canvases.some(c => c && c.id === out.activeCanvasId)) out.activeCanvasId = out.canvases[0] ? out.canvases[0].id : null;
  if (!out.linkGroups || typeof out.linkGroups !== 'object') out.linkGroups = {};
  if (!out.dataMerge || typeof out.dataMerge !== 'object') out.dataMerge = defaultTabDataMerge();
  if (!Array.isArray(out.guides)) out.guides = [];
  if (typeof out.clickTag !== 'string') out.clickTag = '';
  if (!Array.isArray(out.assetLibrary)) out.assetLibrary = [];
  if (!Array.isArray(out.assetFolders)) out.assetFolders = [];
  if (out.selectedElementId === undefined) out.selectedElementId = null;
  if (!Array.isArray(out.layerSelection)) out.layerSelection = [];
  if (!Array.isArray(out.canvasSelection)) out.canvasSelection = [];
  return out;
}

function hasProjectTabs(s) {
  return !!(s && Array.isArray(s.tabs) && s.tabs.length);
}

// The tab list as the UI shows it. A project without tabs reads as one tab.
function projectTabList(s) {
  if (hasProjectTabs(s)) return s.tabs;
  return [{ id: null, name: 'Tab 1' }];
}

// Make a loaded state's tabs consistent, whatever wrote it: drop anything
// malformed, make sure the content on screen has a record, and never leave a
// parked tab without data. A project left with no tabs has none at all.
function normalizeProjectTabs(s) {
  if (!s) return s;
  if (!Array.isArray(s.tabs)) { delete s.tabs; delete s.activeTabId; return s; }
  const seen = new Set();
  const out = [];
  s.tabs.forEach((t, i) => {
    if (!t || typeof t !== 'object') return;
    let id = (typeof t.id === 'string' && t.id) ? t.id : null;
    if (!id || seen.has(id)) id = 'tab_' + Math.random().toString(36).slice(2, 8) + i;
    seen.add(id);
    const name = (typeof t.name === 'string' && t.name.trim()) ? t.name.trim() : `Tab ${out.length + 1}`;
    const rec = { id, name };
    if (t.view && typeof t.view === 'object') rec.view = t.view;
    if (t.id === s.activeTabId && id === t.id) {
      out.push(rec);           // on screen: its content is the top-level fields
      return;
    }
    if (!t.data || !Array.isArray(t.data.canvases)) return;  // nothing to restore
    rec.data = completeTabData(t.data);
    if (Array.isArray(t.history)) {
      rec.history = t.history.filter(h => typeof h === 'string');
      const idx = Number.isInteger(t.historyIndex) ? t.historyIndex : rec.history.length - 1;
      rec.historyIndex = Math.max(-1, Math.min(rec.history.length - 1, idx));
    }
    out.push(rec);
  });
  if (!out.some(t => t.id === s.activeTabId && !t.data)) {
    // The content on screen has no record (hand-edited or damaged file): give
    // it one, first, so it can never be lost.
    const id = 'tab_' + Math.random().toString(36).slice(2, 8);
    out.unshift({ id, name: 'Tab 1' });
    s.activeTabId = id;
  }
  s.tabs = out;
  return s;
}

// Park the tab on screen (move its fields into its record) and bring `id` on
// screen. Pure data: no history, no rendering. Returns the record now on
// screen, or null when `id` is not a parked tab.
function swapProjectTab(s, id) {
  if (!hasProjectTabs(s) || id === s.activeTabId) return null;
  const target = s.tabs.find(t => t.id === id);
  const current = s.tabs.find(t => t.id === s.activeTabId);
  if (!target || !target.data || !current) return null;
  const parked = {};
  PROJECT_TAB_FIELDS.forEach(f => { parked[f] = s[f]; });
  current.data = parked;
  const d = completeTabData(target.data);
  PROJECT_TAB_FIELDS.forEach(f => { s[f] = d[f]; });
  delete target.data;
  s.activeTabId = id;
  return target;
}
