// ============================================================================
// AdflowAPI — the command layer AI agents (MCP) act through
// ============================================================================
// The desktop app's MCP server (electron/mcp-server.js) forwards every tool call
// here: window.AdflowAPI.call(name, args). This is the ONLY way an agent touches
// the project, so the rules live here:
//
//   * Arguments are checked against the tool's inputSchema (scripts/mcp-tools.js)
//     first; anything wrong comes back as a tool error that names the fix, so
//     the model can correct itself (MCP 2025-11-25: validation errors are tool
//     execution errors, not protocol errors).
//   * One call at a time (a queue), so an agent never interleaves with itself.
//   * No dialogs, prompts or file pickers, ever — the logic under them is
//     called directly. A command that changes the project makes ONE undo step
//     (commitEdit → pushHistory once) and renders. adflow_batch runs several
//     commands as one undo step, and rolls them all back if any fails.
//
// Structure: this file is the core (queue, argument checks, shared helpers in
// AdflowAPI.kit, the read tools, batch). Each feature area adds its tools from
// its own file with AdflowAPI.register({ tool_name: handler }):
//   adflow-api-edit.js     layers, text, images, animation, brand, arrange
//   adflow-api-project.js  canvases, frames, tabs, undo/redo, settings
//   adflow-api-links.js    link groups, Auto-Resize, roles, data versions
//   adflow-api-files.js    project files and export (bytes go through the
//                          main process, which writes only to allowed folders)
//   * Everything is addressed by ID (tab, canvas, layer, frame), never by what
//     happens to be selected on screen.
//
// Results: { structured?, text?, images?: [{ data, mimeType }], isError? }.
// The main process turns them into MCP content (text + structuredContent +
// image blocks).
//
// KEEP IN STEP WITH THE APP: see the box at the top of scripts/mcp-tools.js.
// ============================================================================

