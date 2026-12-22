// ============================================================================
// AdflowAPI — links, Auto-Resize, Auto-Arrange and data versions
// ============================================================================
// Mirrors the Link Groups panel, the Auto-Resize / Auto-Arrange buttons and the
// Data panel. App functions that work on "the selection" or "the canvas on
// screen" are given exactly that for the call, and the user's own selection
// and canvas are put back afterwards.
// Definitions: scripts/mcp-tools.js. KEEP IN STEP WITH THE APP (see there).
// ============================================================================

(function () {
  const K = AdflowAPI.kit;
  const { ApiError } = K;

  function layerOnScreen(layerId) {
    for (const c of state.canvases) {
      const el = c.elements.find(e => e.id === layerId);
      if (el) return { c, el };
    }
    if (K.tabsOn()) {
      const rec = state.tabs.find(t => t.data && t.data.canvases.some(cv => cv.elements.some(e => e.id === layerId)));
      if (rec) throw new ApiError(`Layer ${layerId} is in the tab "${rec.name}", which is not on screen. Call adflow_switch_tab with tabId "${rec.id}" first.`);
    }
    throw new ApiError(`No layer "${layerId}" in the tab on screen. Use adflow_list_layers for layer ids.`);
  }
  const plural = (n, w, ws) => `${n} ${n === 1 ? w : (ws || w + 's')}`;

  // Run fn with the app's selection / active canvas set for it, then restore.
  async function withSelection(canvasId, ids, fn) {
    const saved = { a: state.activeCanvasId, s: state.layerSelection, e: state.selectedElementId };
    state.activeCanvasId = canvasId;
    state.layerSelection = ids.slice();
    state.selectedElementId = ids[0] || null;
    try { return await fn(); }
    finally {
      state.activeCanvasId = state.canvases.some(c => c.id === saved.a) ? saved.a : state.activeCanvasId;
      const exists = (id) => state.canvases.some(c => c.elements.some(e => e.id === id));
      state.layerSelection = (saved.s || []).filter(exists);
      state.selectedElementId = exists(saved.e) ? saved.e : null;
    }
  }
  const getGroup = (gid) => {
    const g = state.linkGroups && state.linkGroups[gid];
    if (!g) throw new ApiError(`No link group "${gid}". Link group ids are in adflow_list_layers (linkGroupId).`);
    return g;
  };
  const members = (gid) => state.canvases.flatMap(c => c.elements.filter(e => e.linkGroupId === gid).map(el => ({ c, el })));

  // ---- adflow_link -----------------------------------------------------------------
  async function link(a) {
    const { action } = a;
    const need = (k) => { if (a[k] === undefined) throw new ApiError(`${action} needs ${k}.`); return a[k]; };
    if (action === 'list') {
      const groups = Object.values(state.linkGroups || {}).filter(g => !a.groupId || g.id === a.groupId);
      if (a.groupId && !groups.length) getGroup(a.groupId);
      return {
        text: `${groups.length} link group${groups.length === 1 ? '' : 's'}.`,
        structured: { groups: groups.map(g => {
          const forced = typeof getForcedLinkSyncProps === 'function' ? getForcedLinkSyncProps(g.id) : {};
          return { groupId: g.id, name: g.name, category: g.category, liveLink: !!g.liveLink,
            syncs: Object.keys(g.syncProperties || {}).filter(k => g.syncProperties[k] || forced[k]),
            forcedByDataSlot: Object.keys(forced),
            members: members(g.id).map(m => ({ layerId: m.el.id, canvasId: m.c.id, size: `${m.c.width}×${m.c.height}` })) };
        }) }
      };
    }
    K.settleUserEdits();
    if (action === 'create') {
      const found = need('layerIds').map(layerOnScreen);
      const name = (a.name || '').trim() || (typeof baseLayerLabel === 'function' ? baseLayerLabel(found[0].el) : 'Layer') + ' Group';
      const byCat = new Map();
      found.forEach(({ el }) => {
        const cat = getElementCategory(el);
        if (!byCat.has(cat)) byCat.set(cat, []);
        byCat.get(cat).push(el);
      });
      if (!state.linkGroups) state.linkGroups = {};
      const made = [];
      byCat.forEach((els, cat) => {
        const gid = 'lg_' + uid();
        const label = els[0].isMask ? 'Mask' : cat.charAt(0).toUpperCase() + cat.slice(1);
        state.linkGroups[gid] = { id: gid, name: byCat.size > 1 ? `${name} (${label})` : name, category: cat, syncProperties: getDefaultSync(els[0]) };
        els.forEach(el => { dmMigrateSlotKey(el, gid); el.linkGroupId = gid; });
        made.push({ groupId: gid, name: state.linkGroups[gid].name, category: cat, layerIds: els.map(e => e.id) });
      });
      if (typeof cleanupLinkGroups === 'function') cleanupLinkGroups();
      K.commitEdit();
      return { text: `Created ${plural(made.length, 'link group')}: ${made.map(m => `"${m.name}" (${m.layerIds.length} ${m.category} layers)`).join(', ')}. One undo step.`, structured: { groups: made } };
    }
    if (action === 'add') {
      const gid = need('groupId'); const g = getGroup(gid);
      const found = need('layerIds').map(layerOnScreen);
      const refused = found.filter(({ el }) => !canElementJoinGroup(el, gid));
      if (refused.length) throw new ApiError(`"${g.name}" links ${g.category} layers, and a mask and the image it clips cannot share a group. These cannot join: ${refused.map(r => `${r.el.id} (${r.el.type})`).join(', ')}. Nothing was changed.`);
      found.forEach(({ el }) => { dmMigrateSlotKey(el, gid); el.linkGroupId = gid; });
      cleanupLinkGroups();
      K.commitEdit();
      return { text: `Added ${plural(found.length, 'layer')} to "${g.name}" (now ${members(gid).length} members). Use push to bring them in step. One undo step.`, structured: { groupId: gid, members: members(gid).map(m => m.el.id) } };
    }
    if (action === 'remove') {
      const found = need('layerIds').map(layerOnScreen);
      found.forEach(({ el }) => { delete el.linkGroupId; });
      cleanupLinkGroups();
      K.commitEdit();
      return { text: `Unlinked ${plural(found.length, 'layer')}. One undo step.`, structured: { unlinked: found.map(f => f.el.id) } };
    }
    if (action === 'delete-group') {
      const gid = need('groupId'); const g = getGroup(gid);
      const n = members(gid).length;
      members(gid).forEach(({ el }) => { delete el.linkGroupId; });
      delete state.linkGroups[gid];
      K.commitEdit();
      return { text: `Removed the link group "${g.name}"; its ${n} layers stay, unlinked. One undo step.`, structured: { removed: gid } };
    }
    if (action === 'push') {
      const { c, el } = layerOnScreen(need('layerId'));
      if (!el.linkGroupId || !state.linkGroups[el.linkGroupId]) throw new ApiError(`${el.id} is not in a link group.`);
      const g = state.linkGroups[el.linkGroupId];
      const others = members(el.linkGroupId).filter(m => m.el !== el);
      others.forEach(m => applyLinkSync(el, m.el, g));
      K.commitEdit();
      return { text: `Pushed ${el.id} (${c.width}×${c.height}) to ${plural(others.length, 'layer')} in "${g.name}". One undo step.`, structured: { groupId: g.id, updated: others.map(m => m.el.id) } };
    }
    if (action === 'sync') {
      const gid = need('groupId'); const g = getGroup(gid);
      const props = need('syncProperties');
      const allowed = Object.keys(getDefaultSync(members(gid)[0] ? members(gid)[0].el : { type: g.category === 'shape' ? 'rect' : g.category }));
      const wrong = Object.keys(props).filter(k => !allowed.includes(k));
      if (wrong.length) throw new ApiError(`A ${g.category} group syncs: ${allowed.join(', ')} — not ${wrong.join(', ')}.`);
      // A group whose layers are a data-version slot keeps that property synced
      // (one slot = one value per version on every size); the app forces it on.
      const forced = typeof getForcedLinkSyncProps === 'function' ? getForcedLinkSyncProps(gid) : {};
      const blocked = Object.keys(props).filter(k => props[k] === false && forced[k]);
      if (blocked.length) throw new ApiError(`"${g.name}" is a data-version slot, so ${blocked.join(', ')} always stay${blocked.length === 1 ? 's' : ''} in sync across its layers (one value per version on every size). To let the sizes differ, unbind the slot first (adflow_data action "unbind") or remove layers from the group (adflow_link action "remove").`);
      g.syncProperties = { ...(g.syncProperties || {}), ...props };
      K.commitEdit();
      return { text: `"${g.name}" now syncs: ${Object.keys(g.syncProperties).filter(k => g.syncProperties[k]).join(', ') || 'nothing'}. One undo step.`, structured: { groupId: gid, syncProperties: g.syncProperties } };
    }
    if (action === 'auto') {
      const before = JSON.stringify(state.linkGroups || {});
      const { messages } = await K.quietUi(() => K.oneStep(() => autoLinkElements(false)));
      const changed = JSON.stringify(state.linkGroups || {}) !== before;
      if (!changed) return { text: `Nothing new to link. ${messages.join(' ')}`.trim(), structured: { groups: Object.keys(state.linkGroups || {}).length } };
      K.commitEdit();
      return { text: `Auto-Link done: ${Object.keys(state.linkGroups).length} link groups in the tab. ${messages.join(' ')} One undo step.`.trim(), structured: { groups: Object.values(state.linkGroups).map(g => ({ groupId: g.id, name: g.name, members: members(g.id).length })) } };
    }
    if (action === 'rename') {
      const gid = need('groupId'); const g = getGroup(gid);
      const nn = (need('name') || '').trim();
      if (!nn) throw new ApiError('The name is empty.');
      g.name = nn;
      K.commitEdit();
      return { text: `Renamed the link group to "${nn}". One undo step.`, structured: { groupId: gid, name: nn } };
    }
    if (action === 'live') {
      const gid = need('groupId'); const g = getGroup(gid);
      const on = need('live');
      g.liveLink = on;
      // Turning it on brings the group in step at once, as the panel's switch does.
      let n = 0;
      if (on) { const m = members(gid); if (m.length > 1) m.slice(1).forEach(x => { applyLinkSync(m[0].el, x.el, g); n++; }); }
      K.commitEdit();
      return { text: `Live-Link ${on ? `on for "${g.name}" (pushed from ${members(gid)[0] ? members(gid)[0].el.id : '-'} to ${n} layers)` : `off for "${g.name}"`}. One undo step.`, structured: { groupId: gid, liveLink: on } };
    }
    if (action === 'delete-group-layers') {
      const gid = need('groupId'); const g = getGroup(gid);
      const ids = members(gid).map(m => m.el.id);
      if (a.confirm !== true) throw new ApiError(`Nothing was deleted. Deleting "${g.name}" with its ${ids.length} layers needs confirm:true — ask the user first.`);
      await K.quietUi(() => K.oneStep(() => deleteGroupAndElements(gid)), { confirm: true });
      const dm = state.dataMerge && state.dataMerge.mappings;
      if (dm) Object.keys(dm).forEach(k => { if (k.startsWith('g:' + gid + '::')) delete dm[k]; });
      K.commitEdit();
      return { text: `Deleted the link group "${g.name}" and its ${ids.length} layers. One undo step.`, structured: { deleted: ids } };
    }
    if (action === 'keep-only') {
      const found = need('layerIds').map(layerOnScreen);
      const gids = [...new Set(found.map(f => f.el.linkGroupId).filter(gid => gid && state.linkGroups[gid]))];
      if (!gids.length) throw new ApiError('None of these layers is in a link group.');
      const keep = new Set(found.map(f => f.el.id));
      const doomed = gids.flatMap(gid => members(gid).filter(m => !keep.has(m.el.id)).map(m => m.el.id));
      if (!doomed.length) throw new ApiError('Their groups have no other members.');
      if (a.confirm !== true) throw new ApiError(`Nothing was deleted. Keeping only these layers deletes ${doomed.length} other members of their link groups; that needs confirm:true — ask the user first.`);
      await K.quietUi(() => K.oneStep(async () => { for (const gid of gids) await deleteOthersInGroup(gid, [...keep]); }), { confirm: true });
      K.commitEdit();
      return { text: `Deleted ${doomed.length} other members; the kept layers are now unlinked. One undo step.`, structured: { deleted: doomed, kept: [...keep] } };
    }
    if (action === 'distribute') {
      const found = need('layerIds').map(layerOnScreen);
      const c = found[0].c;
      if (found.some(f => f.c !== c)) throw new ApiError('distribute copies layers from one canvas; these are on different canvases.');
      const targets = a.canvasIds ? [...new Set(a.canvasIds)].map(id => K.onScreenCanvas(id)) : state.canvases.filter(x => x !== c);
      if (targets.includes(c)) throw new ApiError('The source canvas cannot be a target.');
      if (!targets.length) throw new ApiError('There is no other canvas to distribute to.');
      const sel = found.map(f => f.el);
      const conflicts = targets.reduce((n, tc) => n + distributeConflictsFor(tc, sel).length, 0);
      if (conflicts && a.confirm !== true) throw new ApiError(`Nothing was changed. ${plural(conflicts, 'matching layer')} on the target canvases would be replaced; that needs confirm:true — ask the user first.`);
      const before = new Map(targets.map(tc => [tc.id, new Set(tc.elements.map(e => e.id))]));
      const counts = new Map(targets.map(tc => [tc.id, tc.elements.length]));
      // The app's own Distribute (& Link): it links the copies on the chosen canvases.
      const { result: ok, messages } = await K.quietUi(() => K.oneStep(() => withSelection(c.id, sel.map(e => e.id),
        () => distributeElements(sel, { link: !!a.link, targetIds: targets.map(t => t.id), what: 'layer' }))), { confirm: true });
      if (!ok) throw new ApiError(`Nothing was distributed. ${messages.join(' ')}`.trim());
      const groups = [];
      if (a.link) sel.forEach(src => {
        const copies = targets.map(tc => tc.elements.find(e => !before.get(tc.id).has(e.id) && e.linkGroupId && e.linkGroupId === src.linkGroupId)).filter(Boolean);
        if (copies.length) groups.push({ groupId: src.linkGroupId, layerId: src.id, copies: copies.map(cp => cp.id) });
      });
      K.commitEdit();
      const last = messages.filter(Boolean).pop() || 'Distributed.';
      return { text: `${last}${a.link ? ` Linked ${groups.reduce((n, g) => n + g.copies.length, 0)} copies with their originals.` : ''} One undo step.`, structured: { targets: targets.map(t => ({ canvasId: t.id, layersBefore: counts.get(t.id), layersAfter: t.elements.length })), replaced: conflicts, groups } };
    }
    throw new ApiError(`Unknown action ${action}.`);
  }

  // ---- adflow_auto_resize ----------------------------------------------------------------
  async function autoResize({ sourceCanvasId, targetCanvasIds, frameId, includeUnassigned, confirm }) {
    const src = K.onScreenCanvas(sourceCanvasId);
    const targets = [...new Set(targetCanvasIds)].map(id => K.onScreenCanvas(id));
    if (targets.includes(src)) throw new ApiError('The source canvas cannot also be a target.');
    if (frameId !== undefined && !state.frames.some(f => f.id === frameId)) throw new ApiError(`No frame ${frameId}. Frames: ${state.frames.map(f => f.id).join(', ')}.`);
    if (confirm !== true) throw new ApiError(`Nothing was changed. Auto-Resize replaces the layers on ${plural(targets.length, 'canvas', 'canvases')}; it needs confirm:true — ask the user first.`);
    K.settleUserEdits();
    const savedFrame = state.activeFrameId;
    if (frameId !== undefined) state.activeFrameId = frameId;
    let messages;
    try {
      ({ messages } = await K.quietUi(() => K.oneStep(() => runRuleBasedAutoResize({ sourceId: src.id, targetIds: targets.map(t => t.id), includeUnassigned: !!includeUnassigned }))));
    } finally { state.activeFrameId = savedFrame; }
    K.commitEdit();
    return {
      text: `${messages.join(' ') || 'Auto-Resize done.'} Source ${src.width}×${src.height}. One undo step.`,
      structured: { source: src.id, targets: targets.map(t => ({ canvasId: t.id, size: `${t.width}×${t.height}`, layers: t.elements.length })), messages }
    };
  }

  // ---- adflow_auto_arrange -------------------------------------------------------------------
  async function placement({ action, scope = 'project', confirm, canvasIds, layerIds }) {
    const targets = canvasIds ? [...new Set(canvasIds)].map(id => K.onScreenCanvas(id)) : state.canvases.slice();
    if (layerIds) layerIds.forEach(layerOnScreen);
    if (scope === 'global') {
      if (K.inBatch()) throw new ApiError('A global placement cannot be part of a batch (it is not undoable).');
      if (typeof placementLibraryOffered === 'function' && !placementLibraryOffered()) throw new ApiError('Remembering placements for every project is not available here.');
      if (confirm !== true) throw new ApiError('Nothing was changed. A global placement applies to every project in this Adflow, for these sizes; that needs confirm:true — ask the user first.');
    }
    K.settleUserEdits();
    // As the menus: Always Top/Bottom layers and the frame on screen's own.
    const onFrame = (el) => el.persistent !== false || el.frameId === state.activeFrameId;
    const done = [];
    for (const c of targets) {
      const els = c.elements.filter(e => onFrame(e) && (!layerIds || layerIds.includes(e.id)));
      const entries = collectPlacementEntries(els);
      let roles = Object.keys(entries);
      if (action === 'save-placement') {
        if (!roles.length) continue;
        if (scope === 'project') {
          if (!c.layoutOverrides) c.layoutOverrides = {};
          roles.forEach(r => { c.layoutOverrides[r] = pickPlacementGeom(entries[r]); });
        } else await savePlacementsToLibrary(c.width, c.height, entries);
      } else {
        if (!layerIds) roles = scope === 'project' ? Object.keys(c.layoutOverrides || {}) : roles;
        if (scope === 'project') {
          roles = roles.filter(r => c.layoutOverrides && c.layoutOverrides[r]);
          roles.forEach(r => { delete c.layoutOverrides[r]; });
          if (c.layoutOverrides && !Object.keys(c.layoutOverrides).length) delete c.layoutOverrides;
        } else {
          roles = roles.filter(r => getGlobalPlacement(c.width, c.height, r));
          if (roles.length) await forgetPlacementsFromLibrary(c.width, c.height, roles);
        }
        if (!roles.length) continue;
      }
      done.push({ canvasId: c.id, size: `${c.width}×${c.height}`, roles });
    }
    if (!done.length) throw new ApiError(action === 'save-placement' ? 'Nothing to remember: none of these layers has a role (set one with adflow_update_layers, props.role).' : 'No placement is saved for that.');
    if (scope === 'project') K.commitEdit(); else render();
    return {
      text: `${action === 'save-placement' ? 'Remembered' : 'Forgot'} ${scope === 'project' ? 'for this project' : 'for every project (this Adflow)'}: ${done.map(d => `${d.size} ${d.roles.join(', ')}`).join('; ')}.${scope === 'project' ? ' One undo step.' : ' Not an undo step.'}`,
      structured: { scope, canvases: done }
    };
  }

  async function autoArrange({ action, scope, confirm, canvasIds, layerIds }) {
    if (action === 'save-placement' || action === 'clear-placement') return placement({ action, scope, confirm, canvasIds, layerIds });
    if (scope !== undefined || confirm !== undefined) throw new ApiError('scope and confirm are for save-placement / clear-placement.');
    const targets = canvasIds ? [...new Set(canvasIds)].map(id => K.onScreenCanvas(id)) : state.canvases.slice();
    if (layerIds) layerIds.forEach(layerOnScreen);
    K.settleUserEdits();
    const before = new Map(targets.map(c => [c.id, JSON.stringify(c.elements)]));
    const { messages } = await K.quietUi(() => K.oneStep(() => targets.forEach(c => {
      if (typeof ensureRolesAssigned === 'function') ensureRolesAssigned(c);
      const ids = layerIds ? c.elements.filter(e => layerIds.includes(e.id)).map(e => e.id) : null;
      if (ids && !ids.length) return;
      // Some sizes take a second pass to settle (a layer's width depends on where
      // the first pass put another); repeat until nothing moves, at most 3 times.
      for (let pass = 0; pass < 3; pass++) {
        const was = JSON.stringify(c.elements);
        runAutoArrange(c.id, ids);
        if (JSON.stringify(c.elements) === was) break;
      }
    })));
    const changed = targets.filter(c => JSON.stringify(c.elements) !== before.get(c.id));
    K.commitEdit();
    return {
      text: changed.length
        ? `Auto-Arrange moved layers on ${changed.map(c => `${c.width}×${c.height}`).join(', ')}.${targets.length > changed.length ? ` No change on ${targets.filter(c => !changed.includes(c)).map(c => `${c.width}×${c.height}`).join(', ')} (already arranged, or no Auto-Arrange layout for that size).` : ''} One undo step.`
        : `Nothing moved (already arranged, or no Auto-Arrange layout for these sizes). ${messages.join(' ')}`.trim(),
      structured: { changed: changed.map(c => c.id), unchanged: targets.filter(c => !changed.includes(c)).map(c => c.id) }
    };
  }

  // ---- adflow_data ----------------------------------------------------------------------------
  function dmState() {
    if (!state.dataMerge) state.dataMerge = defaultTabDataMerge();
    const dm = state.dataMerge;
    if (!dm.mappings) dm.mappings = {};
    if (!dm.columns) dm.columns = [];
    if (!dm.rows) dm.rows = [];
    return dm;
  }
  const checkColumn = (dm, col) => { if (!dm.columns.includes(col)) throw new ApiError(`No column "${col}". Columns: ${dm.columns.join(', ') || '(none — import or add-column first)'}.`); return col; };
  const checkRow = (dm, r) => { if (!Number.isInteger(r) || r < 0 || r >= dm.rows.length) throw new ApiError(`No row ${r}. The sheet has ${plural(dm.rows.length, 'row')} (0–${dm.rows.length - 1}).`); return r; };
  const FIELD_OK = { text: ['text', 'button'], color: ['text', 'button', 'rect', 'circle', 'pixel'], image: ['image'], bg: [] };

  async function data(a) {
    const { action } = a;
    const need = (k) => { if (a[k] === undefined) throw new ApiError(`${action} needs ${k}.`); return a[k]; };
    const dm = dmState();
    if (action !== 'get') K.settleUserEdits();
    let text;
    if (action === 'get') {
      const limit = 200;
      return {
        text: `${dm.rows.length} rows × ${dm.columns.length} columns${dm.rows.length > limit ? ` (first ${limit} rows shown)` : ''}.`,
        structured: {
          enabled: !!dm.enabled, columns: dm.columns, keyColumn: dm.keyColumn, activeVersion: dm.activeVersion, locked: !!dm.locked,
          rows: dm.rows.slice(0, limit).map((r, i) => ({ row: i, selected: r._selected !== false, ...Object.fromEntries(dm.columns.map(c => [c, r[c] == null ? '' : String(r[c])])) })),
          bindings: Object.entries(dm.mappings).map(([k, col]) => { const [slot, field] = k.split('::'); return { slot, field, column: col }; })
        }
      };
    }
    if (action === 'import') {
      // dmImportCSV's own steps, without its Data-panel checkbox (which only
      // exists while the panel is open).
      const matrix = dmParseCSV(need('csv'));
      if (!matrix.length) throw new ApiError('No rows found in the CSV.');
      let headers;
      let body;
      if (a.noHeaders) {
        const maxCols = Math.max(...matrix.map(r => r.length));
        headers = Array.from({ length: maxCols }, (_, i) => 'Column ' + (i + 1));
        body = matrix;
      } else {
        headers = matrix[0].map(h => h.trim()).filter(h => h !== '');
        if (!headers.length) throw new ApiError('No column names in the first row (pass noHeaders:true if the first row is data).');
        if (new Set(headers).size !== headers.length) throw new ApiError('Two columns have the same name in the first row.');
        body = matrix.slice(1);
      }
      dm.columns = headers;
      dm.rows = body.map(r => { const o = { _selected: true }; headers.forEach((h, i) => { o[h] = r[i] != null ? r[i] : ''; }); return o; });
      if (!dm.keyColumn || !headers.includes(dm.keyColumn)) dm.keyColumn = headers[0] || null;
      Object.keys(dm.mappings).forEach(k => { if (!headers.includes(dm.mappings[k])) delete dm.mappings[k]; });
      dm.enabled = true;
      dm.activeVersion = dm.rows.length ? ((dm.activeVersion == null || dm.activeVersion >= dm.rows.length) ? 0 : dm.activeVersion) : null;
      dm.skipHeaders = !!a.noHeaders;
      text = `Imported ${plural(dm.rows.length, 'row')} × ${plural(dm.columns.length, 'column')} (${dm.columns.join(', ')}). Bindings to columns that no longer exist were dropped.`;
    } else if (action === 'set-cells') {
      const cells = need('cells');
      cells.forEach(cl => { checkRow(dm, cl.row); checkColumn(dm, cl.column); });
      cells.forEach(cl => { dm.rows[cl.row][cl.column] = cl.value; });
      text = `Wrote ${plural(cells.length, 'cell')}.`;
    } else if (action === 'add-row') {
      if (!dm.columns.length) throw new ApiError('The sheet has no columns yet: import CSV or add-column first.');
      const vals = a.values || {};
      Object.keys(vals).forEach(k => checkColumn(dm, k));
      dmAddRow();
      Object.assign(dm.rows[dm.rows.length - 1], vals);
      text = `Added row ${dm.rows.length - 1}.`;
    } else if (action === 'delete-rows') {
      const rows = [...new Set(need('rows'))].sort((x, y) => y - x);
      rows.forEach(r => checkRow(dm, r));
      rows.forEach(r => dmDeleteRow(r));
      if (!dm.rows.length) dm.activeVersion = null;
      text = `Deleted ${plural(rows.length, 'row')}; ${plural(dm.rows.length, 'row')} left.`;
    } else if (action === 'add-column') {
      const col = need('column').trim();
      if (!col) throw new ApiError('The column name is empty.');
      if (dm.columns.includes(col)) throw new ApiError(`A column named "${col}" already exists.`);
      dmAddColumn(col);
      text = `Added the column "${col}".`;
    } else if (action === 'rename-column') {
      checkColumn(dm, need('column'));
      const nn = need('newName').trim();
      if (!nn) throw new ApiError('newName is empty.');
      if (dm.columns.includes(nn) && nn !== a.column) throw new ApiError(`A column named "${nn}" already exists.`);
      dmRenameColumn(a.column, nn);
      text = `Renamed "${a.column}" to "${nn}" (bindings follow).`;
    } else if (action === 'delete-column') {
      const col = checkColumn(dm, need('column'));
      dm.columns = dm.columns.filter(c => c !== col);
      dm.rows.forEach(r => { delete r[col]; });
      let unbound = 0;
      Object.keys(dm.mappings).forEach(k => { if (dm.mappings[k] === col) { delete dm.mappings[k]; unbound++; } });
      if (dm.keyColumn === col) dm.keyColumn = dm.columns[0] || null;
      text = `Deleted the column "${col}"${unbound ? ` and ${plural(unbound, 'binding')} to it` : ''}.`;
    } else if (action === 'bind' || action === 'unbind') {
      const { el } = layerOnScreen(need('layerId'));
      const field = need('field');
      const fields = dmFieldsForType(el.type);
      if (!fields.includes(field)) throw new ApiError(`A ${el.type} layer's data slots are: ${fields.join(', ') || 'none'}.`);
      if (action === 'bind') {
        const col = checkColumn(dm, need('column'));
        dmToggleField(el, field, true);
        dm.mappings[dmSlotKey(el) + '::' + field] = col;
        dm.enabled = true;
        if (dm.activeVersion == null && dm.rows.length) dm.activeVersion = 0;
        text = `${el.id}'s ${field} now reads the column "${col}"${el.linkGroupId ? ' (for its whole link group)' : ''}.`;
      } else {
        dmToggleField(el, field, false);
        text = `${el.id}'s ${field} is no longer a data slot${el.linkGroupId ? ' (whole link group)' : ''}; the version on screen stays on the layer.`;
      }
    } else if (action === 'version') {
      const r = need('row');
      if (r !== -1) checkRow(dm, r);
      if (dm.locked) throw new ApiError('The version on screen is locked (the lock icon). Ask the user, then unlock it with action "lock", locked:false.');
      dm.activeVersion = r === -1 ? null : r;
      if (r !== -1) dm.enabled = true;
      // Numbered as Adflow's version list numbers them (from 1); row is the index (from 0).
      text = r === -1 ? 'Showing the template (no version).' : `Showing version ${r + 1} — ${dm.rows[r][dm.keyColumn || dm.columns[0]] || 'row ' + r} (row ${r}).`;
    } else if (action === 'select') {
      const rows = [...new Set(need('rows'))];
      rows.forEach(r => checkRow(dm, r));
      const on = need('selected');
      rows.forEach(r => { dm.rows[r]._selected = on; });
      text = `${on ? 'Ticked' : 'Unticked'} ${plural(rows.length, 'row')}; ${dm.rows.filter(r => r._selected !== false).length} of ${dm.rows.length} ticked.`;
    } else if (action === 'lock') {
      dm.locked = need('locked');
      text = dm.locked ? 'The version on screen is locked.' : 'Unlocked.';
    } else if (action === 'sort') {
      checkColumn(dm, need('column'));
      dmSortByColumn(a.column, a.direction === 'desc' ? 'desc' : 'asc');
      text = `Sorted by "${a.column}" (${a.direction === 'desc' ? 'descending' : 'ascending'}).`;
    } else if (action === 'move-row') {
      const r = checkRow(dm, need('row'));
      const to = Math.min(dm.rows.length - 1, need('index'));
      dmReorderRows(r, to > r ? to + 1 : to);
      text = `Row ${r} is now row ${to}.`;
    } else if (action === 'move-column') {
      checkColumn(dm, need('column'));
      const from = dm.columns.indexOf(a.column);
      const to = Math.min(dm.columns.length - 1, need('index'));
      dmReorderColumns(from, to > from ? to + 1 : to);
      text = `"${a.column}" is now column ${dm.columns.indexOf(a.column) + 1}.`;
    } else if (action === 'key-column') {
      dm.keyColumn = checkColumn(dm, need('column'));
      text = `Versions are now named by "${dm.keyColumn}".`;
    } else throw new ApiError(`Unknown action ${action}.`);
    K.commitEdit();
    if (typeof renderVersionSwitcher === 'function') { try { renderVersionSwitcher(); } catch (e) { /* panel closed */ } }
    return {
      text: `${text} One undo step.`,
      structured: { columns: dm.columns, rows: dm.rows.length, keyColumn: dm.keyColumn, activeVersion: dm.activeVersion, bindings: Object.keys(dm.mappings).length }
    };
  }

  AdflowAPI.register({
    adflow_link: link,
    adflow_auto_resize: autoResize,
    adflow_auto_arrange: autoArrange,
    adflow_data: data
  });
})();
