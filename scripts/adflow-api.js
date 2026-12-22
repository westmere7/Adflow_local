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
//     called directly. Commands that change the project make ONE undo step
//     (pushHistory once) and render — later phases; phase 1 only reads.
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

  function layerSummary(el) {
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
          .map(layerSummary)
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

    async adflow_switch_tab({ tabId }) {
      if (!tabsOn()) throw new ApiError('This project has one tab, and it is on screen.');
      if (!state.tabs.some(t => t.id === tabId)) throw new ApiError(`No tab "${tabId}". Tabs: ${state.tabs.map(t => `${t.id} (${t.name})`).join(', ')}.`);
      if (tabId !== state.activeTabId) switchProjectTab(tabId);
      return { text: `"${tabName(tabId)}" is on screen.`, structured: { tabId, name: tabName(tabId) } };
    }
  };

  // ---- Activity indicator ---------------------------------------------------------
  // The user always sees when an agent is working, and can stop it.
  let _pillTimer = null;
  function showActivity(toolName) {
    let pill = document.getElementById('mcp-activity');
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'mcp-activity';
      pill.className = 'ui-pop';
      pill.setAttribute('role', 'status');
      pill.innerHTML = '<span class="mcp-dot"></span><span class="mcp-label"></span>' +
        (window.adflowDesktop && window.adflowDesktop.mcp ? '<button type="button" class="mcp-stop" title="Turn off AI agent access now. Turn it back on in Settings ▸ AI Agents">Stop</button>' : '');
      document.body.appendChild(pill);
      const stop = pill.querySelector('.mcp-stop');
      if (stop) stop.addEventListener('click', async () => {
        try { await window.adflowDesktop.mcp.setEnabled(false); } catch (e) { /* main gone */ }
        pill.classList.remove('show');
        if (typeof showCanvasNotification === 'function') showCanvasNotification('AI agent access is off. Turn it on again in Settings ▸ AI Agents.', { type: 'info' });
      });
    }
    pill.querySelector('.mcp-label').textContent = `AI agent · ${toolName.replace(/^adflow_/, '').replace(/_/g, ' ')}`;
    pill.classList.add('show');
    clearTimeout(_pillTimer);
    _pillTimer = setTimeout(() => pill.classList.remove('show'), 8000);
  }

  // ---- Entry point ---------------------------------------------------------------
  let _queue = Promise.resolve();

  async function run(name, args) {
    const def = (typeof MCP_TOOL_DEFS !== 'undefined' ? MCP_TOOL_DEFS : []).find(d => d.name === name);
    const handler = HANDLERS[name];
    if (!def || !handler || def.where === 'main') return { isError: true, text: `Unknown tool "${name}".` };
    try {
      const a = (args && typeof args === 'object') ? args : {};
      checkSchema(def.inputSchema, a);
      showActivity(name);
      return await handler(a);
    } catch (e) {
      if (e instanceof ApiError) return { isError: true, text: e.message };
      console.error('[AdflowAPI]', name, e);
      return { isError: true, text: `Adflow could not complete ${name}: ${e && e.message ? e.message : e}` };
    }
  }

  window.AdflowAPI = Object.freeze({
    ready: true,
    // One call at a time, in arrival order.
    call(name, args) {
      const p = _queue.then(() => run(name, args));
      _queue = p.catch(() => {});
      return p;
    },
    toolNames: () => Object.keys(HANDLERS)
  });
})();
