// ============================================================================
// Project tabs — editor: the tab bar and every tab operation
// ============================================================================
// The data model and the pure swap live in project-tabs-core.js (shared with
// the portals). This file adds what only the editor needs: switching with each
// tab's own undo history and view, the tab bar, and add / duplicate / rename /
// delete / reorder.
//
// Each tab keeps its OWN undo history, as a separate project would: Ctrl+Z
// only ever undoes what was done in the tab on screen. The tab operations
// themselves are not undo steps (they belong to no tab); a deleted tab can be
// brought back from the toast that confirms it, or from any tab's right-click
// menu, for as long as the app stays open.
// ============================================================================

const RMIT_LIBRARY_FOLDER_ID = 'af_rmit';
const PROJECT_TAB_NAME_MAX = 60;
let _deletedProjectTabs = [];   // [{ rec, index }] — newest last, this session only
let _tabDragId = null;

function activeProjectTabRecord() {
  if (!hasProjectTabs(state)) return null;
  return state.tabs.find(t => t.id === state.activeTabId) || null;
}

// A project without tabs gets its first record the moment a tab operation
// needs one. Until then nothing about it differs from a project made before
// tabs existed.
function ensureProjectTabs() {
  if (hasProjectTabs(state)) return;
  const id = uid('tab_');
  state.tabs = [{ id, name: 'Tab 1' }];
  state.activeTabId = id;
}

