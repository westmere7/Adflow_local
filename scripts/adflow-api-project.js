// ============================================================================
// AdflowAPI — project tools: canvases, frames, tabs, undo/redo, settings
// ============================================================================
// Mirrors the app's own canvas / frame / tab / settings code, without dialogs.
// Removing a canvas also tidies its empty link groups and data slots.
// Definitions: scripts/mcp-tools.js. KEEP IN STEP WITH THE APP (see there).
// ============================================================================

(function () {
  const K = AdflowAPI.kit;
  const { ApiError } = K;
  const frameIds = () => state.frames.map(f => f.id).join(', ');
  const getFrame = (id) => {
    const f = state.frames.find(x => x.id === id);
    if (!f) throw new ApiError(`No frame ${id}. Frames: ${frameIds()}.`);
    return f;
  };
  const sizeOf = (c) => `${c.width}×${c.height}`;
  const need = (v, what) => { if (v === undefined) throw new ApiError(`${what} is required for this action.`); return v; };

  function tidyAfterLayerRemoval(ids) {
    state.layerSelection = (state.layerSelection || []).filter(id => !ids.has(id));
    if (ids.has(state.selectedElementId)) state.selectedElementId = null;
    if (typeof cleanupLinkGroups === 'function') cleanupLinkGroups();
    const maps = state.dataMerge && state.dataMerge.mappings;
    if (maps) Object.keys(maps).forEach(k => { const m = /^el:([^:]+)::/.exec(k); if (m && ids.has(m[1])) delete maps[k]; });
  }

  // ---- adflow_canvas -------------------------------------------------------------
  async function canvasTool(a) {
    const { action } = a;
    if (action === 'add') {
      const w = need(a.width, 'width'), h = need(a.height, 'height');
      const name = a.name || K.sizeName(w, h);
      K.settleUserEdits();
      let c;
      let note = '';
      if (a.content === 'starter') {
        const before = new Set(state.canvases.map(x => x.id));
        const { messages } = await K.quietUi(() => K.oneStep(() => addCanvasOfSize({ name, width: w, height: h })));
        c = state.canvases.find(x => !before.has(x.id));
        note = messages.join(' ');
      } else {
        const pos = placeNewCanvas(w, h);
        c = { id: uid(), name, width: w, height: h, bgColor: state.defaultBg || '#0f172a', workspaceX: pos.x, workspaceY: pos.y, elements: [] };
        state.canvases.push(c);
        if (pos.offBoard) note = 'The board is full, so it was placed below the other canvases.';
      }
      if (!c) throw new ApiError('The canvas could not be added.');
      K.commitEdit();
      return { text: `Added ${sizeOf(c)} (${c.name}), id ${c.id}${a.content === 'starter' ? ' with starter layers' : ', empty'}. One undo step.${note ? ' ' + note : ''}`, structured: { canvasId: c.id, width: w, height: h, name: c.name } };
    }
    if (action === 'add-guide') {
      const type = need(a.orientation, 'orientation') === 'horizontal' ? 'h' : 'v';
      let pos = need(a.position, 'position');
      if (a.canvasId) { const gc = K.onScreenCanvas(a.canvasId); pos += type === 'h' ? gc.workspaceY : gc.workspaceX; }
      K.settleUserEdits();
      if (!state.guides) state.guides = [];
      const g = { id: uid(), type, pos: Math.round(pos) };
      state.guides.push(g);
      K.commitEdit();
      return { text: `Added a ${a.orientation} guide at ${g.pos}px on the board. One undo step.`, structured: { guide: g, guides: state.guides.length } };
    }
    if (action === 'clear-guides') {
      const n = (state.guides || []).length;
      if (!n) return { text: 'There are no guides.', structured: { removed: 0 } };
      K.settleUserEdits();
      state.guides = [];
      K.commitEdit();
      return { text: `Removed ${n} guide${n === 1 ? '' : 's'}. One undo step.`, structured: { removed: n } };
    }
    const c = K.onScreenCanvas(need(a.canvasId, 'canvasId'));
    if (action === 'remove') {
      if (state.canvases.length <= 1) throw new ApiError('A tab keeps at least one canvas.');
      if (c.elements.length && a.confirm !== true) throw new ApiError(`Nothing was removed. ${sizeOf(c)} has ${c.elements.length} layers; removing it needs confirm:true — ask the user first.`);
      K.settleUserEdits();
      const ids = new Set(c.elements.map(e => e.id));
      state.canvases = state.canvases.filter(x => x !== c);
      if (state.activeCanvasId === c.id) state.activeCanvasId = state.canvases[0].id;
      state.canvasSelection = (state.canvasSelection || []).filter(id => id !== c.id);
      if (state.singlePreviewId === c.id) state.singlePreviewId = null;
      tidyAfterLayerRemoval(ids);   // (the UI leaves empty link groups behind)
      K.commitEdit();
      return { text: `Removed ${sizeOf(c)} with its ${ids.size} layers. One undo step.`, structured: { removed: c.id } };
    }
    if (action === 'duplicate') {
      K.settleUserEdits();
      const clone = JSON.parse(JSON.stringify(c));
      clone.id = uid();
      ['_valErrors', '_valKb', '_valA11y', '_valBrand'].forEach(k => delete clone[k]);
      if (a.name) clone.name = a.name;
      const pos = placeNewCanvas(c.width, c.height);
      clone.workspaceX = pos.x; clone.workspaceY = pos.y;
      // New layer ids, with groups and mask targets following them (the
      // single-canvas Clone menu misses the mask remap; this matches Clone of
      // several canvases).
      const idMap = new Map(), gMap = new Map();
      clone.elements.forEach(el => {
        const nid = uid(); idMap.set(el.id, nid); el.id = nid;
        if (el.groupId) { if (!gMap.has(el.groupId)) gMap.set(el.groupId, uid()); el.groupId = gMap.get(el.groupId); }
      });
      clone.elements.forEach(el => { if (el.maskTargetId && idMap.has(el.maskTargetId)) el.maskTargetId = idMap.get(el.maskTargetId); });
      state.canvases.splice(state.canvases.indexOf(c) + 1, 0, clone);
      K.commitEdit();
      return { text: `Duplicated ${sizeOf(c)} as ${clone.id} (${clone.elements.length} layers, still in their link groups). One undo step.`, structured: { canvasId: clone.id, layerIds: Object.fromEntries(idMap) } };
    }
    if (action === 'resize') {
      if (a.width === undefined && a.height === undefined) throw new ApiError('resize needs width and/or height.');
      K.settleUserEdits();
      const before = sizeOf(c);
      if (a.width !== undefined) c.width = a.width;
      if (a.height !== undefined) c.height = a.height;
      K.commitEdit();
      return { text: `Resized ${before} → ${sizeOf(c)}. Layers did not move; use adflow_auto_resize to re-lay them out. One undo step.`, structured: { canvasId: c.id, width: c.width, height: c.height } };
    }
    if (action === 'rename') {
      K.settleUserEdits();
      c.name = need(a.name, 'name');
      K.commitEdit();
      return { text: `Renamed ${sizeOf(c)} to "${c.name}". One undo step.`, structured: { canvasId: c.id, name: c.name } };
    }
    if (action === 'reorder') {
      const to = Math.min(state.canvases.length - 1, need(a.index, 'index'));
      K.settleUserEdits();
      state.canvases.splice(state.canvases.indexOf(c), 1);
      state.canvases.splice(to, 0, c);
      K.commitEdit();
      return { text: `${sizeOf(c)} is now at position ${to + 1}. One undo step.`, structured: { order: state.canvases.map(x => x.id) } };
    }
    if (action === 'move') {
      if (a.x === undefined && a.y === undefined) throw new ApiError('move needs x and/or y.');
      K.settleUserEdits();
      if (a.x !== undefined) c.workspaceX = Math.round(a.x);
      if (a.y !== undefined) c.workspaceY = Math.round(a.y);
      K.commitEdit();
      return { text: `${sizeOf(c)} is now at ${c.workspaceX}, ${c.workspaceY} on the board. One undo step.`, structured: { canvasId: c.id, x: c.workspaceX, y: c.workspaceY } };
    }
    if (action === 'click-area') {
      K.settleUserEdits();
      c.fullClickArea = need(a.fullClickArea, 'fullClickArea');
      K.commitEdit();
      return { text: `${sizeOf(c)}: ${c.fullClickArea ? 'the whole canvas' : 'only buttons marked as click areas'} open${c.fullClickArea ? 's' : ''} the clickTag. One undo step.`, structured: { canvasId: c.id, fullClickArea: c.fullClickArea } };
    }
    throw new ApiError(`Unknown action ${action}.`);
  }

  // ---- adflow_frame ----------------------------------------------------------------
  const TRANSITION_DIRS = {
    slide: ['left', 'right', 'up', 'down', 'short', 'long'], push: ['left', 'right', 'up', 'down', 'short', 'long'], swipe: ['left', 'right', 'up', 'down', 'short', 'long'],
    split: ['left', 'right', 'up', 'down', 'short', 'long'], parallax: ['left', 'right', 'up', 'down', 'short', 'long'], lift: ['left', 'right', 'up', 'down', 'short', 'long'],
    flip: ['left', 'right', 'up', 'down', 'short', 'long'], 'corner-fold': ['top-left', 'top-right', 'bottom-left', 'bottom-right']
  };
  function applyTransition(f, t) {
    if (t.type !== undefined) {
      const before = f.transition || 'fade';
      f.transition = t.type;
      if (t.type !== before) {
        // The panel's first-pick defaults.
        if (f.transitionDuration === undefined) f.transitionDuration = 0.5;
        if ((t.type === 'parallax' || t.type === 'lift') && t.fade === undefined) f.transitionFade = false;
        const dirs = TRANSITION_DIRS[t.type];
        if (dirs && !dirs.includes(f.transitionDirection)) f.transitionDirection = t.type === 'corner-fold' ? 'bottom-right' : (t.type === 'lift' ? 'up' : 'left');
      }
    }
    const type = f.transition || 'fade';
    if (t.direction !== undefined) {
      const dirs = TRANSITION_DIRS[type];
      if (!dirs) throw new ApiError(`The ${type} transition has no direction.`);
      if (!dirs.includes(t.direction)) throw new ApiError(`${type} takes the directions ${dirs.join(', ')}.`);
      f.transitionDirection = t.direction;
    }
    const map = { duration: 'transitionDuration', fade: 'transitionFade', bounce: 'transitionBounce', zoomFrom: 'transitionZoomFrom', irisShape: 'transitionIrisShape', irisOrigin: 'transitionIrisOrigin', blurAmount: 'transitionBlurAmount', blurScale: 'transitionBlurScale', punchTo: 'transitionPunchTo', punchBlur: 'transitionPunchBlur', excludePersistent: 'excludePersistent' };
    Object.entries(map).forEach(([k, field]) => { if (t[k] !== undefined) f[field] = t[k]; });
  }
  function setSkip(f, on) {
    if (on) {
      if (state.frames.length < 2) throw new ApiError('A single frame cannot be skipped.');
      state.frames.forEach(x => { if (x !== f) x.skip = false; });   // at most one skipped frame
    }
    f.skip = on;
  }

  async function frameTool(a) {
    const { action } = a;
    const nextId = () => state.frames.reduce((m, f) => Math.max(m, f.id), 0) + 1;
    if (action === 'add') {
      K.settleUserEdits();
      const f = { id: nextId(), duration: a.duration !== undefined ? a.duration : 2 };
      const at = a.index !== undefined ? Math.min(a.index, state.frames.length) : state.frames.length;
      state.frames.splice(at, 0, f);
      if (a.transition) applyTransition(f, a.transition);
      if (a.skip) setSkip(f, true);
      // A reused id must not inherit an old per-frame background.
      state.canvases.forEach(c => { if (c.bgByFrame) delete c.bgByFrame[f.id]; });
      K.commitEdit();
      return { text: `Added frame ${at + 1} (id ${f.id}, ${f.duration}s). It is empty; Always Top/Bottom layers show on it. One undo step.`, structured: { frameId: f.id, number: at + 1 } };
    }
    const f = getFrame(need(a.frameId, 'frameId'));
    if (action === 'duplicate') {
      K.settleUserEdits();
      const nf = JSON.parse(JSON.stringify(f));
      nf.id = nextId(); nf.skip = false;
      const at = a.index !== undefined ? Math.min(a.index, state.frames.length) : state.frames.indexOf(f) + 1;
      state.frames.splice(at, 0, nf);
      let copied = 0;
      state.canvases.forEach(c => {
        const src = c.elements.filter(e => e.persistent === false && e.frameId === f.id);
        const idMap = new Map(), gMap = new Map();
        const clones = src.map(e => {
          const x = JSON.parse(JSON.stringify(e));
          const nid = uid(); idMap.set(e.id, nid); x.id = nid; x.frameId = nf.id;
          delete x.linkGroupId;            // a copy on the same canvas is not linked to its original
          if (x.groupId) { if (!gMap.has(x.groupId)) gMap.set(x.groupId, uid()); x.groupId = gMap.get(x.groupId); }
          return x;
        });
        clones.forEach(x => { if (x.maskTargetId && idMap.has(x.maskTargetId)) x.maskTargetId = idMap.get(x.maskTargetId); });
        clones.forEach(x => insertAtGroupEnd(c.elements, x));
        copied += clones.length;
        if (c.bgByFrame && c.bgByFrame[f.id] !== undefined) c.bgByFrame[nf.id] = c.bgByFrame[f.id];
        else if (c.bgByFrame) delete c.bgByFrame[nf.id];
      });
      ['duration'].forEach(k => { if (a[k] !== undefined) nf[k] = a[k]; });
      if (a.transition) applyTransition(nf, a.transition);
      K.commitEdit();
      return { text: `Duplicated frame ${state.frames.indexOf(f) + 1} as frame ${at + 1} (id ${nf.id}) with ${copied} layers across ${state.canvases.length} canvases. One undo step.`, structured: { frameId: nf.id, number: at + 1, layersCopied: copied } };
    }
    if (action === 'remove') {
      if (state.frames.length <= 1) throw new ApiError('A project keeps at least one frame.');
      const impact = frameRemovalImpact(f.id);
      if (impact.layers > 0 && a.confirm !== true) throw new ApiError(`Nothing was removed. Frame ${state.frames.indexOf(f) + 1} has ${impact.layers} layers on ${impact.canvases} canvases, deleted with it; removing it needs confirm:true — ask the user first.`);
      K.settleUserEdits();
      const idx = state.frames.indexOf(f);
      state.frames.splice(idx, 1);
      if (state.activeFrameId === f.id) state.activeFrameId = state.frames[Math.max(0, idx - 1)].id;
      if (state.frames.length === 1) state.frames[0].skip = false;
      const gone = new Set();
      state.canvases.forEach(c => {
        c.elements = c.elements.filter(e => { const keep = e.persistent !== false || state.frames.some(x => x.id === e.frameId); if (!keep) gone.add(e.id); return keep; });
        c.elements.forEach(e => {
          if (!e.frameVis) return;
          Object.keys(e.frameVis).forEach(k => { if (!state.frames.some(x => String(x.id) === k)) delete e.frameVis[k]; });
          if (!Object.keys(e.frameVis).length) delete e.frameVis;
        });
        if (c.bgByFrame) delete c.bgByFrame[f.id];   // (the UI keeps it, and a new frame reusing the id would inherit it)
      });
      tidyAfterLayerRemoval(gone);
      K.commitEdit();
      return { text: `Removed frame ${idx + 1} and its ${gone.size} layers. One undo step.`, structured: { removed: f.id, layersRemoved: gone.size } };
    }
    if (action === 'sync') {
      const targetsF = [...new Set(need(a.targetFrameIds, 'targetFrameIds'))];
      targetsF.forEach(id => getFrame(id));
      if (targetsF.includes(f.id)) throw new ApiError('A frame cannot be synced onto itself; leave it out of targetFrameIds.');
      const canvases = a.canvasIds ? [...new Set(a.canvasIds)].map(id => K.onScreenCanvas(id)) : state.canvases.slice();
      K.settleUserEdits();
      const settings = { syncVisibility: a.keepVisibility !== false, syncLock: a.keepLock !== false, syncPersistent: a.keepRoles !== false, breakLink: a.keepLinks !== true, clearTargets: !!a.clearTargets };
      const savedFrame = state.activeFrameId;
      let copied = 0, cleared = 0;
      try {
        state.activeFrameId = f.id;   // Frame Sync copies the frame on screen
        await K.quietUi(() => K.oneStep(() => canvases.forEach(c => { const r = executeFrameSync(c, targetsF, settings); copied += r.layers * r.frames; cleared += r.cleared; })));
      } finally { state.activeFrameId = savedFrame; }
      K.commitEdit();
      return { text: `Copied frame ${state.frames.indexOf(f) + 1}'s layers onto frame${targetsF.length === 1 ? '' : 's'} ${targetsF.map(id => state.frames.findIndex(x => x.id === id) + 1).join(', ')} on ${canvases.length} canvas${canvases.length === 1 ? '' : 'es'} (${copied} copies${cleared ? `, ${cleared} layers cleared first` : ''}). One undo step.`, structured: { copied, cleared } };
    }
    if (action === 'move') {
      const to = Math.min(state.frames.length - 1, need(a.index, 'index'));
      K.settleUserEdits();
      state.frames.splice(state.frames.indexOf(f), 1);
      state.frames.splice(to, 0, f);
      K.commitEdit();
      return { text: `Frame id ${f.id} is now frame ${to + 1}. One undo step.`, structured: { order: state.frames.map(x => x.id) } };
    }
    if (action === 'set') {
      if (a.duration === undefined && a.skip === undefined && !a.transition) throw new ApiError('set needs duration, skip and/or transition.');
      K.settleUserEdits();
      if (a.duration !== undefined) f.duration = a.duration;
      if (a.skip !== undefined) setSkip(f, a.skip);
      if (a.transition) applyTransition(f, a.transition);
      K.commitEdit();
      const n = state.frames.indexOf(f) + 1;
      return { text: `Frame ${n}: ${f.duration}s${f.skip ? ', skipped' : ''}, transition ${f.transition || 'fade'}${n === 1 && !state.loopAd ? ' (frame 1\'s transition only plays when the ad loops)' : ''}. One undo step.`, structured: { frame: JSON.parse(JSON.stringify(f)) } };
    }
    throw new ApiError(`Unknown action ${action}.`);
  }

  // ---- adflow_tab --------------------------------------------------------------------------
  async function tabTool(a) {
    const tabs = () => (typeof projectTabList === 'function' ? projectTabList(state) : []);
    const list = () => tabs().map(t => ({ id: t.id, name: t.name, onScreen: t.id === K.onScreenTabId() }));
    const resolveTab = () => {
      if (a.tabId === undefined) { ensureProjectTabs(); return state.tabs.find(t => t.id === state.activeTabId); }
      if (!K.tabsOn()) throw new ApiError('This project has one tab. Omit tabId.');
      const t = state.tabs.find(x => x.id === a.tabId);
      if (!t) throw new ApiError(`No tab "${a.tabId}". Tabs: ${state.tabs.map(x => `${x.id} (${x.name})`).join(', ')}.`);
      return t;
    };
    K.settleUserEdits();
    let note;
    const { messages } = await K.quietUi(async () => {
      if (a.action === 'add') { addProjectTab(); if (a.name) renameProjectTab(state.activeTabId, a.name); note = 'Added a tab (empty, same sizes); it is on screen.'; }
      else if (a.action === 'duplicate') { const t = resolveTab(); duplicateProjectTab(t.id); if (a.name) renameProjectTab(state.activeTabId, a.name); note = `Duplicated "${t.name}"; the copy is on screen.`; }
      else if (a.action === 'rename') { const t = resolveTab(); if (!a.name) throw new ApiError('rename needs name.'); renameProjectTab(t.id, a.name); note = `Renamed to "${a.name}".`; }
      else if (a.action === 'move') { const t = resolveTab(); if (a.index === undefined) throw new ApiError('move needs index.'); moveProjectTab(t.id, a.index); note = `Moved "${t.name}" to position ${Math.min(a.index, state.tabs.length - 1) + 1}.`; }
      else if (a.action === 'delete') {
        const t = resolveTab();
        if (a.confirm !== true) throw new ApiError(`Nothing was deleted. Deleting the tab "${t.name}" needs confirm:true — ask the user first.`);
        if (!K.tabsOn() || state.tabs.length <= 1) throw new ApiError('A project keeps at least one tab.');
        const ok = await deleteProjectTab(t.id, { confirmFirst: false });
        if (!ok) throw new ApiError('The tab could not be deleted.');
        note = `Deleted "${t.name}" (restore brings it back this session).`;
      } else if (a.action === 'restore') {
        if (!restoreDeletedProjectTab()) throw new ApiError('No tab was deleted this session.');
        note = 'Restored the last deleted tab; it is on screen.';
      }
    });
    return { text: `${note} Tab changes are not undo steps.`, structured: { tabs: list(), messages } };
  }

  // ---- adflow_history -----------------------------------------------------------------------------
  async function historyTool({ action, steps = 1 }) {
    const status = () => ({ canUndo: historyIndex, canRedo: history.length - 1 - historyIndex });
    if (action === 'status') return { text: `${historyIndex} undo step${historyIndex === 1 ? '' : 's'} and ${history.length - 1 - historyIndex} redo step${history.length - 1 - historyIndex === 1 ? '' : 's'} available in this tab.`, structured: status() };
    K.settleUserEdits();
    let done = 0;
    for (let i = 0; i < steps; i++) {
      const before = historyIndex;
      if (action === 'undo') undo(); else redo();
      if (historyIndex === before) break;
      done++;
    }
    if (typeof renderProps === 'function') renderProps();
    return { text: `${action === 'undo' ? 'Undid' : 'Redid'} ${done} step${done === 1 ? '' : 's'}${done < steps ? ` (no more to ${action})` : ''}.`, structured: { done, ...status() } };
  }

  // ---- adflow_settings ------------------------------------------------------------------------------
  const PREF_KEYS = ['theme', 'showRulers', 'cropToCanvas', 'tempTopDuringDrag', 'zoomStep', 'defaultBg', 'snapEnabled', 'snapToElements', 'snapToCanvas', 'snapToGuides', 'snapCanvases', 'snapDistance', 'savedHistoryLimit', 'autosaveInterval', 'adSizeLimit', 'showSafezones', 'outlineMode', 'previewCurrentOnly'];
  const VAL_KEYS = ['textSize', 'contrast', 'transitionTiming', 'infiniteMotion', 'cricos', 'logo', 'brandColors', 'brandFonts'];
  function currentSettings() {
    const prefs = {};
    PREF_KEYS.forEach(k => { prefs[k] = state[k]; });
    prefs.theme = typeof normalizeTheme === 'function' ? normalizeTheme(state.theme) : state.theme;
    prefs.uiScale = typeof getUiScale === 'function' ? getUiScale() : 1;
    prefs.savedPalette = (state.savedPalette || []).slice();
    prefs.savedGradients = JSON.parse(JSON.stringify(state.savedGradients || []));
    if (typeof hoverPreviewIsArmed === 'function') prefs.hoverPreview = hoverPreviewIsArmed();
    if (typeof seqGridStep !== 'undefined') { prefs.timelineGrid = seqGridStep; prefs.timelineShowAll = !!seqShowAll; }
    prefs.startupMode = localStorage.getItem('adflow-startup-mode') || 'fresh';
    if (typeof getExportAdServer === 'function') prefs.exportAdServer = getExportAdServer();
    if (typeof getAutoResizeSettings === 'function') {
      const ar = getAutoResizeSettings();
      prefs.autoResize = { rulesEnabled: { ...ar.rulesEnabled }, relations: { ...ar.relations }, behaviour: { lockAutoArranged: ar.behaviour.lockAutoArranged, lockBrandElements: ar.behaviour.lockBrandElements, includeUnassigned: ar.behaviour.includeUnassigned, showModalInCtxMenu: ar.behaviour.showModalInCtxMenu, syncCanvasBg: ar.behaviour.syncCanvasBg, liveLink: { enabled: !!ar.behaviour.liveLink.enabled } } };
    }
    prefs.validation = {};
    VAL_KEYS.forEach(k => { prefs.validation[k] = !(state.validationSettings && state.validationSettings[k] === false); });
    return {
      preferences: prefs,
      project: { name: state.projectName, clickTag: state.clickTag, author: state.author || '', comment: state.comment || '', compressFormat: state.compressFormat || 'jpeg', loopAd: !!state.loopAd, sizeLimitKb: state.adSizeLimit || 150 }
    };
  }
  async function settingsTool({ preferences, project, clearRecentProjects }) {
    if (!preferences && !project && clearRecentProjects === undefined) return { structured: currentSettings() };
    const changed = [];
    if (clearRecentProjects === true) {
      // File ▸ Clear Recent (its confirm is the user asking the agent).
      await K.quietUi(() => window.clearRecentProjects(), { confirm: true });
      changed.push('recent projects cleared');
    }
    if (preferences) {
      const p = { ...preferences };
      if (p.uiScale !== undefined && !(typeof UI_SCALE_OPTIONS !== 'undefined' ? UI_SCALE_OPTIONS : [1]).includes(p.uiScale)) throw new ApiError(`uiScale must be one of ${(typeof UI_SCALE_OPTIONS !== 'undefined' ? UI_SCALE_OPTIONS : [1]).join(', ')}.`);
      if (p.defaultBg !== undefined && !/^#[0-9a-f]{6}$/i.test(p.defaultBg)) throw new ApiError('defaultBg must be a hex colour like #0f172a.');
      PREF_KEYS.forEach(k => { if (p[k] !== undefined) { state[k] = p[k]; changed.push(k); } });
      if (p.validation) {
        if (!state.validationSettings) state.validationSettings = {};
        Object.entries(p.validation).forEach(([k, v]) => { state.validationSettings[k] = v; changed.push('validation.' + k); });
      }
      if (p.uiScale !== undefined) { setUiScale(p.uiScale); changed.push('uiScale'); }
      if (p.savedGradients !== undefined) {
        p.savedGradients.forEach(g => g.stops.forEach(st => K.checkColor(st.color)));
        state.savedGradients = p.savedGradients.map(g => ({ angle: g.angle, stops: g.stops.map(st => ({ color: st.color, opacity: st.opacity !== undefined ? st.opacity : 100, pos: st.pos, mid: st.mid !== undefined ? st.mid : 0.5 })) }));
        if (typeof renderGradientPalette === 'function') { try { renderGradientPalette(); } catch (e) { /* picker closed */ } }
        changed.push('savedGradients');
      }
      if (p.hoverPreview !== undefined) {
        if (typeof hoverPreviewIsArmed === 'function' && hoverPreviewIsArmed() !== p.hoverPreview) toggleHoverPreviewArmed();
        changed.push('hoverPreview');
      }
      if (p.timelineGrid !== undefined) { seqGridStep = p.timelineGrid; localStorage.setItem(SEQ_LS_GRID, String(p.timelineGrid)); renderSequencer(true); changed.push('timelineGrid'); }
      if (p.timelineShowAll !== undefined) { seqShowAll = p.timelineShowAll; localStorage.setItem(SEQ_LS_SHOWALL, p.timelineShowAll ? '1' : '0'); renderSequencer(true); changed.push('timelineShowAll'); }
      if (p.startupMode !== undefined) {
        let ok = p.startupMode === 'fresh' || p.startupMode === 'default-project';
        if (!ok) { try { ok = (await (await fetch(`Startup/registry.json?t=${Date.now()}`)).json()).some(r => r.fileName === p.startupMode); } catch (e) { ok = false; } }
        if (!ok) throw new ApiError('startupMode must be fresh, default-project, or a startup template file name.');
        localStorage.setItem('adflow-startup-mode', p.startupMode); changed.push('startupMode');
      }
      if (p.exportAdServer !== undefined) { setExportAdServer(p.exportAdServer); changed.push('exportAdServer'); }
      if (p.savedPalette !== undefined) {
        const bad = p.savedPalette.filter(c => !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c));
        if (bad.length) throw new ApiError(`savedPalette takes hex colours (#rrggbb); not ${bad.slice(0, 3).join(', ')}.`);
        state.savedPalette = p.savedPalette.slice(); changed.push('savedPalette');
      }
      if (p.autoResize !== undefined) {
        const ar = getAutoResizeSettings();
        const ROLES = Object.keys(ar.rulesEnabled);
        Object.entries(p.autoResize.rulesEnabled || {}).forEach(([role, on]) => {
          if (!ROLES.includes(role)) throw new ApiError(`autoResize.rulesEnabled: no rule "${role}". Rules: ${ROLES.join(', ')}.`);
          ar.rulesEnabled[role] = on;
        });
        Object.assign(ar.relations, p.autoResize.relations || {});
        const b = p.autoResize.behaviour || {};
        Object.entries(b).forEach(([k, v]) => { if (k === 'liveLink') Object.assign(ar.behaviour.liveLink, v); else ar.behaviour[k] = v; });
        changed.push('autoResize');
      }
      document.body.className = themeBodyClass(state.theme);
      if (typeof syncAdflowLogos === 'function') syncAdflowLogos();
      const ac = typeof getActiveCanvas === 'function' && getActiveCanvas();
      if (ac && typeof runAuditChecks === 'function') runAuditChecks(ac);
      if (typeof queueSizeUpdate === 'function') queueSizeUpdate();
      render();
      if (typeof scheduleAutosave === 'function') scheduleAutosave();
    }
    if (project) {
      if (project.clickTag !== undefined) {
        const err = typeof validateClickTagUrl === 'function' ? validateClickTagUrl(project.clickTag) : null;
        if (err) throw new ApiError(`clickTag: ${err}`);
      }
      K.settleUserEdits();
      const map = { name: 'projectName', clickTag: 'clickTag', author: 'author', comment: 'comment', compressFormat: 'compressFormat', loopAd: 'loopAd' };
      Object.entries(map).forEach(([k, field]) => { if (project[k] !== undefined) { state[field] = project[k]; changed.push('project.' + k); } });
      K.commitEdit();
    }
    return { text: `Changed ${changed.join(', ')}.`, structured: { changed, ...currentSettings() } };
  }

  // ---- adflow_assets ---------------------------------------------------------------------
  // The Assets panel. The library is not part of undo (as in the panel); placing is.
  async function assetsTool(a) {
    const lib = () => state.assetLibrary || [];
    const folderName = (id) => ((state.assetFolders || []).find(f => f.id === id) || {}).name || null;
    const getAsset = () => {
      if (!a.assetId) throw new ApiError(`${a.action} needs assetId (adflow_assets action "list").`);
      const as = lib().find(x => x.id === a.assetId);
      if (!as) throw new ApiError(`No asset "${a.assetId}". Use action "list".`);
      return as;
    };
    const summary = (as) => ({ assetId: as.id, name: as.name, kind: as.kind, layers: (as.elements || []).length, types: [...new Set((as.elements || []).map(e => e.type))], folder: folderName(as.folderId), readOnly: typeof isAssetInReadOnlyFolder === 'function' ? !!isAssetInReadOnlyFolder(as.id) : false });
    const folders = () => state.assetFolders || [];
    const getFolder = () => {
      const f = folders().find(x => x.id === a.folderId);
      if (!f) throw new ApiError(`No folder "${a.folderId}". Folders: ${folders().map(x => `${x.id} (${x.name})`).join(', ') || 'none'}.`);
      return f;
    };
    const done = () => { if (typeof scheduleAutosave === 'function') scheduleAutosave(); render(); };
    if (a.action === 'list') return { text: `${lib().length} assets in ${folders().length} folders.`, structured: { assets: lib().map(summary), folders: folders().map(f => ({ folderId: f.id, name: f.name, readOnly: !!f.readOnly, assets: lib().filter(x => x.folderId === f.id).length })) } };
    if (a.action === 'folder-create') {
      if (!state.assetFolders) state.assetFolders = [];
      const f = { id: 'af_' + uid(), name: uniqueName((a.name || '').trim() || 'New Folder', folders().map(x => x.name)), collapsed: false };
      state.assetFolders.push(f); done();
      return { text: `Created the folder "${f.name}".`, structured: { folderId: f.id, name: f.name } };
    }
    if (a.action === 'folder-rename') {
      const f = getFolder();
      if (f.readOnly) throw new ApiError(`"${f.name}" is a stock folder and cannot be renamed.`);
      if (!a.name || !a.name.trim()) throw new ApiError('folder-rename needs name.');
      f.name = uniqueName(a.name.trim(), folders().filter(x => x !== f).map(x => x.name)); done();
      return { text: `Renamed to "${f.name}".`, structured: { folderId: f.id, name: f.name } };
    }
    if (a.action === 'folder-delete') {
      const f = getFolder();
      if (f.readOnly) throw new ApiError(`"${f.name}" is a stock folder and cannot be deleted.`);
      const n = lib().filter(x => x.folderId === f.id).length;
      if (a.deleteContents) state.assetLibrary = lib().filter(x => x.folderId !== f.id);
      else lib().forEach(x => { if (x.folderId === f.id) x.folderId = null; });
      state.assetFolders = folders().filter(x => x !== f); done();
      return { text: `Deleted the folder "${f.name}"; its ${n} asset${n === 1 ? '' : 's'} ${a.deleteContents ? 'were deleted too' : 'moved out'}.`, structured: { deleted: f.id } };
    }
    if (a.action === 'move') {
      const as = getAsset();
      if (typeof isAssetInReadOnlyFolder === 'function' && isAssetInReadOnlyFolder(as.id)) throw new ApiError(`"${as.name}" is a stock asset and stays in its folder.`);
      if (a.folderId) { const f = getFolder(); if (f.readOnly) throw new ApiError(`"${f.name}" is a stock folder.`); as.folderId = f.id; } else as.folderId = null;
      done();
      return { text: `"${as.name}" is ${as.folderId ? 'in "' + getFolder().name + '"' : 'out of its folder'}.`, structured: summary(as) };
    }
    if (a.action === 'save') {
      if (!a.layerIds) throw new ApiError('save needs layerIds.');
      const found = a.layerIds.map(id => { for (const c of state.canvases) { const e = c.elements.find(x => x.id === id); if (e) return { c, e }; } throw new ApiError(`No layer "${id}" in the tab on screen.`); });
      const c = found[0].c;
      if (found.some(f => f.c !== c)) throw new ApiError('An asset is saved from one canvas; these layers are on different canvases.');
      K.settleUserEdits();
      const before = new Set(lib().map(x => x.id));
      const saved = { a: state.activeCanvasId, s: state.layerSelection, e: state.selectedElementId };
      try {
        state.activeCanvasId = c.id; state.layerSelection = found.map(f => f.e.id); state.selectedElementId = found[0].e.id;
        const { messages } = await K.quietUi(() => K.oneStep(() => saveSelectionAsAsset(null)));
        if (lib().every(x => before.has(x.id))) throw new ApiError(messages.join(' ') || 'The asset could not be saved.');
      } finally { state.activeCanvasId = saved.a; state.layerSelection = saved.s; state.selectedElementId = saved.e; }
      const as = lib().find(x => !before.has(x.id));
      if (a.name) as.name = typeof uniqueName === 'function' ? uniqueName(a.name, lib().filter(x => x !== as).map(x => x.name)) : a.name;
      if (a.folderId) { const f = getFolder(); if (!f.readOnly) as.folderId = f.id; }
      if (typeof scheduleAutosave === 'function') scheduleAutosave();
      render();
      return { text: `Saved "${as.name}" (${as.elements.length} layer${as.elements.length === 1 ? '' : 's'}) to Assets. Not an undo step.`, structured: summary(as) };
    }
    if (a.action === 'place') {
      const as = getAsset();
      const targets = a.canvasIds ? [...new Set(a.canvasIds)].map(id => K.onScreenCanvas(id)) : [K.onScreenCanvas()];
      if (a.frameId !== undefined && !state.frames.some(f => f.id === a.frameId)) throw new ApiError(`No frame ${a.frameId}. Frames: ${frameIds()}.`);
      K.settleUserEdits();
      const saved = { a: state.activeCanvasId, f: state.activeFrameId, s: state.layerSelection, e: state.selectedElementId };
      const made = [];
      try {
        if (a.frameId !== undefined) state.activeFrameId = a.frameId;
        await K.quietUi(() => K.oneStep(() => targets.forEach(c => {
          const before = new Set(c.elements.map(e => e.id));
          placeAsset(as.id, c.id);
          c.elements.filter(e => !before.has(e.id)).forEach(e => made.push({ layerId: e.id, canvasId: c.id }));
        })));
      } finally {
        state.activeCanvasId = saved.a; state.activeFrameId = saved.f;
        const exists = (id) => state.canvases.some(c => c.elements.some(e => e.id === id));
        state.layerSelection = (saved.s || []).filter(exists); state.selectedElementId = exists(saved.e) ? saved.e : null;
      }
      K.commitEdit();
      return { text: `Placed "${as.name}" on ${targets.length} canvas${targets.length === 1 ? '' : 'es'} (${made.length} layers, centred). One undo step.`, structured: { layers: made } };
    }
    if (a.action === 'rename') {
      const as = getAsset();
      if (!a.name || !a.name.trim()) throw new ApiError('rename needs name.');
      as.name = typeof uniqueName === 'function' ? uniqueName(a.name.trim(), lib().filter(x => x !== as).map(x => x.name)) : a.name.trim();
      if (typeof scheduleAutosave === 'function') scheduleAutosave();
      render();
      return { text: `Renamed to "${as.name}". Not an undo step.`, structured: summary(as) };
    }
    if (a.action === 'delete') {
      const as = getAsset();
      if (typeof isAssetInReadOnlyFolder === 'function' && isAssetInReadOnlyFolder(as.id)) throw new ApiError(`"${as.name}" is one of the RMIT stock assets and cannot be deleted.`);
      state.assetLibrary = lib().filter(x => x !== as);
      if (state.assetSelection) state.assetSelection = state.assetSelection.filter(id => id !== as.id);
      if (typeof scheduleAutosave === 'function') scheduleAutosave();
      render();
      return { text: `Deleted the asset "${as.name}" (layers already placed stay). Not an undo step.`, structured: { deleted: as.id } };
    }
    throw new ApiError(`Unknown action ${a.action}.`);
  }

  // ---- adflow_view: what is on screen (not an undo step, as in the app) -------------------
  // Redraw now (render() waits for the next animation frame), so the screen
  // already shows the change when the tool reports it.
  const paint = () => (typeof renderImmediate === 'function' ? renderImmediate() : render());
  async function viewTool(a) {
    if (a.action === 'frame') {
      const f = getFrame(a.frameId === undefined ? (() => { throw new ApiError('frame needs frameId.'); })() : a.frameId);
      K.settleUserEdits();
      // The frame picker's own steps.
      state.activeFrameId = f.id;
      deselectNonPersistentLayers();
      paint();
      return { text: `Frame ${state.frames.indexOf(f) + 1} is on screen.`, structured: { frameId: f.id, number: state.frames.indexOf(f) + 1 } };
    }
    if (a.action === 'canvas') {
      if (!a.canvasId) throw new ApiError('canvas needs canvasId.');
      const c = K.onScreenCanvas(a.canvasId);
      K.settleUserEdits();
      // As clicking it in the Canvases list.
      state.canvasSelection = [];
      state.activeCanvasId = c.id;
      state.selectedElementId = null;
      state.editingElementId = null;
      state.layerSelection = [];
      if (a.zoom !== false && typeof zoomToCanvas === 'function') zoomToCanvas(c); else paint();
      return { text: `${sizeOf(c)} is selected${a.zoom !== false ? ' and zoomed to' : ''}.`, structured: { canvasId: c.id } };
    }
    if (a.action === 'layers') {
      if (!a.layerIds) throw new ApiError('layers needs layerIds.');
      const found = a.layerIds.map(id => { for (const c of state.canvases) { const e = c.elements.find(x => x.id === id); if (e) return { c, e }; } throw new ApiError(`No layer "${id}" in the tab on screen.`); });
      const c = found[0].c;
      if (found.some(f => f.c !== c)) throw new ApiError('Layers are selected on one canvas at a time; these are on different canvases.');
      K.settleUserEdits();
      state.activeCanvasId = c.id;
      // A frame layer is only selectable while its frame is on screen.
      const fl = found.find(f => f.e.persistent === false);
      if (fl && fl.e.frameId !== state.activeFrameId) state.activeFrameId = fl.e.frameId;
      state.layerSelection = found.map(f => f.e.id);
      state.selectedElementId = found[found.length - 1].e.id;
      paint();
      if (typeof renderProps === 'function') renderProps();
      return { text: `Selected ${found.length} layer${found.length === 1 ? '' : 's'} on ${sizeOf(c)}${fl ? ` (frame ${state.frames.findIndex(x => x.id === state.activeFrameId) + 1} on screen)` : ''}.`, structured: { canvasId: c.id, layerIds: state.layerSelection } };
    }
    if (a.action === 'fit') {
      K.settleUserEdits();
      if (typeof centerWorkspace === 'function') centerWorkspace('instant');
      paint();
      return { text: 'Every canvas is in view.', structured: {} };
    }
    if (a.action === 'zoom') {
      if (a.percent === undefined) throw new ApiError('zoom needs percent.');
      let cx, cy;
      if (a.canvasId) { const c = K.onScreenCanvas(a.canvasId); cx = c.workspaceX + c.width / 2; cy = c.workspaceY + c.height / 2; }
      else ({ x: cx, y: cy } = allCanvasesCenter());
      await new Promise(res => animateViewTo(a.percent / 100, cx, cy, 200, res));
      return { text: `Zoom ${Math.round((state.zoom || 1) * 100)}%.`, structured: { zoom: state.zoom } };
    }
    if (a.action === 'preview') {
      if (a.on === undefined) throw new ApiError('preview needs on (true or false).');
      if (a.on && !state.isPreviewMode) {
        document.getElementById('btn-preview').click();        // the Full preview button's own path
        await new Promise(r => setTimeout(r, 450));
      } else if (!a.on && (state.isPreviewMode || state.singlePreviewId)) {
        // Esc's own path out of preview.
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise(r => setTimeout(r, 100));
      }
      return { text: `Full preview is ${state.isPreviewMode ? 'on' : 'off'}.`, structured: { preview: !!state.isPreviewMode } };
    }
    if (a.action === 'play') {
      if (a.on === undefined) throw new ApiError('play needs on (true or false).');
      // Draw first: an edit just before this is only drawn on the next screen
      // frame, and playback animates the layers that are on the canvas.
      if (a.on) { if (!seqPlaying) { renderNow(); seqStartPlayback(); } } else if (seqPlaying) seqStopPlayback();
      renderSequencer(true);
      return { text: seqPlaying ? `Playing frame ${state.frames.findIndex(f => f.id === state.activeFrameId) + 1} on ${sizeOf(K.onScreenCanvas())}.` : 'Stopped.', structured: { playing: !!seqPlaying } };
    }
    if (a.action === 'timeline') {
      if (a.open === undefined) throw new ApiError('timeline needs open (true or false).');
      seqExpanded = !!a.open;
      localStorage.setItem(SEQ_LS_KEY, seqExpanded ? '1' : '0');
      renderSequencer(true);
      return { text: `The timeline is ${seqExpanded ? 'open' : 'closed'}.`, structured: { open: seqExpanded } };
    }
    if (a.action === 'isolate') {
      if (a.on === false) {
        state.isolatedGroupId = null; paint();
        return { text: 'Isolation mode is off.', structured: { isolated: null } };
      }
      if (!a.layerId) throw new ApiError('isolate needs layerId (a layer of the group), or on:false.');
      let found = null;
      for (const c of state.canvases) { const e = c.elements.find(x => x.id === a.layerId); if (e) found = { c, e }; }
      if (!found) throw new ApiError(`No layer "${a.layerId}" in the tab on screen.`);
      if (!found.e.groupId) throw new ApiError(`${a.layerId} is not in an element group; isolation works on groups (adflow_arrange action "group").`);
      state.activeCanvasId = found.c.id;
      state.isolatedGroupId = found.e.groupId;
      paint();
      return { text: `Isolation mode on the group of ${a.layerId}.`, structured: { isolated: found.e.groupId } };
    }
    throw new ApiError(`Unknown action ${a.action}.`);
  }

  AdflowAPI.register({
    adflow_view: viewTool,
    adflow_assets: assetsTool,
    adflow_canvas: canvasTool,
    adflow_frame: frameTool,
    adflow_tab: tabTool,
    adflow_history: historyTool,
    adflow_settings: settingsTool
  });
})();
