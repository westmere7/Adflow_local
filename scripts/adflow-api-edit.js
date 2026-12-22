// ============================================================================
// AdflowAPI — editing tools: layers, text, images, animation, brand, arrange
// ============================================================================
// Each tool mirrors what the props panel / menus write, field for field, and
// is ONE undo step (kit.commitEdit). App functions that show dialogs or take
// their own undo steps are wrapped in kit.quietUi / kit.oneStep.
// Definitions: scripts/mcp-tools.js. KEEP IN STEP WITH THE APP (see there).
// ============================================================================

(function () {
  const K = AdflowAPI.kit;
  const { ApiError } = K;

  // ---- Lookups ----------------------------------------------------------------
  function layerOnScreen(layerId, canvasId) {
    const canvases = canvasId ? state.canvases.filter(c => c.id === canvasId) : state.canvases;
    if (canvasId && !canvases.length) K.onScreenCanvas(canvasId);   // throws the helpful error
    for (const c of canvases) {
      const el = c.elements.find(e => e.id === layerId);
      if (el) return { c, el };
    }
    if (K.tabsOn()) {
      const rec = state.tabs.find(t => t.data && t.data.canvases.some(cv => cv.elements.some(e => e.id === layerId)));
      if (rec) throw new ApiError(`Layer ${layerId} is in the tab "${rec.name}", which is not on screen. Call adflow_switch_tab with tabId "${rec.id}" first.`);
    }
    throw new ApiError(`No layer "${layerId}"${canvasId ? ' on that canvas' : ' in the tab on screen'}. Use adflow_list_layers for layer ids.`);
  }
  const layersOnScreen = (ids) => [...new Set(ids)].map(id => layerOnScreen(id));
  const sameBand = (a, b) => a.persistent === b.persistent && (a.persistent !== false || a.frameId === b.frameId);
  const frameExists = (fid) => state.frames.some(f => f.id === fid);

  // ---- Layer properties (props panel rules) ------------------------------------
  const COMMON = ['name', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'hidden', 'locked', 'lockRatio', 'persistence', 'frameId', 'role', 'frameVisibility'];
  const STROKE = ['strokeColor', 'strokeWidth', 'strokeOpacity', 'strokeDash', 'strokeGap'];
  const APPLIES = {
    text: ['text', 'fontFamily', 'weight', 'fontSize', 'autoSize', 'maxFontSize', 'color', 'lineHeight', 'lineHeightAuto', 'letterSpacing', 'textAlign', 'verticalAlign', 'hasBg', 'bg', 'bgOpacity', 'bgPadL', 'bgPadV', 'bgCoverage', 'hyphenate', 'keepHyphenWords'],
    button: ['text', 'fontFamily', 'weight', 'fontSize', 'autoSize', 'maxFontSize', 'color', 'letterSpacing', 'textAlign', 'verticalAlign', 'bg', 'radius', 'paddingLR', 'paddingTB', 'wrapText', 'wrapMinSize', 'autoHug', 'isClickArea', ...STROKE],
    rect: ['color', 'radius', ...STROKE], circle: ['color', ...STROKE], pixel: ['color', ...STROKE],
    line: ['color'],
    image: ['assetId', 'objectFit', 'radius', 'altText']
  };
  const FONT_WEIGHTS = { 'Museo': ['300', '500', '700'], 'Helvetica Neue LT Pro': ['300', '400', '500'] };
  const weightsFor = (font) => FONT_WEIGHTS[font] || ['100', '200', '300', '400', '500', '600', '700', '800', '900'];
  const nearestWeight = (font, w) => weightsFor(font).reduce((best, x) => Math.abs(+x - +w) < Math.abs(+best - +w) ? x : best);
  const COLOR_KEYS = ['color', 'bg', 'strokeColor'];
  const GEOMETRY_KEYS = ['x', 'y', 'width', 'height', 'fontSize', 'autoSize', 'textAlign', 'lockRatio'];

  function resolveAssetId(a) {
    if (state.assets && state.assets[a]) return a;
    if (/^data\/Elements\/[\w .-]+\.(svg|png|jpe?g|webp|gif)$/i.test(a)) return a;
    const lib = (state.assetLibrary || []).find(x => x.id === a);
    const img = lib && (lib.elements || []).find(e => e.type === 'image' && e.assetId);
    if (img) return img.assetId;
    throw new ApiError(`"${K.clip(a, 80)}" is not an image in this project. Use an asset id from an image layer, a Brand asset path (data/Elements/RMIT_white.svg, RMIT_full.svg, RMIT_RedPixel.svg), or adflow_import_image for a new picture.`);
  }

  // A data slot with a version on screen belongs to that version's cell: the
  // layer's own value is only the template, which nothing shows. Every tool that
  // changes text, colour, button fill or picture goes through these two, as the
  // panel and applyPhotoToElement do (a locked version refuses the change).
  const isSlot = (el, field) => typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, field);
  const versionLabel = () => { const dm = state.dataMerge, row = dm.rows[dm.activeVersion] || {}; return `version ${dm.activeVersion + 1}${row[dm.keyColumn || dm.columns[0]] ? ` (${K.clip(String(row[dm.keyColumn || dm.columns[0]]), 60)})` : ''}`; };
  function checkSlotUnlocked(el, field) {
    if (isSlot(el, field) && state.dataMerge.locked) throw new ApiError(`${el.id}: ${field} is a data slot and the version on screen is locked (the lock icon). Ask the user, then unlock it with adflow_data action "lock", locked:false.`);
  }

  function applyProps(c, el, props, notes) {
    const keys = Object.keys(props);
    const allowed = new Set([...COMMON, ...(APPLIES[el.type] || [])]);
    const wrong = keys.filter(k => !allowed.has(k));
    if (wrong.length) throw new ApiError(`${wrong.join(', ')} do${wrong.length === 1 ? 'es' : ''} not apply to ${el.type} layers (${el.id}). ${el.type} layers take: ${[...allowed].join(', ')}.`);
    COLOR_KEYS.forEach(k => { if (props[k] !== undefined) props[k] = K.checkColor(props[k]); });

    if (props.name !== undefined) el.customName = String(props.name).replace(/^\[(mask|masked)\]\s*/i, '').trim() || el.customName;
    ['x', 'y', 'rotation', 'opacity', 'hidden', 'locked'].forEach(k => { if (props[k] !== undefined) el[k] = props[k]; });

    // Size, with Lock ratio as the panel does it.
    if (props.lockRatio === true) el.lockRatio = true;
    if (props.lockRatio === false) el.lockRatio = false;
    const w = props.width, h = props.height;
    if (w !== undefined) el.width = w;
    if (h !== undefined) el.height = h;
    if (el.lockRatio) {
      if (props.lockRatio === true || !el.aspectRatio) el.aspectRatio = (w !== undefined && h !== undefined) ? w / h : (el.width / el.height);
      if (w !== undefined && h === undefined) el.height = Math.max(1, Math.round(w / el.aspectRatio));
      if (h !== undefined && w === undefined) el.width = Math.max(1, Math.round(h * el.aspectRatio));
    }
    if (el.type === 'button' && (w !== undefined || h !== undefined)) el.autoHug = false;
    if (keys.some(k => GEOMETRY_KEYS.includes(k))) delete el.autoArranged;

    // Section / frame.
    if (props.persistence !== undefined) {
      if (props.persistence === 'frame') {
        const fid = props.frameId !== undefined ? props.frameId : (el.persistent === false ? el.frameId : state.activeFrameId);
        if (!frameExists(fid)) throw new ApiError(`No frame ${fid}. Frames: ${state.frames.map(f => f.id).join(', ')}.`);
        el.persistent = false; el.frameId = fid;
      } else {
        if (el.isMask) { delete el.isMask; delete el.maskTargetId; notes.push(`${el.id} was a mask; masks only work on frames, so it is a plain shape now.`); }
        el.persistent = props.persistence;
      }
    } else if (props.frameId !== undefined) {
      if (el.persistent !== false) throw new ApiError(`${el.id} is on every frame (Always ${el.persistent === 'bottom' ? 'Bottom' : 'Top'}); give persistence:"frame" with frameId to move it to one frame.`);
      if (!frameExists(props.frameId)) throw new ApiError(`No frame ${props.frameId}. Frames: ${state.frames.map(f => f.id).join(', ')}.`);
      el.frameId = props.frameId;
    }
    if (props.role !== undefined) {
      if (typeof ROLE_IDS !== 'undefined' && !ROLE_IDS.includes(props.role)) throw new ApiError(`"${props.role}" is not a role. Roles: ${ROLE_IDS.join(', ')}.`);
      el.role = props.role; el.roleAuto = false;
    }

    // Text, colour: a data-version slot writes the version's cell, as the panel does.
    ['text', 'color', 'bg'].forEach(k => {
      if (props[k] === undefined) return;
      if (isSlot(el, k)) {
        checkSlotUnlocked(el, k);
        dmWriteCell(el, k, props[k]);
        notes.push(`${el.id}: ${k} is a data slot, so the active version's cell was written.`);
      } else el[k] = props[k];
    });

    // Fonts: only the weights the font has (Museo defaults to 700, as the panel).
    if (props.fontFamily !== undefined) {
      const fonts = typeof ADFLOW_FONT_OPTIONS !== 'undefined' ? ADFLOW_FONT_OPTIONS : [];
      if (fonts.length && !fonts.includes(props.fontFamily)) throw new ApiError(`"${props.fontFamily}" is not one of Adflow's fonts: ${fonts.join(', ')}.`);
      el.fontFamily = props.fontFamily;
      if (props.weight === undefined) el.weight = props.fontFamily === 'Museo' ? '700' : nearestWeight(props.fontFamily, el.weight || '400');
    }
    if (props.weight !== undefined) {
      const font = el.fontFamily || 'Arial';
      if (!weightsFor(font).includes(props.weight)) throw new ApiError(`${font} has the weights ${weightsFor(font).join(', ')}, not ${props.weight}.`);
      el.weight = props.weight;
    }

    // Text background: the panel's companion settings.
    if (props.hasBg === true) {
      el.hasBg = true;
      if (props.bgPadV === undefined) el.bgPadV = 0;
      if (props.lineHeightAuto === undefined) el.lineHeightAuto = false;
      if (props.lineHeight === undefined) el.lineHeight = 1.3;
    } else if (props.hasBg === false) {
      el.hasBg = false;
      if (props.bgPadV === undefined) delete el.bgPadV;
      if (props.lineHeightAuto === undefined) delete el.lineHeightAuto;
      if (props.lineHeight === undefined) delete el.lineHeight;
    }
    if (props.autoSize === true) el.autoHug = false;

    ['fontSize', 'autoSize', 'maxFontSize', 'lineHeight', 'lineHeightAuto', 'letterSpacing', 'textAlign', 'verticalAlign', 'bgOpacity', 'bgPadL', 'bgPadV', 'bgCoverage',
      'radius', 'paddingLR', 'paddingTB', 'wrapText', 'wrapMinSize', 'autoHug', 'hyphenate', 'keepHyphenWords', 'isClickArea', ...STROKE, 'objectFit', 'altText'].forEach(k => { if (props[k] !== undefined) el[k] = props[k]; });

    // Per-frame visibility of an Always Top / Bottom layer (the Layers panel's
    // Alt+click on the eye). An override equal to the layer's own state is no
    // override, so it is left out — the panel does the same.
    if (props.frameVisibility !== undefined) {
      if (el.persistent === false) throw new ApiError(`${el.id} belongs to one frame; frameVisibility is for Always Top / Always Bottom layers.`);
      if (el.isMask) throw new ApiError(`${el.id} is a mask; masks follow their image.`);
      const map = {};
      Object.entries(props.frameVisibility).forEach(([fid, show]) => {
        if (!frameExists(Number(fid))) throw new ApiError(`frameVisibility: no frame ${fid}. Frames: ${state.frames.map(f => f.id).join(', ')}.`);
        if (show !== !el.hidden) map[String(Number(fid))] = show;
      });
      if (Object.keys(map).length) el.frameVis = map; else delete el.frameVis;
    }

    if (props.assetId !== undefined) {
      const id = resolveAssetId(props.assetId);
      if (isSlot(el, 'image')) {
        checkSlotUnlocked(el, 'image');
        dmWriteCell(el, 'image', id);
        notes.push(`${el.id}: the picture is a data slot, so the active version's cell was written (every size).`);
        return;
      }
      el.assetId = id;
      const m = /RMIT_(white|full|RedPixel)\.svg$/i.exec(id);
      if (m) el.name = el.customName = `RMIT Logo (${{ white: 'white', full: 'Full color', redpixel: 'Red Pixel' }[m[1].toLowerCase()]})`;
    }
  }

  function linkedMembers(el) {
    if (!el.linkGroupId) return [];
    const out = [];
    state.canvases.forEach(c => c.elements.forEach(e => { if (e !== el && e.linkGroupId === el.linkGroupId) out.push({ c, el: e }); }));
    return out;
  }

  // A layer in a Live-Link group behaves as when the user edits it: the change
  // goes to the rest of the group at once. (Live-Link also re-syncs from the
  // user's SELECTED layer on every redraw, so without this an agent's change to
  // an unselected sibling would be overwritten.) Returns how many were updated.
  function pushLive(els, skip = new Set()) {
    let n = 0;
    const done = new Set();
    els.forEach(el => {
      const g = el.linkGroupId && state.linkGroups && state.linkGroups[el.linkGroupId];
      if (!g || !g.liveLink || done.has(g.id) || skip.has(g.id)) return;
      done.add(g.id);
      linkedMembers(el).forEach(m => { applyLinkSync(el, m.el, g); n++; });
    });
    return n;
  }

  // ---- adflow_add_layer ------------------------------------------------------------
  async function addLayer({ type, canvasIds, props = {}, arrange, link }) {
    const targets = canvasIds ? [...new Set(canvasIds)].map(id => K.onScreenCanvas(id)) : [K.onScreenCanvas()];
    K.settleUserEdits();
    const prevActive = state.activeCanvasId;
    const created = [];
    const notes = [];
    if (type === 'background') {
      const { messages } = await K.quietUi(() => K.oneStep(() => {
        targets.forEach(c => {
          const before = new Set(c.elements.map(e => e.id));
          state.activeCanvasId = c.id;
          addBackgroundToCanvases(false);
          const added = c.elements.find(e => !before.has(e.id));
          if (added) { applyProps(c, added, { ...props }, notes); created.push({ canvasId: c.id, layerId: added.id }); }
        });
      }));
      messages.forEach(m => notes.push(m));
    } else {
      for (const c of targets) {
        state.activeCanvasId = c.id;          // makeElement('button') reads the canvas for its contrast colour
        const el = makeElement(type);
        el.persistent = false;
        el.frameId = state.activeFrameId;
        if (type === 'image' && props.assetId === undefined) notes.push(`${c.width}×${c.height}: the image layer has no picture yet — set assetId, or use adflow_import_image.`);
        applyProps(c, el, { ...props }, notes);
        insertAtGroupEnd(c.elements, el);
        if (typeof ensureRolesAssigned === 'function') ensureRolesAssigned(c);
        created.push({ canvasId: c.id, layerId: el.id });
      }
      if (arrange) {
        const { messages } = await K.quietUi(() => K.oneStep(() => created.forEach(x => runAutoArrange(x.canvasId, [x.layerId]))));
        messages.forEach(m => notes.push(m));
      }
    }
    state.activeCanvasId = state.canvases.some(c => c.id === prevActive) ? prevActive : state.activeCanvasId;
    if (link && created.length > 1) {
      const els = created.map(x => layerOnScreen(x.layerId, x.canvasId).el);
      const cat = getElementCategory(els[0]);
      if (cat) {
        const gid = 'lg_' + uid();
        if (!state.linkGroups) state.linkGroups = {};
        state.linkGroups[gid] = { id: gid, name: `${(els[0].customName || els[0].text || type).toString().slice(0, 40)} Group`, category: cat, syncProperties: getDefaultSync(els[0]) };
        els.forEach(e => { if (typeof dmMigrateSlotKey === 'function') dmMigrateSlotKey(e, gid); e.linkGroupId = gid; });
        created.forEach(x => { x.linkGroupId = gid; });
      }
    }
    K.commitEdit();
    return {
      text: `Added ${created.length} ${type} layer${created.length === 1 ? '' : 's'}. One undo step.${notes.length ? '\n' + notes.join('\n') : ''}`,
      structured: { layers: created, notes }
    };
  }

  // ---- adflow_update_layers -----------------------------------------------------------
  async function updateLayers({ updates, allowLocked, includeLinked }) {
    const resolved = updates.map(u => ({ ...layerOnScreen(u.layerId, u.canvasId), props: { ...u.props } }));
    const locked = resolved.filter(r => r.el.locked && r.props.locked !== false && !allowLocked);
    if (locked.length) throw new ApiError(`These layers are locked: ${locked.map(r => `${r.el.id} (${(typeof baseLayerLabel === 'function' ? baseLayerLabel(r.el) : r.el.type)})`).join(', ')}. Nothing was changed. Pass allowLocked:true if the user wants them changed (they stay locked), or unlock them with locked:false.`);
    resolved.forEach(r => { if (!Object.keys(r.props).length) throw new ApiError(`No properties given for ${r.el.id}.`); });
    K.settleUserEdits();
    const notes = [];
    const changed = resolved.map(r => {
      const before = {};
      Object.keys(r.props).forEach(k => { before[k] = k === 'name' ? r.el.customName : (k === 'persistence' ? K.persistenceOf(r.el) : r.el[k]); });
      applyProps(r.c, r.el, r.props, notes);
      return { layerId: r.el.id, canvasId: r.c.id, before };
    });
    let synced = 0;
    if (includeLinked) {
      resolved.forEach(r => {
        const group = r.el.linkGroupId && state.linkGroups && state.linkGroups[r.el.linkGroupId];
        if (!group) return;
        linkedMembers(r.el).forEach(m => { applyLinkSync(r.el, m.el, group); synced++; });
      });
    } else {
      const live = pushLive(resolved.map(r => r.el));
      if (live) { synced = live; notes.push(`Live-Link groups passed the change to ${live} linked layer${live === 1 ? '' : 's'}.`); }
    }
    K.commitEdit();
    return {
      text: `Updated ${changed.length} layer${changed.length === 1 ? '' : 's'}${includeLinked ? `, pushed to ${synced} linked layer${synced === 1 ? '' : 's'}` : ''}. One undo step.${notes.length ? '\n' + notes.join('\n') : ''}`,
      structured: { layers: changed, linkedUpdated: synced, notes }
    };
  }

  // ---- adflow_delete_layers --------------------------------------------------------------
  async function deleteLayers({ layerIds, confirm }) {
    const found = layersOnScreen(layerIds);
    if (confirm !== true) throw new ApiError(`Nothing was deleted. Deleting ${found.length} layer${found.length === 1 ? '' : 's'} needs confirm:true — ask the user first.`);
    K.settleUserEdits();
    const ids = new Set(found.map(f => f.el.id));
    state.canvases.forEach(c => { c.elements = c.elements.filter(e => !ids.has(e.id)); });
    state.layerSelection = (state.layerSelection || []).filter(id => !ids.has(id));
    if (ids.has(state.selectedElementId)) state.selectedElementId = null;
    if (typeof cleanupLinkGroups === 'function') cleanupLinkGroups();
    const maps = state.dataMerge && state.dataMerge.mappings;
    if (maps) Object.keys(maps).forEach(k => { const m = /^el:([^:]+)::/.exec(k); if (m && ids.has(m[1])) delete maps[k]; });
    K.commitEdit();
    return { text: `Deleted ${ids.size} layer${ids.size === 1 ? '' : 's'}. One undo step (Ctrl+Z in Adflow brings them back).`, structured: { deleted: [...ids] } };
  }

  // ---- adflow_arrange ----------------------------------------------------------------------
  // Order within a section, the way the Layers panel does it: a mask and the
  // image it clips sit next to each other (mask directly above) and move as one
  // unit — separating them would quietly turn the mask off.
  function bandUnits(c, el) {
    const band = c.elements.filter(e => sameBand(e, el));
    const units = [];
    band.forEach((e, i) => {
      const prev = band[i - 1];
      if (e.isMask && prev && prev.type === 'image' && units.length && units[units.length - 1].includes(prev)) units[units.length - 1].push(e);
      else units.push([e]);
    });
    return { band, units };
  }
  function moveInBand(c, el, action) {
    const { band, units } = bandUnits(c, el);
    const i = units.findIndex(u => u.includes(el));
    let to = action === 'front' ? units.length - 1 : action === 'back' ? 0 : action === 'forward' ? i + 1 : i - 1;
    to = Math.max(0, Math.min(units.length - 1, to));
    if (to === i) return false;
    const [u] = units.splice(i, 1);
    units.splice(to, 0, u);
    // Write the new order back into the slots the section occupies.
    const slots = band.map(e => c.elements.indexOf(e));
    units.flat().forEach((e, k) => { c.elements[slots[k]] = e; });
    return true;
  }
  async function arrange({ action, layerIds, horizontal, vertical, canvasIds, frameId }) {
    const found = layersOnScreen(layerIds);
    K.settleUserEdits();
    let note = '';
    if (['front', 'back', 'forward', 'backward'].includes(action)) {
      const ordered = found.slice().sort((a, b) => a.c.elements.indexOf(a.el) - b.c.elements.indexOf(b.el));
      if (action === 'back' || action === 'forward') ordered.reverse();
      // A mask and its image are one unit: move each unit once.
      const seen = new Set();
      const moved = ordered.filter(f => {
        const { units } = bandUnits(f.c, f.el);
        const u = units.find(x => x.includes(f.el));
        if (u.some(e => seen.has(e))) return false;
        u.forEach(e => seen.add(e));
        return moveInBand(f.c, f.el, action);
      }).length;
      note = `${moved} of ${found.length} moved (${found.length - moved} already at the ${['front', 'forward'].includes(action) ? 'top' : 'bottom'} of their section).`;
    } else if (action === 'group' || action === 'ungroup') {
      if (action === 'group') {
        if (found.length < 2) throw new ApiError('Grouping needs at least 2 layers.');
        if (new Set(found.map(f => f.c.id)).size > 1) throw new ApiError('Grouping works within one canvas; these layers are on different canvases.');
        if (!found.every(f => sameBand(f.el, found[0].el))) throw new ApiError('Grouped layers must be in the same section (Always Top, one frame, or Always Bottom).');
        const gid = uid();
        found.forEach(f => { f.el.groupId = gid; });
        note = `Grouped as ${gid}.`;
      } else { found.forEach(f => { delete f.el.groupId; }); note = 'Ungrouped.'; }
    } else if (action === 'align') {
      if (!horizontal && !vertical) throw new ApiError('align needs horizontal and/or vertical.');
      found.forEach(({ c, el }) => {
        if (horizontal) el.x = horizontal === 'left' ? 0 : horizontal === 'center' ? Math.round((c.width - el.width) / 2) : c.width - el.width;
        if (vertical) el.y = vertical === 'top' ? 0 : vertical === 'middle' ? Math.round((c.height - el.height) / 2) : c.height - el.height;
        delete el.autoArranged;
      });
      note = `Aligned to the canvas${horizontal ? ' ' + horizontal : ''}${vertical ? ' ' + vertical : ''}.`;
    } else if (action === 'mask') {
      if (found.length !== 1) throw new ApiError('mask takes exactly one layer: the shape that clips the image below it.');
      const { c, el } = found[0];
      if (!canShapeBeMask(el)) throw new ApiError(`${el.id} cannot be a mask: a mask is a rect, circle or pixel on a frame (not Always Top/Bottom).`);
      const img = findImageBeneath(c, el);
      if (!img) throw new ApiError(`A mask needs an image layer directly below it (in the same section). Move ${el.id} just above the image with adflow_arrange forward/backward first.`);
      el.isMask = true; el.maskTargetId = img.id;
      if (el.dynamic) delete el.dynamic;
      if (el._assetDmMap) delete el._assetDmMap;
      const g = el.groupId || img.groupId || uid();
      el.groupId = g; img.groupId = g;
      note = `${el.id} now clips ${img.id} (grouped together).`;
    } else if (action === 'unmask') {
      found.forEach(f => { delete f.el.isMask; delete f.el.maskTargetId; });
      note = 'Masks turned back into shapes (still grouped).';
    } else if (action === 'duplicate') {
      // As Clone: a copy 15px down-right of each, out of its element group.
      const made = [];
      found.forEach(({ c, el }) => {
        const clone = JSON.parse(JSON.stringify(el));
        clone.id = uid(); clone.x += 15; clone.y += 15;
        if (clone.groupId) clone.groupId = uid();
        insertAtGroupEnd(c.elements, clone);
        made.push({ layerId: clone.id, canvasId: c.id, from: el.id });
      });
      K.commitEdit();
      return { text: `Duplicated ${found.length} layer${found.length === 1 ? '' : 's'} (each 15px down and right, in its link group). One undo step.`, structured: { layers: made } };
    } else if (action === 'reset-transform') {
      const DEF = { text: [220, 32], rect: [120, 80], circle: [80, 80], button: [130, 40], image: [140, 90] };
      found.forEach(({ el }) => { el.rotation = 0; const d = DEF[el.type]; if (d) { el.width = d[0]; el.height = d[1]; } });
      note = 'Rotation 0 and the default size for each type (position kept).';
    } else if (action === 'copy-to') {
      if (!canvasIds) throw new ApiError('copy-to needs canvasIds.');
      const src = found[0].c;
      if (found.some(f => f.c !== src)) throw new ApiError('copy-to copies layers from one canvas; these are on different canvases.');
      const targets = [...new Set(canvasIds)].map(id => K.onScreenCanvas(id));
      if (frameId !== undefined && !frameExists(frameId)) throw new ApiError(`No frame ${frameId}. Frames: ${state.frames.map(f => f.id).join(', ')}.`);
      // Paste in Place, as the app does it: the same spot relative to each canvas.
      const clip = { elements: JSON.parse(JSON.stringify(found.map(f => f.el))), sourceCanvasId: src.id, sourceCanvasWidth: src.width, sourceCanvasHeight: src.height };
      const saved = { a: state.activeCanvasId, f: state.activeFrameId, s: state.layerSelection, e: state.selectedElementId, clip: state.clipboard };
      const made = [];
      try {
        if (frameId !== undefined) state.activeFrameId = frameId;
        await K.quietUi(() => K.oneStep(() => targets.forEach(tc => {
          const before = new Set(tc.elements.map(e => e.id));
          state.activeCanvasId = tc.id;
          performPaste(JSON.parse(JSON.stringify(clip)), true);
          tc.elements.filter(e => !before.has(e.id)).forEach(e => made.push({ layerId: e.id, canvasId: tc.id }));
        })));
      } finally {
        state.activeCanvasId = saved.a; state.activeFrameId = saved.f; state.clipboard = saved.clip;
        const exists = (id) => state.canvases.some(c => c.elements.some(e => e.id === id));
        state.layerSelection = (saved.s || []).filter(exists); state.selectedElementId = exists(saved.e) ? saved.e : null;
      }
      K.commitEdit();
      return { text: `Copied ${found.length} layer${found.length === 1 ? '' : 's'} onto ${targets.length} canvas${targets.length === 1 ? '' : 'es'} (${made.length} new layers, same spot relative to each canvas). One undo step.`, structured: { layers: made } };
    }
    K.commitEdit();
    return { text: `${action}: ${note} One undo step.`, structured: { action, layers: found.map(f => ({ layerId: f.el.id, canvasId: f.c.id, index: f.c.elements.indexOf(f.el) })) } };
  }

  // ---- adflow_import_image ---------------------------------------------------------------------
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' };
  async function importImage({ layerId, canvasIds, frameId }, ctx) {
    if (!!layerId === !!canvasIds) throw new ApiError('Give either layerId (replace that layer\'s picture) or canvasIds (add a new image layer).');
    if (frameId !== undefined && !frameExists(frameId)) throw new ApiError(`No frame ${frameId}. Frames: ${state.frames.map(f => f.id).join(', ')}.`);
    const target = layerId ? layerOnScreen(layerId) : null;
    if (target && target.el.type !== 'image') throw new ApiError(`${layerId} is a ${target.el.type} layer, not an image.`);
    if (target) checkSlotUnlocked(target.el, 'image');
    const targets = canvasIds ? [...new Set(canvasIds)].map(id => K.onScreenCanvas(id)) : [];
    const f = await K.takeFile(ctx);
    if (!f) throw new ApiError('No file was given.');
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    const file = new File([f.bytes], f.name, { type: MIME[ext] || 'application/octet-stream' });
    const { assetId, naturalW, naturalH } = await readFileAsAsset(file);
    await K.bakeIdle();
    if (!state.assetNames) state.assetNames = {};
    state.assetNames[assetId] = f.name;
    K.settleUserEdits();
    const out = [];
    let slot = '';
    if (target) {
      // The app's own rule for "change this picture" (drop, Replace image): a data
      // slot writes the version's cell, which every size of that version shows.
      if (isSlot(target.el, 'image')) slot = versionLabel();
      if (!applyPhotoToElement(target.el, assetId, f.name)) throw new ApiError('Adflow refused the picture for this layer.');
      out.push({ layerId: target.el.id, canvasId: target.c.id, replaced: true });
      if (slot) {
        const key = dmSlotKey(target.el);
        state.canvases.forEach(c => c.elements.forEach(e => { if (e !== target.el && e.type === 'image' && dmSlotKey(e) === key && isSlot(e, 'image')) out.push({ layerId: e.id, canvasId: c.id, replaced: true }); }));
      }
    } else {
      targets.forEach(c => {
        const el = makeElement('image');
        const k = Math.min(1, (c.width * 0.8) / naturalW, (c.height * 0.8) / naturalH);
        el.width = Math.max(1, Math.round(naturalW * k)); el.height = Math.max(1, Math.round(naturalH * k));
        el.x = Math.round((c.width - el.width) / 2); el.y = Math.round((c.height - el.height) / 2);
        el.assetId = assetId; el.name = f.name; el.persistent = false; el.frameId = frameId !== undefined ? frameId : state.activeFrameId;
        insertAtGroupEnd(c.elements, el);
        out.push({ layerId: el.id, canvasId: c.id, width: el.width, height: el.height });
      });
    }
    K.commitEdit();
    return { text: `Imported ${f.name} (${naturalW}×${naturalH}) as asset ${assetId}; ${slot ? `set as the picture of ${slot} on every size (${out.length} layer${out.length === 1 ? '' : 's'}); other versions keep theirs` : target ? 'replaced the picture of ' + target.el.id : 'added ' + out.length + ' image layer' + (out.length === 1 ? '' : 's')}. One undo step (the imported picture itself stays in the project).`, structured: { assetId, naturalWidth: naturalW, naturalHeight: naturalH, layers: out, ...(slot ? { versionRow: state.dataMerge.activeVersion } : {}) } };
  }

  // ---- adflow_image (Compress, Auto compress, Crop & Level, Restore) ------------------------
  const loadImg = (src) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new ApiError('The picture could not be read.')); im.src = src; });
  async function imageTool({ action, layerId, quality, format = 'auto', crop, rotation }) {
    const { c, el } = layerOnScreen(layerId);
    if (el.type !== 'image') throw new ApiError(`${layerId} is a ${el.type} layer, not an image.`);
    if ((quality !== undefined || (format !== 'auto')) && action !== 'compress') throw new ApiError('quality and format are for compress.');
    if ((crop || rotation !== undefined) && action !== 'crop') throw new ApiError('crop and rotation are for crop.');
    K.settleUserEdits();
    const _dm = typeof dmDisplay === 'function' ? dmDisplay(el, true) : {};
    let active = _dm.assetId !== undefined ? _dm.assetId : el.assetId;
    if (action === 'compress') {
      if (quality === undefined) throw new ApiError('compress needs quality (10–100).');
      // Always from the uncompressed original, as the dialog.
      Object.entries(state.compressedAssetsMap || {}).forEach(([orig, comp]) => { if (comp === active) active = orig; });
      const src = (state.assets && state.assets[active]) || null;
      if (!src) throw new ApiError('This picture is not stored in the project (a built-in brand image cannot be compressed).');
      const fmt = format === 'auto' ? (await resolveAutoCompressFormat(src)).format : { jpeg: 'image/jpeg', webp: 'image/webp', png: 'image/png' }[format];
      const dataUrl = await compressImage(src, fmt, quality / 100);
      await K.bakeIdle();
      const newId = 'img_' + uid();
      state.assets[newId] = dataUrl;
      if (!state.assetNames) state.assetNames = {};
      const origName = state.assetNames[active] || el.name || 'image';
      state.assetNames[newId] = origName.replace(/\.[a-z0-9]+$/i, '') + (fmt === 'image/webp' ? '.webp' : fmt === 'image/jpeg' ? '.jpg' : '.png');
      if (!(typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, 'image'))) el.assetId = newId;
      if (!state.compressedAssetsMap) state.compressedAssetsMap = {};
      state.compressedAssetsMap[active] = newId;
      el.isCompressed = true; el.webpQuality = quality; el.compressionFormat = fmt;
      K.commitEdit();
      const kb = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4) / 102.4) / 10;
      return { text: `Compressed to ${fmt.replace('image/', '').toUpperCase()} at ${quality}% (${kb} KB). One undo step.`, structured: { assetId: newId, format: fmt, quality, kb } };
    }
    if (action === 'auto-compress') {
      const saved = state.activeCanvasId;
      let messages;
      try {
        state.activeCanvasId = c.id;   // it measures the canvas on screen
        ({ messages } = await K.quietUi(() => K.oneStep(() => autoCompressImage(el))));
      } finally { state.activeCanvasId = saved; }
      if (messages.some(m => /already under the limit/.test(m))) return { text: `${c.width}×${c.height} is already under its size limit; nothing changed.`, structured: { changed: false } };
      K.commitEdit();
      return { text: `Auto-compressed: ${el.compressionFormat ? el.compressionFormat.replace('image/', '').toUpperCase() : ''} at ${el.webpQuality}%. One undo step.`, structured: { changed: true, quality: el.webpQuality, format: el.compressionFormat } };
    }
    if (action === 'restore') {
      if (!el.cropOriginalAssetId && !el.isCompressed) return { text: 'The picture is already the original.', structured: { changed: false } };
      let orig = el.cropOriginalAssetId;
      if (!orig) Object.entries(state.compressedAssetsMap || {}).forEach(([o, comp]) => { if (comp === active) orig = o; });
      if (orig) {
        if (typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, 'image')) { if (state.dataMerge.locked) throw new ApiError('The version on screen is locked.'); dmWriteCell(el, 'image', orig); }
        else el.assetId = orig;
      }
      delete el.cropOriginalAssetId; delete el.cropRotation; delete el.cropRect;
      el.isCompressed = false;
      K.commitEdit();
      return { text: 'Restored the original picture. One undo step.', structured: { assetId: orig || el.assetId } };
    }
    if (action === 'crop') {
      const r = crop || { x: 0, y: 0, w: 1, h: 1 };
      if (r.x + r.w > 1.0001 || r.y + r.h > 1.0001) throw new ApiError('crop: x + w and y + h must stay within 1 (fractions of the picture).');
      let base = (_dm.assetId !== undefined ? _dm.assetId : el.assetId);
      if (base && base.startsWith('img_crop_') && el.cropOriginalAssetId) base = el.cropOriginalAssetId;
      const src = base && state.assets ? state.assets[base] : null;
      if (!src) throw new ApiError('Image data not available (a built-in brand image cannot be cropped).');
      if (typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, 'image') && state.dataMerge.locked) throw new ApiError('The version on screen is locked.');
      const img = await loadImg(src);
      await K.bakeIdle();
      const imgW = img.naturalWidth, imgH = img.naturalHeight;
      const rot = rotation || 0;
      // Crop & Level's Apply, at source resolution.
      const th = rot * Math.PI / 180;
      const rotW = Math.round(imgW * Math.abs(Math.cos(th)) + imgH * Math.abs(Math.sin(th)));
      const rotH = Math.round(imgW * Math.abs(Math.sin(th)) + imgH * Math.abs(Math.cos(th)));
      const comp = document.createElement('canvas'); comp.width = rotW; comp.height = rotH;
      const cctx = comp.getContext('2d'); cctx.translate(rotW / 2, rotH / 2); cctx.rotate(th); cctx.drawImage(img, -imgW / 2, -imgH / 2);
      const sx = r.x * rotW, sy = r.y * rotH, sw = r.w * rotW, sh = r.h * rotH;
      const out = document.createElement('canvas'); out.width = Math.max(1, Math.round(sw)); out.height = Math.max(1, Math.round(sh));
      out.getContext('2d').drawImage(comp, sx, sy, sw, sh, 0, 0, out.width, out.height);
      const newId = 'img_crop_' + uid();
      state.assets[newId] = out.toDataURL('image/png');
      const activeNow = _dm.assetId !== undefined ? _dm.assetId : el.assetId;
      if (!el.cropOriginalAssetId) el.cropOriginalAssetId = activeNow;
      el.cropRotation = rot;
      el.cropRect = { x: r.x, y: r.y, w: r.w, h: r.h };
      if (typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, 'image')) dmWriteCell(el, 'image', newId); else el.assetId = newId;
      el.isCompressed = false;
      if (el.width) el.height = Math.max(1, Math.round(el.width / (out.width / out.height)));
      K.commitEdit();
      return { text: `Cropped to ${out.width}×${out.height}px${rot ? `, levelled ${rot}°` : ''}; the layer is now ${el.width}×${el.height}. One undo step.`, structured: { assetId: newId, pixelWidth: out.width, pixelHeight: out.height, layer: { width: el.width, height: el.height } } };
    }
    throw new ApiError(`Unknown action ${action}.`);
  }

  // ---- adflow_animate -----------------------------------------------------------------------------
  const TEXT_ONLY_IN = ['typing', 'word-pop', 'rise', 'cursor'];
  const isTextish = (el) => el.type === 'text' || el.type === 'button';
  const setter = (el) => (k, v) => { if (v === undefined) delete el[k]; else el[k] = v; };

  function applyEntrance(el, e, notes) {
    if (e.type !== undefined) {
      if (TEXT_ONLY_IN.includes(e.type) && !isTextish(el)) throw new ApiError(`${e.type} is for text and button layers; ${el.id} is ${el.type}.`);
      if (e.type === 'swipe') {
        const cur = /^swipe-(up|down|left|right)$/.exec(el.animType || '');
        const dir = ['up', 'down', 'left', 'right'].includes(e.direction) ? e.direction : (cur ? cur[1] : 'right');
        el.animType = `swipe-${dir}`;
      } else el.animType = e.type;
      delete el.animationMode;
      // As the panel: picking a preset leaves the IN switch alone (it can only be
      // picked while IN is on), except that picking one while IN is off turns it on.
      if (e.enabled === undefined && e.type !== 'none' && !animInEnabled(el)) el.inEnabled = true;
    }
    if (e.enabled !== undefined) el.inEnabled = e.enabled;
    if (e.duration !== undefined) el.animDuration = e.duration;
    if (e.delay !== undefined) el.animDelay = e.delay;
    const t = el.animType || 'none';
    if (e.direction !== undefined) {
      if (e.direction === 'closest') el.inDirClosest = true;
      else {
        if (el.inDirClosest) el.inDirClosest = false;
        if (t.startsWith('swipe-')) el.animType = `swipe-${e.direction}`;
        else if (t === 'rise') el.riseDirection = e.direction;
        else el.animDirection = e.direction;
      }
    }
    if (e.distance !== undefined) el.animDistance = e.distance;
    if (e.fade !== undefined) {
      if (t === 'rise') el.riseFade = e.fade; else if (t === 'cursor') el.cursorFade = e.fade;
      else if (t === 'typing' || t === 'fade-typing' || t === 'word-fade') el.animFadeLetters = e.fade; else el.animFade = e.fade;
    }
    if (e.bounce !== undefined) el.animBounce = e.bounce;
    if (e.rotateOffset !== undefined) el.animRotateOffset = e.rotateOffset;
    if (e.zoomFrom !== undefined) el.zoomFrom = e.zoomFrom;
    if (e.zoomAnchor !== undefined) el.zoomAnchor = e.zoomAnchor;
    if (e.angle !== undefined) el.animAngle = e.angle;
    if (e.blurAmount !== undefined) el.animBlurAmount = e.blurAmount;
    if (e.unit !== undefined) {
      if (t === 'typing' || t === 'fade-typing' || t === 'word-fade') { if (e.unit === 'line') throw new ApiError('typing works by letter or word.'); el.typingUnit = e.unit; }
      else if (t === 'word-pop') { if (e.unit === 'letter') throw new ApiError('word-pop works by word or line.'); el.popUnit = e.unit; }
      else if (t === 'rise') el.riseSplit = e.unit;
      else notes.push(`${el.id}: unit only applies to typing, word-pop and rise.`);
    }
    if (e.animateBg !== undefined) { el.animFadeBg = e.animateBg; el.animateBg = e.animateBg; }
    if (e.cursorColor !== undefined) el.cursorColor = K.checkColor(e.cursorColor);
    if (e.cursorShow !== undefined) el.cursorShow = e.cursorShow;
    if (e.bgOffset !== undefined) el.bgOffset = e.bgOffset;
    if (e.stagger !== undefined) { if (el.type !== 'button') throw new ApiError('stagger is for button layers.'); el.animStaggerText = e.stagger; }
    if (e.cursorSplit !== undefined) el.cursorSplit = e.cursorSplit;
    if (e.cursorCenter !== undefined) el.cursorCenter = e.cursorCenter;
  }
  function applyExit(el, x, notes) {
    if (el.persistent !== false && (x.type !== undefined || x.enabled)) notes.push(`${el.id} is on every frame (Always Top/Bottom); exits only play on frame layers.`);
    if (x.type !== undefined) {
      if ((x.type === 'untype' || x.type === 'unreveal') && !isTextish(el)) throw new ApiError(`${x.type} is for text and button layers.`);
      el.exitType = x.type;
      if (x.enabled === undefined) el.exitEnabled = true;
      if (typeof resolveExitType === 'function' && resolveExitType(el) !== x.type) notes.push(`${el.id}: ${x.type} needs a matching entrance (untype: a typing-style entrance; unreveal: rise), so it plays as fade-out.`);
    }
    if (x.enabled !== undefined) el.exitEnabled = x.enabled;
    if (el.exitEnabled && !el.exitType) el.exitType = 'fade-out';
    if (x.start !== undefined) el.exitStart = x.start;
    if (x.duration !== undefined) el.exitDuration = x.duration;
    if (x.direction !== undefined) {
      if (x.direction === 'closest') el.exitDirClosest = true; else { if (el.exitDirClosest) el.exitDirClosest = false; el.exitDirection = x.direction; }
    }
    if (x.distance !== undefined) el.exitDistance = x.distance;
    if (x.fade !== undefined) el.exitFade = x.fade;
    if (el.exitEnabled && typeof animInEnabled === 'function' && !animInEnabled(el)) notes.push(`${el.id}: the exit only plays when the entrance is on.`);
  }
  function applyFx(el, f) {
    if (f.type !== undefined) {
      if (f.type === 'underline' && !isTextish(el)) throw new ApiError('underline is for text and button layers.');
      el.effectType = f.type;
      if (f.enabled === undefined && f.type !== 'none' && !animFxEnabled(el)) el.fxEnabled = true;
      applyEffectPresetDefaults(el, f.type, setter(el));
    }
    if (f.enabled !== undefined) el.fxEnabled = f.enabled;
    const t = el.effectType;
    if (f.delay !== undefined) el.effDelay = f.delay;
    if (f.speed !== undefined) el.effSpeed = f.speed;
    if (f.duration !== undefined) { el.effDuration = f.duration; if (t === 'pan' && typeof panRescaleToDuration === 'function') panRescaleToDuration(el); }
    if (f.ease !== undefined) el.effEase = f.ease;
    if (f.once !== undefined) el.effOnce = f.once;
    if (f.scale !== undefined) { if (t === 'heartbeat') el.heartbeatScale = f.scale; else el.pulseScale = f.scale; }
    if (f.range !== undefined) el.floatRange = f.range;
    if (f.direction !== undefined) el.floatDirection = f.direction;
    if (f.zoomTarget !== undefined) el.zoomTarget = f.zoomTarget;
    if (f.spinTarget !== undefined) el.spinTarget = f.spinTarget;
    if (f.spinRepeat !== undefined) el.spinRepeat = f.spinRepeat;
    if (f.underlineColor !== undefined) el.ulColor = K.checkColor(f.underlineColor);
    if (f.underlineSize !== undefined) el.ulSize = f.underlineSize;
    if (f.underlineOffset !== undefined) el.ulOffset = f.underlineOffset;
  }
  function withLinked(found, includeLinked) {
    if (!includeLinked) return found;
    const seen = new Set(found.map(f => f.el));
    const all = found.slice();
    found.forEach(f => linkedMembers(f.el).forEach(m => { if (!seen.has(m.el)) { seen.add(m.el); all.push(m); } }));
    return all;
  }
  async function animate({ layerIds, includeLinked, entrance, exit, fx }) {
    if (!entrance && !exit && !fx) throw new ApiError('Give entrance, exit and/or fx.');
    const targets = withLinked(layersOnScreen(layerIds), includeLinked);
    K.settleUserEdits();
    const notes = [];
    targets.forEach(({ el }) => {
      if (entrance) applyEntrance(el, entrance, notes);
      if (exit) applyExit(el, exit, notes);
      if (fx) applyFx(el, fx);
    });
    if (!includeLinked) {
      const live = pushLive(targets.map(t => t.el));
      if (live) notes.push(`Live-Link groups passed it to ${live} linked layer${live === 1 ? '' : 's'}.`);
    }
    if (typeof applyClosestEdgeDirectionsAll === 'function') applyClosestEdgeDirectionsAll(state.canvases);
    overflowNotes(targets.map(t => t.el)).forEach(n => notes.push(n));
    K.commitEdit();
    return {
      text: `Animation set on ${targets.length} layer${targets.length === 1 ? '' : 's'}. One undo step.${notes.length ? '\n' + [...new Set(notes)].join('\n') : ''}`,
      structured: { layers: targets.map(({ c, el }) => ({ layerId: el.id, canvasId: c.id, animation: K.animSummary(el) || {} })), notes: [...new Set(notes)] }
    };
  }

  // An animation that runs past the end of its frame is cut off when the frame
  // changes. The timeline lengthens the frame for it; the props panel (and so
  // these tools) does not, so say so.
  function overflowNotes(els) {
    if (typeof seqBars !== 'function') return [];
    const out = [];
    els.forEach(el => {
      if (el.persistent !== false) return;
      const f = state.frames.find(x => x.id === el.frameId);
      if (!f) return;
      let end = 0;
      try { const b = seqBars(el); ['in', 'out', 'fx'].forEach(k => { if (b[k] && !b[k].infinite) end = Math.max(end, b[k].start + b[k].dur); }); } catch (e) { return; }
      const dur = f.duration !== undefined ? Number(f.duration) : 2;
      if (end > dur + 1e-6) out.push(`${el.id}: its animation ends at ${Math.round(end * 10) / 10}s but frame ${state.frames.indexOf(f) + 1} lasts ${dur}s — lengthen it with adflow_frame (action "set", duration) or the animation is cut off.`);
    });
    return out;
  }

  // ---- adflow_move_fx ------------------------------------------------------------------------------
  async function moveFx(a) {
    const targets = layersOnScreen(a.layerIds);
    if (a.mode === 'single' && (a.segments || a.layoutLook)) throw new ApiError('segments and layoutLook are for mode "multi".');
    if (a.mode === 'multi' && ['fromX', 'fromY', 'rotate', 'zoom', 'fade'].some(k => a[k] !== undefined)) throw new ApiError('fromX, fromY, rotate, zoom and fade are for mode "single"; in multi mode each step has its own waypoint and look.');
    K.settleUserEdits();
    targets.forEach(({ el }) => {
      const first = el.effectType !== 'pan';
      el.effectType = 'pan'; el.fxEnabled = true;
      if (first) applyEffectPresetDefaults(el, 'pan', setter(el));
      if (a.towards !== undefined) el.panTowards = a.towards;
      if (a.ghost !== undefined) el.panGhost = a.ghost;
      if (a.delay !== undefined) el.effDelay = a.delay;
      if (a.once !== undefined) el.effOnce = a.once;
      if (a.mode === 'single') {
        el.panMulti = false;
        if (a.fromX !== undefined) el.panFromX = a.fromX;
        if (a.fromY !== undefined) el.panFromY = a.fromY;
        if (a.rotate !== undefined) el.panRotate = a.rotate;
        if (a.zoom !== undefined) el.panZoom = a.zoom;
        if (a.fade !== undefined) el.panFade = a.fade;
        if (a.ease !== undefined) el.effEase = a.ease;
        if (a.duration !== undefined) el.effDuration = a.duration;
      } else {
        const wasMulti = el.panMulti === true;
        el.panMulti = true;
        if (a.segments) {
          el.panSegments = a.segments.map(s => ({ x: s.x, y: s.y, dur: s.duration !== undefined ? s.duration : 1, stay: s.stay || 0, ease: s.ease || 'inout', s: s.scale !== undefined ? s.scale : 100, r: s.rotation || 0, o: s.opacity !== undefined ? s.opacity : 100 }));
        } else if (!Array.isArray(el.panSegments) || !el.panSegments.length) {
          el.panSegments = [{ x: el.panFromX || 0, y: el.panFromY !== undefined ? el.panFromY : -50, dur: el.effDuration || 1, stay: 0, ease: 'inout', s: 100, r: 0, o: 100 }];
        }
        el.panSegments = panSegments(el);   // sanitized copy, always a new array
        el.panFromX = el.panSegments[0].x; el.panFromY = el.panSegments[0].y;
        if (a.layoutLook) el.panLayoutLook = panSanitizeLook({ s: a.layoutLook.scale, r: a.layoutLook.rotation, o: a.layoutLook.opacity });
        else if (!wasMulti && !el.panLayoutLook) el.panLayoutLook = panLayoutLook(el);
        panSyncDuration(el);
        if (a.duration !== undefined) { el.effDuration = a.duration; panRescaleToDuration(el); }
      }
    });
    const live = pushLive(targets.map(t => t.el));
    const over = overflowNotes(targets.map(t => t.el));
    K.commitEdit();
    return {
      text: `${over.length ? over.join('\n') + '\n' : ''}Move FX (${a.mode}) set on ${targets.length} layer${targets.length === 1 ? '' : 's'}${live ? ` (Live-Link passed it to ${live} linked layer${live === 1 ? '' : 's'})` : ''}. One undo step.`,
      structured: { layers: targets.map(({ c, el }) => ({ layerId: el.id, canvasId: c.id, mode: el.panMulti ? 'multi' : 'single', duration: el.effDuration, segments: el.panMulti ? el.panSegments : undefined })) }
    };
  }

  // ---- adflow_brand -------------------------------------------------------------------------------
  async function brand({ element, set, canvasIds, arrange }) {
    if (!!element === !!set) throw new ApiError('Give either element or set.');
    const targets = canvasIds ? [...new Set(canvasIds)].map(id => K.onScreenCanvas(id)) : state.canvases.slice();
    K.settleUserEdits();
    const prevActive = state.activeCanvasId;
    const chk = document.getElementById('chk-add-all-arrange');
    const prevChk = chk ? chk.checked : false;
    const added = [];
    const skipped = [];
    const { messages } = await K.quietUi(() => K.oneStep(() => {
      if (chk) chk.checked = false;   // one canvas at a time, under our control
      targets.forEach(c => {
        const before = new Set(c.elements.map(e => e.id));
        state.activeCanvasId = c.id;
        if (element) addBrandElement(element); else addBrandSet(set);
        const ids = c.elements.filter(e => !before.has(e.id)).map(e => e.id);
        if (!ids.length) skipped.push(`${c.width}×${c.height}`);
        else {
          if (arrange && element) runAutoArrange(c.id, ids);
          ids.forEach(id => added.push({ canvasId: c.id, layerId: id }));
        }
      });
    }));
    if (chk) chk.checked = prevChk;
    state.activeCanvasId = prevActive;
    if (added.length) K.commitEdit();
    if (!added.length) throw new ApiError(`Nothing was added. ${[...new Set(messages)].join(' ')}`.trim());
    return {
      text: `Added ${element || set} to ${targets.length - skipped.length} canvas${targets.length - skipped.length === 1 ? '' : 'es'}${skipped.length ? `; skipped ${skipped.join(', ')} (${[...new Set(messages)].join(' ') || 'already there'})` : ''}. One undo step.`,
      structured: { layers: added, skipped }
    };
  }

  // ---- adflow_clear_canvases ----------------------------------------------------------------------
  async function clearCanvases({ canvasIds, keepCanvasIds, confirm }) {
    if (!!canvasIds === !!keepCanvasIds) throw new ApiError('Give either canvasIds (clear these) or keepCanvasIds (clear every canvas except these).');
    const named = [...new Set(canvasIds || keepCanvasIds)].map(id => K.onScreenCanvas(id));
    const targets = canvasIds ? named : state.canvases.filter(c => !named.includes(c));
    if (!targets.length) throw new ApiError('That leaves no canvas to clear.');
    const count = targets.reduce((n, c) => n + c.elements.length, 0);
    if (confirm !== true) throw new ApiError(`Nothing was cleared. Clearing ${targets.length} canvas${targets.length === 1 ? '' : 'es'} (${count} layers) needs confirm:true — ask the user first.`);
    K.settleUserEdits();
    const report = targets.map(c => ({ canvasId: c.id, size: `${c.width}×${c.height}`, layersRemoved: c.elements.length }));
    const gone = new Set(targets.flatMap(c => c.elements.map(e => e.id)));
    targets.forEach(c => { c.elements = []; });
    state.layerSelection = (state.layerSelection || []).filter(id => !gone.has(id));
    if (gone.has(state.selectedElementId)) state.selectedElementId = null;
    if (typeof cleanupLinkGroups === 'function') cleanupLinkGroups();
    K.commitEdit();
    return {
      text: `Cleared ${count} layers from ${targets.length} canvas${targets.length === 1 ? '' : 'es'} (${report.map(r => r.size).join(', ')}). One undo step (Ctrl+Z in Adflow brings them back).`,
      structured: { cleared: report, kept: state.canvases.filter(c => !targets.includes(c)).map(c => c.id) }
    };
  }

  AdflowAPI.register({
    adflow_add_layer: addLayer,
    adflow_update_layers: updateLayers,
    adflow_delete_layers: deleteLayers,
    adflow_arrange: arrange,
    adflow_import_image: importImage,
    adflow_image: imageTool,
    adflow_animate: animate,
    adflow_move_fx: moveFx,
    adflow_brand: brand,
    adflow_clear_canvases: clearCanvases
  });
})();