function nextProjectTabName(base = 'Tab') {
  const names = new Set(projectTabList(state).map(t => t.name));
  let n = projectTabList(state).length + 1;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

function copyNameFor(name) {
  const names = new Set(projectTabList(state).map(t => t.name));
  let candidate = `${name} copy`;
  let n = 2;
  while (names.has(candidate)) candidate = `${name} copy ${n++}`;
  return candidate.slice(0, PROJECT_TAB_NAME_MAX);
}

// The fields of the tab on screen, deep-copied.
function cloneOnScreenTabData() {
  const d = {};
  PROJECT_TAB_FIELDS.forEach(f => { d[f] = state[f]; });
  return JSON.parse(JSON.stringify(d));
}

// The RMIT stock folder is the app's own read-only library, rebuilt on every
// load by syncRmitAssets(). Every tab shows it, so give each parked tab the
// fresh copy in place of whatever it was saved with.
function rmitLibraryParts(lib, folders) {
  return {
    items: (lib || []).filter(a => a && a.folderId === RMIT_LIBRARY_FOLDER_ID),
    folder: (folders || []).find(f => f && f.id === RMIT_LIBRARY_FOLDER_ID) || null
  };
}

function shareRmitLibraryToTabs() {
  if (!hasProjectTabs(state)) return;
  const { items, folder } = rmitLibraryParts(state.assetLibrary, state.assetFolders);
  if (!items.length && !folder) return;
  state.tabs.forEach(t => {
    if (!t.data) return;
    const d = t.data;
    const own = (d.assetLibrary || []).filter(a => a && a.folderId !== RMIT_LIBRARY_FOLDER_ID);
    d.assetLibrary = [...own, ...JSON.parse(JSON.stringify(items))];
    if (folder) {
      const folders = (d.assetFolders || []).filter(f => f && f.id !== RMIT_LIBRARY_FOLDER_ID);
      d.assetFolders = [JSON.parse(JSON.stringify(folder)), ...folders];
    }
  });
}

// After any load (file, autosave, local history): make the tabs consistent and
// give every parked tab an undo history to come back to. A file saved without
// histories gets a baseline step per tab now, so visiting a tab later neither
// adds a step nor marks the project modified.
function prepareLoadedProjectTabs() {
  normalizeProjectTabs(state);
  if (!hasProjectTabs(state)) return;
  const limit = Math.max(5, Math.min(100, state.savedHistoryLimit || 50));
  state.tabs.forEach(t => {
    if (!t.data) return;
    if (!Array.isArray(t.history) || !t.history.length || t.historyIndex < 0) {
      t.history = [serializeHistorySnapshot({ ...t.data, projectName: state.projectName })];
      t.historyIndex = 0;
    } else if (t.history.length > limit) {
      const c = capHistoryWindow(t.history, t.historyIndex, limit);
      t.history = c.history; t.historyIndex = c.historyIndex;
    }
  });
}

// Leave whatever mode the tab on screen is in, as closing a project would.
function leaveTransientModesForTabSwitch() {
  flushPendingHistory();
  const ae = document.activeElement;
  if (ae && ae !== document.body && typeof ae.blur === 'function') ae.blur();
  if (typeof seqStopPlayback === 'function') { try { seqStopPlayback(); } catch (e) { /* not playing */ } }
  if (state.isPreviewMode || state.singlePreviewId) {
    state.isPreviewMode = false;
    state.singlePreviewId = null;
    if (state.prePreviewZoom) state.zoom = state.prePreviewZoom;
  }
  state.editingElementId = null;
  state.isolatedGroupId = null;
  state.activeSmartGuides = null;
}

function rememberOnScreenView() {
  const rec = activeProjectTabRecord();
  const ca = document.getElementById('canvas-area');
  if (rec && ca) rec.view = { zoom: state.zoom || 1, left: ca.scrollLeft, top: ca.scrollTop };
}

// Paint the tab now on screen, at the view it was left at (a tab never seen
// before opens centered, as a newly opened project does).
function showOnScreenTab() {
  const rec = activeProjectTabRecord();
  const view = rec && rec.view;
  if (view && view.zoom) state.zoom = view.zoom;
  renderImmediate();
  const ca = document.getElementById('canvas-area');
  if (view && ca) ca.scrollTo({ left: view.left || 0, top: view.top || 0, behavior: 'instant' });
  else if (typeof centerWorkspace === 'function') centerWorkspace('instant');
  if (typeof queueSizeUpdate === 'function') queueSizeUpdate();
}

// Switch to tab `id`, as if opening another project. Returns true if it did.
function switchProjectTab(id) {
  if (!hasProjectTabs(state) || id === state.activeTabId) return false;
  const target = state.tabs.find(t => t.id === id);
  const current = activeProjectTabRecord();
  if (!target || !target.data || !current) return false;

  leaveTransientModesForTabSwitch();
  rememberOnScreenView();
  const parkedHistory = history.slice();
  const parkedIndex = historyIndex;

  if (!swapProjectTab(state, id)) return false;

  current.history = parkedHistory;
  current.historyIndex = parkedIndex;
  history.length = 0;
  if (Array.isArray(target.history)) history.push(...target.history);
  historyIndex = history.length
    ? Math.max(0, Math.min(history.length - 1, Number.isInteger(target.historyIndex) ? target.historyIndex : history.length - 1))
    : -1;
  delete target.history;
  delete target.historyIndex;
  if (historyIndex < 0) pushHistory();   // a tab with no history gets its baseline

  showOnScreenTab();
  scheduleAutosave();
  return true;
}

// Insert a parked tab record after the tab on screen and switch to it.
function openNewTabRecord(rec, atIndex) {
  ensureProjectTabs();
  const idx = (atIndex !== undefined)
    ? Math.max(0, Math.min(state.tabs.length, atIndex))
    : state.tabs.findIndex(t => t.id === state.activeTabId) + 1;
  state.tabs.splice(idx, 0, rec);
  if (!switchProjectTab(rec.id)) {
    // Should never happen; never leave an orphan record behind.
    state.tabs.splice(state.tabs.indexOf(rec), 1);
    return false;
  }
  return true;
}

// New tab: an empty ad set in the sizes of the tab on screen, like a new
// project with the same sizes. Only the RMIT stock library comes with it.
function addProjectTab() {
  ensureProjectTabs();
  const canvases = (state.canvases || []).map(c => ({
    id: uid(),
    name: c.name,
    width: c.width,
    height: c.height,
    bgColor: c.bgColor || state.defaultBg || '#0f172a',
    workspaceX: c.workspaceX,
    workspaceY: c.workspaceY,
    elements: []
  }));
  const { items, folder } = rmitLibraryParts(state.assetLibrary, state.assetFolders);
  const data = completeTabData({
    canvases,
    activeCanvasId: canvases[0] ? canvases[0].id : null,
    frames: [{ id: 1, duration: 2 }],
    activeFrameId: 1,
    linkGroups: {},
    dataMerge: defaultTabDataMerge(),
    guides: [],
    clickTag: state.clickTag || '',
    assetLibrary: JSON.parse(JSON.stringify(items)),
    assetFolders: folder ? [JSON.parse(JSON.stringify(folder))] : [],
    selectedElementId: null,
    layerSelection: [],
    canvasSelection: []
  });
  const rec = { id: uid('tab_'), name: nextProjectTabName(), data };
  if (openNewTabRecord(rec)) showCanvasNotification(`Added ${escapeTabName(rec.name)}`, { type: 'info' });
}

// Duplicate: a full, independent copy of a tab's ad set (not its undo
// history: the copy starts its own).
function duplicateProjectTab(id) {
  ensureProjectTabs();
  const srcId = id || state.activeTabId;
  const src = state.tabs.find(t => t.id === srcId);
  if (!src) return;
  const data = (src.id === state.activeTabId) ? cloneOnScreenTabData() : JSON.parse(JSON.stringify(src.data));
  data.selectedElementId = null;
  data.layerSelection = [];
  data.canvasSelection = [];
  const rec = { id: uid('tab_'), name: copyNameFor(src.name), data: completeTabData(data) };
  if (src.view) rec.view = { ...src.view };
  const at = state.tabs.indexOf(src) + 1;
  if (openNewTabRecord(rec, at)) showCanvasNotification(`Duplicated as ${escapeTabName(rec.name)}`, { type: 'info' });
}

function renameProjectTab(id, name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, PROJECT_TAB_NAME_MAX);
  if (!clean) return false;
  ensureProjectTabs();
  const rec = state.tabs.find(t => t.id === (id || state.activeTabId));
  if (!rec || rec.name === clean) return false;
  rec.name = clean;
  renderProjectTabBar();
  updateProjectTitle();
  scheduleAutosave();
  return true;
}

