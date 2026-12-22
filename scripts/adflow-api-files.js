// ============================================================================
// AdflowAPI — project files and exports
// ============================================================================
// Agents never touch the file system here. Reading: the main process checks the
// path against the folders the user shared (Settings ▸ AI Agents) and hands the
// bytes over by token (kit.takeFile). Writing: these handlers build the bytes,
// stage them (kit.stageWrite) and return { writeFiles }; the main process checks
// every path again and writes them (electron/mcp-files.js). Each export mirrors
// the Export dialog's own code path, without its pickers, downloads or alerts.
// Definitions: scripts/mcp-tools.js. KEEP IN STEP WITH THE APP (see there).
// ============================================================================

(function () {
  const K = AdflowAPI.kit;
  const { ApiError } = K;
  const safe = (s) => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  const join = (folder, name) => (folder ? folder.replace(/[\\/]+$/, '') + '/' : '') + name;

  async function unsavedGuard(confirm, what) {
    let modified = false;
    try { modified = typeof isProjectModified === 'function' && isProjectModified(); } catch (e) { modified = false; }
    if (modified && confirm !== true) {
      throw new ApiError(`The open project "${state.projectName || 'RMIT_ad'}" has changes that are in no file; ${what} would replace it. Nothing was changed. Save it first with adflow_project_save, or call again with confirm:true once the user agreed to discard them.`);
    }
    return modified;
  }

  // ---- adflow_project_new ------------------------------------------------------------
  async function projectNew({ name, sizes, sizeLimitKb, bgColor, clickTag, confirm, from = 'empty' }) {
    if (from !== 'empty') return projectFrom({ from, name, sizes, sizeLimitKb, bgColor, clickTag, confirm });
    if (!sizes) throw new ApiError('An empty project needs sizes (or use from: "base-project" or a startup template).');
    if (bgColor !== undefined && !/^#[0-9a-f]{6}$/i.test(bgColor)) throw new ApiError('bgColor must be a hex colour like #0f172a.');
    if (clickTag !== undefined && typeof validateClickTagUrl === 'function') {
      const err = validateClickTagUrl(clickTag);
      if (err) throw new ApiError(`clickTag: ${err}`);
    }
    const list = sizes.map(s => ({ name: s.name || K.sizeName(s.width, s.height), width: s.width, height: s.height }));
    const laid = layoutCanvasBlock(list);
    if (laid && laid.fits === false) throw new ApiError('These sizes do not fit on Adflow\'s board together. Use fewer or smaller sizes.');
    const discarded = await unsavedGuard(confirm, 'a new project');
    K.settleUserEdits();
    await K.quietUi(() => createNewProject({ name, sizes: list, sizeLimitKb, bgColor, clickTag }));
    state.linkGroups = {};   // (the dialog path carries the old project's empty groups over)
    if (typeof forgetProjectFlowFile === 'function') forgetProjectFlowFile();
    history.length = 0; historyIndex = -1; pushHistory();
    render();
    return {
      text: `New project "${state.projectName}" with ${list.length} canvas${list.length === 1 ? '' : 'es'} (${state.canvases.map(c => `${c.width}×${c.height}`).join(', ')}).${discarded ? ' The previous project\'s unsaved changes were discarded (still in Adflow\'s autosave history only until the next autosave).' : ''}`,
      structured: { projectName: state.projectName, canvases: state.canvases.map(c => ({ canvasId: c.id, width: c.width, height: c.height, name: c.name })) }
    };
  }

  async function projectFrom({ from, name, sizes, sizeLimitKb, bgColor, clickTag, confirm }) {
    if (sizes) throw new ApiError('sizes are for an empty project; a base project or template brings its own sizes (change them afterwards with adflow_canvas).');
    if (bgColor !== undefined && !/^#[0-9a-f]{6}$/i.test(bgColor)) throw new ApiError('bgColor must be a hex colour like #0f172a.');
    if (clickTag !== undefined && typeof validateClickTagUrl === 'function') { const err = validateClickTagUrl(clickTag); if (err) throw new ApiError(`clickTag: ${err}`); }
    if (from === 'base-project') {
      const info = typeof getDefaultStartupInfo === 'function' ? await getDefaultStartupInfo() : { exists: false };
      if (!info.exists) throw new ApiError('There is no base project yet (save one with adflow_project_save, as:"base-project").');
    } else {
      let reg = [];
      try { reg = await (await fetch(`Startup/registry.json?t=${Date.now()}`)).json(); } catch (e) { reg = []; }
      if (!reg.some(r => r.fileName === from)) throw new ApiError(`"${from}" is not a startup template. Templates: ${reg.map(r => r.fileName).join(', ') || 'none'}; or use "empty" / "base-project".`);
    }
    const discarded = await unsavedGuard(confirm, 'a new project');
    K.settleUserEdits();
    const { messages } = await K.quietUi(async () => {
      if (from === 'base-project') await createProjectFromDefaultStartup({ name, overrides: { clickTag, sizeLimitKb, bgColor } });
      else {
        await loadStartupTemplate(from, name || undefined);
        if (clickTag) state.clickTag = clickTag;
        if (sizeLimitKb) state.adSizeLimit = sizeLimitKb;
        if (bgColor) state.defaultBg = bgColor;
      }
    });
    if (typeof forgetProjectFlowFile === 'function') forgetProjectFlowFile();
    render();
    return {
      text: `New project "${state.projectName}" from ${from === 'base-project' ? 'the base project' : from}: ${state.canvases.length} canvases (${state.canvases.map(c => `${c.width}×${c.height}`).join(', ')}), ${state.frames.length} frames.${discarded ? ' The previous project\'s unsaved changes were discarded.' : ''}`,
      structured: { projectName: state.projectName, from, canvases: state.canvases.map(c => ({ canvasId: c.id, width: c.width, height: c.height, name: c.name })), frames: state.frames.length, messages: messages.filter(Boolean).slice(0, 3) }
    };
  }

  // ---- adflow_project_open -----------------------------------------------------------
  async function projectOpen({ confirm, recent }, ctx) {
    if (recent !== undefined) {
      if (ctx && ctx.file) throw new ApiError('Give either path or recent, not both.');
      const recents = (await _idbGet('recents')) || [];
      const item = recents[recent];
      if (!item) throw new ApiError(`There is no recent project ${recent}. ${recents.length ? 'Recent: ' + recents.map((r, i) => `${i} ${r.name}`).join(', ') : 'The recent list is empty'}.`);
      const discarded = await unsavedGuard(confirm, 'opening a recent project');
      K.settleUserEdits();
      // Open Recent's own steps.
      await K.quietUi(async () => {
        await loadProjectFromState(item.stateSnapshot);
        if (item.fileHandle && /\.flow$/i.test(item.fileHandle.name || '')) await markProjectClean(item.fileHandle);
      });
      render();
      return { text: `Opened the recent project "${item.name}" (saved ${item.timestamp}): ${state.canvases.length} canvases, ${state.frames.length} frames.${discarded ? ' The previous project\'s unsaved changes were discarded.' : ''}`, structured: { projectName: state.projectName, recent } };
    }
    const discarded = await unsavedGuard(confirm, 'opening a file');
    const f = await K.takeFile(ctx);
    if (!f) throw new ApiError('Give path (a .flow file in a shared folder) or recent (an Open Recent entry).');
    K.settleUserEdits();
    const { messages } = await K.quietUi(async () => {
      try { await loadProjectFromBlob(f.bytes); }
      catch (e) { throw new ApiError(`${f.name} could not be opened: ${e && e.message ? e.message : e}`); }
    });
    if (typeof forgetProjectFlowFile === 'function') forgetProjectFlowFile();
    await markProjectClean(null);
    render();
    const tabs = typeof projectTabList === 'function' ? projectTabList(state) : [];
    return {
      text: `Opened ${f.name}: "${state.projectName}", ${state.canvases.length} canvases, ${state.frames.length} frames${tabs.length > 1 ? `, ${tabs.length} tabs` : ''}.${discarded ? ' The previous project\'s unsaved changes were discarded.' : ''}`,
      structured: { file: f.path, projectName: state.projectName, tabs: tabs.map(t => ({ id: t.id, name: t.name })), canvases: state.canvases.length, frames: state.frames.length, messages: messages.filter(Boolean) }
    };
  }

  // ---- adflow_project_save -----------------------------------------------------------
  async function projectSave({ path, overwrite, as = 'project', confirm }) {
    K.settleUserEdits();
    if (as === 'browser') {
      if (path !== undefined || overwrite !== undefined || confirm !== undefined) throw new ApiError('Save to browser keeps the project in Adflow itself: leave out path, overwrite and confirm.');
      // File ▸ Save to browser's own steps.
      if (typeof _autosaveTimer !== 'undefined' && _autosaveTimer) { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
      await writeAutosave();
      return { text: `Saved "${state.projectName}" to the browser (Adflow's own copy; not a file).`, structured: { projectName: state.projectName } };
    }
    if (as === 'base-project') {
      if (path !== undefined || overwrite !== undefined) throw new ApiError('A base project is kept inside Adflow, not in a file: leave out path and overwrite.');
      if (confirm !== true) throw new ApiError('Nothing was changed. Making this the base project replaces the one New Project starts from now; that needs confirm:true — ask the user first.');
      const meta = await saveDefaultStartupProject();
      return { text: `"${meta.name}" is now the base project New Project starts from (${meta.canvases.length} sizes, ${meta.frames} frames).`, structured: { baseProject: meta } };
    }
    if (confirm !== undefined) throw new ApiError('confirm is only for as:"base-project".');
    const template = as === 'template';
    let target = path || `${safe(state.projectName || 'RMIT_ad')}${template ? '.template' : ''}.flow`;
    if (!/\.flow$/i.test(target)) target += '.flow';
    await K.checkTargets([target], overwrite);
    if (typeof flushAutosaveNow === 'function') { try { await flushAutosaveNow(); } catch (e) { /* the file still saves */ } }
    const { blob, exportState } = await buildFlowBlob(template);
    const w = await K.stageWrite(target, blob);
    return {
      text: template ? `Saved a template of "${state.projectName}" (${Math.round(blob.size / 1024)} KB). The project's own saved state is unchanged.` : `Saved "${state.projectName}" (${Math.round(blob.size / 1024)} KB).`,
      structured: { projectName: state.projectName, template },
      writeFiles: [w],
      // A template is a different file from the project's own (as saveTemplateAsFlow).
      afterWrite: template ? undefined : { kind: 'project-saved', projectId: exportState.projectId }
    };
  }
  K.onAfterWrite('project-saved', async (info, written) => {
    if (!info || info.projectId !== state.projectId) return;   // a different project is open by now
    await markProjectClean(null);
  });

  // ---- adflow_export -----------------------------------------------------------------
  const VIDEO_FPS = [24, 30, 60];
  const GIF_FPS = [10, 20, 25, 50];

  function versionPlan(versions) {
    const dm = state.dataMerge;
    const on = !!(dm && dm.enabled && Array.isArray(dm.rows) && dm.rows.length);
    if (!versions || versions === 'none') return [{ row: dmActiveRowForOutput(), folder: '' }];
    if (!on) throw new ApiError('This tab has no data versions. Use versions:"none", or set up the data sheet with adflow_data.');
    if (versions === 'active') {
      if (dm.activeVersion == null) throw new ApiError('No version is on screen (the template is). Use versions:"none" for the template, or pick one with adflow_data action "version".');
      return [{ row: dm.activeVersion, folder: '' }];
    }
    const keyCol = (dm.keyColumn && dm.columns.includes(dm.keyColumn)) ? dm.keyColumn : dm.columns[0];
    const used = {};
    const plan = [];
    dm.rows.forEach((row, i) => {
      if (versions === 'selected' && row._selected === false) return;
      let name = safe(row[keyCol] || ('version_' + (i + 1))) || ('version_' + (i + 1));
      used[name] = (used[name] || 0) + 1;
      if (used[name] > 1) name += '_' + used[name];
      plan.push({ row: i, folder: name });
    });
    if (!plan.length) throw new ApiError('No data versions are ticked in the data panel.');
    return plan;
  }

  async function buildZip(c, row) {
    const zip = new JSZip();
    await dmRunExport(row, async () => {
      await addCanvasAssetsToZip(c, zip);
      zip.file('index.html', generateExportHTML(c, zip));
    }, row == null ? { template: true } : {});
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  }

  async function exportTool(a) {
    // Another tab (the Export dialog's Tab picker): bring it on screen for the
    // export, and put the tab the user was on back afterwards.
    if (a.tabId !== undefined && a.tabId !== K.onScreenTabId()) {
      if (!K.tabsOn() || !state.tabs.some(t => t.id === a.tabId)) throw new ApiError(`No tab "${a.tabId}".${K.tabsOn() ? ' Tabs: ' + state.tabs.map(t => `${t.id} (${t.name})`).join(', ') + '.' : ' This project has one tab.'}`);
      const back = state.activeTabId;
      switchProjectTab(a.tabId);
      try { return await exportTool({ ...a, tabId: undefined }); }
      finally { if (state.tabs.some(t => t.id === back)) switchProjectTab(back); }
    }
    const { format } = a;
    const canvases = a.canvasIds ? [...new Set(a.canvasIds)].map(id => K.onScreenCanvas(id)) : state.canvases.slice();
    if (!canvases.length) throw new ApiError('The tab on screen has no canvases.');
    const prefix = a.prefix ? safe(a.prefix) : safe(exportProjectBaseName('Ad'));
    const folder = a.folder || '';
    const plan = versionPlan(a.versions);
    if (format !== 'png' && a.frameIds) throw new ApiError('frameIds is for png.');
    if (format === 'png' && a.includeSkippedFrames) throw new ApiError('includeSkippedFrames is not for png (give frameIds; a skipped frame can be exported as a still).');
    if (a.fps !== undefined) {
      if (format === 'video' && !VIDEO_FPS.includes(a.fps)) throw new ApiError(`Video frame rates: ${VIDEO_FPS.join(', ')}.`);
      if (format === 'gif' && !GIF_FPS.includes(a.fps)) throw new ApiError(`GIF frame rates: ${GIF_FPS.join(', ')}.`);
      if (format !== 'video' && format !== 'gif') throw new ApiError('fps is for video and gif.');
    }
    if (a.bitrateMbps !== undefined && format !== 'video') throw new ApiError('bitrateMbps is for video.');
    if ((a.colors !== undefined || a.compression !== undefined) && format !== 'gif') throw new ApiError('colors and compression are for gif.');
    const frames = format === 'png' ? (a.frameIds || [state.activeFrameId]) : null;
    if (frames) frames.forEach(fid => { if (!state.frames.some(f => f.id === fid)) throw new ApiError(`No frame ${fid}. Frames: ${state.frames.map(f => f.id).join(', ')}.`); });

    // Names first, so a clash is reported before any slow work.
    const jobs = [];
    const sizeCount = {};
    canvases.forEach(c => { const k = `${c.width}x${c.height}`; sizeCount[k] = (sizeCount[k] || 0) + 1; });
    const nameFor = (c, ext, extra = '') => {
      const k = `${c.width}x${c.height}`;
      const dup = sizeCount[k] > 1 ? `_${safe(c.name || c.id)}` : '';
      return `${prefix}_${k}${dup}${extra}.${ext}`;
    };
    if (format === 'portal') {
      plan.length = 1;
      jobs.push({ path: join(folder, `${prefix}_preview.html`) });
    } else {
      plan.forEach(v => canvases.forEach(c => {
        const dir = join(folder, v.folder);
        if (format === 'png') frames.forEach(fid => jobs.push({ c, v, fid, path: join(dir, nameFor(c, 'png', frames.length > 1 || state.frames.length > 1 ? `_frame${state.frames.findIndex(f => f.id === fid) + 1}` : '')) }));
        else jobs.push({ c, v, path: join(dir, nameFor(c, format === 'zip' ? 'zip' : format === 'gif' ? 'gif' : 'mp4')) });
      }));
    }
    if (jobs.length > 500) throw new ApiError(`That is ${jobs.length} files; export at most 500 per call (fewer canvases or versions).`);
    await K.checkTargets(jobs.map(j => j.path), a.overwrite);

    const writeFiles = [];
    const report = [];
    if (a.adServer && !['zip', 'portal'].includes(format)) throw new ApiError('adServer is for zip and portal.');
    const prevSkip = state._exportIncludeSkippedFrames;
    const prevServer = typeof getExportAdServer === 'function' ? getExportAdServer() : null;
    if (a.adServer && prevServer !== null) setExportAdServer(a.adServer);
    if (a.includeSkippedFrames) state._exportIncludeSkippedFrames = true;
    K.settleUserEdits();
    try {
      const { messages } = await K.quietUi(async () => {
        if (format === 'portal') {
          // portalPackPlan: undefined = template + every row, 'selected' = template +
          // ticked rows, a number = that one row (a number that is no row = the template).
          const v = a.versions || 'none';
          const versions = v === 'all' ? undefined : v === 'selected' ? 'selected' : v === 'active' ? plan[0].row
            : (plan[0].row != null ? plan[0].row : -1);
          const built = await buildPortalPackFile(canvases, null, { versions, includeSkippedFrames: !!a.includeSkippedFrames });
          const bytes = new TextEncoder().encode(built.html);
          writeFiles.push(await K.stageWrite(jobs[0].path, bytes));
          report.push({ file: jobs[0].path, canvases: canvases.length, bytes: bytes.length });
          return;
        }
        for (const j of jobs) {
          let blob, note = '';
          if (format === 'zip') {
            blob = await buildZip(j.c, j.v.row);
            const kb = blob.size / 1024;
            const limit = state.adSizeLimit || 150;
            if (kb > limit) note = `over the ${limit} KB limit`;
          } else if (format === 'png') {
            const res = await dmRunExport(j.v.row, () => exportCanvasAsPng(j.c, { returnBlob: true, frameId: j.fid }), j.v.row == null ? { template: true } : {});
            if (!res || !res.blob) throw new ApiError(`The PNG of ${j.c.width}×${j.c.height} could not be rendered.`);
            blob = res.blob;
          } else {
            const { html, styles } = await prepareCanvasBundle(j.c, j.v.row);
            const durationSec = videoLoopDurationSec();
            const opts = { html, styles, durationSec };
            let res;
            if (format === 'video') res = await captureCanvasVideo(j.c, { ...opts, fps: a.fps || 30, bitrateMbps: a.bitrateMbps || 5 });
            else res = await captureCanvasGif(j.c, { ...opts, fps: a.fps || 20, colors: a.colors || 256, compression: a.compression || 'none' });
            if (!res || !res.blob) throw new ApiError(`The ${format} of ${j.c.width}×${j.c.height} could not be made.`);
            blob = res.blob;
            if (format === 'video' && res.ext && res.ext !== 'mp4') { j.path = j.path.replace(/\.mp4$/, '.' + res.ext); note = `${res.ext.toUpperCase()} (this system cannot encode MP4)`; }
            note = [note, `${durationSec}s, ${res.frames} frames`].filter(Boolean).join(', ');
          }
          writeFiles.push(await K.stageWrite(j.path, blob));
          report.push({ file: j.path, canvasId: j.c.id, size: `${j.c.width}×${j.c.height}`, version: j.v.row, frameId: j.fid, kb: Math.round(blob.size / 102.4) / 10, note: note || undefined });
        }
      });
      if (!writeFiles.length) throw new ApiError(`Nothing was exported. ${messages.join(' ')}`.trim());
    } finally {
      state._exportIncludeSkippedFrames = prevSkip;
      if (a.adServer && prevServer !== null) setExportAdServer(prevServer);
    }
    const over = report.filter(r => r.note && /limit/.test(r.note));
    return {
      text: `Exported ${writeFiles.length} ${format === 'portal' ? 'preview portal file' : format + ' file' + (writeFiles.length === 1 ? '' : 's')}${plan.length > 1 ? ` for ${plan.length} data versions` : ''}.${over.length ? ` ${over.length} zip${over.length === 1 ? ' is' : 's are'} over the size limit: ${over.map(r => `${r.size} (${r.kb} KB)`).join(', ')}.` : ''}`,
      structured: { files: report },
      writeFiles
    };
  }

  AdflowAPI.register({
    adflow_project_new: projectNew,
    adflow_project_open: projectOpen,
    adflow_project_save: projectSave,
    adflow_export: exportTool
  });
})();