(function () {
  class ApiError extends Error {}

  // ---- Argument checking: the shared checker in mcp-tools.js (the main process
  // runs the same one before forwarding, so both sides agree). ----------------
  function checkSchema(schema, value) {
    const msg = mcpCheckArgs(schema, value);
    if (msg) throw new ApiError(msg);
  }

  // ---- Project helpers ------------------------------------------------------
  const tabsOn = () => typeof hasProjectTabs === 'function' && hasProjectTabs(state);
  const onScreenTabId = () => (tabsOn() ? state.activeTabId : null);
  const tabName = (id) => {
    const t = (typeof projectTabList === 'function' ? projectTabList(state) : []).find(x => x.id === id);
    return t ? t.name : String(id);
  };

  // The data of a tab: the live state for the tab on screen, the parked copy
  // for any other (read only — reading never switches tabs).
  function tabData(tabId) {
    if (tabId == null || tabId === onScreenTabId()) return state;
    if (!tabsOn()) throw new ApiError('This project has one tab. Omit tabId.');
    const rec = state.tabs.find(t => t.id === tabId);
    if (!rec) throw new ApiError(`No tab "${tabId}". Tabs: ${state.tabs.map(t => `${t.id} (${t.name})`).join(', ')}.`);
    return rec.data || state;
  }

  // A canvas of the tab ON SCREEN (rendering and validation need it live).
  function onScreenCanvas(canvasId) {
    if (canvasId == null) {
      const c = (typeof getActiveCanvas === 'function' && getActiveCanvas()) || state.canvases[0];
      if (!c) throw new ApiError('The tab on screen has no canvases.');
      return c;
    }
    const c = state.canvases.find(x => x.id === canvasId);
    if (c) return c;
    if (tabsOn()) {
      const rec = state.tabs.find(t => t.data && t.data.canvases.some(x => x.id === canvasId));
      if (rec) throw new ApiError(`Canvas ${canvasId} is in the tab "${rec.name}", which is not on screen. Call adflow_switch_tab with tabId "${rec.id}" first.`);
    }
    throw new ApiError(`No canvas "${canvasId}" in the tab on screen. Canvases: ${state.canvases.map(x => `${x.id} (${x.width}×${x.height})`).join(', ')}.`);
  }

  function checkFrame(frames, frameId) {
    if (frameId == null) return;
    if (!(frames || []).some(f => f.id === frameId)) {
      throw new ApiError(`No frame ${frameId}. Frames: ${(frames || []).map((f, i) => `${f.id} (frame ${i + 1})`).join(', ')}.`);
    }
  }

  // `template: true` asks for the layout without any data row.
  function pickVersion(version, template) {
    if (template && version !== undefined) throw new ApiError('Give either version or template, not both.');
    return template ? 'template' : version;
  }

  function checkVersion(version) {
    if (version === undefined || version === 'template') return;
    const rows = (state.dataMerge && state.dataMerge.rows) || [];
    if (version >= rows.length) {
      throw new ApiError(rows.length ? `Data version ${version} does not exist; there are ${rows.length} (0 to ${rows.length - 1}).` : 'This tab has no data versions. Omit version.');
    }
  }

  // Run `fn` with a data version baked in, exactly as exports do.
  function withVersion(version, fn) {
    if (version === undefined) return fn();
    return withPortalPackVersion(version === 'template' ? null : version, fn);
  }

  const persistenceOf = (el) => el.persistent === false ? 'frame' : (el.persistent === 'bottom' ? 'bottom' : 'top');

  function visibleOnFrame(el, frameId) {
    if (el.persistent === false) return el.frameId === frameId;
    if (typeof isElVisibleOnFrame === 'function') return isElVisibleOnFrame(el, frameId);
    return !el.hidden;
  }

  const clip = (s, n = 300) => (typeof s === 'string' && s.length > n) ? s.slice(0, n) + '…' : s;
  const prune = (o) => {
    Object.keys(o).forEach(k => (o[k] === undefined || o[k] === null || o[k] === '') && delete o[k]);
    return o;
  };

  function animSummary(el) {
    const out = {};
    if (el.inEnabled !== false && el.animType && el.animType !== 'none') {
      out.in = prune({ type: el.animType, duration: el.animDuration, delay: el.animDelay });
    }
    if (el.exitEnabled && el.exitType && el.exitType !== 'none') {
      out.out = prune({ type: el.exitType, start: el.exitStart, duration: el.exitDuration });
    }
    if (el.fxEnabled !== false && el.effectType && el.effectType !== 'none') {
      out.fx = { type: el.effectType === 'pan' ? 'pan (Move)' : el.effectType };
    }
    return Object.keys(out).length ? out : undefined;
  }

  // Data-version slots of a layer: which column feeds each field, and the value
  // the version on screen gives it (the layer's own text/colour/picture is the
  // template's). `d` is the tab's data (state for the tab on screen).
  function dataSlots(el, d) {
    const dm = d && d.dataMerge;
    if (!dm || !dm.mappings || !el.dynamic) return undefined;
    const key = (el.linkGroupId ? 'g:' + el.linkGroupId : 'el:' + el.id) + '::';
    const out = {};
    Object.keys(el.dynamic).filter(f => el.dynamic[f]).forEach(f => {
      const col = dm.mappings[key + f];
      const row = (dm.enabled && dm.activeVersion != null && dm.rows) ? dm.rows[dm.activeVersion] : null;
      out[f] = prune({ column: col || null, versionValue: row && col ? clip(String(row[col] == null ? '' : row[col])) : undefined });
    });
    return Object.keys(out).length ? out : undefined;
  }

  function layerSummary(el, d) {
    const hasText = el.type === 'text' || el.type === 'button';
    return prune({
      id: el.id,
      name: (typeof baseLayerLabel === 'function') ? baseLayerLabel(el) : (el.customName || el.type),
      type: el.type,
      persistence: persistenceOf(el),
      frameId: el.persistent === false ? el.frameId : undefined,
      x: el.x, y: el.y, width: el.width, height: el.height,
      rotation: el.rotation || undefined,
      opacity: (el.opacity != null && el.opacity !== 100 && el.opacity !== 1) ? el.opacity : undefined,
      hidden: el.hidden || undefined,
      locked: el.locked || undefined,
      text: hasText ? clip(el.text) : undefined,
      font: hasText ? prune({ family: el.fontFamily, size: el.fontSize, weight: el.weight, color: el.color }) : undefined,
      asset: el.type === 'image' ? el.assetId : undefined,
      role: el.role,
      linkGroupId: el.linkGroupId,
      groupId: el.groupId,
      mask: el.isMask ? { clips: el.maskTargetId || 'the layer below' } : undefined,
      data: dataSlots(el, d),
      animation: animSummary(el)
    });
  }

  function findLayer(tabId, layerId, canvasId) {
    const d = tabData(tabId);
    const canvases = canvasId ? d.canvases.filter(c => c.id === canvasId) : d.canvases;
    if (canvasId && !canvases.length) throw new ApiError(`No canvas "${canvasId}" in that tab.`);
    for (const c of canvases) {
      const el = c.elements.find(e => e.id === layerId);
      if (el) return { d, c, el };
    }
    throw new ApiError(`No layer "${layerId}"${canvasId ? ' on that canvas' : ' in that tab'}. Use adflow_list_layers to see layer ids.`);
  }

  // ---- Pictures --------------------------------------------------------------
  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

  // The ad exactly as the PNG export draws it (fonts, images, end of the frame).
  async function renderCanvasBlob(c, frameId) {
    const res = await exportCanvasAsPng(c, { returnBlob: true, frameId: frameId != null ? frameId : undefined });
    if (!res || !res.blob) throw new ApiError(`Could not render ${c.width}×${c.height}.`);
    return res.blob;
  }

  async function scaleBlob(blob, scale) {
    if (!scale || scale === 1) return blob;
    const bmp = await createImageBitmap(blob);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(bmp.width * scale));
    cv.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    return await new Promise(res => cv.toBlob(res, 'image/png'));
  }

  // ---- Editing helpers (phase 2) ---------------------------------------------
  // Before an agent changes anything: commit the user's pending nudge (so it is
  // its own undo step) and end text editing, as clicking elsewhere would.
  function settleUserEdits() {
    if (typeof flushPendingHistory === 'function') flushPendingHistory();
    if (state.editingElementId) {
      const ae = document.activeElement;
      if (ae && typeof ae.blur === 'function') ae.blur();
      state.editingElementId = null;
    }
  }
  // Exports and the background size check bake the version on screen into the
  // live layers across awaits (dmRunExport), then put the template back. A
  // snapshot or edit in that window would keep the version's values, or be undone
  // by the restore, so tools wait until no bake is running — at the start, and
  // again after any await of their own before they touch the project.
  async function bakeIdle() {
    while (typeof _dmBake !== 'undefined' && _dmBake) await _dmBake.idle;
  }
  // The Data & Versions window puts its own copy of the sheet back on Cancel. With
  // no unsaved changes in it, a tool's change goes into the table and that copy
  // (panelDone). With unsaved ones, neither side may be lost, so a tool that would
  // change the sheet is refused and rolled back.
  let _panel = null;   // the window as this call found it: { dirty, sheet, view }
  const PANEL_BUSY = 'The user has unsaved changes in the Data & Versions window, so nothing was changed. Ask them to press Save or Cancel there, then try again.';
  const REPLACES_SHEET = new Set(['adflow_history', 'adflow_switch_tab', 'adflow_tab', 'adflow_project_new', 'adflow_project_open']);
  function panelStart(name) {
    const st = typeof dmPanelStatus === 'function' ? dmPanelStatus() : null;
    _panel = st && { dirty: st.dirty, sheet: _dmSheetKey(state.dataMerge), view: JSON.stringify([state.canvases, state.dataMerge]) };
    if (_panel && _panel.dirty && REPLACES_SHEET.has(name)) throw new ApiError(PANEL_BUSY);
  }
  function panelCheck() {
    if (_panel && _panel.dirty && _dmSheetKey(state.dataMerge) !== _panel.sheet) throw new ApiError(PANEL_BUSY);
  }
  function panelDone() {
    if (_panel && JSON.stringify([state.canvases, state.dataMerge]) !== _panel.view) dmPanelRefresh({ keepCopy: _panel.dirty });
  }
  // After it: exactly one undo step, and the editor redrawn. Inside adflow_batch
  // the step is taken once, at the end, for the whole batch.
  let batchDepth = 0;
  function commitEdit() {
    if (batchDepth > 0) return;
    panelCheck();
    // render() assigns automatic roles to new layers; do it first, so the undo
    // step holds them and undo / redo land exactly on what the agent made.
    if (typeof ensureRolesAssignedAll === 'function') ensureRolesAssignedAll();
    // Likewise render()'s mask check (a mask whose image is gone turns back into a shape).
    if (typeof sanitizeMasks === 'function') state.canvases.forEach(sanitizeMasks);
    // …and its "closest edge" animation directions, worked out from positions.
    if (typeof applyClosestEdgeDirectionsAll === 'function') applyClosestEdgeDirectionsAll(state.canvases);
    pushHistory();
    render();
    if (typeof queueSizeUpdate === 'function') queueSizeUpdate();
  }

  // Run an app function that takes its own undo step(s) without letting it:
  // the tool takes exactly one, with commitEdit, afterwards.
  async function oneStep(fn) {
    const was = _restoringHistory;
    _restoringHistory = true;   // pushHistory() returns early while this is set
    try { return await fn(); }
    finally { _restoringHistory = was; }
  }

  // Run an app function that may show alerts, confirms or toasts, without any
  // UI: messages are collected for the tool result, and a confirm is answered
  // with `confirm` (only true when the agent passed confirm:true).
  async function quietUi(fn, { confirm = false } = {}) {
    const names = ['showAdflowAlert', 'showAdflowConfirm', 'showAdflowPrompt', 'showCanvasNotification'];
    const saved = {};
    const messages = [];
    let asked = 0;
    const plain = (m) => String(m == null ? '' : m).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    names.forEach(n => { saved[n] = window[n]; });
    window.showAdflowAlert = (m) => { messages.push(plain(m)); return Promise.resolve(); };
    window.showAdflowConfirm = (m) => { asked++; messages.push(plain(m)); return Promise.resolve(confirm === true); };
    window.showAdflowPrompt = (m) => { messages.push(plain(m)); return Promise.resolve(null); };
    window.showCanvasNotification = (m) => { messages.push(plain(m)); };
    try {
      const result = await fn();
      return { result, messages, confirmsAsked: asked };
    } finally {
      names.forEach(n => { window[n] = saved[n]; });
    }
  }

  const COLOR_RE = /^(#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([^()]*\)|(linear|radial)-gradient\(.*\))$/i;
  function checkColor(color) {
    const c = String(color).trim();
    if (!COLOR_RE.test(c) || /[;{}<>]/.test(c)) {
      throw new ApiError(`"${clip(color, 60)}" is not a colour Adflow accepts. Use a hex colour such as #0f172a, rgb()/rgba(), or a linear-gradient()/radial-gradient().`);
    }
    return c;
  }

  // ---- Manual ----------------------------------------------------------------
  function htmlToText(html) {
    const prepared = String(html || '')
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|li|h\d|tr|div)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ');
    const doc = new DOMParser().parseFromString(`<body>${prepared}</body>`, 'text/html');
    return doc.body.textContent.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // ---- Handlers ----------------------------------------------------------------
  const HANDLERS = {
    async adflow_project_info() {
      const dm = state.dataMerge || {};
      const keyCol = dm.keyColumn && (dm.columns || []).includes(dm.keyColumn) ? dm.keyColumn : (dm.columns || [])[0];
      const rec = (typeof currentFlowRecord === 'function') ? currentFlowRecord() : null;
      const tabs = (typeof projectTabList === 'function' ? projectTabList(state) : [{ id: null, name: 'Tab 1' }]).map(t => {
        const d = (t.id == null || t.id === onScreenTabId()) ? state : t.data;
        return { id: t.id, name: t.name, onScreen: t.id === onScreenTabId(), canvases: d && d.canvases ? d.canvases.length : 0 };
      });
      const structured = {
        project: prune({
          name: state.projectName || 'RMIT_ad',
          file: rec && rec.name ? rec.name : undefined,
          unsavedChanges: (typeof isProjectModified === 'function') ? isProjectModified() : undefined,
          adflowVersion: (typeof getAppVersion === 'function') ? getAppVersion() : undefined
        }),
        tabs,
        onScreen: {
          tabId: onScreenTabId(),
          canvases: state.canvases.map(c => ({ id: c.id, name: c.name, width: c.width, height: c.height, layers: c.elements.length, selected: c.id === state.activeCanvasId })),
          frames: state.frames.map((f, i) => prune({ id: f.id, number: i + 1, duration: f.duration, skipped: f.skip || undefined, transition: f.transition && f.transition !== 'none' ? f.transition : undefined })),
          frameOnScreen: state.activeFrameId,
          dataVersions: (dm.rows && dm.rows.length) ? prune({
            count: dm.rows.length,
            columns: dm.columns,
            names: dm.rows.slice(0, 100).map((r, i) => (keyCol && r[keyCol]) || `Version ${i + 1}`),
            onScreen: dm.activeVersion,
            locked: !!dm.locked
          }) : undefined,
          clickTag: state.clickTag,
          sizeLimitKb: state.adSizeLimit || 150
        }
      };
      // File ▸ Open Recent (adflow_project_open with recent: n).
      try {
        const recents = (typeof _idbGet === 'function' ? (await _idbGet('recents')) : null) || [];
        if (recents.length) structured.recentProjects = recents.map((r, i) => ({ recent: i, name: r.name, saved: r.timestamp }));
      } catch (e) { /* no recent list */ }
      return { structured: prune(structured) };
    },

    async adflow_list_layers({ tabId, canvasId, frameId, includeHidden = true }) {
      const d = tabData(tabId);
      const canvases = canvasId ? d.canvases.filter(c => c.id === canvasId) : d.canvases;
      if (canvasId && !canvases.length) throw new ApiError(`No canvas "${canvasId}" in that tab. Canvases: ${d.canvases.map(c => `${c.id} (${c.width}×${c.height})`).join(', ')}.`);
      checkFrame(d.frames, frameId);
      const out = canvases.map(c => ({
        canvasId: c.id,
        size: `${c.width}×${c.height}`,
        layers: c.elements
          .filter(el => frameId == null || visibleOnFrame(el, frameId))
          .filter(el => includeHidden || !el.hidden)
          .map(el => layerSummary(el, d))
      }));
      return { structured: { tabId: tabId != null ? tabId : onScreenTabId(), canvases: out } };
    },

    async adflow_get_layer({ layerId, canvasId, tabId }) {
      const { d, c, el } = findLayer(tabId, layerId, canvasId);
      const frameIdx = el.persistent === false ? d.frames.findIndex(f => f.id === el.frameId) : -1;
      return {
        structured: {
          canvasId: c.id,
          canvasSize: `${c.width}×${c.height}`,
          frame: el.persistent === false ? { id: el.frameId, number: frameIdx + 1 } : persistenceOf(el),
          dataSlots: dataSlots(el, d),
          layer: JSON.parse(JSON.stringify(el))
        }
      };
    },

    async adflow_render({ canvasId, frameId, version: v, template, scale = 1 }) {
      const version = pickVersion(v, template);
      const c = onScreenCanvas(canvasId);
      checkFrame(state.frames, frameId);
      checkVersion(version);
      const blob = await withVersion(version, () => renderCanvasBlob(c, frameId));
      const png = await scaleBlob(blob, scale);
      const f = frameId != null ? frameId : state.activeFrameId;
      return {
        text: `${c.width}×${c.height} (${c.name || 'canvas'}), frame ${state.frames.findIndex(x => x.id === f) + 1}${version !== undefined ? `, version ${version}` : ''}${scale !== 1 ? `, scale ${scale}` : ''}.`,
        structured: { canvasId: c.id, width: c.width, height: c.height, frameId: f, version: version !== undefined ? version : null, scale },
        images: [{ data: await blobToBase64(png), mimeType: 'image/png' }]
      };
    },

    async adflow_contact_sheet({ frameId, version: v, template, canvasIds, maxWidth = 1600 }) {
      const version = pickVersion(v, template);
      checkFrame(state.frames, frameId);
      checkVersion(version);
      const list = canvasIds ? canvasIds.map(id => onScreenCanvas(id)) : state.canvases.slice();
      if (!list.length) throw new ApiError('The tab on screen has no canvases.');
      const shots = [];
      await withVersion(version, async () => {
        for (const c of list) shots.push({ c, bmp: await createImageBitmap(await renderCanvasBlob(c, frameId)) });
      });

      // Shelf layout: rows left to right, each ad scaled down only if wider than the sheet.
      const PAD = 24, GAP = 24, LABEL = 22;
      const inner = maxWidth - PAD * 2;
      let x = PAD, y = PAD, rowH = 0, sheetW = 0;
      const placed = shots.map(({ c, bmp }) => {
        const k = Math.min(1, inner / bmp.width);
        const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
        if (x > PAD && x + w > maxWidth - PAD) { x = PAD; y += rowH + GAP; rowH = 0; }
        const p = { c, bmp, x, y, w, h, k };
        x += w + GAP;
        rowH = Math.max(rowH, h + LABEL);
        sheetW = Math.max(sheetW, x - GAP + PAD);
        return p;
      });
      const sheetH = y + rowH + PAD;
      const cv = document.createElement('canvas');
      cv.width = Math.max(sheetW, 200);
      cv.height = sheetH;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#e9edf3';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.font = '600 13px Arial, sans-serif';
      ctx.textBaseline = 'top';
      placed.forEach(p => {
        ctx.fillStyle = '#334155';
        ctx.fillText(`${p.c.width}×${p.c.height}  ${p.c.name || ''}${p.k < 1 ? `  (shown at ${Math.round(p.k * 100)}%)` : ''}`, p.x, p.y);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(p.bmp, p.x, p.y + LABEL, p.w, p.h);
        ctx.strokeStyle = 'rgba(15,23,42,.25)';
        ctx.strokeRect(p.x - 0.5, p.y + LABEL - 0.5, p.w + 1, p.h + 1);
      });
      const png = await new Promise(res => cv.toBlob(res, 'image/png'));
      const f = frameId != null ? frameId : state.activeFrameId;
      return {
        text: `${placed.length} canvas${placed.length === 1 ? '' : 'es'}, frame ${state.frames.findIndex(x2 => x2.id === f) + 1}${version !== undefined ? `, version ${version}` : ''}.`,
        structured: { frameId: f, version: version !== undefined ? version : null, canvases: placed.map(p => ({ canvasId: p.c.id, width: p.c.width, height: p.c.height, shownAt: Math.round(p.k * 100) / 100 })) },
        images: [{ data: await blobToBase64(png), mimeType: 'image/png' }]
      };
    },

    async adflow_validate({ canvasIds }) {
      const list = canvasIds ? canvasIds.map(id => onScreenCanvas(id)) : state.canvases.slice();
      const results = [];
      for (const c of list) {
        await updateCanvasSizeSync(c);
        const errors = (c._valErrors || []).slice();
        const accessibility = (c._valA11y || []).map(w => prune({ type: w.type, layerId: w.layerId, message: w.message }));
        const brand = (c._valBrand || []).map(w => prune({ type: w.type, layerId: w.layerId, message: w.message }));
        results.push({ canvasId: c.id, size: `${c.width}×${c.height}`, weightKb: Number(c._valKb), limitKb: state.adSizeLimit || 150, errors, accessibility, brand });
      }
      const errorCount = results.reduce((n, r) => n + r.errors.length, 0);
      const warnCount = results.reduce((n, r) => n + r.accessibility.length + r.brand.length, 0);
      return {
        text: `${errorCount} error${errorCount === 1 ? '' : 's'} and ${warnCount} warning${warnCount === 1 ? '' : 's'} across ${results.length} canvas${results.length === 1 ? '' : 'es'}.`,
        structured: { canvases: results, errors: errorCount, warnings: warnCount }
      };
    },

    async adflow_list_presets() {
      const pick = (list) => (list || []).map(p => prune({ value: p.val, label: p.label, textOnly: p.textOnly || undefined }));
      return {
        structured: {
          layerTypes: ['text', 'image', 'rect', 'circle', 'line', 'button'],
          animation: {
            entrance: pick(typeof ANIM_IN_PRESETS !== 'undefined' ? ANIM_IN_PRESETS : []),
            exit: pick(typeof ANIM_OUT_PRESETS !== 'undefined' ? ANIM_OUT_PRESETS : []),
            fx: pick(typeof ANIM_FX_PRESETS !== 'undefined' ? ANIM_FX_PRESETS : [])
          },
          adSizes: (typeof PRESET_SIZES !== 'undefined' ? PRESET_SIZES : []).map(s => ({ name: s.name, width: s.width, height: s.height })),
          fonts: typeof ADFLOW_FONT_OPTIONS !== 'undefined' ? ADFLOW_FONT_OPTIONS.slice() : [],
          brandElements: typeof BRAND_ELEMENT_CATALOGUE !== 'undefined' ? BRAND_ELEMENT_CATALOGUE.map(b => ({ ...b })) : [],
          brandSets: typeof BRAND_SET_CATALOGUE !== 'undefined' ? BRAND_SET_CATALOGUE.map(b => ({ ...b })) : []
        }
      };
    },

    async adflow_read_manual({ id }) {
      const sections = typeof DOCS_SECTIONS !== 'undefined' ? DOCS_SECTIONS : [];
      if (!id) {
        return { structured: { sections: sections.map(s => ({ id: s.id, title: s.title, topics: (s.subs || []).map(t => ({ id: t.id, title: t.title })) })) } };
      }
      // What's new (the version number's changelog), newest first.
      if (id === 'changelog') {
        const log = typeof CHANGELOG_DATA !== 'undefined' ? CHANGELOG_DATA.slice(0, 5) : [];
        return { text: '# Changelog (latest five versions)\n\n' + log.map(v => `## ${v.version} — ${v.date}\n\n${v.items.map(i => '- ' + i).join('\n')}`).join('\n\n') };
      }
      const sec = sections.find(s => s.id === id);
      if (sec) {
        return { text: `# ${sec.title}\n\n` + (sec.subs || []).map(t => `## ${t.title}\n\n${htmlToText(t.body)}`).join('\n\n') };
      }
      for (const s of sections) {
        const t = (s.subs || []).find(x => x.id === id);
        if (t) return { text: `# ${t.title}  (${s.title})\n\n${htmlToText(t.body)}` };
      }
      throw new ApiError(`No manual section or topic "${id}". Call adflow_read_manual without arguments for the table of contents.`);
    },

    async adflow_set_background({ color, frameId, canvasIds }) {
      const val = checkColor(color);
      checkFrame(state.frames, frameId);
      const targets = canvasIds ? [...new Set(canvasIds)].map(id => onScreenCanvas(id)) : state.canvases.slice();
      if (!targets.length) throw new ApiError('The tab on screen has no canvases.');
      settleUserEdits();
      const firstId = state.frames[0] ? state.frames[0].id : null;
      const changed = targets.map(c => {
        const before = frameId != null ? getCanvasBg(c, frameId) : c.bgColor;
        // Same writes as the canvas Background field (props-panel writeBg), plus
        // one guarantee the field lacks: "only that frame". Frame 1 also writes
        // the canvas's base colour (exports and older code read it), and frames
        // without a colour of their own inherit the base — so pin each other
        // frame's current colour first, or they would change too.
        if (frameId != null) {
          if (!c.bgByFrame) c.bgByFrame = {};
          if (frameId === firstId) {
            state.frames.forEach(f => {
              if (f.id !== frameId && c.bgByFrame[f.id] === undefined) {
                const shown = getCanvasBg(c, f.id);
                if (shown != null) c.bgByFrame[f.id] = shown;
              }
            });
          }
          c.bgByFrame[frameId] = val;
          if (frameId === firstId) c.bgColor = val;
        } else {
          c.bgColor = val;
          c.bgByFrame = {};
        }
        return { canvasId: c.id, size: `${c.width}×${c.height}`, before, after: val };
      });
      commitEdit();
      const fNum = frameId != null ? state.frames.findIndex(f => f.id === frameId) + 1 : null;
      return {
        text: `Background set to ${val} on ${changed.length} canvas${changed.length === 1 ? '' : 'es'}${fNum ? `, frame ${fNum} only` : ', every frame'}. One undo step (Ctrl+Z in Adflow puts it back).`,
        structured: { color: val, frameId: frameId != null ? frameId : null, canvases: changed, undo: 'Ctrl+Z in Adflow' }
      };
    },

    async adflow_switch_tab({ tabId }) {
      if (!tabsOn()) throw new ApiError('This project has one tab, and it is on screen.');
      if (!state.tabs.some(t => t.id === tabId)) throw new ApiError(`No tab "${tabId}". Tabs: ${state.tabs.map(t => `${t.id} (${t.name})`).join(', ')}.`);
      if (tabId !== state.activeTabId) switchProjectTab(tabId);
      return { text: `"${tabName(tabId)}" is on screen.`, structured: { tabId, name: tabName(tabId) } };
    }
  };

  // ---- Agent-control frame ------------------------------------------------------------
  // While an agent works, the canvas area gets a frame of its own colour and a
  // badge centred at its bottom (with Stop, which turns agent access off). The
  // frame follows the canvas area's box, so it shrinks above the timeline when
  // that is expanded, and it sits inside isolation mode's outline (styles.css).
  const IDLE_HIDE_MS = 4000;
  let _busy = 0;
  let _hideTimer = null;
  let _frameObserver = null;
  function agentFrame() {
    let frame = document.getElementById('agent-control-frame');
    if (frame) return frame;
    const viewport = document.getElementById('canvas-viewport');
    if (!viewport) return null;
    frame = document.createElement('div');
    frame.id = 'agent-control-frame';
    frame.setAttribute('aria-hidden', 'true');
    const badge = document.createElement('div');
    badge.id = 'mcp-activity';
    badge.setAttribute('role', 'status');
    badge.innerHTML = '<span class="mcp-dot"></span><span class="mcp-label"></span>' +
      (window.adflowDesktop && window.adflowDesktop.mcp ? '<button type="button" class="mcp-stop" title="Turn off AI agent access now. Turn it back on in Settings ▸ AI Agents">Stop</button>' : '');
    frame.appendChild(badge);
    viewport.appendChild(frame);
    const stop = badge.querySelector('.mcp-stop');
    if (stop) stop.addEventListener('click', async () => {
      try { await window.adflowDesktop.mcp.setEnabled(false); } catch (e) { /* main gone */ }
      frame.classList.remove('show');
      if (typeof showCanvasNotification === 'function') showCanvasNotification('AI agent access is off. Turn it on again in Settings ▸ AI Agents.', { type: 'info' });
    });
    // Track the canvas area (it moves and shrinks with the tab bar and timeline).
    const area = document.getElementById('canvas-area');
    const place = () => {
      if (!area) return;
      frame.style.top = area.offsetTop + 'px';
      frame.style.left = area.offsetLeft + 'px';
      frame.style.width = area.offsetWidth + 'px';
      frame.style.height = area.offsetHeight + 'px';
    };
    place();
    if (area && typeof ResizeObserver === 'function') {
      _frameObserver = new ResizeObserver(place);
      _frameObserver.observe(area);
      const seq = document.getElementById('sequencer-panel');
      if (seq) _frameObserver.observe(seq);
    }
    window.addEventListener('resize', place);
    frame._place = place;
    return frame;
  }
  function showActivity(toolName) {
    const frame = agentFrame();
    if (!frame) return;
    frame.querySelector('.mcp-label').textContent = `AI agent · ${toolName.replace(/^adflow_/, '').replace(/_/g, ' ')}`;
    frame._place();
    frame.classList.add('show');
    document.body.classList.add('agent-controlling');
    clearTimeout(_hideTimer);
  }
  function scheduleHide() {
    clearTimeout(_hideTimer);
    _hideTimer = setTimeout(() => {
      if (_busy > 0) return;
      const frame = document.getElementById('agent-control-frame');
      if (frame) frame.classList.remove('show');
      document.body.classList.remove('agent-controlling');
    }, IDLE_HIDE_MS);
  }

  // ---- Registry ------------------------------------------------------------------
  const defOf = (name) => (typeof MCP_TOOL_DEFS !== 'undefined' ? MCP_TOOL_DEFS : []).find(d => d.name === name);

  async function runHandler(name, args) {
    const def = defOf(name);
    const handler = HANDLERS[name];
    if (!def || !handler || def.where === 'main') throw new ApiError(`Unknown tool "${name}".`);
    let a = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};
    // A file the main process staged for this call (tools with readsFile).
    const file = a.__file;
    if (file !== undefined) { a = { ...a }; delete a.__file; }
    const msg = mcpCheckToolArgs(def, a);
    if (msg) throw new ApiError(msg);
    return handler(a, { file });
  }

  // ---- File bytes (desktop only; electron/mcp-files.js decides every path) ---------
  const desktopMcp = () => (window.adflowDesktop && window.adflowDesktop.mcp) || null;
  async function takeFile(ctx) {
    if (!ctx || !ctx.file) return null;
    const m = desktopMcp();
    if (!m) throw new ApiError('Files are only available in the Adflow desktop app.');
    const bytes = await m.takeBytes(ctx.file.token);
    if (!bytes) throw new ApiError('The file could not be read. Try again.');
    return { bytes, name: ctx.file.name, path: ctx.file.path, size: ctx.file.size };
  }
  // Stage bytes for the main process to write to `path` (checked there).
  async function stageWrite(path, blobOrBytes) {
    const m = desktopMcp();
    if (!m) throw new ApiError('Writing files is only available in the Adflow desktop app.');
    const data = blobOrBytes instanceof Blob ? new Uint8Array(await blobOrBytes.arrayBuffer()) : blobOrBytes;
    const token = await m.putBytes(data);
    if (!token) throw new ApiError('Adflow could not stage the file.');
    return { path, token };
  }

  // adflow_batch: several commands, one undo step, all or nothing.
  const NOT_IN_BATCH = new Set(['adflow_batch', 'adflow_switch_tab', 'adflow_tab', 'adflow_history',
    'adflow_project_new', 'adflow_project_open', 'adflow_project_save', 'adflow_export', 'adflow_settings', 'adflow_import_image', 'adflow_assets', 'adflow_view']);
  HANDLERS.adflow_batch = async function ({ steps }) {
    const bad = steps.map((st, i) => [i, st.tool]).filter(([, t]) => NOT_IN_BATCH.has(t) || (defOf(t) && defOf(t).annotations && defOf(t).annotations.readOnlyHint));
    if (bad.length) throw new ApiError(`These steps cannot be part of a batch: ${bad.map(([i, t]) => `#${i + 1} ${t}`).join(', ')}. A batch holds editing tools only (no reading, tabs, undo, files, export or settings).`);
    settleUserEdits();
    const start = serializeHistorySnapshot(state);
    const results = [];
    batchDepth++;
    try {
      for (let i = 0; i < steps.length; i++) {
        let r;
        try { r = await runHandler(steps[i].tool, steps[i].arguments || {}); }
        catch (e) { r = { isError: true, text: e instanceof ApiError ? e.message : String(e && e.message || e) }; }
        if (r && r.isError) {
          batchDepth = 0;
          // Nothing was pushed during the batch: put the state before it back,
          // and the batch never happened.
          restoreSnapshot(start);
          throw new ApiError(`Step ${i + 1} (${steps[i].tool}) failed, so the whole batch was undone — nothing changed. ${r.text}`);
        }
        results.push({ step: i + 1, tool: steps[i].tool, result: r.structured !== undefined ? r.structured : (r.text || 'ok') });
      }
    } finally {
      batchDepth = Math.max(0, batchDepth - 1);
    }
    try { commitEdit(); }
    catch (e) { restoreSnapshot(start); render(); throw e; }
    return {
      text: `${steps.length} step${steps.length === 1 ? '' : 's'} done as one undo step (Ctrl+Z in Adflow takes them all back).`,
      structured: { steps: results }
    };
  };

  // ---- Entry point ---------------------------------------------------------------
  let _queue = Promise.resolve();

  // Tools that change the undo-tracked project are all or nothing: if one fails
  // part-way, the project is put back as it was before the call.
  const NO_ROLLBACK = new Set(['adflow_batch', 'adflow_view', 'adflow_switch_tab', 'adflow_tab', 'adflow_history', 'adflow_settings',
    'adflow_project_new', 'adflow_project_open', 'adflow_project_save', 'adflow_export']);
  async function run(name, args) {
    let before = null;
    const shown = !!(defOf(name) && HANDLERS[name]);
    if (shown) { _busy++; showActivity(name); }
    try {
      const def = defOf(name);
      await bakeIdle();
      if (def && !(def.annotations && def.annotations.readOnlyHint)) panelStart(name);
      if (def && HANDLERS[name] && !(def.annotations && def.annotations.readOnlyHint) && !NO_ROLLBACK.has(name)) {
        settleUserEdits();
        before = serializeHistorySnapshot(state);
      }
      const result = await runHandler(name, args);
      if (_panel) { await bakeIdle(); panelDone(); }
      return result;
    } catch (e) {
      if (before !== null) await bakeIdle();
      if (before !== null && serializeHistorySnapshot(state) !== before) {
        try { restoreSnapshot(before); render(); } catch (re) { console.error('[AdflowAPI] rollback failed', re); }
      }
      if (e instanceof ApiError) return { isError: true, text: e.message };
      console.error('[AdflowAPI]', name, e);
      return { isError: true, text: `Adflow could not complete ${name}: ${e && e.message ? e.message : e}` };
    } finally {
      _panel = null;
      if (shown) { _busy = Math.max(0, _busy - 1); scheduleHide(); }
    }
  }

  // The catalogue name of a size (as the canvas size picker shows it), or 'Custom'.
  function sizeName(w, h) {
    const all = [...(typeof PRESET_SIZES !== 'undefined' ? PRESET_SIZES : []),
      ...(typeof CANVAS_SIZE_CATALOG !== 'undefined' ? CANVAS_SIZE_CATALOG.flatMap(g => g.sizes || []) : [])];
    const hit = all.find(p => p.width === w && p.height === h);
    return hit ? hit.name : 'Custom';
  }

  // Things to do once the main process has written a tool's files.
  const AFTER_WRITE = {};
  function onAfterWrite(kind, fn) { AFTER_WRITE[kind] = fn; }
  // Before building big files: would the main process accept these paths?
  async function checkTargets(paths, overwrite) {
    const m = desktopMcp();
    if (!m) throw new ApiError('Writing files is only available in the Adflow desktop app.');
    const r = await m.checkPaths(paths, overwrite);
    if (!r || !r.ok) throw new ApiError((r && r.error) || 'Those paths cannot be written.');
    return r.paths;
  }

  // Shared helpers for the feature files (adflow-api-*.js).
  const kit = Object.freeze({
    ApiError, tabsOn, onScreenTabId, tabName, tabData, onScreenCanvas, checkFrame, checkVersion, pickVersion, withVersion,
    persistenceOf, visibleOnFrame, clip, prune, animSummary, layerSummary, findLayer, blobToBase64, renderCanvasBlob,
    scaleBlob, settleUserEdits, bakeIdle, commitEdit, checkColor, htmlToText, takeFile, stageWrite, desktopMcp, oneStep, quietUi,
    onAfterWrite, checkTargets, sizeName,
    inBatch: () => batchDepth > 0
  });

  window.AdflowAPI = Object.freeze({
    ready: true,
    // One call at a time, in arrival order.
    call(name, args) {
      const p = _queue.then(() => run(name, args));
      _queue = p.catch(() => {});
      return p;
    },
    // Feature files add their tools here (each must also be defined in mcp-tools.js).
    register(handlers) {
      Object.entries(handlers).forEach(([name, fn]) => {
        if (HANDLERS[name]) throw new Error(`AdflowAPI: ${name} registered twice`);
        HANDLERS[name] = fn;
      });
    },
    kit,
    toolNames: () => Object.keys(HANDLERS),
    // Called by the main process once a tool's files are on disk.
    afterWrite(key, written) {
      const fn = AFTER_WRITE[key && key.kind];
      if (fn) { try { fn(key, written); } catch (e) { console.error('[AdflowAPI] afterWrite', e); } }
      return true;
    }
  });
})();