function moveProjectTab(id, toIndex) {
  if (!hasProjectTabs(state)) return false;
  const from = state.tabs.findIndex(t => t.id === id);
  if (from < 0) return false;
  const to = Math.max(0, Math.min(state.tabs.length - 1, toIndex));
  if (to === from) return false;
  const [rec] = state.tabs.splice(from, 1);
  state.tabs.splice(to, 0, rec);
  renderProjectTabBar();
  updateProjectTitle();
  scheduleAutosave();
  return true;
}

async function deleteProjectTab(id, { confirmFirst = true } = {}) {
  if (!hasProjectTabs(state) || state.tabs.length <= 1) {
    showCanvasNotification('A project always keeps at least one tab.', { type: 'info' });
    return false;
  }
  const rec = state.tabs.find(t => t.id === id);
  if (!rec) return false;
  if (confirmFirst) {
    const ok = await showAdflowConfirm(
      `<p style="margin:0 0 10px;">Delete the tab <b>${escapeTabName(rec.name)}</b>, with its canvases, frames, data sheet and undo history?</p>` +
      `<p style="margin:0; color:var(--text-muted); font-size:12px;">You can bring it back from the message that follows, or from any tab's right-click menu, until you close Adflow.</p>`,
      'Delete Tab');
    if (!ok) return false;
  }
  let index = state.tabs.indexOf(rec);
  if (rec.id === state.activeTabId) {
    const neighbour = state.tabs[index + 1] || state.tabs[index - 1];
    if (!switchProjectTab(neighbour.id)) return false;
  }
  index = state.tabs.indexOf(rec);
  state.tabs.splice(index, 1);
  _deletedProjectTabs.push({ rec, index });
  if (_deletedProjectTabs.length > 20) _deletedProjectTabs.shift();
  renderProjectTabBar();
  updateProjectTitle();
  scheduleAutosave();
  showCanvasNotification(`Deleted ${escapeTabName(rec.name)}`, {
    type: 'info',
    buttons: [{ text: 'Undo', title: 'Bring the tab back', onClick: () => restoreDeletedProjectTab(rec.id) }]
  });
  return true;
}

// Bring back a tab deleted this session (the newest one by default), where it was.
function restoreDeletedProjectTab(id) {
  const i = id
    ? _deletedProjectTabs.findIndex(d => d.rec.id === id)
    : _deletedProjectTabs.length - 1;
  if (i < 0) return false;
  const [{ rec, index }] = _deletedProjectTabs.splice(i, 1);
  ensureProjectTabs();
  if (state.tabs.some(t => t.id === rec.id)) rec.id = uid('tab_');
  return openNewTabRecord(rec, index);
}

function escapeTabName(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// ---------------------------------------------------------------------------
// Tab bar
// ---------------------------------------------------------------------------
function renderProjectTabBar() {
  const bar = document.getElementById('project-tab-bar');
  if (!bar) return;
  if (bar.querySelector('.project-tab-rename')) return;   // never yank an open rename field
  const tabs = projectTabList(state);
  const activeId = hasProjectTabs(state) ? state.activeTabId : null;
  const many = tabs.length > 1;
  const sig = JSON.stringify([tabs.map(t => [t.id, t.name]), activeId, _deletedProjectTabs.length]);
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;

  bar.innerHTML = '';
  const strip = document.createElement('div');
  strip.className = 'project-tab-strip';
  strip.setAttribute('role', 'tablist');
  tabs.forEach((t, i) => {
    const el = document.createElement('div');
    const isActive = t.id === activeId;
    el.className = 'project-tab' + (isActive ? ' active' : '');
    el.dataset.tabId = t.id || '';
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', isActive ? 'true' : 'false');
    el.title = isActive
      ? `${t.name} — double-click to rename, right-click for more`
      : `Switch to ${t.name}`;
    el.draggable = many;
    const label = document.createElement('span');
    label.className = 'project-tab-name';
    label.textContent = t.name;
    el.appendChild(label);
    // "⋯" opens the same menu as a right-click: rename, duplicate, new,
    // move, restore and delete.
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'project-tab-more';
    more.title = `Tab options for ${t.name}`;
    more.setAttribute('aria-label', `Tab options for ${t.name}`);
    more.setAttribute('aria-haspopup', 'menu');
    more.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = more.getBoundingClientRect();
      openProjectTabMenu({ clientX: r.left, clientY: r.bottom + 4 }, t, i);
    });
    more.addEventListener('dblclick', (e) => e.stopPropagation());
    el.appendChild(more);
    el.addEventListener('click', () => { if (!isActive) switchProjectTab(t.id); });
    el.addEventListener('dblclick', (e) => { e.preventDefault(); startProjectTabRename(el, t); });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openProjectTabMenu(e, t, i); });
    el.addEventListener('dragstart', (e) => {
      _tabDragId = t.id;
      el.classList.add('dragging');
      try { e.dataTransfer.setData('text/x-adflow-tab', t.id || ''); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* ignore */ }
    });
    el.addEventListener('dragend', () => {
      _tabDragId = null;
      bar.querySelectorAll('.project-tab').forEach(n => n.classList.remove('dragging', 'drop-before', 'drop-after'));
    });
    el.addEventListener('dragover', (e) => {
      if (!_tabDragId || _tabDragId === t.id) return;
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      el.classList.toggle('drop-after', after);
      el.classList.toggle('drop-before', !after);
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'));
    el.addEventListener('drop', (e) => {
      if (!_tabDragId || _tabDragId === t.id) return;
      e.preventDefault();
      e.stopPropagation();
      const after = el.classList.contains('drop-after');
      const from = state.tabs.findIndex(x => x.id === _tabDragId);
      let to = state.tabs.findIndex(x => x.id === t.id) + (after ? 1 : 0);
      if (from < to) to--;
      moveProjectTab(_tabDragId, to);
    });
    strip.appendChild(el);
  });
  bar.appendChild(strip);

  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'project-tab-add';
  add.title = 'New tab: an empty ad set in the same sizes. Right-click a tab to duplicate it instead';
  add.setAttribute('aria-label', 'New tab');
  add.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
  add.addEventListener('click', () => addProjectTab());
  bar.appendChild(add);

  const activeEl = strip.querySelector('.project-tab.active');
  if (activeEl && typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function startProjectTabRename(tabEl, t) {
  const label = tabEl.querySelector('.project-tab-name');
  if (!label) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'project-tab-rename';
  input.value = t.name;
  input.maxLength = PROJECT_TAB_NAME_MAX;
  input.setAttribute('aria-label', 'Tab name');
  input.style.width = Math.max(60, label.offsetWidth + 24) + 'px';
  label.replaceWith(input);
  tabEl.draggable = false;
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const value = input.value;
    input.remove();
    const bar = document.getElementById('project-tab-bar');
    if (bar) bar.dataset.sig = '';
    if (commit) renameProjectTab(t.id, value);
    renderProjectTabBar();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();   // typing a name must not fire editor shortcuts
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
}

function openProjectTabMenu(e, t, index) {
  const menu = document.getElementById('ctx-menu');
  if (!menu) return;
  const tabs = projectTabList(state);
  const many = tabs.length > 1;
  const last = _deletedProjectTabs[_deletedProjectTabs.length - 1];
  const item = (id, text, enabled = true, style = '') =>
    `<div class="ctx-item${enabled ? '' : ' disabled'}" id="${id}"${enabled ? '' : ' aria-disabled="true" style="opacity:.45; pointer-events:none;"'}${style && enabled ? ` style="${style}"` : ''}>${text}</div>`;
  menu.innerHTML =
    item('ctx-tab-rename', 'Rename…') +
    item('ctx-tab-duplicate', 'Duplicate') +
    item('ctx-tab-new', 'New Tab') +
    '<div class="ctx-divider"></div>' +
    item('ctx-tab-left', 'Move Left', many && index > 0) +
    item('ctx-tab-right', 'Move Right', many && index < tabs.length - 1) +
    (last ? '<div class="ctx-divider"></div>' + item('ctx-tab-restore', `Restore “${escapeTabName(last.rec.name)}”`) : '') +
    '<div class="ctx-divider"></div>' +
    item('ctx-tab-delete', 'Delete Tab', many, 'color:#ef4444;');

  menu.style.display = 'flex';
  const mw = (menu.offsetWidth || 180) * (typeof uiScaleFactor === 'function' ? uiScaleFactor() : 1);
  const mh = (menu.offsetHeight || 160) * (typeof uiScaleFactor === 'function' ? uiScaleFactor() : 1);
  let left = e.clientX, top = e.clientY;
  if (left + mw > window.innerWidth) left -= mw;
  if (top + mh > window.innerHeight) top -= mh;
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';

  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.onclick = (ev) => { menu.style.display = 'none'; fn(ev); };
  };
  bind('ctx-tab-rename', () => {
    const tabEl = document.querySelector(`#project-tab-bar .project-tab[data-tab-id="${t.id || ''}"]`);
    if (tabEl) startProjectTabRename(tabEl, t);
  });
  bind('ctx-tab-duplicate', () => duplicateProjectTab(t.id || undefined));
  bind('ctx-tab-new', () => addProjectTab());
  bind('ctx-tab-left', () => moveProjectTab(t.id, index - 1));
  bind('ctx-tab-right', () => moveProjectTab(t.id, index + 1));
  bind('ctx-tab-restore', () => restoreDeletedProjectTab());
  bind('ctx-tab-delete', () => deleteProjectTab(t.id));
}

// Project menu entries.
(function wireProjectTabMenu() {
  const add = document.getElementById('menu-project-new-tab');
  if (add) add.addEventListener('click', () => addProjectTab());
  const dup = document.getElementById('menu-project-duplicate-tab');
  if (dup) dup.addEventListener('click', () => duplicateProjectTab());
})();
