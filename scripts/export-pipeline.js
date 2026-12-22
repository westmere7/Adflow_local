// ============================================================================
// export-pipeline.js — Standard-compliant HTML5 export
// ============================================================================
// Generates self-contained ZIPs that pass HTML5 ad validation:
// inline assets (images as base64 / file:// in zip), inline @font-face for
// brand fonts, clickTag wiring, CSS keyframe animations baked from the
// app state, and a synthesized index.html shell.
//
// Public functions:
//   getRequiredFonts(canvas)              — collect Museo / Bilo / Akkurat
//                                            weights & styles in use
//   exportCanvasAsZip(canvas)             — primary HTML5 ZIP export
//   exportCanvasAsPng(canvas)             — static PNG via dom-to-image
//   clearCanvasFrame(canvas)              — strip frame-scoped elements,
//                                            used by image-export bake
//   generateExportHTML(canvas, zip?, isImageExport?) — public HTML builder
//   _generateExportHTMLRaw(...)           — internal template, the actual
//                                            string-builder doing the work
//   openExportModal()                     — Export modal (table of canvases,
//                                            individual + ZIP-all + image-set
//                                            export entry points)
//
// Loaded BEFORE script.js. Top-level event-handler attachments at the bottom
// of the file wire the Export menu items. References to script.js globals
// (state, dmBakeRow, dmRunExport, dmActiveRowForOutput, getActiveCanvas,
// elementNode, multiSelectionOverlay, openModal, showCanvasNotification, etc.)
// are call-time only — fire only when the user triggers an export.
// ============================================================================

// --- AD SERVER TARGET ---
// Which ad server the HTML5 ZIP is built for. A per-installation preference
// (localStorage, shared by index/batch/preview pages), not project content:
// a team deploys every project through the same ad server.
//   'standard' — global `clickTag` + window.open. Google CM360 / DV360 and most
//                ad servers that read a clickTag variable.
//   'adobe'    — Adobe Advertising (Creative HTML5 creative spec): the main HTML
//                loads AMOLibrary.js as the FIRST line of <head>, registers the
//                exit with amo.registerClick("clickTag", "url") in <head>, and
//                clicks go through amo.onAdClick('clickTag'). Adobe accepts only
//                JPG / PNG / SVG / GIF images, so WebP is converted at export.
// Only packaged exports (a zip passed to generateExportHTML) change; previews,
// PNG/video capture and the preview portal always use the standard build.
// Saving exports. In a browser, showSaveFilePicker where there is one (it can
// stream big zips straight to disk). In the desktop app, a plain download
// instead: the app shows the system Save dialog for it and then opens the
// folder with the file selected (electron/main.js, revealDownloadsWhenDone) —
// which it can only do for a download, never for a picker save. Project saves
// (.flow, Ctrl+S) are not exports and keep the picker, which is what lets them
// save over the same file.
const IS_DESKTOP_APP = !!(typeof window !== 'undefined' && window.adflowDesktop && window.adflowDesktop.isDesktop);
function exportUsesPicker() {
  return !!window.showSaveFilePicker && !IS_DESKTOP_APP;
}
// Revoked later rather than straight after the click: in the desktop app the Save
// dialog is still open when the click returns.
function downloadExportBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 120000);
}

// One finished export file: the save picker where the browser has one, a
// download otherwise (and always in the desktop app, which then opens its folder).
async function saveSingleExport(name, blob) {
  if (exportUsesPicker()) {
    const ext = (String(name).match(/\.([a-z0-9]+)$/i) || [])[1] || 'bin';
    try {
      const handle = await window.showSaveFilePicker({
        types: [{ description: ext.toUpperCase() + ' file', accept: { [blob.type || 'application/octet-stream']: ['.' + ext.toLowerCase()] } }],
        suggestedName: name
      });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
      console.warn('Save dialog failed, downloading instead:', e);
    }
  }
  downloadExportBlob(blob, name);
  return true;
}

// Export to a folder (desktop app only): several files go straight into a folder
// the user picks, instead of into a zip. electron/preload.js + main.js provide it.
function canExportToFolder() {
  return !!(IS_DESKTOP_APP && window.adflowDesktop && typeof window.adflowDesktop.pickExportFolder === 'function');
}
// Desktop app: where several files go — 'folder' (default) or 'zip'. Chosen in
// the Export dialog's "Several files" row, remembered, carried by settings files.
const EXPORT_MULTI_DEST_KEY = 'adflow-export-multi-dest';
function exportMultiDestination() {
  try { return localStorage.getItem(EXPORT_MULTI_DEST_KEY) === 'zip' ? 'zip' : 'folder'; } catch (e) { return 'folder'; }
}
function setExportMultiDestination(v) {
  try { localStorage.setItem(EXPORT_MULTI_DEST_KEY, v === 'zip' ? 'zip' : 'folder'); } catch (e) {}
}
// True when a multi-file export should go into a folder right now.
function exportsGoToFolder() {
  return canExportToFolder() && exportMultiDestination() === 'folder';
}
// A writer with the same two calls as ZipStreamWriter (addFile, close), so the
// all-versions export can stream into a folder file by file. null if cancelled.
async function openExportFolderWriter(title) {
  const pick = await window.adflowDesktop.pickExportFolder(title);
  if (!pick) return null;
  return {
    folder: pick.folder,
    offset: 0,
    files: 0,
    async addFile(relPath, bytes) {
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      await window.adflowDesktop.writeExportFile(pick.token, relPath, data);
      this.offset += data.byteLength;
      this.files++;
    },
    closed: false,
    async close(reveal = true) {
      if (this.closed) return;
      this.closed = true;
      await window.adflowDesktop.finishExportFolder(pick.token, reveal);
    }
  };
}

// Save a SET of export files ([{ name, blob }]; names may contain "folder/" parts).
//   one file          → saved on its own, as before
//   desktop app       → written straight into a folder you pick, which then opens
//   browser           → one zip named zipName (a browser can't write a folder)
// Returns false when the user cancelled.
async function saveExportFileSet(files, zipName, opts = {}) {
  const list = (files || []).filter(f => f && f.blob);
  if (!list.length) return false;
  if (list.length === 1 && !list[0].name.includes('/')) return saveSingleExport(list[0].name, list[0].blob);
  if (exportsGoToFolder()) {
    const writer = await openExportFolderWriter(opts.title || `Choose a folder for the ${list.length} exported files`);
    if (!writer) return false;
    try {
      for (const f of list) await writer.addFile(f.name, new Uint8Array(await f.blob.arrayBuffer()));
    } finally {
      await writer.close(true);
    }
    showCanvasNotification(`Exported ${writer.files} files to ${writer.folder}`, { type: 'success' });
    return true;
  }
  if (typeof JSZip === 'undefined') { showAdflowAlert('JSZip is not loaded.'); return false; }
  const zip = new JSZip();
  list.forEach(f => zip.file(f.name, f.blob));
  const content = await zip.generateAsync({ type: 'blob' });   // contents are already compressed (zip/png/mp4): STORE
  return saveSingleExport(zipName, content);
}

const AD_SERVER_PREF_KEY = 'adflow-ad-server';
const ADOBE_AMO_LIBRARY_URL = 'https://ads.everesttech.net/ads/static/local/AMOLibrary.js';
const ADOBE_MAX_LANDING_DOMAIN = 35;
function getExportAdServer() {
  try { return localStorage.getItem(AD_SERVER_PREF_KEY) === 'adobe' ? 'adobe' : 'standard'; }
  catch (e) { return 'standard'; }
}
function setExportAdServer(value) {
  try { localStorage.setItem(AD_SERVER_PREF_KEY, value === 'adobe' ? 'adobe' : 'standard'); } catch (e) {}
}
// Ad-server-specific clickTag rule, or null. Adobe: "The landing page domain
// and its subdomains may be no longer than 35 characters."
function adServerClickTagIssue(urlStr) {
  if (getExportAdServer() !== 'adobe' || !urlStr) return null;
  try {
    const host = new URL(urlStr).hostname;
    if (host.length > ADOBE_MAX_LANDING_DOMAIN) {
      return `Adobe: landing page domain is ${host.length} characters (max ${ADOBE_MAX_LANDING_DOMAIN})`;
    }
  } catch (e) {}
  return null;
}
// A JS string literal safe inside an inline <script>. HTML entities are NOT
// decoded in script text, so the old HTML-escaping turned "&" in a URL's query
// string into a literal "&amp;" and broke tracking parameters.
function jsStringLiteral(s) {
  // U+2028/2029 are legal in string literals since ES2019, so only "</" needs care.
  return JSON.stringify(String(s)).replace(/<\//g, '<\\/');
}

// WebP → JPEG/PNG for ad servers that reject WebP (Adobe). Filled by
// addCanvasAssetsToZip (async) and read by the synchronous HTML builder.
const exportImageTranscodes = new Map();
function exportImageNeedsTranscode(src) {
  return typeof src === 'string' && (/^data:image\/webp[;,]/i.test(src) || /\.webp(\?|$)/i.test(src));
}
async function transcodeExportImage(src) {
  if (exportImageTranscodes.has(src)) return exportImageTranscodes.get(src);
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('Could not decode image'));
    im.src = src;
  });
  const cv = document.createElement('canvas');
  cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  let hasAlpha = false;
  try {
    const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
    for (let i = 3; i < px.length; i += 4) { if (px[i] < 255) { hasAlpha = true; break; } }
  } catch (e) { hasAlpha = true; }
  // PNG keeps transparency. Opaque images go to JPEG at the best quality that
  // stays within 20% of the WebP's weight: WebP is ~30% smaller at equal
  // quality, so a fixed q0.9 JPEG could push an ad well past its KB limit
  // (a 77 KB WebP photo became 123 KB). Floor q0.7.
  let out;
  if (hasAlpha) out = cv.toDataURL('image/png');
  else {
    let srcBytes = 0;
    if (src.startsWith('data:')) srcBytes = Math.floor((src.length - src.indexOf(',') - 1) * 3 / 4);
    else { try { srcBytes = (await (await fetch(src)).blob()).size; } catch (e) {} }
    const budget = srcBytes ? srcBytes * 1.2 : Infinity;
    const bytesOf = (d) => Math.floor((d.length - d.indexOf(',') - 1) * 3 / 4);
    for (const q of [0.9, 0.86, 0.82, 0.78, 0.74, 0.7]) {
      out = cv.toDataURL('image/jpeg', q);
      if (bytesOf(out) <= budget) break;
    }
  }
  exportImageTranscodes.set(src, out);
  return out;
}

// Drop zip entries under assets/ that the finished HTML never references.
// addCanvasAssetsToZip packs ahead of the HTML build and can't know which
// files the HTML will end up using (e.g. a brand asset the builder inlines
// under another name). Ad servers reject or bill for unreferenced files —
// Adobe: "Don't include any files in the creative that the creative doesn't
// reference." Works on JSZip and on the streaming exporter's file collector.
function pruneUnreferencedZipAssets(zip, html) {
  if (!zip || typeof zip.forEach !== 'function' || typeof zip.remove !== 'function') return;
  const files = [], dirs = [];
  zip.forEach((path, entry) => {
    if (!path.startsWith('assets/')) return;
    if (entry && entry.dir) dirs.push(path); else files.push(path);
  });
  const kept = files.filter(p => html.includes(p));
  files.filter(p => !kept.includes(p)).forEach(p => zip.remove(p));
  // Deepest first, so a parent left empty by its child's removal goes too.
  dirs.sort((a, b) => b.length - a.length)
    .filter(d => !kept.some(p => p.startsWith(d)))
    .forEach(d => zip.remove(d));
}

// --- SHARED MASK & VECTOR RENDERING UTILITIES ---
function _maskRotPt(x, y, cx, cy, rotDeg) {
  if (!rotDeg) return [x, y];
  const rad = rotDeg * Math.PI / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const dx = x - cx, dy = y - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}
function _fmtMask(v) {
  if (Math.abs(v) < 0.001) return 0;
  return Math.round(v * 1000) / 1000;
}
function buildMaskClipPath(mask, image) {
  const relX = (mask.x + mask.width / 2) - (image.x + image.width / 2);
  const relY = (mask.y + mask.height / 2) - (image.y + image.height / 2);
  const mw = Math.max(1, mask.width);
  const mh = Math.max(1, mask.height);
  const tx = relX + image.width / 2 - mw / 2;
  const ty = relY + image.height / 2 - mh / 2;
  const rot = mask.rotation || 0;
  const cx = tx + mw / 2;
  const cy = ty + mh / 2;
  const f = _fmtMask;

  if (mask.type === 'rect') {
    const r = mask.radius || 0;
    if (rot === 0) {
      const right = image.width - tx - mw;
      const bottom = image.height - ty - mh;
      return `inset(${f(ty)}px ${f(right)}px ${f(bottom)}px ${f(tx)}px round ${f(r)}px)`;
    }
    const c = [
      _maskRotPt(tx, ty, cx, cy, rot),
      _maskRotPt(tx + mw, ty, cx, cy, rot),
      _maskRotPt(tx + mw, ty + mh, cx, cy, rot),
      _maskRotPt(tx, ty + mh, cx, cy, rot)
    ];
    return `polygon(${c.map(p => `${f(p[0])}px ${f(p[1])}px`).join(', ')})`;
  }

  if (mask.type === 'circle') {
    if (rot === 0 || mw === mh) {
      return `ellipse(${f(mw/2)}px ${f(mh/2)}px at ${f(cx)}px ${f(cy)}px)`;
    }
    const N = 36;
    const pts = [];
    for (let i = 0; i < N; i++) {
      const t = (i / N) * 2 * Math.PI;
      const px = cx + (mw/2) * Math.cos(t);
      const py = cy + (mh/2) * Math.sin(t);
      pts.push(_maskRotPt(px, py, cx, cy, rot));
    }
    return `polygon(${pts.map(p => `${f(p[0])}px ${f(p[1])}px`).join(', ')})`;
  }

  if (mask.type === 'pixel') {
    const sx = mw / 578.52;
    const sy = mh / 556.76;
    return `path('${_buildPixelClipPath(sx, sy, tx, ty, rot, cx, cy)}')`;
  }

  return 'none';
}

// 'Rise' entrance (v0.31.0) — shared markup builder used by the export's text
// and button branches AND the editor's hover preview, so all surfaces render
// identical animation. Each unit (letter / word / line, per el.riseSplit) sits
// inside an overflow-hidden mask and slides up from below it — Y-only motion,
// eased — staggered across el.animDuration. In letter mode the chars of each
// word are grouped in a nowrap span so text still wraps at word boundaries.
function buildRiseContentHTML(el, esc, isImageExport, opts) {
  const text = el.text || '';
  const lines = text.split('\n');
  if (isImageExport) return lines.map(l => esc(l)).join('<br/>');

  const split = el.riseSplit || 'word';
  const totalDur = el.animDuration || 1;
  const baseDelay = Number(el.animDelay || 0);
  const EASE = 'cubic-bezier(0.19, 1, 0.22, 1)';
  // Opt-in fade (el.riseFade): softens the reveal by fading each unit in as it
  // rises. Off by default so the mask reveal stays crisp — and so existing
  // Rise elements are unchanged.
  //
  // The fade is a SEPARATE composed animation, not blended into anim-rise: the
  // rise uses an expo-out curve that reaches ~80% progress in its first fifth,
  // which would snap opacity to nearly-opaque instantly (an imperceptible
  // fade). Running opacity on its own LINEAR track over the full unit duration
  // keeps the fade visible for the whole reveal.
  const fade = !!el.riseFade;
  // Direction: which edge of the mask the unit travels out from. 'up' resolves to
  // the original anim-rise + translateY(115%), so Rise elements saved before
  // directions existed are byte-identical. Lateral directions swap the axis; the
  // mask is sized to its own content on both axes, so ±115% hides the unit fully
  // either way.
  const dirSpec = (typeof riseDirSpec === 'function')
    ? riseDirSpec(el)
    : { anim: 'anim-rise', from: 'translateY(115%)' };
  const riseAnimCss = (dur, del) =>
    `${dirSpec.anim} ${dur}s ${EASE} ${del}s both` +
    (fade ? `, anim-fade-in ${dur}s linear ${del}s both` : '');

  // The mask: overflow-hidden box the unit emerges through. The small bottom
  // padding (+ negative margin so layout is unchanged) protects descenders
  // from being clipped at rest on tight line-heights; the parked transform keeps
  // the unit fully hidden through that padding before it moves.
  const MASK_STYLE = 'display:inline-block;overflow:hidden;vertical-align:bottom;padding-bottom:0.08em;margin-bottom:-0.08em;';

  if (split === 'line') {
    // Line mode groups by VISUAL (wrapped) lines, which only exist after
    // layout. Emit one mask per word with the riser parked hidden and no
    // animation; the runtime hook setupRiseLines() measures which line each
    // word landed on and starts one shared, staggered rise per line — so the
    // grouping tracks the text as it re-wraps to more or fewer lines.
    const still = (content) =>
      `<span class="rise-mask" style="${MASK_STYLE}">` +
      `<span style="display:inline-block;transform:${dirSpec.from};">${content}</span></span>`;
    const inner = lines.map(line => {
      if (!/\S/.test(line)) return esc(line);
      return line.split(/(\s+)/).map(tok => /\S/.test(tok) ? still(esc(tok)) : tok).join('');
    }).join('<br/>');
    // data-rise-anim carries the keyframe name because setupRiseLines is
    // serialized into exports and can't reach RISE_DIR_ANIMS.
    const exitAttrs = riseLineExitAttrs(el, opts, dirSpec);
    return `<span data-rise-lines="1" data-rise-dur="${totalDur}" data-rise-delay="${baseDelay}" data-rise-fade="${fade ? 1 : 0}" data-rise-anim="${dirSpec.anim}"${exitAttrs}>${inner}</span>`;
  }

  // Letter / word modes: unit count is known statically, so the stagger is
  // baked into inline animation delays (pure CSS, no runtime hook needed).
  let unitCount = 0;
  lines.forEach(l => l.split(/(\s+)/).forEach(tok => {
    if (/\S/.test(tok)) unitCount += (split === 'letter') ? [...tok].length : 1;
  }));
  unitCount = Math.max(1, unitCount);
  const step = totalDur / unitCount;
  const unitDur = Math.max(0.3, Math.round(totalDur * 0.55 * 100) / 100);

  let i = 0;
  const mask = (content) => {
    const idx = i;
    const del = (baseDelay + i * step).toFixed(3); i++;
    const exitCss = spanExitAnimCss(el, opts, idx, unitCount);
    // The .rise-mask class is the same hook Line mode uses. It costs nothing
    // here (no stylesheet matches it) and lets setupTextLineBgs find the units
    // in every split mode through one selector.
    return `<span class="rise-mask" style="${MASK_STYLE}">` +
      `<span style="display:inline-block;transform:${dirSpec.from};animation:${riseAnimCss(unitDur, del)}${exitCss};">${content}</span></span>`;
  };

  return lines.map(line => {
    if (!/\S/.test(line)) return esc(line);
    return line.split(/(\s+)/).map(tok => {
      if (!/\S/.test(tok)) return tok; // spaces flow as plain text between masks
      if (split === 'word') return mask(esc(tok));
      return `<span style="display:inline-block;white-space:nowrap;">${[...tok].map(ch => mask(esc(ch))).join('')}</span>`;
    }).join('');
  }).join('<br/>');
}

// 'Cursor' entrance (v0.44.0) — a typing caret appears first, then the text
// slides horizontally out of it: Reveal's overflow-mask trick turned sideways,
// with a visible caret bar at the reveal edge. The caret is deliberately a
// SIBLING of the mask, not inside it — it is drawn a tad taller than the text
// (top/bottom overhang) and the mask's overflow:hidden would crop exactly that
// overhang off.
//
// Whole block mode gets ONE caret spanning the block's full height, however
// many lines the text runs to. Line by line instead gives each line its own
// caret, sized to that line and cascading down the block — setupCursorLines
// clones them from the single one emitted here, so the bar's geometry is
// defined in exactly one place.
//
// Block mode is fully build-time. Anatomy:
//   wrapper  inline-block, position:relative — carries the "Center out" motion
//   mask     block, overflow:hidden — the slot the text emerges through
//   slider   inline-block, translateX(-106% -> 0) — the text strip
//   caret    absolute bar spanning the wrapper, on the text colour
//
// "Center out": the wrapper travels translateX(+53% -> 0) while the slider
// travels (-106% -> 0), both on the SAME duration/ease/delay. The mask edge
// (and caret) therefore moves left by w/2 as the glyphs move right by w/2, and
// the visible strip [wrapperX, wrapperX + w·p] stays centred on the text's
// final centre for every progress value p — one camera move, not two scales.
// Off: the wrapper holds still and only the slider moves.
//
// Line mode staggers VISUAL lines — wrapped lines count, not just typed ones.
// Those only exist after layout, so this builder just parks each word in a
// marker span (opacity 0, laid out normally) inside a [data-cursor-lines]
// wrapper carrying every parameter as data attributes; setupCursorLines
// (render-runtime.js, serialized into exports) measures the lines and builds
// each one's mask/slider/caret around them at runtime.
// A text layer's background belongs INSIDE this entrance, not outside it.
// Every other preset lets the layer's own span paint the background, but that
// span now contains the cursor's mask, so the colour would be on screen before
// its text arrived — and `box-decoration-break: clone` would collapse from one
// rectangle per line to a single block-wide one, because the span's only child
// is a lone inline-block. Painting it on the sliding strip instead keeps the
// chip travelling with its text and leaves the resting layout untouched.
// Buttons are excluded: their fill is chrome, animated by buttonChromeEntranceCSS.
function cursorOwnsTextBg(el, animType, isImageExport) {
  return animType === 'cursor' && !isImageExport && el.type === 'text' && !!el.hasBg;
}

// The text-background declaration, shared so the layer's own span and the
// Cursor Slide strip cannot drift apart.
function textBgParts(el) {
  const lr = el.bgPadL !== undefined ? el.bgPadL : 8;
  const tb = el.bgPadV !== undefined ? el.bgPadV : 4;
  const cov = el.bgCoverage !== undefined ? el.bgCoverage : 100;
  const opa = (el.bgOpacity !== undefined ? el.bgOpacity : 100) / 100;
  const rgba = hexToRgba(el.bg || '#000000', opa);
  return {
    lr, tb, cov, rgba,
    css: `background-image:linear-gradient(${rgba},${rgba});background-repeat:no-repeat;background-position:left center;background-size:${cov}% 100%;padding:${tb}px ${lr}px;`
  };
}

function buildCursorContentHTML(el, esc, isImageExport, opts) {
  const text = el.text || '';
  const lines = text.split('\n');
  if (isImageExport) return lines.map(l => esc(l)).join('<br/>');
  const ownsBg = cursorOwnsTextBg(el, 'cursor', isImageExport);
  const bg = ownsBg ? textBgParts(el) : null;

  const perLine = el.cursorSplit === 'line';
  const center = !!el.cursorCenter;
  const fade = !!el.cursorFade;
  const totalDur = el.animDuration || 1;
  const baseDelay = Number(el.animDelay || 0);
  const EASE = 'cubic-bezier(0.19, 1, 0.22, 1)'; // same expo-out as Reveal — this is its horizontal sibling

  // The caret leads: it appears and holds a beat (one blink) before the text
  // moves. The lead scales with the configured duration but is clamped so a
  // short animation still reads "caret first", and a long one doesn't stall.
  const lead = Math.min(0.4, Math.max(0.15, totalDur * 0.25));

  // The caret sits clear of the text rather than flush against it. The gap is
  // taken to the LEFT — the caret is pulled out past the mask's edge — so the
  // text's resting position is untouched. Insetting the text instead would
  // leave a stray indent behind once the caret fades, since the caret is gone
  // by the time anyone reads the ad. Both are em-based, so the gap tracks the
  // font size.
  const CARET_W = 0.085;    // em — bar thickness
  const CARET_GAP = 0.26;   // em — clear space between bar and first glyph
  const caretLeft = -(CARET_W + CARET_GAP);

  // When the caret leaves, as a fraction of the slide. Not 1.0: the slide runs
  // on a hard expo-out, which covers the last percent of its travel over the
  // final fifth of its duration — motion is imperceptible from about 0.85 in.
  // Waiting for the formal end would leave the caret sitting on text that has
  // visibly already stopped, so it goes when the movement stops reading and
  // has finished fading right as the slide formally ends.
  const CARET_SETTLE = 0.85;

  // White by default rather than currentColor: the bar reads as a UI caret
  // sitting over the artwork, not as a piece of the type. In Line by line the
  // hook clones this one caret per line, so the colour follows automatically.
  // The hex field stores with a leading '#', but accept a bare one too rather
  // than emitting `background:e61e2a`, which is silently invalid CSS.
  const rawCaretColor = String(el.cursorColor || '#ffffff').trim();
  const caretColor = /^[0-9a-f]{3,8}$/i.test(rawCaretColor) ? '#' + rawCaretColor : rawCaretColor;

  // The bar itself is optional (el.cursorShow), leaving the slide on its own —
  // Reveal's masked motion turned sideways, with nothing marking the edge. The
  // TIMING is untouched: the text still waits out the caret's lead before it
  // moves and still lands on the configured duration, so ticking the bar off
  // doesn't re-time an ad that was built around the preset's rhythm. In Line by
  // line there is simply no template for setupCursorLines to clone, which it
  // already tolerates.
  const showCaret = el.cursorShow !== false;
  const caretSpan = (animCss, dataAttr) =>
    !showCaret ? '' :
    `<span${dataAttr ? ' data-cur-caret="1"' : ''} style="position:absolute; left:${caretLeft.toFixed(3)}em; top:-0.07em; height:calc(100% + 0.14em); width:${CARET_W}em; min-width:1.5px; border-radius:0.02em; background:${caretColor}; opacity:0; pointer-events:none;${animCss ? ` animation:${animCss};` : ''}"></span>`;

  if (perLine) {
    // Parked markup for setupCursorLines. Words are inline-block so offsetTop
    // reads their visual line reliably; spaces stay as plain text nodes so the
    // copy wraps exactly as it will at rest.
    const parked = (tok) => `<span data-cur-word="1" style="display:inline-block; opacity:0;">${esc(tok)}</span>`;
    const inner = lines.map(line => {
      if (!/\S/.test(line)) return esc(line);
      return line.split(/(\s+)/).map(tok => /\S/.test(tok) ? parked(tok) : tok).join('');
    }).join('<br/>');
    // The background travels as each line's own chip, applied by the hook to
    // the slider it builds — one slider per line means one rectangle per line,
    // matching what the layer paints at rest.
    const bgAttrs = bg
      ? ` data-cur-bg="${bg.rgba}" data-cur-bg-pad-l="${bg.lr}" data-cur-bg-pad-v="${bg.tb}" data-cur-bg-cov="${bg.cov}"`
      : '';
    return `<span data-cursor-lines="1" data-cur-dur="${totalDur}" data-cur-delay="${baseDelay}"` +
      ` data-cur-lead="${lead.toFixed(3)}" data-cur-fade="${fade ? 1 : 0}" data-cur-center="${center ? 1 : 0}"` +
      `${bgAttrs}${cursorLineExitAttrs(el, opts)}` +
      ` style="display:inline-block; position:relative; max-width:100%; vertical-align:bottom;">` +
      `${inner}${caretSpan('', true)}</span>`;
  }

  const slideDur = Math.round(Math.max(0.3, totalDur - lead) * 1000) / 1000;
  const slideStart = baseDelay + lead;
  const exitCss = spanExitAnimCss(el, opts, 0, 1);
  const sliderAnims = `anim-cursor-slide ${slideDur}s ${EASE} ${slideStart.toFixed(3)}s both` +
    (fade ? `, anim-fade-in ${slideDur}s linear ${slideStart.toFixed(3)}s both` : '') + exitCss;
  const wrapAnim = center ? `animation:anim-cursor-center ${slideDur}s ${EASE} ${slideStart.toFixed(3)}s both;` : '';
  // Caret: appear at its beat (0.01s fade-in, `both` keeps it hidden through
  // the delay), one blink across the lead (fill none, so the fade-in's state
  // shows around it), then leave the instant the text lands — no beat held
  // afterwards. anim-cursor-hide is its own keyframe — anim-fade-out lives in
  // EXIT_STATIC_KEYFRAMES, which is only injected into exports that use
  // element exits.
  const caretAnims = `anim-fade-in 0.01s linear ${baseDelay.toFixed(3)}s both, ` +
    `anim-cursor-blink ${lead.toFixed(3)}s linear ${baseDelay.toFixed(3)}s, ` +
    `anim-cursor-hide 0.12s ease ${(slideStart + slideDur * CARET_SETTLE).toFixed(3)}s forwards`;
  // With a background the text is wrapped in an inline span carrying it, so
  // box-decoration-break still yields one chip per wrapped line — the whole
  // stack then slides out of the cursor together.
  const rawInner = lines.map(l => esc(l)).join('<br/>');
  const inner = bg
    ? `<span style="display:inline;${bg.css}box-decoration-break:clone;-webkit-box-decoration-break:clone;">${rawInner}</span>`
    : rawInner;
  // data-fit-ignore: these two carry the entrance transforms, and a transform
  // expands an ancestor's scrollable overflow — a wrapper parked at
  // translateX(53%) for "Center out" inflates the auto-sizer's scrollWidth
  // reading by half the text's width at EVERY candidate font size, so the fit
  // never succeeds and the text is shrunk to the search floor. adjustAutoSizes
  // neutralises them while it measures.
  return `<span data-fit-ignore="1" style="display:inline-block; position:relative; vertical-align:bottom; max-width:100%; ${wrapAnim}">` +
    `<span style="display:block; overflow:hidden; padding-bottom:0.08em; margin-bottom:-0.08em;">` +
    `<span data-fit-ignore="1" style="display:inline-block; transform:translateX(-106%); animation:${sliderAnims};">${inner}</span>` +
    `</span>` +
    caretSpan(caretAnims, false) +
    `</span>`;
}

// Cursor LINE mode's Untype-exit params — the same reason riseLineExitAttrs and
// popLineExitAttrs exist: per-line delays can't be baked before layout, so they
// travel to setupCursorLines as data attributes.
function cursorLineExitAttrs(el, opts) {
  if (!opts || !opts.includeExit) return '';
  if (typeof isSpanDrivenExit !== 'function' || typeof animOutEnabled !== 'function') return '';
  const exitType = (typeof resolveExitType === 'function') ? resolveExitType(el) : (el.exitType || 'fade-out');
  if (!animOutEnabled(el) || exitType !== 'untype') return '';
  const inDelay = (typeof animInEnabled === 'function' && animInEnabled(el)) ? Number(el.animDelay || 0) : 0;
  const start = inDelay + (el.exitStart !== undefined ? Number(el.exitStart) : 1.5);
  const total = el.exitDuration !== undefined ? Number(el.exitDuration) : 0.6;
  return ` data-cur-exit-start="${start}" data-cur-exit-dur="${total}"` +
    ` data-cur-exit-fade="${el.exitFade !== false ? 1 : 0}"`;
}

// A button's own chrome (fill + stroke) during a span-driven text entrance.
// The spans animate the LABEL only, so without this the button's background
// would pop in instantly while its text is still arriving — the chrome has to
// join the animation. Shared by the export, the timeline's playback and the
// panel's hover preview so all three agree.
//   delayOverride — hover previews pass 0 (they ignore configured delays)
// Returns '' when it shouldn't animate (Fade BG off, or a whole-element preset
// that already animates the entire button).
function buttonChromeEntranceCSS(el, animType, delayOverride) {
  const fadeBg = el.animFadeBg !== undefined ? el.animFadeBg : (el.type === 'button' ? true : !!el.animateBg);
  if (!fadeBg || !isSpanDrivenEntrance(animType)) return '';
  const delay = delayOverride !== undefined ? delayOverride : (el.animDelay || 0);
  return `anim-fade-in ${el.animDuration || 1}s ease-out ${delay}s both`;
}

// A button's chrome during a span-driven EXIT (Untype / Unreveal). Those exits
// animate the label's units only and keep the whole-button exit off, so the
// fill and stroke must leave on their own — otherwise an empty button box was
// left on screen after the text had gone. They fade across the exit (or vanish
// as it ends when Fade BG is off). '' when there is no such exit.
function buttonChromeExitCSS(el) {
  if (!el || el.type !== 'button' || typeof animOutEnabled !== 'function' || !animOutEnabled(el)) return '';
  const exitType = (typeof resolveExitType === 'function') ? resolveExitType(el) : (el.exitType || 'fade-out');
  if (!isSpanDrivenExit(exitType)) return '';
  const inDelay = (typeof animInEnabled === 'function' && animInEnabled(el)) ? Number(el.animDelay || 0) : 0;
  const start = inDelay + (el.exitStart !== undefined ? Number(el.exitStart) : 1.5);
  const total = el.exitDuration !== undefined ? Number(el.exitDuration) : 0.6;
  const fadeBg = el.animFadeBg !== undefined ? el.animFadeBg : true;
  return fadeBg
    ? `anim-fade-out ${total}s linear ${start}s forwards`
    : `anim-fade-out 0.01s linear ${(start + total).toFixed(3)}s forwards`;
}
// Entrance and exit together, for the fill and stroke of a button.
function buttonChromeAnimCSS(el, animType, withExit) {
  return [buttonChromeEntranceCSS(el, animType), withExit ? buttonChromeExitCSS(el) : ''].filter(Boolean).join(', ');
}

// Per-id @keyframes an element's animations need — i.e. the ones whose values
// are baked from element properties (slide distance, zoom origin, split angle,
// pan curve) and so can't live in the shared stylesheet. THE one place that
// decides which keyframes a preset needs: the export, the timeline's in-canvas
// playback and the panel's hover preview all emit through this, so a new preset
// added here works on every surface. See the preset registry in
// render-runtime.js for the full "adding an animation" checklist.
//   opts.isImageExport — skip motion entirely (still frames)
//   opts.includeExit   — also emit per-id EXIT keyframes (per-frame elements)
//   opts.animTypeOverride — preview a preset other than the element's own
function buildElementKeyframesCSS(el, opts = {}) {
  const isImageExport = !!opts.isImageExport;
  let out = '';
  const animType = opts.animTypeOverride !== undefined
    ? opts.animTypeOverride
    : (animInEnabled(el) ? (el.animType || 'none') : 'none');

  if (animType === 'split' && !isImageExport) {
    const fromPoly = getSplitClipPath(el.animAngle || 0);
    const fadeFrom = el.animFade !== false ? 'opacity: 0;' : '';
    const fadeTo = el.animFade !== false ? 'opacity: 1;' : '';
    out += `
  @keyframes anim-split-${el.id} {
    from { clip-path: ${fromPoly}; ${fadeFrom} }
    to { clip-path: polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%); ${fadeTo} }
  }`;
  }
  const isZoomLike = animType === 'zoom' || animType === 'zoom-in' || animType === 'pop-in';
  if (isZoomLike && !isImageExport) {
    const tempEl = { ...el };
    if (animType === 'pop-in') {
      tempEl.zoomFrom = 80;
      tempEl.animFade = true;
    } else if (animType === 'zoom-in') {
      tempEl.zoomFrom = 110;
      tempEl.animFade = true;
    }
    out += '\n' + getZoomKeyframes(tempEl);
  }
  if (animType === 'blur' && !isImageExport) {
    out += '\n' + getBlurKeyframes(el);
  }
  const isSlideLike = animType === 'slide' || animType === 'slide-up' || animType === 'slide-down' || animType === 'slide-left' || animType === 'slide-right';
  if (isSlideLike && !isImageExport) {
    const tempEl = { ...el };
    if (animType === 'slide-up') { tempEl.animDirection = 'up'; tempEl.animDistance = 20; }
    else if (animType === 'slide-down') { tempEl.animDirection = 'down'; tempEl.animDistance = 20; }
    else if (animType === 'slide-left') { tempEl.animDirection = 'left'; tempEl.animDistance = 20; }
    else if (animType === 'slide-right') { tempEl.animDirection = 'right'; tempEl.animDistance = 20; }
    out += '\n' + getSlideKeyframes(tempEl);
  }
  if (animFxEnabled(el) && el.effectType === 'pan' && !isImageExport) {
    out += '\n' + getPanKeyframesFor(el);
  }
  // Per-id EXIT keyframes — only when the element actually exits (its frame
  // transitions away). Static exit presets (fade/swipe/blur) use shared
  // keyframes and need no per-id emission.
  if (opts.includeExit && !isImageExport && animOutEnabled(el)) {
    if (el.exitType === 'slide') out += '\n' + getSlideOutKeyframes(el);
    else if (el.exitType === 'zoom') out += '\n' + getZoomOutKeyframes(el);
  }
  return out;
}

// Span markup for the text entrance presets that animate per character / word /
// line (typing, fade-typing, word-fade, rise). Single source of truth shared by
// the export's text branch, its button branch, and the editor's timeline
// playback — so a preset behaves identically everywhere. Returns null for
// presets that animate the element as a whole (the caller keeps its own
// content). `textOverride` lets callers pass dynamic-data resolved text.
// `delayOverride` (seconds) replaces the element's own animDelay — hover
// previews pass 0 so the motion starts instantly instead of making the user
// wait out a configured delay, matching how every other preset previews.
// Per-unit EXIT animation for a span-driven exit (Untype / Unreveal), or '' when
// the element has no span-driven exit or the caller didn't opt in.
//
// includeExit is opt-IN because the hover previews and the preset menus call this
// builder to show an ENTRANCE in isolation — they must not also play the exit.
// The export's per-frame renderer and the timeline's playback both pass it.
//
// Timing mirrors the wrapper exits: start = animDelay + exitStart, spread across
// exitDuration. Untype runs in REVERSE unit order (the last word/letter goes
// first, which is what "untyping" looks like); Unreveal runs forward, so the wave
// that revealed the line continues in the same direction as it tucks away.
function spanExitAnimCss(el, opts, unitIdx, unitCount) {
  if (!opts || !opts.includeExit) return '';
  if (typeof isSpanDrivenExit !== 'function' || typeof animOutEnabled !== 'function') return '';
  const exitType = (typeof resolveExitType === 'function') ? resolveExitType(el) : (el.exitType || 'fade-out');
  if (!animOutEnabled(el) || !isSpanDrivenExit(exitType)) return '';

  const inDelay = (typeof animInEnabled === 'function' && animInEnabled(el)) ? Number(el.animDelay || 0) : 0;
  const start = inDelay + (el.exitStart !== undefined ? Number(el.exitStart) : 1.5);
  const total = el.exitDuration !== undefined ? Number(el.exitDuration) : 0.6;
  const n = Math.max(1, unitCount);
  const step = total / n;
  const fadeOn = el.exitFade !== false;

  if (exitType === 'untype') {
    const del = (start + (n - 1 - unitIdx) * step).toFixed(3);
    const dur = fadeOn ? 0.3 : 0.01;   // off = each unit simply blinks out
    return `, anim-fade-out ${dur}s linear ${del}s forwards`;
  }
  // unreveal — travels back behind the mask the Reveal entrance built, the way it
  // came in (isExitAvailable guarantees the entrance IS Reveal, so a mask exists).
  const spec = (typeof riseDirSpec === 'function') ? riseDirSpec(el) : { anim: 'anim-rise' };
  const back = spec.anim === 'anim-rise' ? 'anim-unreveal-up' : spec.anim.replace('anim-rise-', 'anim-unreveal-');
  const del = (start + unitIdx * step).toFixed(3);
  const dur = Math.max(0.2, Math.round(total * 0.55 * 100) / 100);
  return `, ${back} ${dur}s cubic-bezier(0.55, 0, 0.55, 0.2) ${del}s forwards` +
    (fadeOn ? `, anim-fade-out ${dur}s linear ${del}s forwards` : '');
}

// Reveal LINE mode can't bake per-unit exit delays, because the lines only exist
// after layout — setupRiseLines discovers them and stages the reveal per line. So
// the exit travels to it as data attributes and it stages the exit the same way.
// Returns '' when there's no span-driven exit to apply.
function riseLineExitAttrs(el, opts, dirSpec) {
  if (!opts || !opts.includeExit) return '';
  if (typeof isSpanDrivenExit !== 'function' || typeof animOutEnabled !== 'function') return '';
  const exitType = (typeof resolveExitType === 'function') ? resolveExitType(el) : (el.exitType || 'fade-out');
  if (!animOutEnabled(el) || exitType !== 'unreveal') return '';
  const inDelay = (typeof animInEnabled === 'function' && animInEnabled(el)) ? Number(el.animDelay || 0) : 0;
  const start = inDelay + (el.exitStart !== undefined ? Number(el.exitStart) : 1.5);
  const total = el.exitDuration !== undefined ? Number(el.exitDuration) : 0.6;
  const back = dirSpec.anim === 'anim-rise'
    ? 'anim-unreveal-up'
    : dirSpec.anim.replace('anim-rise-', 'anim-unreveal-');
  return ` data-unrev-anim="${back}" data-unrev-start="${start}" data-unrev-dur="${total}"` +
    ` data-unrev-fade="${el.exitFade !== false ? 1 : 0}"`;
}

// Pop LINE mode's exit params, for the same reason riseLineExitAttrs exists: the
// per-line delays can't be baked before layout. Untype is the only span-driven
// exit Pop can pair with (Unreveal requires a Reveal entrance).
function popLineExitAttrs(el, opts) {
  if (!opts || !opts.includeExit) return '';
  if (typeof isSpanDrivenExit !== 'function' || typeof animOutEnabled !== 'function') return '';
  const exitType = (typeof resolveExitType === 'function') ? resolveExitType(el) : (el.exitType || 'fade-out');
  if (!animOutEnabled(el) || exitType !== 'untype') return '';
  const inDelay = (typeof animInEnabled === 'function' && animInEnabled(el)) ? Number(el.animDelay || 0) : 0;
  const start = inDelay + (el.exitStart !== undefined ? Number(el.exitStart) : 1.5);
  const total = el.exitDuration !== undefined ? Number(el.exitDuration) : 0.6;
  return ` data-pop-exit-start="${start}" data-pop-exit-dur="${total}"` +
    ` data-pop-exit-fade="${el.exitFade !== false ? 1 : 0}"`;
}

function buildTextEntranceHTML(el, esc, animType, isImageExport, textOverride, delayOverride, opts) {
  const src = (delayOverride !== undefined) ? { ...el, animDelay: delayOverride } : el;
  const text = textOverride !== undefined ? textOverride : (src.text || '');
  if (animType === 'rise') {
    return buildRiseContentHTML(textOverride !== undefined ? { ...src, text } : src, esc, isImageExport, opts);
  }
  if (animType === 'cursor') {
    return buildCursorContentHTML(textOverride !== undefined ? { ...src, text } : src, esc, isImageExport, opts);
  }
  // Typing advances by LETTER or by WORD (el.typingUnit). The legacy 'word-fade'
  // preset was exactly this with the unit forced to word, so it resolves through
  // the same path — old projects render unchanged, and there's one implementation
  // to maintain instead of two that could drift.
  if (animType === 'typing' || animType === 'fade-typing' || animType === 'word-fade') {
    const unit = (typeof typingUnitOf === 'function')
      ? typingUnitOf(src, animType)
      : (animType === 'word-fade' ? 'word' : (src.typingUnit === 'word' ? 'word' : 'letter'));
    const totalDur = src.animDuration || 1;
    // "Fade letters" off gives a hard typewriter: each unit snaps in.
    const fadeUnits = src.animFadeLetters !== false;
    const unitDur = fadeUnits ? 0.3 : 0.01;
    const baseDelay = src.animDelay || 0;

    // Tokens: characters, or words with their whitespace kept as separators so
    // the text still wraps naturally. Newlines stay hard breaks either way.
    const tokens = unit === 'word' ? text.split(/(\s+)/) : [...text];
    const isUnit = (t) => unit === 'word' ? /\S/.test(t) : t !== '\n';
    const count = tokens.filter(isUnit).length;
    // Stagger normalised to animDuration, so different data-merge rows finish on time.
    const step = totalDur / Math.max(1, count);
    let idx = 0;
    return tokens.map((t) => {
      if (t === '\n') return '<br/>';
      if (!isUnit(t)) return unit === 'word' ? t.replace(/\n/g, '<br/>') : t;
      const del = (Number(baseDelay) + idx * step).toFixed(3);
      idx++;
      const content = (unit === 'letter' && t === ' ') ? ' ' : esc(t);
      // Words need inline-block so they animate as one box; letters must stay
      // inline or they'd break kerning and wrapping mid-word.
      const box = unit === 'word' ? 'display:inline-block; ' : '';
      const exitCss = spanExitAnimCss(src, opts, idx - 1, count);
      const animStyle = isImageExport ? '' : `opacity:0; ${box}animation: anim-fade-in ${unitDur}s linear ${del}s both${exitCss};`;
      return `<span style="${animStyle}">${content}</span>`;
    }).join('');
  }
  // Word Pop — each word scales up from 0.72 with an overshoot curve, so it
  // reads as a sequence of discrete beats rather than a smooth reveal.
  if (animType === 'word-pop') {
    const words = text.split(/(\s+)/);
    const nonSpas = words.filter(w => /\S/.test(w));
    const totalDur = src.animDuration || 1;
    const wordDur = 0.42;
    const baseDelay = src.animDelay || 0;

    // LINE mode: visual lines only exist after layout, so emit the words parked
    // (opacity 0, no animation) inside a marker and let setupPopLines group them
    // by the line they actually landed on and stage one pop per line. Same trick
    // as Reveal's line mode, minus the mask.
    const popUnit = (typeof popUnitOf === 'function') ? popUnitOf(src) : (src.popUnit === 'line' ? 'line' : 'word');
    if (popUnit === 'line' && !isImageExport) {
      const inner = words.map(w => {
        if (w === '\n') return '<br/>';
        if (/\s+/.test(w)) return w.replace(/\n/g, '<br/>');
        return `<span data-pop-word="1" style="opacity:0; display:inline-block;">${esc(w)}</span>`;
      }).join('');
      return `<span data-pop-lines="1" data-pop-dur="${totalDur}" data-pop-delay="${baseDelay}"` +
        `${popLineExitAttrs(src, opts)}>${inner}</span>`;
    }

    // Stagger normalised to animDuration, so a 3-word row and a 12-word row from
    // the same data sheet both finish on time.
    const wordDelay = totalDur / Math.max(1, nonSpas.length);
    // Overshoot ease: scale passes 1 and settles back — that's the "pop". Kept
    // brief so it never eats into the ad's 1–3s read window.
    const POP_EASE = 'cubic-bezier(0.34, 1.56, 0.64, 1)';
    let wordIdx = 0;
    return words.map(w => {
      if (w === '\n') return '<br/>';
      if (/\s+/.test(w)) return w.replace(/\n/g, '<br/>');
      const del = (Number(baseDelay) + wordIdx * wordDelay).toFixed(3);
      wordIdx++;
      const exitCss = spanExitAnimCss(src, opts, wordIdx - 1, nonSpas.length);
      const animStyle = isImageExport
        ? ''
        : `opacity:0; display:inline-block; animation: anim-word-pop ${wordDur}s ${POP_EASE} ${del}s both${exitCss};`;
      // data-pop-word is Line mode's marker; carrying it in Word mode too gives
      // setupTextLineBgs one selector for both. setupPopLines only ever runs on
      // a [data-pop-lines] wrapper, which Word mode does not emit, so the extra
      // attribute cannot pull these spans into the line staging.
      return `<span data-pop-word="1" style="${animStyle}">${esc(w)}</span>`;
    }).join('');
  }
  return null;
}

function generateMaskClipPathKeyframes(mask, image, presetOverride) {
  const animType = presetOverride || mask.animType || 'none';
  if (animType === 'none') return null;

  const isSlideLike = ['slide', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'pop-in', 'zoom-in', 'zoom'].includes(animType);
  const isOtherSupported = ['fade-in', 'fade', 'blur', 'swipe', 'swipe-up', 'swipe-down', 'swipe-left', 'swipe-right', 'split'].includes(animType);
  if (!isSlideLike && !isOtherSupported) return null;

  const relX = (mask.x + mask.width / 2) - (image.x + image.width / 2);
  const relY = (mask.y + mask.height / 2) - (image.y + image.height / 2);
  const mw = Math.max(1, mask.width);
  const mh = Math.max(1, mask.height);
  const tx = relX + image.width / 2 - mw / 2;
  const ty = relY + image.height / 2 - mh / 2;
  const rot = mask.rotation || 0;
  const cx = tx + mw / 2;
  const cy = ty + mh / 2;
  const f = _fmtMask;

  if (animType === 'fade-in' || animType === 'fade') {
    const cp = buildMaskClipPath(mask, image);
    const animName = `mask-anim-${mask.id}-${animType}`;
    const dur = mask.animDuration || 1;
    const del = mask.animDelay || 0;
    return {
      name: animName,
      keyframes: `@keyframes ${animName} {
        from { opacity: 0; clip-path: ${cp}; -webkit-clip-path: ${cp}; }
        to { opacity: 1; clip-path: ${cp}; -webkit-clip-path: ${cp}; }
      }`,
      animationCss: `${animName} ${dur}s ease-out ${del}s both`
    };
  }

  if (animType === 'blur') {
    const cp = buildMaskClipPath(mask, image);
    const animName = `mask-anim-${mask.id}-${animType}`;
    const dur = mask.animDuration || 1;
    const del = mask.animDelay || 0;
    const blurAmount = mask.animBlurAmount !== undefined ? mask.animBlurAmount : 20;
    const fade = mask.animFade !== false;
    const fromOpacity = fade ? 'opacity: 0;' : '';
    const toOpacity = fade ? 'opacity: 1;' : '';
    return {
      name: animName,
      keyframes: `@keyframes ${animName} {
        from { filter: blur(${blurAmount}px); ${fromOpacity} clip-path: ${cp}; -webkit-clip-path: ${cp}; }
        to { filter: blur(0px); ${toOpacity} clip-path: ${cp}; -webkit-clip-path: ${cp}; }
      }`,
      animationCss: `${animName} ${dur}s ease-out ${del}s both`
    };
  }

  const isSwipe = animType.startsWith('swipe') || animType === 'swipe';
  const isSplit = animType === 'split';

  if ((isSwipe || isSplit) && mask.type !== 'pixel') {
    function getPts() {
      if (mask.type === 'circle') {
        const N = 36;
        const pts = [];
        for (let i = 0; i < N; i++) {
          const t = (i / N) * 2 * Math.PI;
          const px = cx + (mw/2) * Math.cos(t);
          const py = cy + (mh/2) * Math.sin(t);
          pts.push(_maskRotPt(px, py, cx, cy, rot));
        }
        return pts;
      } else {
        return [
          _maskRotPt(tx, ty, cx, cy, rot),
          _maskRotPt(tx + mw, ty, cx, cy, rot),
          _maskRotPt(tx + mw, ty + mh, cx, cy, rot),
          _maskRotPt(tx, ty + mh, cx, cy, rot)
        ];
      }
    }

    const pts = getPts();
    const xs = pts.map(p => p[0]);
    const ys = pts.map(p => p[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    let fromPts = [];

    if (isSwipe) {
      let dir = 'left';
      if (animType.startsWith('swipe-')) {
        dir = animType.replace('swipe-', '');
      } else {
        dir = mask.animDirection || 'left';
      }

      if (dir === 'left') {
        fromPts = pts.map(p => [maxX, p[1]]);
      } else if (dir === 'right') {
        fromPts = pts.map(p => [minX, p[1]]);
      } else if (dir === 'up') {
        fromPts = pts.map(p => [p[0], maxY]);
      } else if (dir === 'down') {
        fromPts = pts.map(p => [p[0], minY]);
      }
    } else if (isSplit) {
      const theta = (mask.animAngle || 0) * Math.PI / 180;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      fromPts = pts.map(p => {
        const dx = p[0] - cx;
        const dy = p[1] - cy;
        const d = dx * cos + dy * sin;
        const px = cx + d * cos;
        const py = cy + d * sin;
        return [px, py];
      });
    }

    const cpFrom = `polygon(${fromPts.map(p => `${f(p[0])}px ${f(p[1])}px`).join(', ')})`;
    const cpTo = `polygon(${pts.map(p => `${f(p[0])}px ${f(p[1])}px`).join(', ')})`;
    
    const animName = `mask-anim-${mask.id}-${animType}`;
    const dur = mask.animDuration || 1;
    const del = mask.animDelay || 0;
    const fade = mask.animFade !== false;
    const fromOpacity = fade ? 'opacity: 0;' : '';
    const toOpacity = fade ? 'opacity: 1;' : '';
    
    return {
      name: animName,
      keyframes: `@keyframes ${animName} {
        from { ${fromOpacity} clip-path: ${cpFrom}; -webkit-clip-path: ${cpFrom}; }
        to { ${toOpacity} clip-path: ${cpTo}; -webkit-clip-path: ${cpTo}; }
      }`,
      animationCss: `${animName} ${dur}s ease-out ${del}s both`
    };
  }

  if ((isSwipe || isSplit) && mask.type === 'pixel') {
    const cp = buildMaskClipPath(mask, image);
    const animName = `mask-anim-${mask.id}-${animType}`;
    const dur = mask.animDuration || 1;
    const del = mask.animDelay || 0;
    return {
      name: animName,
      keyframes: `@keyframes ${animName} {
        from { opacity: 0; clip-path: ${cp}; -webkit-clip-path: ${cp}; }
        to { opacity: 1; clip-path: ${cp}; -webkit-clip-path: ${cp}; }
      }`,
      animationCss: `${animName} ${dur}s ease-out ${del}s both`
    };
  }

  const fromMask = JSON.parse(JSON.stringify(mask));
  
  let zf = 0.8;
  if (animType === 'pop-in') {
    zf = 0.8;
  } else if (animType === 'zoom-in') {
    zf = 1.1;
  } else if (animType === 'zoom') {
    zf = mask.zoomFrom !== undefined ? mask.zoomFrom / 100 : 0.8;
  }

  const isSlide = animType === 'slide' || animType === 'slide-up' || animType === 'slide-down' || animType === 'slide-left' || animType === 'slide-right';
  let slideDir = 'up';
  if (isSlide) {
    slideDir = mask.animDirection || 'up';
    if (slideDir === 'closest') {
      let parentCanvas = null;
      if (typeof state !== 'undefined' && state.canvases) {
        parentCanvas = state.canvases.find(c => c.elements && c.elements.some(e => e.id === mask.id));
      }
      if (parentCanvas) {
        const w = mask.width || 0;
        const h = mask.height || 0;
        const cx_val = mask.x + w / 2;
        const cy_val = mask.y + h / 2;
        const distLeft = cx_val;
        const distRight = parentCanvas.width - cx_val;
        const distTop = cy_val;
        const distBottom = parentCanvas.height - cy_val;
        const minDist = Math.min(distLeft, distRight, distTop, distBottom);
        if (minDist === distLeft) slideDir = 'right';
        else if (minDist === distRight) slideDir = 'left';
        else if (minDist === distTop) slideDir = 'down';
        else slideDir = 'up';
      } else {
        slideDir = 'up';
      }
    }
  }

  if (isSlide) {
    const dir = slideDir;
    const dist = mask.animDistance !== undefined ? mask.animDistance : (animType.startsWith('slide-') ? 20 : 100);
    const rOffset = mask.animRotateOffset !== undefined ? mask.animRotateOffset : 0;
    if (dir === 'up') fromMask.y += dist;
    else if (dir === 'down') fromMask.y -= dist;
    else if (dir === 'left') fromMask.x += dist;
    else if (dir === 'right') fromMask.x -= dist;
    fromMask.rotation = (fromMask.rotation || 0) + rOffset;
  } else if (animType === 'zoom' || animType === 'pop-in' || animType === 'zoom-in') {
    const cx_val = mask.x + mask.width / 2;
    const cy_val = mask.y + mask.height / 2;
    fromMask.width = Math.max(1, fromMask.width * zf);
    fromMask.height = Math.max(1, fromMask.height * zf);
    fromMask.x = cx_val - fromMask.width / 2;
    fromMask.y = cy_val - fromMask.height / 2;
    if (fromMask.radius) fromMask.radius *= zf;
  }

  const animName = `mask-anim-${mask.id}-${animType}`;
  const dur = mask.animDuration || 1;
  const del = mask.animDelay || 0;
  const timing = mask.animBounce ? 'linear' : 'ease-out';

  if (isSlide && mask.animBounce) {
    const dir = slideDir;
    const dist = mask.animDistance !== undefined ? mask.animDistance : (animType.startsWith('slide-') ? 20 : 100);
    const rOffset = mask.animRotateOffset !== undefined ? mask.animRotateOffset : 0;
    const d = 4.0;
    const f_val = 2.0;
    let keyframeSteps = [];
    
    for (let pct = 0; pct <= 100; pct += 5) {
      const t = pct / 100;
      const x = Math.exp(-d * t) * Math.cos(2 * Math.PI * f_val * t);
      const currentDist = dist * x;
      const currentRot = rOffset * x;
      
      const stepMask = JSON.parse(JSON.stringify(mask));
      if (dir === 'up') stepMask.y += currentDist;
      else if (dir === 'down') stepMask.y -= currentDist;
      else if (dir === 'left') stepMask.x += currentDist;
      else if (dir === 'right') stepMask.x -= currentDist;
      stepMask.rotation = (stepMask.rotation || 0) + currentRot;
      
      const cp = buildMaskClipPath(stepMask, image);
      keyframeSteps.push(`      ${pct}% { clip-path: ${cp}; -webkit-clip-path: ${cp}; }`);
    }

    return {
      name: animName,
      keyframes: `@keyframes ${animName} {\n${keyframeSteps.join('\n')}\n    }`,
      animationCss: `${animName} ${dur}s ${timing} ${del}s both`
    };
  }

  if ((animType === 'zoom' || animType === 'pop-in' || animType === 'zoom-in') && mask.animBounce) {
    const d = 4.0;
    const f_val = 2.0;
    let keyframeSteps = [];
    
    for (let pct = 0; pct <= 100; pct += 5) {
      const t = pct / 100;
      const x = Math.exp(-d * t) * Math.cos(2 * Math.PI * f_val * t);
      const s = (1.0 + (zf - 1.0) * x);
      
      const stepMask = JSON.parse(JSON.stringify(mask));
      const cx_val = mask.x + mask.width / 2;
      const cy_val = mask.y + mask.height / 2;
      stepMask.width = Math.max(1, stepMask.width * s);
      stepMask.height = Math.max(1, stepMask.height * s);
      stepMask.x = cx_val - stepMask.width / 2;
      stepMask.y = cy_val - stepMask.height / 2;
      if (stepMask.radius) stepMask.radius *= s;
      const cp = buildMaskClipPath(stepMask, image);
      keyframeSteps.push(`      ${pct}% { clip-path: ${cp}; -webkit-clip-path: ${cp}; }`);
    }

    return {
      name: animName,
      keyframes: `@keyframes ${animName} {\n${keyframeSteps.join('\n')}\n    }`,
      animationCss: `${animName} ${dur}s ${timing} ${del}s both`
    };
  } else {
    const cpFrom = buildMaskClipPath(fromMask, image);
    const cpTo = buildMaskClipPath(mask, image);
    return {
      name: animName,
      keyframes: `@keyframes ${animName} { from { clip-path: ${cpFrom}; -webkit-clip-path: ${cpFrom}; } to { clip-path: ${cpTo}; -webkit-clip-path: ${cpTo}; } }`,
      animationCss: `${animName} ${dur}s ${timing} ${del}s both`
    };
  }
}

function _buildPixelClipPath(sx, sy, tx, ty, rot, cx, cy) {
  const f = _fmtMask;
  if (!rot) {
    return [
      `M${f(290.78 * sx + tx)},${f(0 * sy + ty)}`,
      `h${f(-74.15 * sx)}`,
      `v${f(60.23 * sy)}`,
      `h${f(-123.75 * sx)}`,
      `v${f(125.78 * sy)}`,
      `H${f(0 * sx + tx)}`,
      `v${f(184.74 * sy)}`,
      `h${f(92.88 * sx)}`,
      `v${f(125.78 * sy)}`,
      `h${f(123.5 * sx)}`,
      `v${f(60.23 * sy)}`,
      `h${f(65.55 * sx)}`,
      `c${f(152.85 * sx)},${f(0)},${f(287.74 * sx)},${f(-123.5 * sy)},${f(287.74 * sx)},${f(-277.62 * sy)}`,
      `S${f(444.14 * sx + tx)},${f(0 * sy + ty)},${f(290.78 * sx + tx)},${f(0 * sy + ty)}`,
      'Z'
    ].join(' ');
  }
  let x = 290.78 * sx + tx, y = 0 * sy + ty;
  const out = [];
  const rot1 = (px, py) => _maskRotPt(px, py, cx, cy, rot);
  const emitL = (nx, ny) => {
    x = nx; y = ny;
    const [rx, ry] = rot1(x, y);
    out.push(`L${f(rx)},${f(ry)}`);
  };
  const [m0x, m0y] = rot1(x, y);
  out.push(`M${f(m0x)},${f(m0y)}`);
  emitL(x + -74.15 * sx, y);
  emitL(x, y + 60.23 * sy);
  emitL(x + -123.75 * sx, y);
  emitL(x, y + 125.78 * sy);
  emitL(0 * sx + tx, y);
  emitL(x, y + 184.74 * sy);
  emitL(x + 92.88 * sx, y);
  emitL(x, y + 125.78 * sy);
  emitL(x + 123.5 * sx, y);
  emitL(x, y + 60.23 * sy);
  emitL(x + 65.55 * sx, y);
  const cp1 = rot1(x + 152.85 * sx, y + 0 * sy);
  const cp2 = rot1(x + 287.74 * sx, y + -123.5 * sy);
  const endC = rot1(x + 287.74 * sx, y + -277.62 * sy);
  x += 287.74 * sx; y += -277.62 * sy;
  out.push(`C${f(cp1[0])},${f(cp1[1])},${f(cp2[0])},${f(cp2[1])},${f(endC[0])},${f(endC[1])}`);
  const cp1S = [2 * endC[0] - cp2[0], 2 * endC[1] - cp2[1]];
  const cp2S = rot1(444.14 * sx + tx, 0 * sy + ty);
  const endS = rot1(290.78 * sx + tx, 0 * sy + ty);
  out.push(`C${f(cp1S[0])},${f(cp1S[1])},${f(cp2S[0])},${f(cp2S[1])},${f(endS[0])},${f(endS[1])}`);
  out.push('Z');
  return out.join(' ');
}

// Helper to get standard CSS transform-origin value from zoomAnchor name
function getTransformOriginValue(anchor) {
  switch (anchor) {
    case 'top-left': return 'left top';
    case 'top-center': return 'center top';
    case 'top-right': return 'right top';
    case 'middle-left': return 'left center';
    case 'center': return 'center center';
    case 'middle-right': return 'right center';
    case 'bottom-left': return 'left bottom';
    case 'bottom-center': return 'center bottom';
    case 'bottom-right': return 'right bottom';
    default: return 'center center';
  }
}

// Helper to calculate the collapsed starting polygon coordinates for a split reveal
// along a line passing through the center of the element at a given angle.
function getSplitClipPath(angleDeg) {
  const theta = (angleDeg || 0) * Math.PI / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  
  const corners = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 }
  ];
  
  const projected = corners.map(pt => {
    const dx = pt.x - 50;
    const dy = pt.y - 50;
    const d = dx * cos + dy * sin;
    const px = 50 + d * cos;
    const py = 50 + d * sin;
    return `${px.toFixed(2)}% ${py.toFixed(2)}%`;
  });
  
  return `polygon(${projected.join(', ')})`;
}

// Move effect's Target zoom (%) as a scale factor. 100% (or unset) = no zoom.
function panZoomFactor(el) {
  const z = Number(el.panZoom);
  return (Number.isFinite(z) && z > 0) ? z / 100 : 1;
}

// Helper to calculate the keyframes for a curved motion path Move effect
function getPanCurveKeyframes(el) {
  const px = el.panFromX !== undefined ? el.panFromX : 0;
  const py = el.panFromY !== undefined ? el.panFromY : -50;
  const rot = el.panRotate !== undefined ? el.panRotate : 0;
  const opStart = el.panFade ? 0 : 1;
  const zoom = panZoomFactor(el);
  const animName = `eff-pan-${el.id}`;

  const angle = (el.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const ease = el.effEase !== false;
  const towards = !!el.panTowards;

  let steps = [];
  for (let i = 0; i <= 20; i++) {
    let t = i / 20;
    if (ease) {
      t = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    }
    const pct = i * 5;
    const factor = towards ? t : (1 - t);
    const bx = factor * px;
    const by = factor * py;
    const r = (1 - t) * rot;
    const o = (1 - t) * opStart + t * 1.0;
    // Target zoom: 100% at the start of the move, the target at the end.
    const s = 1 + (zoom - 1) * t;

    const bxLocal = bx * cos + by * sin;
    const byLocal = -bx * sin + by * cos;

    steps.push(`      ${pct}% { translate: ${bxLocal.toFixed(1)}px ${byLocal.toFixed(1)}px; rotate: ${r.toFixed(1)}deg; opacity: ${o.toFixed(2)}; scale: ${s.toFixed(4)}; }`);
  }

  return `@keyframes ${animName} {\n${steps.join('\n')}\n    }`;
}

// ---- Move FX: multi-segment keyframes (see the model in render-runtime.js) ----

// CSS timing for each segment easing. Bounce has none: it is sampled instead.
const PAN_SEG_TIMING = {
  linear: 'linear',
  in: 'cubic-bezier(0.42, 0, 1, 1)',
  out: 'cubic-bezier(0, 0, 0.58, 1)',
  inout: 'cubic-bezier(0.42, 0, 0.58, 1)'
};

// Damped spring from 0 to 1: one overshoot (~18%) and a small undershoot, then
// it settles exactly on 1. Same family as the Zoom entrance's Bounce.
function panBounceProgress(s) {
  const d = 5, f = 1.5;
  const end = 1 - Math.exp(-d) * Math.cos(2 * Math.PI * f);
  return (1 - Math.exp(-d * s) * Math.cos(2 * Math.PI * f * s)) / end;
}

// The move as a list of samples in travel order: { t (0..1 of the whole move),
// x, y (canvas-space offsets from the layout position), look: { r °, o 0..1,
// s factor }, tf (CSS timing to the next sample, or null on the last) }.
// Ordinary easings need one sample per step boundary (the timing function
// eases position and look together); Bounce legs are sampled, so position,
// scale, rotation and opacity all spring with the same curve.
function panSegmentSamples(el) {
  const segs = panSegments(el);
  const pts = panPathPoints(el);
  const lks = panPathLooks(el);
  const towards = !!el.panTowards;
  const total = segs.reduce((a, s) => a + s.dur + s.stay, 0) || 1;
  const look = (l) => ({ r: l.r, o: l.o / 100, s: l.s / 100 });
  const mix = (a, b, p) => a + (b - a) * p;
  const out = [];
  let tAcc = 0;
  // A stay: park at path point p (position and look unchanged) for `secs`.
  const hold = (p, secs) => {
    out.push({ t: tAcc / total, x: pts[p].x, y: pts[p].y, look: look(lks[p]), tf: 'linear' });
    tAcc += secs;
  };
  segs.forEach((s, i) => {
    // Step i's waypoint is path point i (Towards OFF: it's where leg i starts,
    // so the stay comes first) or path point i + 1 (ON: where leg i ends, so
    // the stay comes after the transition).
    if (!towards && s.stay > 0) hold(i, s.stay);
    const a = pts[i], b = pts[i + 1];
    const la = lks[i], lb = lks[i + 1];
    if (s.ease === 'bounce') {
      const N = 16;
      for (let k = 0; k < N; k++) {
        const p = panBounceProgress(k / N);
        out.push({
          t: (tAcc + s.dur * k / N) / total, x: mix(a.x, b.x, p), y: mix(a.y, b.y, p),
          look: { r: mix(la.r, lb.r, p), o: Math.min(1, Math.max(0, mix(la.o, lb.o, p) / 100)), s: Math.max(0.01, mix(la.s, lb.s, p) / 100) },
          tf: 'linear'
        });
      }
    } else {
      out.push({ t: tAcc / total, x: a.x, y: a.y, look: look(la), tf: PAN_SEG_TIMING[s.ease] || PAN_SEG_TIMING.inout });
    }
    tAcc += s.dur;
    if (towards && s.stay > 0) hold(i + 1, s.stay);
  });
  const last = pts[pts.length - 1];
  out.push({ t: 1, x: last.x, y: last.y, look: look(lks[lks.length - 1]), tf: null });
  return out;
}

// Single-segment move as samples — the same 21 eased steps getPanCurveKeyframes
// writes, so masked images can replay it (see getPanInverseKeyframes).
function panSingleSamples(el) {
  const px = el.panFromX !== undefined ? el.panFromX : 0;
  const py = el.panFromY !== undefined ? el.panFromY : -50;
  const ease = el.effEase !== false;
  const towards = !!el.panTowards;
  const out = [];
  for (let i = 0; i <= 20; i++) {
    let t = i / 20;
    if (ease) t = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const factor = towards ? t : (1 - t);
    // Rotation, fade and zoom follow the eased progress here, as in the original.
    out.push({ t: i / 20, prog: t, x: factor * px, y: factor * py, tf: i < 20 ? 'linear' : null });
  }
  return out;
}

// Look (rotation °, opacity 0..1, scale factor) at a sample. Multi-segment
// samples carry their own (per-step look); single-move samples derive it from
// the whole-move Rot. offset / Fade / Target zoom over the eased progress.
function panLookAt(el, sample) {
  if (sample.look) return sample.look;
  const u = sample.prog !== undefined ? sample.prog : sample.t;
  const rot = el.panRotate !== undefined ? el.panRotate : 0;
  const opStart = el.panFade ? 0 : 1;
  const zoom = panZoomFactor(el);
  return { r: (1 - u) * rot, o: (1 - u) * opStart + u, s: 1 + (zoom - 1) * u };
}

const panPct = (t) => `${Number((t * 100).toFixed(3))}%`;

// Per-layer keyframes for a multi-segment Move.
function getPanSegmentKeyframes(el) {
  const angle = (el.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const lines = panSegmentSamples(el).map(p => {
    const { r, o, s } = panLookAt(el, p);
    const lx = p.x * cos + p.y * sin;
    const ly = -p.x * sin + p.y * cos;
    const tf = p.tf ? ` animation-timing-function: ${p.tf};` : '';
    return `      ${panPct(p.t)} { translate: ${lx.toFixed(1)}px ${ly.toFixed(1)}px; rotate: ${r.toFixed(1)}deg; opacity: ${o.toFixed(2)}; scale: ${s.toFixed(4)};${tf} }`;
  });
  return `@keyframes eff-pan-${el.id} {\n${lines.join('\n')}\n    }`;
}

// The Move keyframes a layer needs, whichever mode it is in.
function getPanKeyframesFor(el) {
  return panMultiActive(el) ? getPanSegmentKeyframes(el) : getPanCurveKeyframes(el);
}

// Inverse keyframes for the image under a moving mask: the exact path played
// backwards, so the picture stays still while the mask window travels. The
// image's own rotation comes in through --pan-ic / --pan-is (cos / sin), set by
// getInverseElementAnimationCSS, so one set of keyframes serves any image.
function getPanInverseKeyframes(el) {
  const samples = panMultiActive(el) ? panSegmentSamples(el) : panSingleSamples(el);
  const lines = samples.map(p => {
    const { r, s } = panLookAt(el, p);
    const nx = (-p.x).toFixed(1), ny = (-p.y).toFixed(1), x = p.x.toFixed(1);
    const tx = `calc(${nx}px * var(--pan-ic, 1) + ${ny}px * var(--pan-is, 0))`;
    const ty = `calc(${x}px * var(--pan-is, 0) + ${ny}px * var(--pan-ic, 1))`;
    const tf = p.tf ? ` animation-timing-function: ${p.tf};` : '';
    return `      ${panPct(p.t)} { translate: ${tx} ${ty}; rotate: ${(-r).toFixed(1)}deg; scale: ${(1 / s).toFixed(4)};${tf} }`;
  });
  return `@keyframes eff-pan-inv-${el.id} {\n${lines.join('\n')}\n    }`;
}

// Keyframes for a MASK's Move. Masks are skipped by the per-layer emitter (their
// node is never drawn), so their per-layer Move keyframes — forward for the
// masked wrapper, inverse for the image inside — are emitted where the mask is
// translated onto its image: the export's mask block, the timeline playback and
// the hover preview. '' when the mask's Move runs on the shared keyframes.
function buildMaskPanKeyframesCSS(mask) {
  if (!mask || mask.effectType !== 'pan' || !animFxEnabled(mask) || !panUsesOwnKeyframes(mask)) return '';
  return '\n' + getPanKeyframesFor(mask) + '\n' + getPanInverseKeyframes(mask);
}

// Helper to calculate the keyframes for a zoom transition (with optional elastic bounce)
function getZoomKeyframes(el) {
  const zf = el.zoomFrom !== undefined ? el.zoomFrom / 100 : 0.8;
  const fadeFrom = el.animFade !== false ? 'opacity: 0;' : '';
  const fadeTo = el.animFade !== false ? 'opacity: 1;' : '';
  const animName = `anim-zoom-${el.id}`;
  
  if (el.animBounce) {
    let keyframes = `@keyframes ${animName} {\n`;
    const d = 4.0; // damping
    const f = 2.0; // frequency
    
    for (let pct = 0; pct <= 100; pct += 5) {
      const t = pct / 100;
      const x = Math.exp(-d * t) * Math.cos(2 * Math.PI * f * t);
      const scale = (1.0 + (zf - 1.0) * x).toFixed(3);
      
      let opacityStr = '';
      if (el.animFade !== false) {
        if (pct === 0) opacityStr = 'opacity: 0; ';
        else if (pct >= 30) opacityStr = 'opacity: 1; ';
        else {
          const opt = (t / 0.3).toFixed(2);
          opacityStr = `opacity: ${opt}; `;
        }
      }
      
      keyframes += `      ${pct}% { transform: scale(${scale}); ${opacityStr}}\n`;
    }
    keyframes += '    }';
    return keyframes;
  } else {
    return `@keyframes ${animName} {
      from { transform: scale(${zf}); ${fadeFrom} }
      to { transform: scale(1); ${fadeTo} }
    }`;
  }
}

// Helper to calculate the keyframes for a blur transition
function getBlurKeyframes(el) {
  const blurAmount = el.animBlurAmount !== undefined ? el.animBlurAmount : 20;
  const fade = el.animFade !== false;
  const animName = `anim-blur-${el.id}`;
  
  return `@keyframes ${animName} {
    from { filter: blur(${blurAmount}px); ${fade ? 'opacity: 0;' : ''} }
    to { filter: blur(0px); ${fade ? 'opacity: 1;' : ''} }
  }`;
}

// Helper to calculate the keyframes for a slide transition (with optional elastic bounce, custom distance, and rotation offset)
function getSlideKeyframes(el) {
  let dir = el.animDirection || 'up';
  if (dir === 'closest') {
    let parentCanvas = null;
    if (typeof state !== 'undefined' && state.canvases) {
      parentCanvas = state.canvases.find(c => c.elements && c.elements.some(e => e.id === el.id));
    }
    if (parentCanvas) {
      const w = el.width || 0;
      const h = el.height || 0;
      const cx = el.x + w / 2;
      const cy = el.y + h / 2;
      const distLeft = cx;
      const distRight = parentCanvas.width - cx;
      const distTop = cy;
      const distBottom = parentCanvas.height - cy;
      const minDist = Math.min(distLeft, distRight, distTop, distBottom);
      if (minDist === distLeft) {
        dir = 'right';
      } else if (minDist === distRight) {
        dir = 'left';
      } else if (minDist === distTop) {
        dir = 'down';
      } else {
        dir = 'up';
      }
    } else {
      dir = 'up';
    }
  }
  const dist = el.animDistance !== undefined ? el.animDistance : 100;
  const rOffset = el.animRotateOffset !== undefined ? el.animRotateOffset : 0;
  const fade = el.animFade !== false;
  const bounce = !!el.animBounce;
  const animName = `anim-slide-${el.id}`;

  if (bounce) {
    let keyframes = `@keyframes ${animName} {\n`;
    const d = 4.0; // damping
    const f = 2.0; // frequency
    
    for (let pct = 0; pct <= 100; pct += 5) {
      const t = pct / 100;
      const x = Math.exp(-d * t) * Math.cos(2 * Math.PI * f * t);
      const currentDist = (dist * x).toFixed(2);
      const currentRot = (rOffset * x).toFixed(2);
      
      let transformStr = '';
      if (dir === 'up') transformStr = `transform: translateY(${currentDist}px) rotate(${currentRot}deg);`;
      else if (dir === 'down') transformStr = `transform: translateY(${-currentDist}px) rotate(${currentRot}deg);`;
      else if (dir === 'left') transformStr = `transform: translateX(${currentDist}px) rotate(${currentRot}deg);`;
      else if (dir === 'right') transformStr = `transform: translateX(${-currentDist}px) rotate(${currentRot}deg);`;
      
      let opacityStr = '';
      if (fade) {
        if (pct === 0) opacityStr = 'opacity: 0; ';
        else if (pct >= 30) opacityStr = 'opacity: 1; ';
        else {
          const opt = (t / 0.3).toFixed(2);
          opacityStr = `opacity: ${opt}; `;
        }
      }
      
      keyframes += `      ${pct}% { ${transformStr} ${opacityStr}}\n`;
    }
    keyframes += '    }';
    return keyframes;
  } else {
    let transformFrom = '';
    if (dir === 'up') transformFrom = `translateY(${dist}px) rotate(${rOffset}deg)`;
    else if (dir === 'down') transformFrom = `translateY(${-dist}px) rotate(${rOffset}deg)`;
    else if (dir === 'left') transformFrom = `translateX(${dist}px) rotate(${rOffset}deg)`;
    else if (dir === 'right') transformFrom = `translateX(${-dist}px) rotate(${rOffset}deg)`;

    return `@keyframes ${animName} {
      from { transform: ${transformFrom}; ${fade ? 'opacity: 0;' : ''} }
      to { transform: translate(0) rotate(0); ${fade ? 'opacity: 1;' : ''} }
    }`;
  }
}

// Per-id EXIT keyframes — reverse of getSlideKeyframes/getZoomKeyframes. They go
// FROM the resting state (transform:none, opacity:1) TO an offset/scaled + faded
// state, so they compose cleanly after the entry animation's fill. Direction means
// "leaves toward": up = -Y, down = +Y, left = -X, right = +X.
// Slide and Zoom exits ALWAYS fade, and there is no toggle for it in the panel.
// Neither travels far enough to leave on its own — Slide moves only exitDistance
// (20px by default) and Zoom only scales to 0.8 — so without the opacity ramp the
// element just sits there at full strength and never actually exits. Forcing it
// here rather than migrating data also fixes any project already saved with
// exitFade: false on these two.
function getSlideOutKeyframes(el) {
  const dir = el.exitDirection || 'down';
  const dist = el.exitDistance !== undefined ? el.exitDistance : 20;
  const animName = `anim-slide-out-${el.id}`;
  let transformTo = '';
  if (dir === 'up') transformTo = `translateY(${-dist}px)`;
  else if (dir === 'down') transformTo = `translateY(${dist}px)`;
  else if (dir === 'left') transformTo = `translateX(${-dist}px)`;
  else transformTo = `translateX(${dist}px)`;
  return `@keyframes ${animName} {
      from { transform: translate(0); opacity: 1; }
      to { transform: ${transformTo}; opacity: 0; }
    }`;
}

function getZoomOutKeyframes(el) {
  const animName = `anim-zoom-out-${el.id}`;
  return `@keyframes ${animName} {
      from { transform: scale(1); opacity: 1; }
      to { transform: scale(0.8); opacity: 0; }
    }`;
}

// Shared exit @keyframes (fade/blur/swipe). Only injected into an export when an
// element actually uses an exit, so all-"none" exports are unchanged in weight.
const EXIT_STATIC_KEYFRAMES = `
  @keyframes anim-fade-out { from { opacity: 1; } to { opacity: 0; } }
  @keyframes anim-blur-out { from { filter: blur(0px); opacity: 1; } to { filter: blur(20px); opacity: 0; } }
  @keyframes anim-blur-out-nofade { from { filter: blur(0px); } to { filter: blur(20px); } }
  @keyframes anim-swipe-out-left  { from { clip-path: inset(0 0 0 0); } to { clip-path: inset(0 0 0 100%); } }
  @keyframes anim-swipe-out-right { from { clip-path: inset(0 0 0 0); } to { clip-path: inset(0 100% 0 0); } }
  @keyframes anim-swipe-out-up    { from { clip-path: inset(0 0 0 0); } to { clip-path: inset(100% 0 0 0); } }
  @keyframes anim-swipe-out-down  { from { clip-path: inset(0 0 0 0); } to { clip-path: inset(0 0 100% 0); } }
  @keyframes anim-swipe-out-left-fade  { from { clip-path: inset(0 0 0 0); opacity: 1; } to { clip-path: inset(0 0 0 100%); opacity: 0; } }
  @keyframes anim-swipe-out-right-fade { from { clip-path: inset(0 0 0 0); opacity: 1; } to { clip-path: inset(0 100% 0 0); opacity: 0; } }
  @keyframes anim-swipe-out-up-fade    { from { clip-path: inset(0 0 0 0); opacity: 1; } to { clip-path: inset(100% 0 0 0); opacity: 0; } }
  @keyframes anim-swipe-out-down-fade  { from { clip-path: inset(0 0 0 0); opacity: 1; } to { clip-path: inset(0 0 100% 0); opacity: 0; } }`;

function getFrameTransitionKeyframes(f, c) {
  const t = f.transition || 'none';
  if (t === 'none') return '';

  const animName = `anim-frame-trans-${f.id}`;
  const fade = f.transitionFade !== false;
  const bounce = !!f.transitionBounce;
  let dir = f.transitionDirection || (t.startsWith('slide-') ? t.replace('slide-', '') : (t.startsWith('swipe-') ? t.replace('swipe-', '') : 'left'));
  if (dir === 'short' || dir === 'long') {
    if (c) {
      const isShort = dir === 'short';
      if (c.width > c.height) {
        dir = isShort ? 'up' : 'left';
      } else if (c.width < c.height) {
        dir = isShort ? 'left' : 'up';
      } else {
        dir = isShort ? 'up' : 'left';
      }
    } else {
      dir = 'left';
    }
  }
  
  let keyframes = '';

  if (t === 'fade') {
    keyframes = `@keyframes ${animName} { from { opacity: 0; } to { opacity: 1; } }`;
  } else if (t === 'slide' || t === 'push') {
    let transformFrom = '';
    let transformToOut = '';
    if (dir === 'up') { transformFrom = 'translateY(100%)'; transformToOut = 'translateY(-100%)'; }
    else if (dir === 'down') { transformFrom = 'translateY(-100%)'; transformToOut = 'translateY(100%)'; }
    else if (dir === 'left') { transformFrom = 'translateX(100%)'; transformToOut = 'translateX(-100%)'; }
    else if (dir === 'right') { transformFrom = 'translateX(-100%)'; transformToOut = 'translateX(100%)'; }

    if (bounce) {
      keyframes = `@keyframes ${animName} {\n`;
      const d = 4.0; // damping
      const freq = 2.0; // frequency
      for (let pct = 0; pct <= 100; pct += 5) {
        const time = pct / 100;
        const x = Math.exp(-d * time) * Math.cos(2 * Math.PI * freq * time);
        const currentDist = (100 * x).toFixed(2);
        
        let transformStr = '';
        if (dir === 'up') transformStr = `transform: translateY(${currentDist}%);`;
        else if (dir === 'down') transformStr = `transform: translateY(${-currentDist}%);`;
        else if (dir === 'left') transformStr = `transform: translateX(${currentDist}%);`;
        else if (dir === 'right') transformStr = `transform: translateX(${-currentDist}%);`;
        
        let opacityStr = '';
        if (fade) {
          if (pct === 0) opacityStr = 'opacity: 0; ';
          else if (pct >= 30) opacityStr = 'opacity: 1; ';
          else {
            const opt = (time / 0.3).toFixed(2);
            opacityStr = `opacity: ${opt}; `;
          }
        }
        keyframes += `      ${pct}% { ${transformStr} ${opacityStr}}\n`;
      }
      keyframes += '    }';
    } else {
      keyframes = `@keyframes ${animName} {
        from { transform: ${transformFrom}; ${fade ? 'opacity: 0;' : ''} }
        to { transform: translate(0); ${fade ? 'opacity: 1;' : ''} }
      }`;
    }

    if (t === 'push') {
      const animNameOut = `anim-frame-trans-out-${f.id}`;
      keyframes += '\n' + `@keyframes ${animNameOut} {
        from { transform: translate(0); ${fade ? 'opacity: 1;' : ''} }
        to { transform: ${transformToOut}; ${fade ? 'opacity: 0;' : ''} }
      }`;
    }
  } else if (t === 'blur') {
    const blurAmount = f.transitionBlurAmount !== undefined ? f.transitionBlurAmount : 20;
    const blurScaleVal = f.transitionBlurScale !== undefined ? f.transitionBlurScale : 100;
    const blurScale = blurScaleVal / 100;
    const animNameOut = `anim-frame-trans-out-${f.id}`;
    keyframes = `@keyframes ${animName} {
      from { filter: blur(${blurAmount}px); transform: scale(${blurScale}); ${fade ? 'opacity: 0;' : ''} }
      to { filter: blur(0px); transform: scale(1); ${fade ? 'opacity: 1;' : ''} }
    }`;
    keyframes += '\n' + `@keyframes ${animNameOut} {
      from { filter: blur(0px); transform: scale(1); ${fade ? 'opacity: 1;' : ''} }
      to { filter: blur(${blurAmount}px); transform: scale(${2 - blurScale}); ${fade ? 'opacity: 0;' : ''} }
    }`;
  } else if (t.startsWith('swipe') || t === 'swipe') {
    const feather = false;
    if (feather) {
      let maskGrad = '';
      let maskSize = '';
      let posFrom = '';
      let posTo = '';
      
      if (dir === 'up') {
        maskGrad = 'linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,1) 33%, rgba(0,0,0,0) 66%, rgba(0,0,0,0) 100%)';
        maskSize = '100% 300%';
        posFrom = '0 100%';
        posTo = '0 0';
      } else if (dir === 'down') {
        maskGrad = 'linear-gradient(to top, rgba(0,0,0,1) 0%, rgba(0,0,0,1) 33%, rgba(0,0,0,0) 66%, rgba(0,0,0,0) 100%)';
        maskSize = '100% 300%';
        posFrom = '0 100%';
        posTo = '0 0';
      } else if (dir === 'left') {
        maskGrad = 'linear-gradient(to right, rgba(0,0,0,1) 0%, rgba(0,0,0,1) 33%, rgba(0,0,0,0) 66%, rgba(0,0,0,0) 100%)';
        maskSize = '300% 100%';
        posFrom = '100% 0';
        posTo = '0 0';
      } else if (dir === 'right') {
        maskGrad = 'linear-gradient(to left, rgba(0,0,0,1) 0%, rgba(0,0,0,1) 33%, rgba(0,0,0,0) 66%, rgba(0,0,0,0) 100%)';
        maskSize = '300% 100%';
        posFrom = '100% 0';
        posTo = '0 0';
      }
      
      keyframes = `@keyframes ${animName} {
        from {
          -webkit-mask-image: ${maskGrad};
          mask-image: ${maskGrad};
          -webkit-mask-size: ${maskSize};
          mask-size: ${maskSize};
          -webkit-mask-position: ${posFrom};
          mask-position: ${posFrom};
        }
        to {
          -webkit-mask-image: ${maskGrad};
          mask-image: ${maskGrad};
          -webkit-mask-size: ${maskSize};
          mask-size: ${maskSize};
          -webkit-mask-position: ${posTo};
          mask-position: ${posTo};
        }
      }`;
    } else {
      let clipFrom = '';
      if (dir === 'up') clipFrom = 'inset(100% 0 0 0)';
      else if (dir === 'down') clipFrom = 'inset(0 0 100% 0)';
      else if (dir === 'left') clipFrom = 'inset(0 0 0 100%)';
      else if (dir === 'right') clipFrom = 'inset(0 100% 0 0)';
      
      keyframes = `@keyframes ${animName} {
        from { clip-path: ${clipFrom}; ${fade ? 'opacity: 0;' : ''} }
        to { clip-path: inset(0 0 0 0); ${fade ? 'opacity: 1;' : ''} }
      }`;
    }
  } else if (t === 'zoom') {
    const zfVal = f.transitionZoomFrom !== undefined ? f.transitionZoomFrom : 80;
    const zf = zfVal / 100;
    if (bounce) {
      keyframes = `@keyframes ${animName} {\n`;
      const d = 4.0; // damping
      const freq = 2.0; // frequency
      for (let pct = 0; pct <= 100; pct += 5) {
        const time = pct / 100;
        const x = Math.exp(-d * time) * Math.cos(2 * Math.PI * freq * time);
        const scale = (1.0 + (zf - 1.0) * x).toFixed(3);
        
        let opacityStr = '';
        if (fade) {
          if (pct === 0) opacityStr = 'opacity: 0; ';
          else if (pct >= 30) opacityStr = 'opacity: 1; ';
          else {
            const opt = (time / 0.3).toFixed(2);
            opacityStr = `opacity: ${opt}; `;
          }
        }
        keyframes += `      ${pct}% { transform: scale(${scale}); ${opacityStr}}\n`;
      }
      keyframes += '    }';
    } else {
      keyframes = `@keyframes ${animName} {
        from { transform: scale(${zf}); ${fade ? 'opacity: 0;' : ''} }
        to { transform: scale(1); ${fade ? 'opacity: 1;' : ''} }
      }`;
    }
  } else if (t === 'split') {
    const angle = (dir === 'left' || dir === 'right') ? 90 : 0;
    const fromPoly = getSplitClipPath(angle);
    keyframes = `@keyframes ${animName} {
      from { clip-path: ${fromPoly}; ${fade ? 'opacity: 0;' : ''} }
      to { clip-path: polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%); ${fade ? 'opacity: 1;' : ''} }
    }`;
  } else if (t === 'iris') {
    const shape = f.transitionIrisShape || 'circle';
    const origin = f.transitionIrisOrigin || 'center';
    const feather = false;
    let originCoords = '50% 50%';
    if (origin === 'top-left') originCoords = '0% 0%';
    else if (origin === 'top-right') originCoords = '100% 0%';
    else if (origin === 'bottom-left') originCoords = '0% 100%';
    else if (origin === 'bottom-right') originCoords = '100% 100%';

    if (feather) {
      keyframes = `@keyframes ${animName} {\n`;
      for (let pct = 0; pct <= 100; pct += 5) {
        const time = pct / 100;
        const opacityStr = fade ? `opacity: ${time};` : '';
        const r1 = -30 * (1 - time) + 150 * time;
        const r2 = r1 + 30;
        const grad = `radial-gradient(circle at ${originCoords}, rgba(0,0,0,1) ${r1.toFixed(1)}%, rgba(0,0,0,0) ${r2.toFixed(1)}%)`;
        keyframes += `      ${pct}% {
          -webkit-mask-image: ${grad};
          mask-image: ${grad};
          -webkit-mask-repeat: no-repeat;
          mask-repeat: no-repeat;
          -webkit-mask-size: 100% 100%;
          mask-size: 100% 100%;
          ${opacityStr}
        }\n`;
      }
      keyframes += '    }';
    } else if (shape === 'rmit-pixel') {
      const W = c ? c.width : 300;
      const H = c ? c.height : 250;
      let ox = W / 2;
      let oy = H / 2;
      if (origin === 'top-left') { ox = 0; oy = 0; }
      else if (origin === 'top-right') { ox = W; oy = 0; }
      else if (origin === 'bottom-left') { ox = 0; oy = H; }
      else if (origin === 'bottom-right') { ox = W; oy = H; }

      const maxDist = Math.max(
        Math.hypot(ox - 0, oy - 0),
        Math.hypot(ox - W, oy - 0),
        Math.hypot(ox - 0, oy - H),
        Math.hypot(ox - W, oy - H)
      );
      const sMax = maxDist / 200;

      keyframes = `@keyframes ${animName} {\n`;
      for (let pct = 0; pct <= 100; pct += 5) {
        // Eased here rather than by a timing function: this shape is sampled,
        // so a CSS curve would be re-applied to every step. Runs on `linear`.
        const time = frameTransSCurve(pct / 100);
        const s = sMax * time;
        const tx = ox - 289.26 * s;
        const ty = oy - 278.38 * s;
        const cp = `path('${_buildPixelClipPath(s, s, tx, ty, 0, 0, 0)}')`;
        const opacityStr = fade ? `opacity: ${time.toFixed(4)};` : '';
        keyframes += `      ${pct}% {
          -webkit-clip-path: ${cp};
          clip-path: ${cp};
          ${opacityStr}
        }\n`;
      }
      keyframes += '    }';
    } else {
      let fromClip = '';
      let toClip = '';

      if (shape === 'circle') {
        fromClip = `circle(0% at ${originCoords})`;
        toClip = `circle(150% at ${originCoords})`;
      } else if (shape === 'square') {
        if (origin === 'center') {
          fromClip = 'inset(50%)';
          toClip = 'inset(0%)';
        } else if (origin === 'top-left') {
          fromClip = 'inset(0% 100% 100% 0%)';
          toClip = 'inset(0%)';
        } else if (origin === 'top-right') {
          fromClip = 'inset(0% 0% 100% 100%)';
          toClip = 'inset(0%)';
        } else if (origin === 'bottom-left') {
          fromClip = 'inset(100% 100% 0% 0%)';
          toClip = 'inset(0%)';
        } else if (origin === 'bottom-right') {
          fromClip = 'inset(100% 0% 0% 100%)';
          toClip = 'inset(0%)';
        }
      } else if (shape === 'diamond') {
        if (origin === 'center') {
          fromClip = 'polygon(50% 50%, 50% 50%, 50% 50%, 50% 50%)';
          toClip = 'polygon(50% -100%, 200% 50%, 50% 200%, -100% 50%)';
        } else if (origin === 'top-left') {
          fromClip = 'polygon(0% 0%, 0% 0%, 0% 0%)';
          toClip = 'polygon(0% 0%, 250% 0%, 0% 250%)';
        } else if (origin === 'top-right') {
          fromClip = 'polygon(100% 0%, 100% 0%, 100% 0%)';
          toClip = 'polygon(100% 0%, -150% 0%, 100% 250%)';
        } else if (origin === 'bottom-left') {
          fromClip = 'polygon(0% 100%, 0% 100%, 0% 100%)';
          toClip = 'polygon(0% 100%, 250% 100%, 0% -150%)';
        } else if (origin === 'bottom-right') {
          fromClip = 'polygon(100% 100%, 100% 100%, 100% 100%)';
          toClip = 'polygon(100% 100%, -150% 100%, 100% -150%)';
        }
      }

      keyframes = `@keyframes ${animName} {
        from { clip-path: ${fromClip}; ${fade ? 'opacity: 0;' : ''} }
        to { clip-path: ${toClip}; ${fade ? 'opacity: 1;' : ''} }
      }`;
    }
  } else if (t === 'corner-fold') {
    const corner = dir || 'bottom-right';
    let origin = '100% 100%';
    let rotateAxis = '1, 1, 0';
    let shadowOffset = '-15px -15px 40px';
    let startClip = 'polygon(100% 100%, 100% 100%, 100% 100%, 100% 100%)';

    if (corner === 'bottom-left') {
      origin = '0% 100%';
      rotateAxis = '-1, 1, 0';
      shadowOffset = '15px -15px 40px';
      startClip = 'polygon(0% 100%, 0% 100%, 0% 100%, 0% 100%)';
    } else if (corner === 'top-right') {
      origin = '100% 0%';
      rotateAxis = '1, -1, 0';
      shadowOffset = '-15px 15px 40px';
      startClip = 'polygon(100% 0%, 100% 0%, 100% 0%, 100% 0%)';
    } else if (corner === 'top-left') {
      origin = '0% 0%';
      rotateAxis = '-1, -1, 0';
      shadowOffset = '15px 15px 40px';
      startClip = 'polygon(0% 0%, 0% 0%, 0% 0%, 0% 0%)';
    }

    keyframes = `@keyframes ${animName} {
      0% {
        transform-origin: ${origin};
        clip-path: ${startClip};
        transform: rotate3d(${rotateAxis}, 45deg);
        box-shadow: 0 0 0 rgba(0,0,0,0);
        ${fade ? 'opacity: 0;' : ''}
      }
      40% {
        transform-origin: ${origin};
        box-shadow: ${shadowOffset} rgba(0,0,0,0.3);
        ${fade ? 'opacity: 1;' : ''}
      }
      100% {
        transform-origin: ${origin};
        clip-path: polygon(-50% -50%, 150% -50%, 150% 150%, -50% 150%);
        transform: rotate3d(0, 0, 0, 0deg);
        box-shadow: 0 0 0 rgba(0,0,0,0);
        ${fade ? 'opacity: 1;' : ''}
      }
    }`;
  } else if (t === 'parallax') {
    // The incoming frame travels the full width while the outgoing one drifts
    // only a third of it and dims, so the two read as separate planes at
    // different depths rather than one flat card being pushed along.
    const animNameOut = `anim-frame-trans-out-${f.id}`;
    const g = getParallaxGeometry(dir);
    keyframes = `@keyframes ${animName} {
      from { transform: ${g.from}; ${fade ? 'opacity: 0;' : ''} }
      to { transform: translate(0); ${fade ? 'opacity: 1;' : ''} }
    }`;
    keyframes += '\n' + `@keyframes ${animNameOut} {
      from { transform: translate(0); filter: brightness(1); }
      to { transform: ${g.out}; filter: brightness(0.55); }
    }`;
  } else if (t === 'lift') {
    // Card-stack move: the incoming frame rides in over a soft contact shadow
    // that dissolves as it lands, while the outgoing one settles back and dims.
    const animNameOut = `anim-frame-trans-out-${f.id}`;
    const g = getLiftGeometry(dir);
    keyframes = `@keyframes ${animName} {
      0% { transform: ${g.from}; box-shadow: ${g.shadow}; ${fade ? 'opacity: 0;' : ''} }
      70% { box-shadow: ${g.shadow}; ${fade ? 'opacity: 1;' : ''} }
      100% { transform: translate(0); box-shadow: 0 0 0 rgba(0,0,0,0); ${fade ? 'opacity: 1;' : ''} }
    }`;
    keyframes += '\n' + `@keyframes ${animNameOut} {
      from { transform: scale(1); filter: brightness(1); }
      to { transform: scale(0.92); filter: brightness(0.62); }
    }`;
  } else if (t === 'flip') {
    // Two halves of one card turn: the outgoing face rotates to edge-on at the
    // midpoint, where the incoming face picks the rotation up and carries it
    // home. Both use the same axis so the transform lists interpolate cleanly.
    const animNameOut = `anim-frame-trans-out-${f.id}`;
    const g = getFlipGeometry(dir);
    keyframes = `@keyframes ${animName} {
      0% { transform: perspective(1400px) ${g.axis}(${g.inDeg}deg); opacity: 0; }
      49.9% { transform: perspective(1400px) ${g.axis}(${g.inDeg}deg); opacity: 0; }
      50% { transform: perspective(1400px) ${g.axis}(${g.inDeg}deg); opacity: 1; }
      100% { transform: perspective(1400px) ${g.axis}(0deg); opacity: 1; }
    }`;
    keyframes += '\n' + `@keyframes ${animNameOut} {
      0% { transform: perspective(1400px) ${g.axis}(0deg); opacity: 1; }
      50% { transform: perspective(1400px) ${g.axis}(${g.outDeg}deg); opacity: 1; }
      50.1% { transform: perspective(1400px) ${g.axis}(${g.outDeg}deg); opacity: 0; }
      100% { transform: perspective(1400px) ${g.axis}(${g.outDeg}deg); opacity: 0; }
    }`;
  } else if (t === 'punch') {
    // Cross-zoom: the camera flies THROUGH the outgoing frame rather than
    // cutting past it. The outgoing rushes up past the viewer blurring out
    // while the incoming rises from further back and pulls into focus.
    // Opacity is baked in rather than offered as a Fade toggle — the incoming
    // sits on top, so it has to be transparent early or the punch happens
    // behind it where nobody can see it.
    const animNameOut = `anim-frame-trans-out-${f.id}`;
    const g = getPunchGeometry(f);
    keyframes = `@keyframes ${animName} {
      0% { transform: scale(${g.from}); filter: blur(${g.blur}px); opacity: 0; }
      60% { opacity: 1; }
      100% { transform: scale(1); filter: blur(0px); opacity: 1; }
    }`;
    keyframes += '\n' + `@keyframes ${animNameOut} {
      0% { transform: scale(1); filter: blur(0px); opacity: 1; }
      100% { transform: scale(${g.to}); filter: blur(${g.blur}px); opacity: 0; }
    }`;
  }

  return keyframes;
}

// ---------------------------------------------------------------------------
// Frame-transition geometry — shared by the export writer above and the props
// panel's on-canvas preview, so a preset can never look one way in the editor
// and another in the exported ad.
// ---------------------------------------------------------------------------

// The house curve for frame moves: a symmetric quint S, eased at both ends. It
// builds out of rest, sweeps through the middle and decelerates into place. An
// ease-out alone starts at full speed, which covers most of the travel in the
// first fraction of the duration and then creeps the remainder — that reads as
// a snap followed by a drift rather than as easing.
const FRAME_TRANS_S_CURVE = 'cubic-bezier(0.83, 0, 0.17, 1)';

// Per-preset easing. Anything not listed rides the original 'ease'.
const FRAME_TRANS_TIMING = {
  'flip': 'ease-in-out',
  'slide': FRAME_TRANS_S_CURVE,
  'push': FRAME_TRANS_S_CURVE,
  'swipe': FRAME_TRANS_S_CURVE,
  'split': FRAME_TRANS_S_CURVE,
  'lift': FRAME_TRANS_S_CURVE,
  'parallax': FRAME_TRANS_S_CURVE,
  'iris': FRAME_TRANS_S_CURVE,
  'corner-fold': FRAME_TRANS_S_CURVE,
  'punch': 'cubic-bezier(0.55, 0, 0.2, 1)'
};

// The house curve sampled in JS, for shapes that are written into keyframes
// rather than interpolated between two values. Those cannot take a CSS timing
// function — it would be applied to every sampled step individually — so the
// easing has to be folded into the values instead, and the animation then runs
// on `linear`. Solves x(u) = t on the bezier and returns y(u), so it tracks
// FRAME_TRANS_S_CURVE exactly rather than approximating it.
function frameTransSCurve(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const x = u => 3 * 0.83 * u * (1 - u) * (1 - u) + 3 * 0.17 * u * u * (1 - u) + u * u * u;
  let lo = 0, hi = 1, u = t;
  for (let i = 0; i < 40; i++) {
    u = (lo + hi) / 2;
    if (x(u) < t) lo = u; else hi = u;
  }
  return 3 * u * u - 2 * u * u * u;
}

// Two presets carry their shape in sampled keyframes and so must stay off a
// CSS curve. Bounce is a damped oscillation; the RMIT Pixel iris is a stepped
// clip path. Bounce keeps the gentle default it shipped on, because its
// rebound predates the house curve and rewriting it would change live ads.
// The pixel iris instead gets the house curve folded into its own samples by
// frameTransSCurve, so it matches the other iris shapes exactly.
function getFrameTransTiming(t, f) {
  if (f && f.transitionBounce && (t === 'slide' || t === 'push')) return 'ease';
  if (f && t === 'iris' && f.transitionIrisShape === 'rmit-pixel') return 'linear';
  return FRAME_TRANS_TIMING[t] || 'ease';
}

// Presets that also animate the frame being left behind, and so need the
// second "-out-" keyframe set played on the outgoing frame.
const FRAME_TRANS_WITH_OUT = ['push', 'blur', 'parallax', 'lift', 'flip', 'punch'];

function getParallaxGeometry(dir) {
  if (dir === 'up') return { from: 'translateY(100%)', out: 'translateY(-32%)' };
  if (dir === 'down') return { from: 'translateY(-100%)', out: 'translateY(32%)' };
  if (dir === 'right') return { from: 'translateX(-100%)', out: 'translateX(32%)' };
  return { from: 'translateX(100%)', out: 'translateX(-32%)' };
}

function getLiftGeometry(dir) {
  if (dir === 'down') return { from: 'translateY(-100%)', shadow: '0 24px 48px rgba(0,0,0,0.32)' };
  if (dir === 'left') return { from: 'translateX(100%)', shadow: '-24px 0 48px rgba(0,0,0,0.32)' };
  if (dir === 'right') return { from: 'translateX(-100%)', shadow: '24px 0 48px rgba(0,0,0,0.32)' };
  return { from: 'translateY(100%)', shadow: '0 -24px 48px rgba(0,0,0,0.32)' };
}

function getPunchGeometry(f) {
  const rawTo = f.transitionPunchTo !== undefined ? parseFloat(f.transitionPunchTo) : 160;
  const to = Math.max(105, Math.min(400, isNaN(rawTo) ? 160 : rawTo)) / 100;
  const rawBlur = f.transitionPunchBlur !== undefined ? parseFloat(f.transitionPunchBlur) : 8;
  const blur = Math.max(0, Math.min(60, isNaN(rawBlur) ? 8 : rawBlur));
  // How far back the incoming frame starts is derived from the punch rather
  // than set separately: the harder the outgoing flies at the viewer, the
  // deeper the next frame sits, so the two halves read as one camera move
  // instead of two unrelated scales.
  const from = Math.max(0.5, Math.min(0.98, 1 - (to - 1) * 0.25));
  return { to: to.toFixed(3), from: from.toFixed(3), blur };
}

function getFlipGeometry(dir) {
  const axis = (dir === 'up' || dir === 'down') ? 'rotateX' : 'rotateY';
  if (dir === 'down' || dir === 'left') return { axis, outDeg: -90, inDeg: 90 };
  return { axis, outDeg: 90, inDeg: -90 };
}



// ============================================================================
// Export — Standard-compliant HTML5 (active canvas)
// ============================================================================
// Helper to identify exactly which brand fonts and weights are required for a canvas.
function getRequiredFonts(c) {
  const req = {
    museo: new Set(),
    helvetica: new Set()
  };

  c.elements.forEach(el => {
    if (!isElShownOnAnyFrame(el)) return;
    if (el.type !== 'text' && el.type !== 'button') return;

    const ff = el.fontFamily;
    if (!ff) return;

    // Resolve weight
    let weight = 400; // default for text
    if (el.weight !== undefined && el.weight !== null && el.weight !== '') {
      weight = Number(el.weight);
    } else if (el.type === 'button') {
      weight = 600; // default for button
    }

    if (ff === 'Museo') {
      if (weight <= 300) {
        req.museo.add(300);
      } else if (weight >= 600) {
        req.museo.add(700);
      } else {
        req.museo.add(500);
      }
    } else if (ff === 'Helvetica Neue LT Pro') {
      if (weight <= 300) {
        req.helvetica.add(300);
      } else if (weight === 400) {
        req.helvetica.add(400);
      } else {
        req.helvetica.add(500);
      }
    }
  });

  return req;
}

// Helper to pre-fetch all image and font assets and add them to a ZIP file.
async function addCanvasAssetsToZip(c, zip) {
  // 0. Adobe rejects WebP: convert those images now, while we can await, so the
  // synchronous HTML builder can swap in the JPEG/PNG (exportImageTranscodes).
  if (getExportAdServer() === 'adobe') {
    for (const el of c.elements) {
      if (el.type !== 'image' || !el.assetId || !isElShownOnAnyFrame(el)) continue;
      const src = state.assets[el.assetId] || el.assetId;
      if (!exportImageNeedsTranscode(src)) continue;
      try { await transcodeExportImage(src); }
      catch (err) { console.error('Failed to convert WebP image for Adobe', el.assetId, err); }
    }
  }

  // 1. Pack image assets
  for (const el of c.elements) {
    if (el.type === 'image' && el.assetId && el.assetId.startsWith('data/Elements/')) {
      try {
        const resp = await fetch(el.assetId);
        if (resp.ok) {
          const blob = await resp.blob();
          urlSizeCache[el.assetId] = blob.size / 1024;
          const filename = el.assetId.split('/').pop();
          zip.file(`assets/${filename}`, blob);
        }
      } catch (err) {
        console.error('Failed to prefetch image asset', el.assetId, err);
      }
    }
  }

  // 2. Fonts: subset to the canvas's character set and warm the cache so the
  // (synchronous) generateExportHTML can embed them as base64 data URIs — no
  // font files in the zip. Per-font fallback on subset failure: pack the full
  // .woff2 like before (generateExportHTML's peek() misses and emits its URL).
  const fontSpecs = (typeof collectFontSubsetSpecs === 'function') ? collectFontSubsetSpecs(c) : null;
  if (fontSpecs) {
    for (const spec of fontSpecs) {
      let entry = null;
      try { entry = await fontSubsetter.ensure(spec); } catch (err) { entry = null; }
      if (!entry) {
        try {
          const resp = await fetch(`data/fonts/${spec.woff2}`);
          if (resp.ok) zip.file(`assets/${spec.woff2}`, await resp.blob());
        } catch (err) {
          console.error('Failed to prefetch font asset', spec.woff2, err);
        }
      }
    }
    return;
  }

  // Legacy path (font-subset.js not loaded): pack full .woff2 files
  const req = getRequiredFonts(c);
  const fontsToFetch = [];

  if (req.museo.has(300)) fontsToFetch.push('Museo300-Regular.woff2');
  if (req.museo.has(500)) fontsToFetch.push('Museo500-Regular.woff2');
  if (req.museo.has(700)) fontsToFetch.push('Museo700-Regular.woff2');

  if (req.helvetica.has(300)) fontsToFetch.push('helveticaneueltpro_lt.woff2');
  if (req.helvetica.has(400)) fontsToFetch.push('helveticaneueltpro_roman.woff2');
  if (req.helvetica.has(500)) fontsToFetch.push('helveticaneueltpro.woff2');

  for (const fontFile of fontsToFetch) {
    try {
      const resp = await fetch(`data/fonts/${fontFile}`);
      if (resp.ok) {
        const blob = await resp.blob();
        zip.file(`assets/${fontFile}`, blob);
      }
    } catch (err) {
      console.error('Failed to prefetch font asset', fontFile, err);
    }
  }
}

// The name exported files start with: the project's name, and in a project
// with several tabs the tab's name too, so two tabs that share sizes can be
// exported into one folder without overwriting each other. A project with one
// tab exports under exactly the names it always did.
function exportProjectBaseName(fallback = 'Ad') {
  const proj = state.projectName || fallback;
  if (typeof hasProjectTabs !== 'function' || !hasProjectTabs(state) || state.tabs.length < 2) return proj;
  const tab = state.tabs.find(t => t.id === state.activeTabId);
  return tab && tab.name ? `${proj}_${tab.name}` : proj;
}

// Shared single-canvas exporters — used by the Canvas Properties panel
// buttons, the canvas right-click context menu, and the Export dialogue.
// `options.filenamePrefix` overrides the auto-derived safe project name
// (lets the Export dialogue's filename input change just the download
// name without touching `state.projectName`). `options.includeSkippedFrames`
// flips the default "skip frames marked with f.skip" behaviour off, so
// the user can force-include flagged frames when they want.
async function exportCanvasAsZip(c, options = {}) {
  if (typeof JSZip === 'undefined') { showAdflowAlert('JSZip is not loaded.'); return; }
  const zip = new JSZip();
  const projName = exportProjectBaseName('Ad');
  const fallbackSafe = projName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const prefix = (options.filenamePrefix && String(options.filenamePrefix).trim())
    ? String(options.filenamePrefix).trim().replace(/[^a-zA-Z0-9_-]/g, '_')
    : fallbackSafe;

  // generateExportHTML reads this transient flag to decide whether to
  // honour `f.skip`. Saved/restored around the call so concurrent
  // exports of multiple canvases don't leak state across each other.
  const prevIncludeSkipped = state._exportIncludeSkippedFrames;
  if (options.includeSkippedFrames) state._exportIncludeSkippedFrames = true;
  try {
    await dmRunExport(dmActiveRowForOutput(), async () => {
      await addCanvasAssetsToZip(c, zip);
      zip.file('index.html', generateExportHTML(c, zip));
    });
  } finally {
    state._exportIncludeSkippedFrames = prevIncludeSkipped;
  }
  const content = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(content);
  a.download = `${prefix}_${c.width}x${c.height}.zip`;
  a.click();
  URL.revokeObjectURL(a.href);
}

const fontCache = {};
async function getFontAsDataUrl(filename) {
  if (fontCache[filename]) return fontCache[filename];
  try {
    const res = await fetch(`data/fonts/${filename}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const base64Data = reader.result.split(',')[1];
        const mime = filename.endsWith('.woff2') ? 'font/woff2' : 'font/woff';
        resolve(`data:${mime};base64,${base64Data}`);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    fontCache[filename] = base64;
    return base64;
  } catch (err) {
    console.warn(`Failed to fetch font ${filename}:`, err);
    return null;
  }
}

// Inline the canvas's required fonts into a generated bundle as data URLs.
// Shared by the PNG export and the video exporter: both rasterize through
// SVG-as-image snapshots, which cannot fetch external resources, so every
// `data/fonts/...` reference has to become a data URL first.
async function inlineFontsIntoHtml(c, html) {
  const req = getRequiredFonts(c);
  const fontPromises = [];
  const fontReplacements = [];

  const museoFiles = {
    300: 'Museo300-Regular.woff2',
    500: 'Museo500-Regular.woff2',
    700: 'Museo700-Regular.woff2'
  };
  const helveticaFiles = {
    300: 'helveticaneueltpro_lt.woff2',
    400: 'helveticaneueltpro_roman.woff2',
    500: 'helveticaneueltpro.woff2'
  };

  const queue = (file) => {
    if (!file) return;
    fontPromises.push((async () => {
      const dataUrl = await getFontAsDataUrl(file);
      if (dataUrl) fontReplacements.push({ file, dataUrl });
    })());
  };
  if (req.museo) for (const w of req.museo) queue(museoFiles[w]);
  if (req.helvetica) for (const w of req.helvetica) queue(helveticaFiles[w]);
  await Promise.all(fontPromises);

  for (const rep of fontReplacements) {
    html = html.split(`data/fonts/${rep.file}`).join(rep.dataUrl);
    html = html.split(`assets/${rep.file}`).join(rep.dataUrl);
  }
  return { html, req };
}

// Parse a generated bundle, inline every relative <img> as a data URL, and
// hand back the re-serialized html plus the bundle's <style> text (snapshot
// SVGs re-embed it). Shared by the PNG export and the video exporter.
async function prepareSnapshotHtml(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Extract styles
  const styles = Array.from(doc.querySelectorAll('style')).map(s => s.textContent).join('\n');

  // Extract the #ad element
  const adEl = doc.querySelector('#ad');
  if (!adEl) throw new Error('#ad element not found');

  // Inline any relative img sources
  const imgPromises = [];
  const imgs = doc.querySelectorAll('img');
  imgs.forEach(img => {
    const src = img.getAttribute('src');
    if (src && !src.startsWith('data:') && !src.startsWith('http:') && !src.startsWith('https:')) {
      imgPromises.push((async () => {
        try {
          const res = await fetch(src);
          if (res.ok) {
            const blob = await res.blob();
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                const base64Data = reader.result.split(',')[1];
                let mime = blob.type;
                if (!mime || mime === 'application/octet-stream') {
                  if (src.endsWith('.svg') || src.endsWith('.svg+xml')) mime = 'image/svg+xml';
                  else if (src.endsWith('.png')) mime = 'image/png';
                  else if (src.endsWith('.jpg') || src.endsWith('.jpeg')) mime = 'image/jpeg';
                  else if (src.endsWith('.gif')) mime = 'image/gif';
                  else if (src.endsWith('.webp')) mime = 'image/webp';
                  else mime = 'image/png';
                }
                resolve(`data:${mime};base64,${base64Data}`);
              };
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
            img.setAttribute('src', dataUrl);
          }
        } catch (e) {
          console.warn(`Failed to inline image ${src}:`, e);
        }
      })());
    }
  });
  await Promise.all(imgPromises);

  // Reconstruct HTML with inlined images
  return { html: new XMLSerializer().serializeToString(doc), styles };
}

// The snapshot SVG: the ad's serialized markup inside a foreignObject, with the
// bundle's styles both in the SVG defs and inside the XHTML container (wrapped
// in CDATA) — this handles Chrome/WebKit scoping rules. Shared by the PNG
// export (one frame) and the video exporter (every frame).
function buildAdSnapshotSvg(styles, adXml, width, height) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs>
        <style type="text/css"><![CDATA[
${styles}
        ]]></style>
      </defs>
      <foreignObject x="0" y="0" width="100%" height="100%">
        <div xmlns="http://www.w3.org/1999/xhtml" style="width:100%; height:100%; position:relative;">
          <style type="text/css"><![CDATA[
${styles}
          ]]></style>
          ${adXml}
        </div>
      </foreignObject>
    </svg>`;
}

async function exportCanvasAsPng(c, options = {}) {
  if (window.location.protocol === 'file:') {
    showAdflowAlert('Local asset fetching is blocked on the file:// protocol due to browser CORS security rules. Open Adflow through the desktop app (or the local development server) rather than opening index.html directly, and PNG export with custom fonts will work.');
  }

  let recorderIframe = null;
  let cnv = null;
  // options.frameId — render that frame instead of the one on screen (the Export
  // dialog's Frames picker). Image-export mode draws it even when it is skipped.
  // options.returnBlob — hand back { name, blob } instead of downloading, so the
  // caller can save a whole set at once. options.fileName overrides the name.
  const prevActiveFrameId = state.activeFrameId;
  if (options.frameId != null && state.frames.some(f => f.id === options.frameId)) state.activeFrameId = options.frameId;
  try {
    // 1. Fetch and inline required fonts + relative images as data URLs
    let html = generateExportHTML(c, null, true); // disable anims for static image
    let req, styles;
    ({ html, req } = await inlineFontsIntoHtml(c, html));
    ({ html, styles } = await prepareSnapshotHtml(html));

    // Create and load hidden iframe to run scripts in active visible context
    recorderIframe = document.createElement('iframe');
    recorderIframe.style.cssText = 'position:fixed; top:-9999px; left:-9999px; width:' + c.width + 'px; height:' + c.height + 'px; border:none; visibility:hidden;';
    document.body.appendChild(recorderIframe);

    // Bypass auto-ticks
    recorderIframe.contentWindow.ADFLOW_RECORDING = true;
    recorderIframe.srcdoc = html;

    await new Promise(resolve => recorderIframe.onload = resolve);

    // Wait for all fonts inside the iframe to be fully loaded and ready
    if (recorderIframe.contentDocument && recorderIframe.contentDocument.fonts) {
      try {
        const fontLoads = [];
        if (req.museo && req.museo.size > 0) {
          fontLoads.push(recorderIframe.contentDocument.fonts.load('16px Museo'));
        }
        if (req.helvetica && req.helvetica.size > 0) {
          fontLoads.push(recorderIframe.contentDocument.fonts.load('16px "Helvetica Neue LT Pro"'));
        }
        await Promise.all(fontLoads);
      } catch (err) {
        console.warn('Failed to force font load inside iframe:', err);
      }
      await recorderIframe.contentDocument.fonts.ready;
    }

    // Hide all frames except the active frame being exported
    const activeFrames = state.frames.filter(f => !f.skip || f.id === state.activeFrameId);
    activeFrames.forEach(f => {
      const el = recorderIframe.contentDocument.getElementById(`frame-${f.id}`);
      if (el) el.style.display = 'none';
    });
    const activeFrameEl = recorderIframe.contentDocument.getElementById(`frame-${state.activeFrameId}`);
    if (activeFrameEl) {
      activeFrameEl.style.display = 'block';
    }

    // Force a synchronous layout pass (reflow) in the iframe document so layout metrics are ready
    if (recorderIframe.contentDocument.body) {
      recorderIframe.contentDocument.body.offsetHeight;
    }

    // Re-run auto-sizing and line backgrounds inside the iframe for the active frame's elements
    if (recorderIframe.contentWindow.adjustAutoSizes) {
      recorderIframe.contentWindow.adjustAutoSizes();
    }
    if (recorderIframe.contentWindow.setupTextLineBgs) {
      recorderIframe.contentDocument.querySelectorAll(`#frame-${state.activeFrameId} [data-bg-anim]`).forEach(wrapper => {
        // Remove old overlay divs to prevent duplicates
        wrapper.querySelectorAll('.line-bg-overlay').forEach(el => el.remove());
        delete wrapper.dataset.bgInited;
        recorderIframe.contentWindow.setupTextLineBgs(wrapper);
        // Omit z-index: -1 to avoid it being hidden behind the canvas background in SVG foreignObject
        wrapper.querySelectorAll('.line-bg-overlay').forEach(el => {
          el.style.zIndex = '0';
        });
      });
    }

    // Overwrite in-iframe calculations using the parent page's high-precision calculation
    // (using already-loaded fonts in the parent page context).
    c.elements.forEach(el => {
      if (isElHiddenNow(el)) return;
      if (el.autoSize && (el.type === 'text' || el.type === 'button')) {
        const elWrapper = recorderIframe.contentDocument.querySelector(`[data-id="${el.id}"]`);
        if (elWrapper) {
          const span = elWrapper.querySelector('.auto-size-span');
          const block = elWrapper.querySelector('.auto-size-block');
          if (span && block) {
            const textToMeasure = span.textContent;
            if (typeof calculateAutoSize === 'function') {
              const computedSize = calculateAutoSize(el, textToMeasure);
              block.style.fontSize = computedSize + 'px';
              span.style.fontSize = computedSize + 'px';
            }
          }
        }
      }
    });

    // Make sure we have a well-formed XHTML container starting with div
    const xhtmlContainer = document.createElement('div');
    xhtmlContainer.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    xhtmlContainer.style.width = '100%';
    xhtmlContainer.style.height = '100%';
    xhtmlContainer.style.position = 'relative';
    
    // Clone the active ad structure
    const activeAd = recorderIframe.contentDocument.querySelector('#ad');
    if (activeAd) {
      activeAd.classList.remove('ad-loading');
      activeAd.classList.add('ad-visible');
    }
    const activeFrame = state.frames.find(f => f.id === state.activeFrameId);
    if (activeFrame) {
      const exclude = !!activeFrame.excludePersistent;
      const botLayer = recorderIframe.contentDocument.getElementById('layer-bot');
      const topLayer = recorderIframe.contentDocument.getElementById('layer-top');
      if (botLayer) botLayer.style.display = exclude ? 'block' : 'none';
      if (topLayer) topLayer.style.display = exclude ? 'block' : 'none';
    }
    const activeAdXml = new XMLSerializer().serializeToString(activeAd);
    
    cnv = document.createElement('canvas');
    cnv.width = c.width;
    cnv.height = c.height;
    cnv.style.cssText = 'position:fixed; top:-9999px; left:-9999px; visibility:hidden;';
    document.body.appendChild(cnv);

    const ctx = cnv.getContext('2d');
    // PNG export captures the active frame, so paint that frame's bg
    // beneath the SVG-rendered foreignObject.
    const _pngBg = (typeof getCanvasBg === 'function')
      ? getCanvasBg(c, state.activeFrameId)
      : c.bgColor;
    ctx.fillStyle = _pngBg || '#000';
    ctx.fillRect(0, 0, c.width, c.height);

    const svgStr = buildAdSnapshotSvg(styles, activeAdXml, c.width, c.height);
    const base64Svg = btoa(unescape(encodeURIComponent(svgStr)));
    const svgUrl = `data:image/svg+xml;base64,${base64Svg}`;

    await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        // A 150ms timeout ensures layout & inlined assets paint before canvas draw
        setTimeout(() => {
          ctx.drawImage(img, 0, 0);
          resolve();
        }, 150);
      };
      img.onerror = () => {
        reject(new Error('Image failed to load from SVG'));
      };
      img.src = svgUrl;
    });

    const projName = exportProjectBaseName('Ad');
    const fallbackSafe = projName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const prefix = (options.filenamePrefix && String(options.filenamePrefix).trim())
      ? String(options.filenamePrefix).trim().replace(/[^a-zA-Z0-9_-]/g, '_')
      : fallbackSafe;
    const fileName = options.fileName || `${prefix}_${c.width}x${c.height}.png`;
    if (options.returnBlob) {
      const blob = await new Promise(res => cnv.toBlob(res, 'image/png'));
      return blob ? { name: fileName, blob } : null;
    }
    const a = document.createElement('a');
    a.download = fileName;
    a.href = cnv.toDataURL('image/png');
    a.click();
  } catch (err) {
    console.error('PNG export failed:', err);
    showAdflowAlert('PNG export failed. Try the ZIP export instead.');
    return null;
  } finally {
    state.activeFrameId = prevActiveFrameId;
    if (recorderIframe) recorderIframe.remove();
    if (cnv && cnv.parentNode) cnv.remove();
  }
}

// Clear contents = remove all frame-specific elements from the active frame, keep
// persistent top/bottom layers. Maps to the "wipe the working frame" intent.
function clearCanvasFrame(c) {
  c.elements = c.elements.filter(el =>
    el.persistent === 'top' ||
    el.persistent === 'bottom' ||
    el.frameId !== state.activeFrameId
  );
  state.selectedElementId = null;
  state.layerSelection = [];
  pushHistory();
  render();
}

// When a data version is active, all generated output (live preview iframes, single
// exports, weight estimates) reflects that version — baked transiently then restored.
// This is synchronous and self-balancing: dmBakeRow saves whatever is currently on the
// element and restores it, so it nests safely inside an export that already baked the
// same row (dmRunExport sets activeVersion to the row it's exporting).
function generateExportHTML(targetCanvas, zipRef, isImageExport = false, options = {}) {
  const dm = state.dataMerge;
  const idx = (dm && dm.enabled && dm.activeVersion != null) ? dm.activeVersion : null;
  let html;
  if (idx == null) html = _generateExportHTMLRaw(targetCanvas, zipRef, isImageExport, options);
  else {
    const restore = dmBakeRow(idx);
    try { html = _generateExportHTMLRaw(targetCanvas, zipRef, isImageExport, options); }
    finally { restore(); }
  }
  if (zipRef) pruneUnreferencedZipAssets(zipRef, html);
  return html;
}
function getExportFilename(el, ext) {
  const dm = state.dataMerge;
  const _imgDyn = typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, 'image');
  if (_imgDyn && dm && dm.enabled && dm.activeVersion != null) {
    const row = dm.rows[dm.activeVersion];
    const sk = dmSlotKey(el);
    const col = dm.mappings[sk + '::image'];
    const val = row && row[col];
    if (val) {
      const base = String(val).replace(/\.[a-z0-9]+$/i, '').trim();
      if (base) return `${base}.${ext}`;
    }
  }

  let originalAssetId = el.assetId;
  if (state.compressedAssetsMap) {
    for (const [origId, compId] of Object.entries(state.compressedAssetsMap)) {
      if (compId === el.assetId) {
        originalAssetId = origId;
        break;
      }
    }
  }

  const nameInNames = state.assetNames && state.assetNames[originalAssetId];
  if (nameInNames) {
    const base = String(nameInNames).replace(/\.[a-z0-9]+$/i, '').trim();
    if (base) return `${base}.${ext}`;
  }

  // Path-like ids ("data/Elements/RMIT_white.svg") would otherwise become a
  // nested "assets/data/Elements/RMIT_white.svg.svg" in the zip.
  const id = String(el.assetId);
  if (id.includes('/')) {
    const base = id.split('/').pop().replace(/\.[a-z0-9]+$/i, '').trim();
    if (base) return `${base}.${ext}`;
  }
  return `${id}.${ext}`;
}

// Auto-size elements ship the font the EDITOR computed, not el.fontSize — while
// Auto-size is on, el.fontSize is just whatever was last typed into the (disabled)
// Font Size box and is never updated, so it can be wildly larger than what the
// canvas shows. The runtime fitter (adjustAutoSizes) used to be the only thing
// correcting it, which made the ad's text size depend on whether the preview
// iframe happened to have layout at startAd() time: an iframe with no layout
// reports every metric as 0, every candidate size "fits", and the search returns
// data-max-size — the text renders at the maximum font instead of the fitted one.
// Baking the editor's own calculateAutoSize() result makes preview and export
// start at the size the user approved. Mirrors what the PNG path already does
// (it overwrites the in-iframe fit with the parent page's calculation).
// Baking is only safe once the element's own web font has actually loaded in THIS
// page: calculateAutoSize measures a hidden div, so an unloaded @font-face means
// it measures the fallback and bakes a size for the wrong typeface. The editor
// preloads its fonts at boot (ensureAppFontsLoaded), but batch.html/preview.html
// don't, so check rather than assume — when it's not ready we bake nothing and the
// ad's own runtime fitter handles it as before, measuring the embedded font.
function bakedFontReady(el) {
  if (!el.fontFamily || !document.fonts || !document.fonts.check) return true;
  try { return document.fonts.check(`${el.weight || 400} 16px "${el.fontFamily}"`); }
  catch (e) { return false; }
}

function bakedAutoSize(el) {
  if (!el || !el.autoSize || typeof calculateAutoSize !== 'function') return null;
  if (!bakedFontReady(el)) return null;
  const size = calculateAutoSize(el, el.text);
  return (size > 0) ? size : null;
}

function _generateExportHTMLRaw(targetCanvas, zipRef, isImageExport = false, options = {}) {
  const c = targetCanvas || getActiveCanvas();
  if (!c) return '';
  const esc = (s) => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  // Adobe markup only in packaged (zip) exports — see AD SERVER TARGET.
  const adobeBuild = !!zipRef && !isImageExport && getExportAdServer() === 'adobe';
  const exitUrl = (state.clickTag || 'https://www.rmit.edu.au/').trim();
  let dynamicKeyframes = '';
  // Set true when any element actually emits an exit animation, so the shared
  // exit @keyframes are only included when used — an all-"none" export stays
  // byte-for-byte as it was before exit animations existed.
  let usesExitKeyframes = false;

  // frameId: the frame this copy of the layer is written into. Persistent layers
  // are written into every frame, so a per-frame visibility override decides
  // per copy. Without one (the shared Always Top / Bottom containers), the layer
  // is written if it shows on ANY frame and the runtime toggles it per frame.
  const renderEl = (el, frameCtx, frameId) => {
    if (frameId !== undefined ? !isElVisibleOnFrame(el, frameId) : !isElShownOnAnyFrame(el)) return '';
    // Mask layer: not rendered visibly — its geometry is baked into the SVG
    // mask attached to the image below it. Skip here.
    if (isActiveMask(el)) return '';
    // For rect/circle/button the opacity is the *fill* opacity and is applied to
    // the fill layer below — leave the wrapper at 1 so stroke/text aren't dragged
    // down. All other element types get the opacity on the wrapper as before.
    const isFillTypeWithStroke = el.type === 'rect' || el.type === 'circle' || el.type === 'button' || el.type === 'pixel';
    const wrapOpacity = isFillTypeWithStroke ? 1 : (el.opacity !== undefined ? el.opacity / 100 : 1);
    const fillOpacity = (el.opacity !== undefined ? el.opacity : 100) / 100;
    const wrapStyle = `position:absolute;left:${el.x}px;top:${el.y}px;width:${el.width}px;height:${el.height}px;transform:rotate(${el.rotation || 0}deg);opacity:${wrapOpacity};`;
    const wrapAttrs = `data-id="${el.id}" style="${wrapStyle}"`;

    const animType = animInEnabled(el) ? (el.animType || 'none') : 'none';
    // All per-id keyframes come from the one shared builder (see its comment).
    dynamicKeyframes += buildElementKeyframesCSS(el, { isImageExport, includeExit: !!frameCtx });
    if (frameCtx && !isImageExport && animOutEnabled(el)) usesExitKeyframes = true;
    const { entryConfig, entryVars, effConfig, effVars, effClass } = getElementAnimationCSS(el, isImageExport, frameCtx);
    // Continuous-effect wrapper goes OUTSIDE the entry wrapper. Clip-path entry
    // animations (swipe / typing) settle on `clip-path: inset(0 0 0 0)` (their
    // "fully revealed" state, kept by fill-mode), which clips to the element's
    // box. If a movement/scale effect (wiggle, pan, zoom, spin…) lived inside
    // that, its overflow past the box would get cropped in export/preview. With
    // the effect wrapper outer, it moves the (clipped) entry wrapper as a whole,
    // so the clip travels with the content instead of cropping it.
    // effClass goes on the TEXT SPAN further down, not here — Underline hugs the
    // type, and this wrapper is the whole layer box. The wrapper still carries
    // the custom properties, which the span inherits.
    const openDivs = `<div style="width:100%;height:100%;${effConfig}${effVars}"><div style="width:100%;height:100%;${entryConfig}${entryVars}">`;
    const closeDivs = `</div></div>`;

    // Keep hyphenated words together: draw from a copy whose text has a word joiner
    // after each in-word hyphen (displayTextFor, render-runtime.js). The layer itself
    // is untouched.
    if (keepsHyphenatedWords(el)) el = { ...el, text: joinHyphenatedWords(el.text) };

    if (el.type === 'text') {
      const ff = el.fontFamily ? el.fontFamily + ',sans-serif' : 'Arial,Helvetica,sans-serif';
      // Mirrors the editor span (script.js text builder) — without this, tracked
      // text renders narrower/wider in export than designed, and the runtime
      // auto-size fitter measures a different width than measureTextFits().
      const lsStyle = el.letterSpacing ? `letter-spacing:${el.letterSpacing}px;` : '';
      let content = esc(el.text).replace(/\n/g, '<br/>');

      const entranceHTML = buildTextEntranceHTML(el, esc, animType, isImageExport, undefined, undefined, { includeExit: !!frameCtx && !isImageExport });
      if (entranceHTML !== null) content = entranceHTML;
      const vAlignMap = { top: 'flex-start', middle: 'center', bottom: 'flex-end' };
      const hAlignMap = { left: 'flex-start', center: 'center', right: 'flex-end' };
      const jc = vAlignMap[el.verticalAlign || 'top'];
      const hjc = hAlignMap[el.textAlign || 'left'];
      const ta = el.textAlign || 'left';
      // Multi-line BG strategies:
      //   - Static (no anim, or an entrance that can't stage a bg, or
      //     animateBg=off): use `box-decoration-break: clone` + linear-gradient
      //     bg so each line gets its own background rectangle automatically.
      //   - Animate BG on a Typing / Reveal / Pop entrance: render the wrapper
      //     without inline bg, emit data-bg-* attrs, and let setupTextLineBgs()
      //     (in the runtime script) measure post-layout and inject per-line
      //     overlays with staggered animation timing so the bg arrival matches
      //     each line's share of the entrance duration.
      let bgStyle = '';
      let bgDataAttrs = '';
      const fadeBg = el.animFadeBg !== undefined ? el.animFadeBg : (el.type === 'button' ? true : !!el.animateBg);
      const lineBgMode = lineBgModeFor(animType);
      const useLineBgScript = el.hasBg && fadeBg && !isImageExport && !!lineBgMode;
      // Cursor Slide paints the background itself, on the strip that slides out
      // of the cursor (see cursorOwnsTextBg) — the layer must not also paint it
      // here, outside the mask.
      const bgOwnedByEntrance = cursorOwnsTextBg(el, animType, isImageExport);
      if (el.hasBg && !bgOwnedByEntrance) {
        const lr = el.bgPadL !== undefined ? el.bgPadL : 8;
        const tb = el.bgPadV !== undefined ? el.bgPadV : 4;
        const cov = el.bgCoverage !== undefined ? el.bgCoverage : 100;
        const opa = (el.bgOpacity !== undefined ? el.bgOpacity : 100) / 100;
        const bgRgba = hexToRgba(el.bg || '#000000', opa);
        if (useLineBgScript) {
          const dur = el.animDuration || 1;
          let offset = Number(el.bgOffset) || 0;
          if (offset === 0) offset = lineBgDefaultOffset(animType);
          const delay = (Number(el.animDelay) || 0) + offset;
          // Padding on the wrapper matches the static path's per-line padding — without
          // it, char.offsetLeft starts at 0 and the text appears shifted left by `lr`
          // compared to the editor (and to the static-bg variant of the same element).
          bgStyle = `display:inline-block;max-width:100%;position:relative;isolation:isolate;text-align:${ta};padding:${tb}px ${lr}px;`;
          bgDataAttrs = ` data-bg-anim="1" data-bg-mode="${lineBgMode}" data-bg-unit="${lineBgUnitFor(el, animType)}" data-bg-color="${bgRgba}" data-bg-pad-l="${lr}" data-bg-pad-v="${tb}" data-bg-cov="${cov}" data-bg-delay="${delay}" data-bg-duration="${dur}"`;
        } else {
          bgStyle = `display:inline;background-image:linear-gradient(${bgRgba},${bgRgba});background-repeat:no-repeat;background-position:left center;background-size:${cov}% 100%;padding:${tb}px ${lr}px;box-decoration-break:clone;-webkit-box-decoration-break:clone;`;
        }
      }
      const resolvedLH = getResolvedLineHeight(el);
      // data-fit-size is the editor's computed font; the runtime fitter applies it
      // verbatim instead of re-measuring (see bakedAutoSize).
      const fitSize = bakedAutoSize(el);
      const baseFont = fitSize != null ? fitSize : el.fontSize;
      const autoAttrs = el.autoSize
        ? ` class="auto-size-text" data-max-size="${el.maxFontSize !== undefined ? el.maxFontSize : (el.fontSize || 72)}" data-width="${el.width}" data-height="${el.height}"${fitSize != null ? ` data-fit-size="${fitSize}"` : ''}`
        : '';
      const blockClass = el.autoSize ? ' class="auto-size-block"' : '';
      // Underline rides the text span so it hugs the type rather than the box.
      const spanClasses = [el.autoSize ? 'auto-size-span' : '', effClass].filter(Boolean);
      const spanClass = spanClasses.length ? ` class="${spanClasses.join(' ')}"` : '';



      const innerSpan = (el.hasBg && !bgOwnedByEntrance)
        ? `<span${bgDataAttrs}${spanClass} style="color:${el.color};font-size:${baseFont}px;font-weight:${el.weight};line-height:${resolvedLH};font-family:${ff};${lsStyle}word-break:normal;overflow-wrap:normal;${textHyphenCss(el)}${bgStyle}">${content}</span>`
        : `<span${spanClass} style="display:inline;color:${el.color};font-size:${baseFont}px;font-weight:${el.weight};line-height:${resolvedLH};font-family:${ff};${lsStyle}word-break:normal;overflow-wrap:normal;${textHyphenCss(el)}">${content}</span>`;
      // font-size + line-height on the wrapper div eliminates the inherited body strut
      // (browser default ~16px * normal) which would push small-font text downward.
      const inner = `<div${blockClass} style="text-align:${ta};width:100%;font-size:${baseFont}px;line-height:${resolvedLH};">${innerSpan}</div>`;
      return `    <div ${wrapAttrs}${autoAttrs}>${openDivs}<div style="display:flex;flex-direction:column;justify-content:${jc};width:100%;height:100%;">${inner}</div>${closeDivs}</div>`;
    }
    if (el.type === 'rect') {
      return `    <div ${wrapAttrs}>${openDivs}<div style="width:100%;height:100%;background:${el.color};border-radius:${el.radius || 0}px;opacity:${fillOpacity};"></div>${strokeOverlayHTML(el)}${closeDivs}</div>`;
    }
    if (el.type === 'line') {
      return `    <div ${wrapAttrs}>${openDivs}<div style="width:100%;height:100%;background:${el.color};"></div>${closeDivs}</div>`;
    }
    if (el.type === 'circle') {
      return `    <div ${wrapAttrs}>${openDivs}<div style="width:100%;height:100%;background:${el.color};border-radius:50%;opacity:${fillOpacity};"></div>${strokeOverlayHTML(el)}${closeDivs}</div>`;
    }
    if (el.type === 'pixel') {
      // Match editor behaviour: gradient fills need an inline <linearGradient>
      // def referenced via url(#id) because SVG fill="" can't take CSS strings.
      const svgGrad = (typeof svgFillForCssColor === 'function') ? svgFillForCssColor(el.color, 'exp_' + el.id) : null;
      const pathFillAttr = svgGrad ? svgGrad.fillAttr : el.color;
      const defs = svgGrad ? svgGrad.defs : '';
      return `    <div ${wrapAttrs}>${openDivs}<div style="width:100%;height:100%;opacity:${fillOpacity};"><svg viewBox="0 0 578.52 556.76" width="100%" height="100%" preserveAspectRatio="none">${defs}<path fill="${pathFillAttr}" d="M290.78,0h-74.15v60.23h-123.75v125.78H0v184.74h92.88v125.78h123.5v60.23h65.55c152.85,0,287.74-123.5,287.74-277.62S444.14,0,290.78,0"/></svg></div>${strokeOverlayHTML(el)}${closeDivs}</div>`;
    }
    if (el.type === 'button') {
      const ff = el.fontFamily ? el.fontFamily + ',sans-serif' : 'Arial,Helvetica,sans-serif';
      // Mirrors the editor label span — keeps the runtime auto-size fitter's
      // width measurement consistent with measureTextFits() in script.js.
      const lsStyle = el.letterSpacing ? `letter-spacing:${el.letterSpacing}px;` : '';
      const alignMap = { left: 'flex-start', center: 'center', right: 'flex-end', justify: 'space-between' };
      const jc = alignMap[el.textAlign || 'center'];
      const paddingTB = el.paddingTB !== undefined ? el.paddingTB : 0;
      const paddingLR = el.paddingLR !== undefined ? el.paddingLR : 16;
      
      let btnContent = esc(el.text).replace(/\n/g, '<br/>');
      const btnEntranceHTML = buildTextEntranceHTML(el, esc, animType, isImageExport, undefined, undefined, { includeExit: !!frameCtx && !isImageExport });
      if (btnEntranceHTML !== null) btnContent = btnEntranceHTML;
      // Underline hugs the label, not the button's chrome.
      const btnFxClass = effClass ? ` class="${effClass}"` : '';

      let staggerStyle = '';
      if (!isImageExport && animType === 'zoom' && el.animStaggerText) {
        const timing = el.animBounce ? 'linear' : 'ease-out';
        staggerStyle = `display:inline-block;transform-origin:center;animation:anim-zoom-${el.id} ${el.animDuration || 1}s ${timing} ${(el.animDelay || 0) + 0.15}s both;`;
      }

      const spanStyle = el.wrapText
        ? `${staggerStyle || 'display:inline;'}word-break:normal;white-space:normal;max-width:100%;position:relative;${lsStyle}`
        : `${staggerStyle || 'display:inline;'}white-space:nowrap;position:relative;${lsStyle}`;

      const fadeBg = el.animFadeBg !== undefined ? el.animFadeBg : (el.type === 'button' ? true : !!el.animateBg);
      const chromeAnim = isImageExport ? '' : buttonChromeAnimCSS(el, animType, !!frameCtx);
      let bgAnimStyle = chromeAnim ? `;animation:${chromeAnim}` : '';
      if (!isImageExport && animType === 'zoom' && el.animStaggerText) {
        const timing = el.animBounce ? 'linear' : 'ease-out';
        bgAnimStyle = `;animation:anim-zoom-${el.id} ${el.animDuration || 1}s ${timing} ${el.animDelay || 0}s both;transform-origin:${getTransformOriginValue(el.zoomAnchor || 'center')}`;
      }

      const strokeHtml = strokeOverlayHTML(el);
      let animatedStrokeHtml = strokeHtml;
      if (strokeHtml && !isImageExport) {
        if (chromeAnim) {
          animatedStrokeHtml = strokeHtml.replace('style="position:absolute;inset:0;', `style="position:absolute;inset:0;animation:${chromeAnim};`);
        } else if (animType === 'zoom' && el.animStaggerText) {
          const timing = el.animBounce ? 'linear' : 'ease-out';
          animatedStrokeHtml = strokeHtml.replace('style="position:absolute;inset:0;', `style="position:absolute;inset:0;animation:anim-zoom-${el.id} ${el.animDuration || 1}s ${timing} ${el.animDelay || 0}s both;transform-origin:${getTransformOriginValue(el.zoomAnchor || 'center')};`);
        }
      }

      if (el.autoSize) {
        // See bakedAutoSize: ship the editor's computed label size, not el.fontSize.
        const fitSize = bakedAutoSize(el);
        const baseFont = fitSize != null ? fitSize : el.fontSize;
        const autoAttrs = ` class="auto-size-text" data-max-size="${el.maxFontSize !== undefined ? el.maxFontSize : (el.fontSize || 72)}" data-width="${el.width}" data-height="${el.height}" data-padding-lr="${paddingLR}" data-padding-tb="${paddingTB}" data-wrap="${el.wrapText ? '1' : '0'}" data-wrap-min="${el.wrapMinSize !== undefined ? el.wrapMinSize : 14}"${fitSize != null ? ` data-fit-size="${fitSize}"` : ''}`;
        return `    <div ${wrapAttrs}${autoAttrs}>${openDivs}<div style="position:absolute;inset:0;background:${el.bg};border-radius:${el.radius || 0}px;opacity:${fillOpacity}${bgAnimStyle};"></div><div class="auto-size-block" style="position:relative;width:100%;height:100%;color:${el.color};font-size:${baseFont}px;font-weight:${el.weight || '600'};display:flex;align-items:center;justify-content:${jc};text-align:${el.textAlign || 'center'};font-family:${ff};cursor:pointer;padding:${paddingTB}px ${paddingLR}px;box-sizing:border-box;${el.wrapText ? 'word-break:normal;' : ''}"><span class="auto-size-span${effClass ? ' ' + effClass : ''}" style="${spanStyle}">${btnContent}</span></div>${animatedStrokeHtml}${closeDivs}</div>`;
      } else {
        const normalBlockStyle = `position:relative;width:100%;height:100%;color:${el.color};font-size:${el.fontSize}px;font-weight:${el.weight || '600'};display:flex;align-items:center;justify-content:${jc};text-align:${el.textAlign || 'center'};font-family:${ff};cursor:pointer;padding:${paddingTB}px ${paddingLR}px;box-sizing:border-box;`;
        return `    <div ${wrapAttrs}>${openDivs}<div style="position:absolute;inset:0;background:${el.bg};border-radius:${el.radius || 0}px;opacity:${fillOpacity}${bgAnimStyle};"></div><div style="${normalBlockStyle}"><span${btnFxClass} style="${spanStyle}">${btnContent}</span></div>${animatedStrokeHtml}${closeDivs}</div>`;
      }
    }
    if (el.type === 'image' && el.assetId) {
      let src = state.assets[el.assetId] || el.assetId;
      if (src === 'data/Elements/RMIT_white.svg' || src === 'data/Elements/RMIT_White.svg') {
        src = 'data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiPz4KPHN2ZyBpZD0iTGF5ZXJfMiIgZGF0YS1uYW1lPSJMYXllciAyIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMTkuNjcgNzYuMjMiPgogIDxkZWZzPgogICAgPHN0eWxlPgogICAgICAuY2xzLTEgewogICAgICAgIGZpbGw6ICNmZmY7CiAgICAgIH0KICAgIDwvc3R5bGU+CiAgPC9kZWZzPgogIDxnIGlkPSJMYXllcl8xLTIiIGRhdGEtbmFtZT0iTGF5ZXIgMSI+CiAgICA8ZyBpZD0iUk1JVF93aGl0ZSI+CiAgICAgIDxnPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTI2LjIxLDBoLTYuNjh2NS40M2gtMTEuMTV2MTEuMzRIMHYxNi42NWg4LjM3djExLjM0aDExLjEzdjUuNDNoNS45MWMxMy43OCwwLDI1LjkzLTExLjEzLDI1LjkzLTI1LjAyUzQwLjAzLDAsMjYuMjEsMCIvPgogICAgICAgIDxwb2x5Z29uIGNsYXNzPSJjbHMtMSIgcG9pbnRzPSIxNjAuNDEgNC43OSAxNjYuMjMgNC43OSAxNjYuMjMgNDUuMzcgMTYwLjQxIDQ1LjM3IDE2MC40MSA0Ny40NiAxODAuNTggNDcuNDYgMTgwLjU4IDQ1LjM3IDE3NC43OCA0NS4zNyAxNzQuNzggNC43OSAxODAuNTggNC43OSAxODAuNTggMi42NyAxNjAuNDEgMi42NyAxNjAuNDEgNC43OSIvPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTIxOC45NCwyLjY1aC0zNS44OGwtLjczLDExLjgxaDIuMTJjMS4yMy04LjU4LDIuODEtMTAuNjEsMTIuMjctMTAuMTN2NDEuMDNoLTYuMTh2Mi4xaDIwLjk2di0yLjFoLTYuMThWNC4zM2M5LjQ0LS40OCwxMS4wNiwxLjU1LDEyLjI3LDEwLjEzaDIuMDhsLS43My0xMS44MVoiLz4KICAgICAgICA8cGF0aCBjbGFzcz0iY2xzLTEiIGQ9Ik0xNDIuMjMsNS40N3YzOS44OWgtNS43N3YyLjFoMjAuMTR2LTIuMWgtNS43N1Y0Ljc3aDUuNzV2LTIuMTRoLTE2LjU0bC05LjcyLDMwLjY1LTkuMzctMzAuNjVoLTE2LjQ3djIuMTJoNS43OXY0MC42aC02LjI1Yy01LjgyLjE0LTUuOTEtNC44MS01Ljg4LTUuODQuMDktMTAuOTMtMi4zNy0xNC44OS0xMi44NC0xNi41MXYtLjE0YzYuMjUtLjY2LDE0LjIzLTIuNDQsMTQuMjMtMTAuMDEsMC05LjMzLTguNjktMTAuMi0xNi4wMy0xMC4yaC0yMS42djIuMTJoNS43OXY0MC42aC01Ljc5djIuMTJoMjAuMTZ2LTIuMTJoLTUuNzl2LTIxLjM5YzMuNzItLjE0LDcuOTEuOCw5Ljc4LDIuNDIsMS43NiwxLjQ4LDIuNjksNi4wOSwyLjY5LDExLjYzLDAsNi44NCwzLjU0LDkuNDQsMTAuMzMsOS40NGgxOS40M3YtMi4xaC01LjY2VjUuNDdoLjE0bDEzLjM0LDQyLjAxaDIuMjZsMTMuNDMtNDIuMDFoLjIxWk03Ni4yNywyMS44NWwtLjAyLjAyVjQuNzdoNS44NGM1Ljk4LDAsOC4xOSwxLjUxLDguMTksOS4wMywwLDYtMi40OSw4LjA1LTguNTEsOC4wNWgtNS41WiIvPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTc4LjU1LDU5Ljk0djkuNjljMCwyLjY3LTEuNjcsNC4yNC00LjIsNC4yNHMtNC4yLTEuNTUtNC4yLTQuMnYtOS43NGMwLTEuMTItLjQ4LTEuNi0xLjYtMS42aC0yLjUxdjIuMTRoMS4wN2MuMzQsMCwuNTUuMTguNTUuNTVoLS4wMnMwLDguNzQsMCw4Ljc0YzAsMy44MywyLjc0LDYuNDUsNi43Myw2LjQ1czYuNjYtMi42Miw2LjY2LTYuNDV2LTguNzRjMC0uMzYuMjEtLjU1LjU1LS41NWgxLjA3di0yLjE0aC0yLjQ5Yy0xLjEyLDAtMS42Mi40OC0xLjYyLDEuNiIvPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTk3LjM5LDU5Ljk0djkuNTNjMCwxLC4xOCwyLjM5LjE4LDIuMzloLS4wNXMtLjgyLTEuNDYtMS40Ni0yLjM5bC03LjgyLTExLjEzaC0yLjI2djE0Ljg3YzAsLjM0LS4yMS41NS0uNTUuNTVoLTEuMDd2Mi4xNGgyLjUxYzEuMTIsMCwxLjYtLjQ4LDEuNi0xLjZ2LTkuNTNjMC0uOTgtLjE2LTIuMzktLjE2LTIuMzloLjA1cy44LDEuNDYsMS40NCwyLjM5bDcuODUsMTEuMTNoMi4yNHYtMTQuODdjMC0uMzYuMjEtLjU1LjU1LS41NWgxLjA3di0yLjE0aC0yLjQ5Yy0xLjE0LDAtMS42Mi40OC0xLjYyLDEuNiIvPgogICAgICAgIDxwb2x5Z29uIGNsYXNzPSJjbHMtMSIgcG9pbnRzPSIxMDQuMjEgNjAuNDkgMTA1LjkyIDYwLjQ5IDEwNS45MiA3My43NiAxMDQuMjEgNzMuNzYgMTA0LjIxIDc1LjkxIDExMC4wMSA3NS45MSAxMTAuMDEgNzMuNzYgMTA4LjMgNzMuNzYgMTA4LjMgNjAuNDkgMTEwLjAxIDYwLjQ5IDExMC4wMSA1OC4zNCAxMDQuMjEgNTguMzQgMTA0LjIxIDYwLjQ5Ii8+CiAgICAgICAgPHBhdGggY2xhc3M9ImNscy0xIiBkPSJNMTI0LjEsNTkuNzhsLTMuODUsMTAuODNjLS4zNC45Ni0uNjYsMi40Mi0uNjYsMi40MmgtLjA1cy0uMzQtMS40OC0uNjYtMi40MmwtMy44NS0xMC44M2MtLjQxLTEuMTYtLjg0LTEuNDQtMi4wOC0xLjQ0aC0xLjM5djIuMTRoLjM0Yy40MywwLC42Ni4wOS44Mi41NWgtLjAybDUuNTIsMTQuODdoMi42NWw1LjUyLTE0Ljg3Yy4xNi0uNDYuMzYtLjU1LjgyLS41NWguMzR2LTIuMTRoLTEuMzljLTEuMjMsMC0xLjY0LjI3LTIuMDUsMS40NCIvPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTEzOS4zNiw3My4yNGMwLC4zNC0uMjEuNTUtLjU1LjU1aC01LjEzYy0uMzQsMC0uNTUtLjIxLS41NS0uNTV2LTUuMTFoNi4xNHYtMi4xNGgtNi4xNHYtNS41aDVjLjM0LDAsLjU1LjE4LjU1LjU1djEuMTJoMi4yNnYtMi4yMWMwLTEuMTItLjQ4LTEuNi0xLjYtMS42aC0xMC4zM3YyLjE0aDEuNjJ2MTMuODRjMCwxLjEyLjQ4LDEuNiwxLjYsMS42aDcuODJjMS4xMiwwLDEuNi0uNDgsMS42LTEuNnYtMi4yMWgtMi4yOHYxLjEyWiIvPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTE1Ni4xMyw3My4xOWwtMi4xMi00LjJjLS4zLS41Ny0uNzUtLjgtLjc1LS44di0uMDVjMS4yNS0uMjcsMy4xNy0xLjcxLDMuMTctNC42NSwwLTMuMjItMi4xNy01LjE1LTUuMjUtNS4xNWgtNy42NnYyLjE0aDEuNjJ2MTUuNDJoMi40OXYtN2gyLjI4Yy45NiwwLDEuMjguMTQsMS43My45NmwyLjM5LDQuNzJjLjU3LDEuMTQsMS4wNywxLjMyLDIuNDQsMS4zMmgxLjIzdi0yLjE0aC0uMzJjLS42MiwwLTEtLjA1LTEuMjUtLjU3TTE1MC44Niw2Ni43OGgtMy4yNHYtNi4zaDMuMjhjMS44NSwwLDIuOTcsMS4xNCwyLjk3LDMuMXMtMS4xMiwzLjE5LTMuMDEsMy4xOSIvPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTE2Mi4zNSw2Mi42OGMwLTEuMzIsMS4xOS0yLjM3LDMuMDgtMi4zNywxLjM5LDAsMi43MS42OCwyLjcxLDEuNnYuODJoMi4yOHYtMS40NGMwLTIuMzktMy4xMi0zLjI0LTUtMy4yNC0zLjMzLDAtNS42MywyLjA1LTUuNjMsNC43LDAsNS40Nyw4LjQ4LDQuOSw4LjQ4LDguNTgsMCwxLjYyLTEuMzcsMi42Mi0zLjAxLDIuNjItMi41MSwwLTQuMjctMS45Ny00LjM5LTIuMTFsLTEuNDUsMS43NHMyLjA4LDIuNjIsNS44MiwyLjYyYzMuNDcsMCw1LjU3LTIuMyw1LjU3LTUsMC01Ljc3LTguNDYtNC45Ny04LjQ2LTguNTMiLz4KICAgICAgICA8cGF0aCBjbGFzcz0iY2xzLTEiIGQ9Ik0xNjAuODcsNzEuODJzMCwwLC4wMS4wMWguMDFzLS4wMi0uMDEtLjAyLS4wMVoiLz4KICAgICAgICA8cG9seWdvbiBjbGFzcz0iY2xzLTEiIHBvaW50cz0iMTczLjQxIDYwLjQ5IDE3NS4xMiA2MC40OSAxNzUuMTIgNzMuNzYgMTczLjQxIDczLjc2IDE3My40MSA3NS45MSAxNzkuMjEgNzUuOTEgMTc5LjIxIDczLjc2IDE3Ny41IDczLjc2IDE3Ny41IDYwLjQ5IDE3OS4yMSA2MC40OSAxNzkuMjEgNTguMzQgMTczLjQxIDU4LjM0IDE3My40MSA2MC40OSIvPgogICAgICAgIDxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTE5NC40LDU4LjM3aC0xMi4wOWMtMS4xMiwwLTEuNDguMzctMS40OCwxLjQ4djIuM2gyLjIxdi0xLjEyYzAtLjM3LjIxLS41NS41NS0uNTVoMy41MXYxNS40MmgyLjQ5di0xNS40MmgzLjU0Yy4zNCwwLC41NS4xOC41NS41NXYxLjEyaDIuMjF2LTIuM2MwLTEuMTItLjM2LTEuNDgtMS40OC0xLjQ4Ii8+CiAgICAgICAgPHBhdGggY2xhc3M9ImNscy0xIiBkPSJNMjA4LjAxLDU5LjY5bC0yLjY1LDQuNDJjLS41OS45Ni0xLjA3LDEuOTYtMS4wNywxLjk2aC0uMDVzLS41LS45OC0xLjA3LTEuOTZsLTIuNjctNC40MmMtLjcxLTEuMTYtMS4xOS0xLjM1LTIuMzctMS4zNWgtMS4xNHYyLjE0aC41Yy41MiwwLC43NS4wOSwxLjA3LjYybDQuNDUsNy4xNGguMDJ2Ny42NmgyLjQ5di03LjY2bDQuNDItNy4xNGMuMzItLjUyLjU3LS42MiwxLjA5LS42MmguNDh2LTIuMTRoLTEuMTRjLTEuMTksMC0xLjY5LjE4LTIuMzcsMS4zNSIvPgogICAgICA8L2c+CiAgICA8L2c+CiAgPC9nPgo8L3N2Zz4=';
        state.assets[el.assetId] = src; // upgrade legacy state
      }
      // WebP converted for Adobe by addCanvasAssetsToZip (packaged exports only).
      if (zipRef && adobeBuild && exportImageTranscodes.has(src)) src = exportImageTranscodes.get(src);
      if (zipRef && src.startsWith('data:image/')) {
        const b64Parts = src.split(',');
        const b64Data = b64Parts[1];
        const mimeMatch = b64Parts[0].match(/data:image\/([a-zA-Z0-9+]+);/);
        let ext = 'png';
        if (mimeMatch) {
          const mime = mimeMatch[1].toLowerCase();
          if (mime === 'jpeg') ext = 'jpg';
          else if (mime === 'svg+xml') ext = 'svg';
          else ext = mime;
        }
        const exportName = getExportFilename(el, ext);
        const filename = `assets/${exportName}`;
        zipRef.file(filename, b64Data, { base64: true });
        src = filename;
      } else if (zipRef && src.startsWith('data/Elements/')) {
        const filename = src.split('/').pop();
        src = `assets/${filename}`;
      }
      // Layer-based mask (v0.16.50 revamp): clip the image with CSS
      // `clip-path` using inline shape functions. See script.js
      // `buildMaskClipPath` for the rationale (same algorithm, same
      // function — declared in script.js which loads after this file
      // but renderEl only runs at export time, long after page load).
      let maskCss = '';
      let maskImgStyle = '';
      let maskInnerExit = '';
      const maskAbove = findMaskAbove(c, el);
      if (maskAbove && typeof buildMaskClipPath === 'function') {
        const cp = buildMaskClipPath(maskAbove, el);
        maskCss = `clip-path:${cp};-webkit-clip-path:${cp};`;
        
        let animations = [];
        
        // 1. Entrance transition on the mask
        if (typeof generateMaskClipPathKeyframes === 'function' && !isImageExport) {
          const maskAnim = generateMaskClipPathKeyframes(maskAbove, el);
          if (maskAnim) {
            dynamicKeyframes += '\n' + maskAnim.keyframes;
            animations.push(maskAnim.animationCss);
          }
        }
        
        // 2. Continuous FX on the mask
        if (typeof getElementAnimationCSS === 'function' && !isImageExport) {
          // The mask's own Move keyframes (per-layer ones only): masks are
          // skipped by renderEl's emitter, so they're added here.
          dynamicKeyframes += buildMaskPanKeyframesCSS(maskAbove);
          const maskEff = getElementAnimationCSS(maskAbove, isImageExport);
          if (maskEff.effConfig) {
            const animRule = maskEff.effConfig.replace('animation:', '').trim();
            if (animRule) {
              animations.push(animRule);
            }
            maskCss += maskEff.effVars;
          }
          
          if (typeof getInverseElementAnimationCSS === 'function') {
            const maskInverseEff = getInverseElementAnimationCSS(maskAbove, isImageExport, el);
            if (maskInverseEff.effConfig) {
              maskImgStyle = `${maskInverseEff.effConfig}${maskInverseEff.effVars}`;
            }
          }

          // Apply transform-origin to both the parent mask wrapper and the child image
          const maskCenterX = maskAbove.x + maskAbove.width / 2 - el.x;
          const maskCenterY = maskAbove.y + maskAbove.height / 2 - el.y;
          maskCss += `transform-origin:${maskCenterX}px ${maskCenterY}px;`;
          maskImgStyle += `transform-origin:${maskCenterX}px ${maskCenterY}px;`;
        }
        
        // 3. Exit ("out") on the mask — the mask wrapper itself is dropped from
        //    the export, so its exit must play on the masked image. Mirrors
        //    render-runtime's timing (exitStart after the IN delay) and gating
        //    (per-frame elements only, animOutEnabled). Swipe exits animate
        //    clip-path and would clobber the mask shape on this node, so they
        //    run on the inner image container instead.
        if (frameCtx && !isImageExport && animOutEnabled(maskAbove)) {
          const mExitType = maskAbove.exitType || 'fade-out';
          const mDelay = animInEnabled(maskAbove) ? (maskAbove.animDelay || 0) : 0;
          const mStart = (maskAbove.exitStart !== undefined ? maskAbove.exitStart : 1.5) + mDelay;
          const mDur = maskAbove.exitDuration !== undefined ? maskAbove.exitDuration : DEFAULT_EXIT_MOTION_DURATION;
          const mFade = maskAbove.exitFade !== false;
          const mDir = maskAbove.exitDirection || (mExitType === 'swipe' ? 'left' : 'down');
          let mName = '';
          if (mExitType === 'fade-out') mName = 'anim-fade-out';
          else if (mExitType === 'blur') mName = `anim-blur-out${mFade ? '' : '-nofade'}`;
          else if (mExitType === 'slide') { mName = `anim-slide-out-${maskAbove.id}`; dynamicKeyframes += '\n' + getSlideOutKeyframes(maskAbove); }
          else if (mExitType === 'zoom') { mName = `anim-zoom-out-${maskAbove.id}`; dynamicKeyframes += '\n' + getZoomOutKeyframes(maskAbove); }
          else if (mExitType === 'swipe') maskInnerExit = `animation:anim-swipe-out-${mDir}${mFade ? '-fade' : ''} ${mDur}s ease-in ${mStart}s forwards;`;
          if (mName || maskInnerExit) usesExitKeyframes = true;
          if (mName) animations.push(`${mName} ${mDur}s ease-in ${mStart}s forwards`);
        }

        if (animations.length > 0) {
          maskCss += `animation:${animations.join(', ')};`;
        }
      }
      const innerRadiusStyle = el.radius ? `border-radius:${el.radius}px;overflow:hidden;` : '';
      return `    <div data-id="${el.id}" style="${wrapStyle}${maskCss}">${openDivs}<div style="width:100%;height:100%;${innerRadiusStyle}${maskInnerExit}"><img src="${src}" style="width:100%;height:100%;object-fit:${el.objectFit || 'contain'};${maskImgStyle}" alt="${esc(el.altText || '')}" /></div>${closeDivs}</div>`;
    }
    return '';
  };


  // Filter out skipped frames unless (a) it's a static image export of the
  // active frame, OR (b) the caller explicitly requested skipped frames be
  // included via `state._exportIncludeSkippedFrames` (set by the Export
  // dialogue's "Skip flagged frames" toggle).
  const includeSkipped = !!state._exportIncludeSkippedFrames;
  const isPreviewCurrent = !zipRef && !isImageExport && state.previewCurrentOnly;
  
  let activeFrames = [];
  let isCurrentWithPrev = false;

  if (isPreviewCurrent) {
    const f = state.frames.find(frame => frame.id === state.activeFrameId);
    if (f) {
      const allActive = state.frames.filter(frame => includeSkipped || !frame.skip);
      const idx = allActive.findIndex(frame => frame.id === f.id);
      const hasTransition = f.transition && f.transition !== 'none';
      if (hasTransition && idx > 0) {
        const prevFrameForCurrent = allActive[idx - 1];
        activeFrames = [prevFrameForCurrent, f];
        isCurrentWithPrev = true;
      } else if (hasTransition && idx === 0 && state.loopAd && allActive.length > 1) {
        const prevFrameForCurrent = allActive[allActive.length - 1];
        activeFrames = [prevFrameForCurrent, f];
        isCurrentWithPrev = true;
      } else {
        activeFrames = [f];
        isCurrentWithPrev = false;
      }
    } else {
      activeFrames = state.frames.filter(frame => includeSkipped || !frame.skip);
    }
  } else {
    activeFrames = state.frames.filter(f =>
      includeSkipped ||
      !f.skip ||
      (isImageExport && f.id === state.activeFrameId)
    );
  }

  // Each frame div paints its own bg so animations show bg changes
  // correctly between frames. Falls back to c.bgColor when no override.
  const _frameBgOf = (fid) => (typeof getCanvasBg === 'function')
    ? getCanvasBg(c, fid)
    : ((c.bgByFrame && c.bgByFrame[fid] !== undefined) ? c.bgByFrame[fid] : c.bgColor);

  let framesHTML = '';
  const frameData = [];
  // Bg of the frame that is initially display:block. #ad paints this (not
  // c.bgColor): with fractional devicePixelRatio the frame layer's edges get
  // antialiased, and a differently-coloured #ad beneath bleeds through as
  // 1px hairlines around the ad. Same-colour beneath = invisible blend.
  let initialAdBg = null;
  activeFrames.forEach((f, i) => {
    const excludePers = !!f.excludePersistent;

    // Effective playable duration of this frame, computed up-front (it normally
    // lives further down with frameData) because per-element EXIT animations are
    // delayed to finish exactly as this duration elapses, and must use the same
    // value the runtime frame timer uses.
    // In current frame preview, we show the previous frame (index 0) briefly, then transition to index 1 (active frame)
    const isFirstOfPreviewCurrent = isPreviewCurrent && isCurrentWithPrev && i === 0;
    const isSecondOfPreviewCurrent = isPreviewCurrent && isCurrentWithPrev && i === 1;
    let durationVal = f.duration || 2;
    if (isFirstOfPreviewCurrent) durationVal = Math.min(1.0, f.duration || 2);
    // frameCtx marks a per-frame element so it's eligible for an exit animation
    // (persistent layers omit it). Exit timing is independent of the frame, so it
    // plays on any frame; image export still suppresses it (handled downstream).
    const frameCtx = { perFrame: true };

    const frameElsList = [];
    if (!excludePers) {
      c.elements.filter(e => e.persistent === 'bottom').forEach(e => frameElsList.push(renderEl(e, undefined, f.id)));
    }
    c.elements.filter(e => e.persistent === false && e.frameId === f.id).forEach(e => frameElsList.push(renderEl(e, frameCtx, f.id)));
    if (!excludePers) {
      c.elements.filter(e => e.persistent === 'top').forEach(e => frameElsList.push(renderEl(e, undefined, f.id)));
    }
    const frameEls = frameElsList.join('\n');

    const displayStyle = (isImageExport || isPreviewCurrent)
      ? (f.id === state.activeFrameId ? 'block' : 'none')
      : (i === 0 ? 'block' : 'none');

    const displayStyleVal = isPreviewCurrent
      ? (isCurrentWithPrev ? (isFirstOfPreviewCurrent ? 'block' : 'none') : 'block')
      : displayStyle;

    const frameBg = _frameBgOf(f.id);
    if (displayStyleVal === 'block' && initialAdBg === null) initialAdBg = frameBg;
    framesHTML += `<div class="frame" id="frame-${f.id}" style="display:${displayStyleVal};width:100%;height:100%;position:absolute;inset:0;background:${frameBg};">\n${frameEls}\n</div>\n`;

    let transitionVal = f.transition || 'fade';
    if (isPreviewCurrent) {
      transitionVal = isFirstOfPreviewCurrent ? 'none' : (f.transition || 'fade');
    } else if (i === 0) {
      transitionVal = state.loopAd ? (f.transition || 'none') : 'none';
    }

    frameData.push({
      id: f.id,
      duration: durationVal,
      transition: transitionVal,
      transitionDuration: f.transitionDuration || 0.5,
      transitionFade: f.transitionFade,
      // Resolved here rather than looked up in the player, because the choice
      // depends on the frame's own settings (see getFrameTransTiming) and not
      // on the preset name alone.
      transitionTiming: getFrameTransTiming(transitionVal, f),
      excludePersistent: excludePers
    });
  });

  // Standard build: Google's documented pattern (DV360, CM360, Ad Manager) — the
  // clickTag variable in <head> and the click wired on the element itself, which
  // is what their upload checks look for. The Adobe build routes the click
  // through AMOLibrary in a script listener instead (see the 'load' handler).
  const clickHref = adobeBuild ? 'javascript:void(0);' : 'javascript:window.open(window.clickTag)';
  let clickAreasHTML = '';
  if (!isImageExport) {
    if (c.fullClickArea !== false) {
      clickAreasHTML = `<a class="clickArea" href="${clickHref}" style="position:absolute;inset:0;z-index:9999;display:block;"></a>`;
    } else {
      const clickBtns = c.elements.filter(e => e.type === 'button' && e.isClickArea);
      if (clickBtns.length > 0) {
        clickAreasHTML = clickBtns.map(btn => `<a class="clickArea" href="${clickHref}" style="position:absolute;left:${btn.x}px;top:${btn.y}px;width:${btn.width}px;height:${btn.height}px;z-index:9999;display:block;"></a>`).join('\n    ');
      }
    }
  }

  // Only include @font-face rules for fonts and weights actually used in this
  // canvas. Preferred source: the subset font cached by addCanvasAssetsToZip
  // (base64 data URI, no font file in the zip). Cache miss → legacy file URL:
  // either the .woff2 that addCanvasAssetsToZip packed on subset failure, or
  // data/fonts/ for the zipless preview-iframe path before any size calc.
  const fontFaceRules = [];
  const fontPrefix = zipRef ? 'assets/' : 'data/fonts/';
  const fontSpecs = (typeof collectFontSubsetSpecs === 'function') ? collectFontSubsetSpecs(c) : null;

  if (fontSpecs) {
    fontSpecs.forEach(spec => {
      const entry = (typeof fontSubsetter !== 'undefined') ? fontSubsetter.peek(spec) : null;
      const src = entry
        ? `url('${entry.dataUrl}') format('opentype')`
        : `url('${fontPrefix}${spec.woff2}') format('woff2')`;
      fontFaceRules.push(`  @font-face { font-family: '${spec.family}'; src: ${src}; font-weight: ${spec.weight}; }`);
    });
  } else {
    const req = getRequiredFonts(c);
    if (req.museo.has(300)) {
      fontFaceRules.push(`  @font-face { font-family: 'Museo'; src: url('${fontPrefix}Museo300-Regular.woff2') format('woff2'); font-weight: 300; }`);
    }
    if (req.museo.has(500)) {
      fontFaceRules.push(`  @font-face { font-family: 'Museo'; src: url('${fontPrefix}Museo500-Regular.woff2') format('woff2'); font-weight: 500; }`);
    }
    if (req.museo.has(700)) {
      fontFaceRules.push(`  @font-face { font-family: 'Museo'; src: url('${fontPrefix}Museo700-Regular.woff2') format('woff2'); font-weight: 700; }`);
    }
    if (req.helvetica.has(300)) {
      fontFaceRules.push(`  @font-face { font-family: 'Helvetica Neue LT Pro'; src: url('${fontPrefix}helveticaneueltpro_lt.woff2') format('woff2'); font-weight: 300; }`);
    }
    if (req.helvetica.has(400)) {
      fontFaceRules.push(`  @font-face { font-family: 'Helvetica Neue LT Pro'; src: url('${fontPrefix}helveticaneueltpro_roman.woff2') format('woff2'); font-weight: 400; }`);
    }
    if (req.helvetica.has(500)) {
      fontFaceRules.push(`  @font-face { font-family: 'Helvetica Neue LT Pro'; src: url('${fontPrefix}helveticaneueltpro.woff2') format('woff2'); font-weight: 500; }`);
    }
  }

  activeFrames.forEach((f, i) => {
    if (i > 0 || (i === 0 && state.loopAd) || (i === 0 && isPreviewCurrent)) {
      const kf = getFrameTransitionKeyframes(f, c);
      if (kf) {
        dynamicKeyframes += '\n' + kf;
      }
    }
  });

  // Shared Always Bottom / Always Top containers, used on frames that exclude the
  // persistent layers from their own stack. One copy serves every such frame, so a
  // layer whose visibility differs between the frames is wrapped and tagged with
  // the frames it shows on (data-pfv=",1,3,"); updatePersistentLayersVisibility
  // flips it as frames change. Its starting state is written inline for the frame
  // shown first, which is also what a PNG capture (no script) relies on.
  const initialFrameId = (isImageExport || (isPreviewCurrent && !isCurrentWithPrev))
    ? state.activeFrameId
    : (activeFrames[0] ? activeFrames[0].id : state.activeFrameId);
  let usesFrameVis = false;   // emit the runtime toggle only when something needs it
  const sharedLayerHTML = (tier) => c.elements.filter(e => e.persistent === tier).map(e => {
    const html = renderEl(e);
    if (!html) return '';
    const shownOn = activeFrames.filter(f => isElVisibleOnFrame(e, f.id)).map(f => f.id);
    if (shownOn.length === activeFrames.length) return html;
    usesFrameVis = true;
    const vis = shownOn.includes(initialFrameId) ? '' : 'visibility:hidden;';
    return `    <div data-pfv=",${shownOn.join(',')}," style="position:absolute;inset:0;pointer-events:none;${vis}">\n${html}\n    </div>`;
  }).join('\n');
  const elsBot = sharedLayerHTML('bottom');
  const elsTop = sharedLayerHTML('top');

  const activeFrameIdx = activeFrames.findIndex(f => f.id === state.activeFrameId);
  const initExclude = (activeFrameIdx >= 0) ? !!activeFrames[activeFrameIdx].excludePersistent : (activeFrames[0] ? !!activeFrames[0].excludePersistent : false);

  return `<!DOCTYPE html>
<html lang="en">
<head>
${adobeBuild ? `<script src="${ADOBE_AMO_LIBRARY_URL}"></script>
` : ''}<meta charset="UTF-8">
<title>Ad</title>
<meta name="ad.size" content="width=${c.width},height=${c.height}">
<script type="text/javascript">var clickTag = ${jsStringLiteral(exitUrl)};</script>${adobeBuild ? `
<script>amo.registerClick("clickTag", ${jsStringLiteral(exitUrl)});</script>` : ''}
<style>
${fontFaceRules.join('\n')}
${dynamicKeyframes}

  @keyframes anim-fade-in { from { opacity: 0; } to { opacity: 1; } }
  @keyframes anim-rise { from { transform: translateY(115%); } to { transform: translateY(0); } }
  @keyframes anim-rise-down { from { transform: translateY(-115%); } to { transform: translateY(0); } }
  @keyframes anim-rise-left { from { transform: translateX(-115%); } to { transform: translateX(0); } }
  @keyframes anim-rise-right { from { transform: translateX(115%); } to { transform: translateX(0); } }
  @keyframes anim-word-pop { from { opacity: 0; transform: scale(0.72); } to { opacity: 1; transform: scale(1); } }
  @keyframes anim-cursor-slide { from { transform: translateX(-106%); } to { transform: translateX(0); } }
  @keyframes anim-cursor-center { from { transform: translateX(var(--cur-shift, 53%)); } to { transform: translateX(0); } }
  @keyframes anim-cursor-blink { 0%, 39% { opacity: 1; } 40%, 69% { opacity: 0; } 70%, 100% { opacity: 1; } }
  @keyframes anim-cursor-hide { from { opacity: 1; } to { opacity: 0; } }
  @keyframes anim-unreveal-up { from { transform: translateY(0); } to { transform: translateY(115%); } }
  @keyframes anim-unreveal-down { from { transform: translateY(0); } to { transform: translateY(-115%); } }
  @keyframes anim-unreveal-left { from { transform: translateX(0); } to { transform: translateX(-115%); } }
  @keyframes anim-unreveal-right { from { transform: translateX(0); } to { transform: translateX(115%); } }
  @keyframes anim-zoom-in { from { opacity: 0; transform: scale(var(--zoom-from, 1.1)); } to { opacity: 1; transform: scale(1); } }
  @keyframes anim-zoom-in-nofade { from { transform: scale(var(--zoom-from, 1.1)); } to { transform: scale(1); } }
  @keyframes anim-slide-up { from { opacity: 0; transform: translateY(20px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes anim-slide-up-nofade { from { transform: translateY(20px); } to { transform: translateY(0); } }
  @keyframes anim-slide-down { from { opacity: 0; transform: translateY(-20px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes anim-slide-down-nofade { from { transform: translateY(-20px); } to { transform: translateY(0); } }
  @keyframes anim-slide-left { from { opacity: 0; transform: translateX(20px); } to { opacity: 1; transform: translateX(0); } }
  @keyframes anim-slide-left-nofade { from { transform: translateX(20px); } to { transform: translateX(0); } }
  @keyframes anim-slide-right { from { opacity: 0; transform: translateX(-20px); } to { opacity: 1; transform: translateX(0); } }
  @keyframes anim-slide-right-nofade { from { transform: translateX(-20px); } to { transform: translateX(0); } }
  @keyframes anim-frame-slide-up { from { opacity: 0; transform: translateY(100%); } to { opacity: 1; transform: translateY(0); } }
  @keyframes anim-frame-slide-up-nofade { from { transform: translateY(100%); } to { transform: translateY(0); } }
  @keyframes anim-frame-slide-down { from { opacity: 0; transform: translateY(-100%); } to { opacity: 1; transform: translateY(0); } }
  @keyframes anim-frame-slide-down-nofade { from { transform: translateY(-100%); } to { transform: translateY(0); } }
  @keyframes anim-frame-slide-left { from { opacity: 0; transform: translateX(100%); } to { opacity: 1; transform: translateX(0); } }
  @keyframes anim-frame-slide-left-nofade { from { transform: translateX(100%); } to { transform: translateX(0); } }
  @keyframes anim-frame-slide-right { from { opacity: 0; transform: translateX(-100%); } to { opacity: 1; transform: translateX(0); } }
  @keyframes anim-frame-slide-right-nofade { from { transform: translateX(-100%); } to { transform: translateX(0); } }
  @keyframes anim-pop-in { from { opacity: 0; transform: scale(0.8); } to { opacity: 1; transform: scale(1); } }
  @keyframes anim-pop-in-nofade { from { transform: scale(0.8); } to { transform: scale(1); } }
  @keyframes anim-typing { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
  @keyframes anim-fade-typing { 0% { -webkit-mask-image: linear-gradient(to right, rgba(0,0,0,1) 35%, rgba(0,0,0,0) 65%); -webkit-mask-size: 300% 100%; -webkit-mask-position: 100% 0; } 100% { -webkit-mask-position: 0 0; } }
  @keyframes anim-bg-grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
  @keyframes anim-swipe-left  { from { clip-path: inset(0 0 0 100%); } to { clip-path: inset(0 0 0 0); } }
  @keyframes anim-swipe-right { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
  @keyframes anim-swipe-up    { from { clip-path: inset(100% 0 0 0); } to { clip-path: inset(0 0 0 0); } }
  @keyframes anim-swipe-down  { from { clip-path: inset(0 0 100% 0); } to { clip-path: inset(0 0 0 0); } }
  @keyframes anim-swipe-left-fade  { from { clip-path: inset(0 0 0 100%); opacity: 0; } to { clip-path: inset(0 0 0 0); opacity: 1; } }
  @keyframes anim-swipe-right-fade { from { clip-path: inset(0 100% 0 0); opacity: 0; } to { clip-path: inset(0 0 0 0); opacity: 1; } }
  @keyframes anim-swipe-up-fade    { from { clip-path: inset(100% 0 0 0); opacity: 0; } to { clip-path: inset(0 0 0 0); opacity: 1; } }
  @keyframes anim-swipe-down-fade  { from { clip-path: inset(0 0 100% 0); opacity: 0; } to { clip-path: inset(0 0 0 0); opacity: 1; } }${usesExitKeyframes ? EXIT_STATIC_KEYFRAMES : ''}
  @keyframes eff-pulse { 0% { scale: 1; } 50% { scale: var(--pulse-scale, 1.05); } 100% { scale: 1; } }
  @keyframes eff-float { 0% { translate: 0 0; } 50% { translate: var(--float-x, 0px) var(--float-y, -10px); } 100% { translate: 0 0; } }
  @keyframes eff-flash { 0%, 50%, 100% { opacity: 1; } 25%, 75% { opacity: 0; } }
  @keyframes eff-wiggle { 0%, 100% { transform: rotate(-5deg); } 50% { transform: rotate(5deg); } }
  @keyframes eff-spin { 100% { transform: rotate(var(--spin-target, 360deg)); } }
  @keyframes eff-heartbeat { 0% { scale: 1; } 14% { scale: var(--heartbeat-scale, 1.3); } 28% { scale: 1; } 42% { scale: var(--heartbeat-scale, 1.3); } 70% { scale: 1; } }
  @keyframes eff-pan { 0% { translate: var(--pan-x, 0px) var(--pan-y, 0px); rotate: var(--pan-rotate, 0deg); opacity: var(--pan-opacity-start, 1); scale: 1; } 100% { translate: 0 0; rotate: 0deg; opacity: 1; scale: var(--pan-zoom, 1); } }
  @keyframes eff-zoom { 0% { scale: 1; } 100% { scale: var(--zoom-target, 1.5); } }
  /* Underline — keep byte-identical to the copy in styles.css. See the comment
     block there for why the rule is the text span's own background rather than
     an overlay, and why it carries its own animation. */
  @keyframes eff-underline { 0% { background-size: 0% var(--ul-size, 3px); background-position-x: left; } 26%, 58% { background-size: 100% var(--ul-size, 3px); background-position-x: left; } 59% { background-size: 100% var(--ul-size, 3px); background-position-x: right; } 86%, 100% { background-size: 0% var(--ul-size, 3px); background-position-x: right; } }
  .fx-underline { background-image: linear-gradient(var(--ul-color, #e61e2a), var(--ul-color, #e61e2a)); background-repeat: no-repeat; background-position: left calc(100% - var(--ul-offset, 0px)); background-size: 0% var(--ul-size, 3px); box-decoration-break: clone; -webkit-box-decoration-break: clone; animation: eff-underline var(--fx-dur, 2s) ease-in-out var(--fx-delay, 0s) infinite; }
  @keyframes eff-pulse-inverse { 0% { scale: 1; } 50% { scale: var(--pulse-scale-inverse, 0.9524); } 100% { scale: 1; } }
  @keyframes eff-float-inverse { 0% { translate: 0 0; } 50% { translate: var(--float-x-inverse, 0px) var(--float-y-inverse, 10px); } 100% { translate: 0 0; } }
  @keyframes eff-wiggle-inverse { 0%, 100% { rotate: 5deg; } 50% { rotate: -5deg; } }
  @keyframes eff-spin-inverse { 100% { rotate: var(--spin-target-inverse, -360deg); } }
  @keyframes eff-heartbeat-inverse { 0% { scale: 1; } 14% { scale: var(--heartbeat-scale-inverse, 0.7692); } 28% { scale: 1; } 42% { scale: var(--heartbeat-scale-inverse, 0.7692); } 70% { scale: 1; } }
  @keyframes eff-pan-inverse { 0% { translate: var(--pan-x, 0px) var(--pan-y, 0px); rotate: var(--pan-rotate, 0deg); scale: 1; } 100% { translate: 0 0; rotate: 0deg; scale: var(--pan-zoom-inverse, 1); } }
  @keyframes eff-zoom-inverse { 0% { scale: 1; } 100% { scale: var(--zoom-target-inverse, 0.6667); } }

  /* html/body intentionally transparent (no width/height/background).
     When the ad is served via an iframe (the normal display-ad case)
     the iframe is sized exactly to the ad, so transparency just shows
     the iframe's bg beneath the ad container -- no visible effect.
     When index.html is opened DIRECTLY in a desktop browser, leaving
     html/body transparent prevents the page-wide flood of the canvas
     bg colour that used to drown the viewport in green. The ad sits
     as a contained block in the top-left and the browser shows its
     default page bg around it. The ad's own container div carries
     the explicit pixel size and bg colour. */
  /* The viewport bg (html/body) always covers the FULL iframe box, including
     the sub-pixel sliver at right/bottom edges that #ad can miss under
     fractional devicePixelRatio / browser zoom. Painting it the active frame's
     colour (kept in sync by the runtime) stops any underlying colour — e.g.
     the preview iframe's first-frame bg — bleeding through as a hairline. */
  html, body { margin: 0; padding: 0; overflow: hidden; background: ${initialAdBg || c.bgColor}; }
  #ad {
    width: ${c.width}px;
    height: ${c.height}px;
    position: relative;
    overflow: hidden;
    background: ${initialAdBg || c.bgColor};
    font-family: Arial, Helvetica, sans-serif;
    opacity: 0;
    transition: opacity 0.12s ease;
  }
  #ad.ad-visible {
    opacity: 1;
  }
  #ad.ad-loading * {
    animation-play-state: paused !important;
    -webkit-animation-play-state: paused !important;
  }
  .clickArea { cursor: pointer; background: transparent; }
</style>
</head>
<body>
  <div id="ad" class="ad-loading">
    <div id="layer-bot" style="position:absolute;inset:0;pointer-events:none;z-index:1;display:${initExclude ? 'block' : 'none'};">
${elsBot}
    </div>
    <div id="layer-frames" style="position:absolute;inset:0;pointer-events:none;z-index:2;perspective:1200px;">
${framesHTML}
    </div>
    <div id="layer-top" style="position:absolute;inset:0;pointer-events:none;z-index:3;display:${initExclude ? 'block' : 'none'};">
${elsTop}
    </div>
    ${clickAreasHTML}
  </div>

  <script>
    var frames = ${JSON.stringify(frameData)};
    var currentFrame = 0;
    var loopAd = ${state.loopAd === true};
    var frameTimer = null;
    var transWithOut = ${JSON.stringify(FRAME_TRANS_WITH_OUT)};

    function updatePersistentLayersVisibility(frameIdx) {
      var exclude = !!frames[frameIdx].excludePersistent;
      var botLayer = document.getElementById('layer-bot');
      var topLayer = document.getElementById('layer-top');
      if (botLayer) botLayer.style.display = exclude ? 'block' : 'none';
      if (topLayer) topLayer.style.display = exclude ? 'block' : 'none';
${usesFrameVis ? `      // Per-frame visibility overrides on the shared persistent layers.
      var tag = ',' + frames[frameIdx].id + ',';
      var pfv = document.querySelectorAll('[data-pfv]');
      for (var i = 0; i < pfv.length; i++) {
        pfv[i].style.visibility = pfv[i].getAttribute('data-pfv').indexOf(tag) >= 0 ? '' : 'hidden';
      }
` : ''}    }

    function nextFrame() {
      if (frames.length <= 1) return;
      var prevFrameIdx = currentFrame;
      var prevFrameEl = document.getElementById('frame-' + frames[prevFrameIdx].id);
      
      currentFrame = (currentFrame + 1) % frames.length;
      updatePersistentLayersVisibility(currentFrame);
      var nextFrameEl = document.getElementById('frame-' + frames[currentFrame].id);
      
      prevFrameEl.style.zIndex = '1';
      nextFrameEl.style.zIndex = '2';
      nextFrameEl.style.display = 'block';
      nextFrameEl.querySelectorAll('[data-bg-anim]').forEach(setupTextLineBgs);
      setupLineStaggers(nextFrameEl);
      
      var t = frames[currentFrame].transition;
      var td = (frames[currentFrame].transitionDuration || 0.5) + 's';
      var anim = '';
      var animOut = '';
      if (t && t !== 'none') {
        anim = 'anim-frame-trans-' + frames[currentFrame].id;
        if (transWithOut.indexOf(t) !== -1) {
          animOut = 'anim-frame-trans-out-' + frames[currentFrame].id;
        }
      }

      var timingFunc = frames[currentFrame].transitionTiming || 'ease';
      nextFrameEl.style.animation = anim ? (anim + ' ' + td + ' ' + timingFunc + ' both') : '';
      if (animOut) {
        prevFrameEl.style.animation = animOut + ' ' + td + ' ' + timingFunc + ' both';
      }
      
      // Once the transition settles: also clear the INCOMING frame's animation
      // (its 'both' fill keeps it on a composited layer whose antialiased edges
      // show 1px hairlines under fractional devicePixelRatio) and repaint #ad's
      // own bg to match the now-active frame so any edge blend is same-colour.
      var adEl = document.getElementById('ad');
      if (anim) {
        var transDurationMs = (frames[currentFrame].transitionDuration || 0.5) * 1000;
        setTimeout(function() {
          prevFrameEl.style.display = 'none';
          prevFrameEl.style.animation = '';
          prevFrameEl.style.zIndex = '';
          nextFrameEl.style.zIndex = '';
          nextFrameEl.style.animation = '';
          if (adEl) adEl.style.background = nextFrameEl.style.background;
          document.documentElement.style.background = nextFrameEl.style.background;
        }, transDurationMs);
      } else {
        prevFrameEl.style.display = 'none';
        prevFrameEl.style.animation = '';
        prevFrameEl.style.zIndex = '';
        nextFrameEl.style.zIndex = '';
        if (adEl) adEl.style.background = nextFrameEl.style.background;
        document.documentElement.style.background = nextFrameEl.style.background;
      }
      
      if (!loopAd && currentFrame === frames.length - 1) {
        return;
      }
      frameTimer = setTimeout(nextFrame, frames[currentFrame].duration * 1000);
    }

    // Single-frame loop: with only one frame, nextFrame() bails, so the frame
    // would just sit there. When Loop is on we instead re-announce it on a cycle
    // — hide -> reflow -> show restarts every child IN animation (the same
    // display:none->block trigger nextFrame relies on), then replay the frame's
    // own transition-in if one is set. Powers looping single-frame ads such as
    // animated email signatures.
    function restartSingleFrame() {
      var fr = frames[0];
      var frameEl = document.getElementById('frame-' + fr.id);
      if (!frameEl) return;

      frameEl.style.animation = '';
      frameEl.style.display = 'none';
      void document.documentElement.offsetHeight; // flush the hide so the re-show restarts CSS animations
      frameEl.style.display = 'block';
      frameEl.querySelectorAll('[data-bg-anim]').forEach(setupTextLineBgs);
      setupLineStaggers(frameEl);

      var t = fr.transition;
      if (t && t !== 'none') {
        var td = (fr.transitionDuration || 0.5) + 's';
        var timingFunc = fr.transitionTiming || 'ease';
        frameEl.style.animation = 'anim-frame-trans-' + fr.id + ' ' + td + ' ' + timingFunc + ' both';
        setTimeout(function() { frameEl.style.animation = ''; }, (fr.transitionDuration || 0.5) * 1000);
      }

      frameTimer = setTimeout(restartSingleFrame, fr.duration * 1000);
    }

    ${setupTextLineBgs.toString()}

    ${setupRiseLines.toString()}
    ${setupPopLines.toString()}
    ${setupCursorLines.toString()}
    ${setupLineStaggers.toString()}

    function adjustAutoSizes() {
      document.querySelectorAll('.auto-size-text').forEach(function(wrapper) {
        var maxFontSize = parseFloat(wrapper.getAttribute('data-max-size')) || 72;
        var targetWidth = parseFloat(wrapper.getAttribute('data-width')) || wrapper.offsetWidth;
        var targetHeight = parseFloat(wrapper.getAttribute('data-height')) || wrapper.offsetHeight;
        
        var padLR = parseFloat(wrapper.getAttribute('data-padding-lr')) || 0;
        var padTB = parseFloat(wrapper.getAttribute('data-padding-tb')) || 0;
        targetWidth = Math.max(0, targetWidth - padLR * 2);
        targetHeight = Math.max(0, targetHeight - padTB * 2);

        var block = wrapper.querySelector('.auto-size-block');
        var span = wrapper.querySelector('.auto-size-span');
        if (!block || !span) return;

        // data-fit-size is the size the editor computed and the user signed off on.
        // Apply it verbatim: re-deriving it here can only introduce drift, because
        // this fitter measures the live (animated, masked, possibly not-yet-laid-out)
        // markup while the editor measured plain text in a settled box.
        var baked = parseFloat(wrapper.getAttribute('data-fit-size'));
        if (!isNaN(baked) && baked > 0) {
          block.style.fontSize = baked + 'px';
          span.style.fontSize = baked + 'px';
          return;
        }

        // Temporarily clear animation and transform to get accurate, scale-free measurements
        var oldWrapperAnim = wrapper.style.animation || '';
        var oldWrapperTrans = wrapper.style.transform || '';
        var oldBlockAnim = block.style.animation || '';
        var oldBlockTrans = block.style.transform || '';
        var oldSpanAnim = span.style.animation || '';
        var oldSpanTrans = span.style.transform || '';

        wrapper.style.animation = 'none';
        wrapper.style.transform = 'none';
        block.style.animation = 'none';
        block.style.transform = 'none';
        span.style.animation = 'none';
        span.style.transform = 'none';

        // Clearing the three auto-size nodes is not enough: an entrance can put
        // a transform on markup INSIDE the text, and a transform expands its
        // ancestors' scrollable overflow, which is exactly what the fit test
        // below reads. The Cursor preset's "Center out" parks its wrapper at
        // translateX(53%), inflating block.scrollWidth by half the text's width
        // at every candidate size — the width test then fails for all of them
        // and the search returns its floor, rendering the text at 4px. Nodes
        // that move during their entrance mark themselves data-fit-ignore and
        // are measured at rest.
        var shifted = wrapper.querySelectorAll('[data-fit-ignore]');
        var shiftedSaved = [];
        for (var sIdx = 0; sIdx < shifted.length; sIdx++) {
          shiftedSaved.push([shifted[sIdx], shifted[sIdx].style.animation || '', shifted[sIdx].style.transform || '']);
          shifted[sIdx].style.animation = 'none';
          shifted[sIdx].style.transform = 'none';
        }

        var hiddenAncestors = [];
        var parent = wrapper.parentElement;
        while (parent && parent !== document.body) {
          var display = window.getComputedStyle(parent).display;
          if (display === 'none') {
            hiddenAncestors.push({
              element: parent,
              prevDisplay: parent.style.display,
              prevVisibility: parent.style.visibility,
              prevPosition: parent.style.position
            });
            parent.style.setProperty('display', 'block', 'important');
            parent.style.setProperty('visibility', 'hidden', 'important');
            parent.style.setProperty('position', 'absolute', 'important');
          }
          parent = parent.parentElement;
        }

        // Everything this function touched, put back. Declared here so the
        // no-layout bail below can unwind exactly as the success path does.
        function restoreAll() {
          wrapper.style.animation = oldWrapperAnim;
          wrapper.style.transform = oldWrapperTrans;
          block.style.animation = oldBlockAnim;
          block.style.transform = oldBlockTrans;
          span.style.animation = oldSpanAnim;
          span.style.transform = oldSpanTrans;
          for (var rIdx = 0; rIdx < shiftedSaved.length; rIdx++) {
            shiftedSaved[rIdx][0].style.animation = shiftedSaved[rIdx][1];
            shiftedSaved[rIdx][0].style.transform = shiftedSaved[rIdx][2];
          }
          hiddenAncestors.forEach(function(item) {
            if (item.prevDisplay) item.element.style.display = item.prevDisplay;
            else item.element.style.removeProperty('display');
            if (item.prevVisibility) item.element.style.visibility = item.prevVisibility;
            else item.element.style.removeProperty('visibility');
            if (item.prevPosition) item.element.style.position = item.prevPosition;
            else item.element.style.removeProperty('position');
          });
        }

        // Only NOW is it fair to ask whether the box can be measured: every frame
        // except the first is display:none, and the loop above is what makes those
        // measurable. Testing before it — as this guard first did — meant every
        // element on a non-active frame bailed out and kept the authored font size,
        // which for an auto-sized layer is just the last value typed into a disabled
        // field. That is why text on other frames came out tiny.
        //
        // Still zero after unhiding means the whole document has no layout (an iframe
        // that has not been laid out yet). Measuring that would report 0 for every
        // candidate, every size would "fit", and the search would return data-max-size
        // — text at the maximum font. Leaving the authored size alone is the safer
        // failure of the two.
        if (!(block.clientWidth > 0) && !(block.clientHeight > 0)) {
          restoreAll();
          return;
        }

        // Buttons render their text in a FIXED-height (height:100%) flex block
        // with a max-width-clamped span, so the block's own scroll metrics are
        // useless for fitting. We instead auto-size buttons to fit on a SINGLE
        // line: measure the label UNWRAPPED and UNCLAMPED, and require a small
        // width safety margin (BTN_FIT_MARGIN). The margin matters because the
        // editor and this export preview can round text width differently at
        // fractional display scaling (DPR) — without it the fitter picks a font
        // whose one-line text is a hair too wide, which renders as one line in
        // the editor but wraps to two here. Mirrors measureTextFits() in
        // script.js. Text elements keep the auto-height block measurement (their
        // inline span has no usable scroll metrics). Only buttons emit
        // data-padding-lr, so it doubles as the discriminator.
        var isButton = wrapper.hasAttribute('data-padding-lr');
        var BTN_FIT_MARGIN = 2;
        var wrapOn = wrapper.getAttribute('data-wrap') === '1';
        var wrapMin = parseFloat(wrapper.getAttribute('data-wrap-min'));
        if (isNaN(wrapMin)) wrapMin = 14;

        // A scale animation on an ancestor (e.g. a Zoom in-transition with
        // "from" < 100%) makes getBoundingClientRect report a *scaled* text size.
        // The button branches below measure the label that way, so capture the
        // live scale here and divide it back out — otherwise the fitter overshoots
        // the font and the label visibly shifts once the zoom settles. offsetWidth
        // is layout-only (transform-immune); the block's rect width is not, so
        // their ratio is the current scale. (Text elements fit via scroll metrics,
        // which are already transform-immune, so they don't need this.)
        var fitScale = (block.offsetWidth > 0) ? (block.getBoundingClientRect().width / block.offsetWidth) : 1;
        if (!(fitScale > 0.01) || Math.abs(fitScale - 1) < 0.01) fitScale = 1;

        // Does the label fit at the given size? For buttons, wrapMode=false tests a
        // single line (unwrapped + unclamped, with a safety margin so display
        // scaling can't tip one line into two); wrapMode=true tests a wrapped
        // multi-line layout. Text always uses the auto-height block measurement.
        function fitsAt(size, wrapMode) {
          block.style.fontSize = size + 'px';
          span.style.fontSize = size + 'px';
          if (isButton && !wrapMode) {
            var _ws = span.style.whiteSpace, _mw = span.style.maxWidth;
            span.style.whiteSpace = 'nowrap'; span.style.maxWidth = 'none';
            var r = span.getBoundingClientRect();
            // Divide out any ancestor zoom so a "from < 100%" scale can't inflate the fit.
            var ok = ((r.width / fitScale) <= (targetWidth - BTN_FIT_MARGIN)) && ((r.height / fitScale) <= (targetHeight + 1.5));
            span.style.whiteSpace = _ws; span.style.maxWidth = _mw;
            return ok;
          }
          if (isButton && wrapMode) {
            var _ws2 = span.style.whiteSpace;
            span.style.whiteSpace = 'normal';
            var rr = span.getBoundingClientRect();
            // scrollWidth is layout-only (immune to the zoom), but rr.height is scaled.
            var okWrap = (span.scrollWidth <= (targetWidth + 1.5)) && ((rr.height / fitScale) <= (targetHeight + 1.5));
            span.style.whiteSpace = _ws2;
            return okWrap;
          }
          return ((block.scrollHeight - padTB * 2) <= (targetHeight + 1.5)) &&
                 ((block.scrollWidth - padLR * 2) <= (targetWidth + 1.5));
        }

        function searchSize(wrapMode) {
          var lo = 4, hi = maxFontSize, b = 4;
          while (lo <= hi) { var m = Math.floor((lo + hi) / 2); if (fitsAt(m, wrapMode)) { b = m; lo = m + 1; } else { hi = m - 1; } }
          return b;
        }

        // Buttons with Wrap on stay single-line until that would shrink below
        // the threshold, then wrap to a (usually larger) multi-line layout.
        // Mirrors calculateAutoSize() in script.js so editor and preview agree.
        var best;
        if (isButton && wrapOn) {
          var oneLine = searchSize(false);
          best = (oneLine >= wrapMin) ? oneLine : Math.max(oneLine, searchSize(true));
        } else {
          best = searchSize(false);
        }
        
        block.style.fontSize = best + 'px';
        span.style.fontSize = best + 'px';

        restoreAll();
      });
    }

    function startAd() {
      adjustAutoSizes();
      updatePersistentLayersVisibility(0);
      document.querySelectorAll('[data-bg-anim]').forEach(setupTextLineBgs);
      // After adjustAutoSizes so Rise's line grouping measures the FINAL wrap.
      setupLineStaggers(document);

      var ad = document.getElementById('ad');
      if (ad) {
        ad.classList.remove('ad-loading');
        ad.classList.add('ad-visible');
      }

      if (frames.length > 1) {
        frameTimer = setTimeout(nextFrame, frames[0].duration * 1000);
      } else if (loopAd && frames.length === 1) {
        frameTimer = setTimeout(restartSingleFrame, frames[0].duration * 1000);
      }
    }

    window.addEventListener('load', function () {${adobeBuild ? `
      // Adobe Advertising: the exit goes through AMOLibrary so Adobe can track
      // it and swap in the landing page set at upload. Opened from disk
      // (library unreachable), fall back to the clickTag. (The Standard build
      // has no listener: its links open window.clickTag themselves.)
      document.querySelectorAll('.clickArea').forEach(function(el) {
        el.addEventListener('click', function (clickEvt) {
          if (window.amo && typeof amo.onAdClick === 'function') { amo.onAdClick('clickTag', clickEvt); return; }
          window.open(clickTag);
        });
      });` : ''}

      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function() {
          requestAnimationFrame(function() {
            setTimeout(startAd, 50);
          });
        }).catch(function() {
          startAd();
        });
      } else {
        startAd();
      }
    });
${options.previewControls ? `
    // Preview-only timeline driver (full-preview bar). Not emitted in exported
    // ad files — it only listens for postMessage from the editor's preview bar.
    // 'jump' restarts the timeline at an arbitrary frame and plays forward; the
    // hide-all → reflow → show sequence makes the target frame's CSS entrance
    // animations fire fresh (same display:none→block trigger nextFrame relies on).
    function adflowPlayFrom(idx, loopSingle) {
      if (frameTimer) { clearTimeout(frameTimer); frameTimer = null; }
      if (!frames.length) return;
      idx = idx % frames.length; if (idx < 0) idx += frames.length;
      for (var i = 0; i < frames.length; i++) {
        var fe = document.getElementById('frame-' + frames[i].id);
        if (fe) { fe.style.display = 'none'; fe.style.animation = ''; fe.style.zIndex = ''; }
      }
      void document.documentElement.offsetHeight;
      currentFrame = idx;
      var cur = document.getElementById('frame-' + frames[currentFrame].id);
      if (cur) {
        cur.style.display = 'block';
        var adEl = document.getElementById('ad');
        if (adEl) adEl.style.background = cur.style.background;
        document.documentElement.style.background = cur.style.background;
        cur.querySelectorAll('[data-bg-anim]').forEach(setupTextLineBgs);
        setupLineStaggers(cur);
      }
      updatePersistentLayersVisibility(currentFrame);
      if (loopSingle) {
        frameTimer = setTimeout(function() { adflowPlayFrom(idx, true); }, frames[currentFrame].duration * 1000);
      } else if (frames.length > 1 && !(!loopAd && currentFrame === frames.length - 1)) {
        frameTimer = setTimeout(nextFrame, frames[currentFrame].duration * 1000);
      } else if (loopAd && frames.length === 1) {
        frameTimer = setTimeout(restartSingleFrame, frames[currentFrame].duration * 1000);
      }
    }
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.adflow === 'jump') adflowPlayFrom(d.frame | 0, d.loopSingle);
      else if (d.adflow === 'replay') adflowPlayFrom(0);
    });
` : ''}
  <\/script>
</body>
</html>`;
}

// The ONE size measurement. Builds a real zip — images as binary entries, then
// DEFLATE — so the figure matches what actually lands on disk. Module scope
// because both the export modal and runAllVersionsValidator need it; when this
// lived inside openExportModal the validator could not reach it and measured
// uncompressed base64 HTML instead, over-reporting by a wide margin.
async function calculateCanvasZipSize(c, versionIdx) {
  if (typeof JSZip === 'undefined') return 0;
  const zip = new JSZip();
  await dmRunExport(versionIdx, async () => {
    await addCanvasAssetsToZip(c, zip);
    zip.file('index.html', generateExportHTML(c, zip));
  });
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  return parseFloat((blob.size / 1024).toFixed(1));
}

function openExportModal(reopen = {}) {
  const projName = exportProjectBaseName('Ad');
  // Project tabs: an export always covers ONE tab. With several, the dialog
  // asks which — the sizes, frames and versions below are that tab's.
  const exportTabs = (typeof hasProjectTabs === 'function' && hasProjectTabs(state) && state.tabs.length > 1) ? state.tabs : null;
  const escTab = (t) => String(t).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const defaultPrefix = projName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const flaggedFrameCount = (state.frames || []).filter(f => f.skip).length;
  const dm = state.dataMerge;
  const hasVersions = !!(dm && dm.rows && dm.rows.length);
  // Build version dropdown options when we have data rows. The active row
  // (or current selection in the version switcher) is selected by default;
  // the user can pick any other row, or "All versions" which routes to
  // dmExportAllVersions instead of the per-canvas Export Selected path.
  const versionKeyCol = hasVersions
    ? ((dm.keyColumn && dm.columns.includes(dm.keyColumn)) ? dm.keyColumn : dm.columns[0])
    : null;
  const versionLabel = (i) => {
    if (!hasVersions) return '';
    const v = dm.rows[i] && versionKeyCol ? dm.rows[i][versionKeyCol] : '';
    return (v && String(v).trim()) ? String(v) : `Version ${i + 1}`;
  };
  const activeVersionIdx = (hasVersions && dm.activeVersion != null) ? dm.activeVersion : 0;

  const selectedCount = dm && dm.rows ? dm.rows.filter(r => r._selected !== false).length : 0;

  const tbody = state.canvases.map((c) => {
    let ct = '';
    const ctCol = dm ? dm.mappings['clicktag::url'] : null;
    if (dm && ctCol && dm.rows[activeVersionIdx]) {
      ct = dm.rows[activeVersionIdx][ctCol] || state.clickTag || 'No clickTag';
    } else {
      ct = state.clickTag || 'No clickTag';
    }
    const kb = c._valKb || 'calc...';
    
    const hasErrors = c._valErrors && c._valErrors.length > 0;
    const hasA11y = c._valA11y && c._valA11y.length > 0;
    const hasBrand = c._valBrand && c._valBrand.length > 0;

    const specsIcon = hasErrors ? getWarningIcon('#ef4444', 13) : getCheckIcon('#10b981', 13);
    const a11yIcon = hasA11y ? getWarningIcon('#f97316', 13) : getCheckIcon('#10b981', 13);
    const brandIcon = hasBrand ? getWarningIcon('#f97316', 13) : getCheckIcon('#10b981', 13);

    const specsTitle = hasErrors ? `${c._valErrors.length} compliance errors. Click to view.` : 'All compliance checks passed. Click to view.';
    const a11yTitle = hasA11y ? `${c._valA11y.length} accessibility warnings. Click to view.` : 'All accessibility checks passed. Click to view.';
    const brandTitle = hasBrand ? `${c._valBrand.length} branding warnings. Click to view.` : 'All branding checks passed. Click to view.';

    return `
      <tr data-cid="${c.id}">
        <td style="padding: 6px 0; border-bottom: 1px solid var(--border-light);"><input type="checkbox" class="export-chk" data-cid="${c.id}" checked title="Include this canvas size in the export" /></td>
        <td style="padding: 6px 0; border-bottom: 1px solid var(--border-light);">${c.name || (c.width + '×' + c.height)}</td>
        <td style="padding: 6px 0; border-bottom: 1px solid var(--border-light);">${c.width}×${c.height}</td>
        <td class="exp-weight" style="padding: 6px 0; border-bottom: 1px solid var(--border-light); color:${kb !== 'calc...' && parseFloat(kb) > 150 ? '#ef4444' : '#c7ccdb'}">${kb} ${kb === 'calc...' ? '' : 'KB'}</td>
        <td class="exp-clicktag" style="padding: 6px 0; border-bottom: 1px solid var(--border-light); max-width: 180px;">
          <div style="font-family:monospace; font-size:10.5px; overflow-x:auto; white-space:nowrap; scrollbar-width:none; -ms-overflow-style:none;">
            <a ${ct && ct !== '—' && ct !== 'No clickTag' ? `href="${ct.startsWith('http') ? ct : 'https://' + ct}" target="_blank" style="color:var(--accent-light, #a78bfa); text-decoration:none; cursor:pointer;" onmouseover="this.style.textDecoration='underline'" onmouseout="this.style.textDecoration='none'"` : `style="color:var(--text-label); text-decoration:none;"`}>${ct}</a>
          </div>
        </td>
        <td class="exp-td-specs" style="padding: 6px 0; border-bottom: 1px solid var(--border-light); text-align:center;">
          <span class="exp-val-badge" data-tab="specs" data-cid="${c.id}" style="cursor:pointer;" title="${specsTitle}">${specsIcon}</span>
        </td>
        <td class="exp-td-a11y" style="padding: 6px 0; border-bottom: 1px solid var(--border-light); text-align:center;">
          <span class="exp-val-badge" data-tab="a11y" title="Open Validation &amp; Audit on this canvas so you can fix the problem" data-cid="${c.id}" style="cursor:pointer;" title="${a11yTitle}">${a11yIcon}</span>
        </td>
        <td class="exp-td-brand" style="padding: 6px 0; border-bottom: 1px solid var(--border-light); text-align:center;">
          <span class="exp-val-badge" data-tab="brand" title="Open Validation &amp; Audit on this canvas so you can fix the problem" data-cid="${c.id}" style="cursor:pointer;" title="${brandTitle}">${brandIcon}</span>
        </td>
      </tr>
    `;
  }).join('');

  const bodyHTML = `
    <!-- Header: filename, format, skip-frames toggle, version (when data
         versions exist). The filename is a build-time override only —
         it doesn't touch state.projectName. -->
    <!-- One row of equal columns, each the same shape: label, a 30px control,
         a short note. Ad server keeps its column for every format (disabled
         outside HTML5 ZIP) so switching format never reflows the header. -->
    <style>
      .exp-head { display:grid; grid-template-columns:repeat(${hasVersions ? 4 : 3}, minmax(0, 1fr)); gap:16px; align-items:start; margin-bottom:14px; }
      .exp-head > div { min-width:0; transition:opacity .15s; }
      .exp-head .exp-lbl { display:block; font-size:11px; color:var(--text-muted); margin-bottom:5px; text-transform:uppercase; letter-spacing:.04em; white-space:nowrap; }
      .exp-head .exp-ctl { display:block; width:100%; height:30px; box-sizing:border-box; padding:0 8px; background:var(--bg-input); border:1px solid var(--border-light); border-radius:4px; color:var(--text-main); font-size:12px; outline:none; font-family:inherit; }
      .exp-head .exp-note { font-size:10px; color:var(--text-muted); margin-top:5px; line-height:1.4; }
      .exp-head .exp-modes { display:flex; flex-wrap:wrap; gap:4px 14px; margin-top:6px; }
      .exp-head .exp-modes label { display:flex; align-items:center; gap:5px; cursor:pointer; font-size:12px; color:var(--text-main); white-space:nowrap; }
      .exp-head .exp-modes input { margin:0; }
      .exp-head .is-off { opacity:.45; }
      .exp-frame-chip { min-width:26px; height:22px; padding:0 5px; border-radius:4px; border:1px solid var(--border-light); background:var(--bg-input); color:var(--text-muted); font-size:11px; font-weight:600; cursor:pointer; font-family:inherit; }
      .exp-frame-chip:hover { color:var(--text-main); border-color:var(--text-muted); }
      .exp-frame-chip.skipped { border-style:dashed; }
      .exp-frame-chip.on { background:var(--accent-base); border-color:var(--accent-base); color:#fff; }
    </style>
    ${exportTabs ? `
    <div class="exp-head" style="grid-template-columns:minmax(0, 1fr) minmax(0, 3fr); margin-bottom:12px;">
      <div>
        <label class="exp-lbl" for="exp-tab">Tab</label>
        <select class="exp-ctl" id="exp-tab" title="Which tab of this project to export. Each tab is its own set of ads">
          ${exportTabs.map(t => `<option value="${escTab(t.id)}" ${t.id === state.activeTabId ? 'selected' : ''}>${escTab(t.name)}</option>`).join('')}
        </select>
      </div>
      <div class="exp-note" id="exp-tab-note" style="align-self:end; margin:0 0 8px;"></div>
    </div>` : ''}
    <div class="exp-head">
      <div>
        <label class="exp-lbl" for="exp-filename">Filename prefix</label>
        <input type="text" class="exp-ctl" id="exp-filename" value="${defaultPrefix}" placeholder="${defaultPrefix}" style="font-family:ui-monospace,Consolas,monospace;" title="Just renames the download files. Does NOT change the project name." />
        <div class="exp-note">Files are named <code style="background:var(--bg-input); padding:1px 4px; border-radius:3px;">prefix_WxH</code>. The project name doesn't change.</div>
      </div>
      <div>
        <label class="exp-lbl" for="exp-format">Format</label>
        <select class="exp-ctl" id="exp-format" title="What to produce for each selected size">
          <option value="zip" selected>HTML5 ZIP</option>
          <option value="png">PNG (static)</option>
          <option value="video">Video (MP4)</option>
          <option value="gif">Animated GIF</option>
          <option value="portal">Preview portal (single HTML file)</option>
        </select>
        <div class="exp-note" id="exp-format-note">A self-contained HTML5 package per size — the standard ad-server deliverable.</div>
      </div>
      <div id="exp-adserver-wrap">
        <label class="exp-lbl" for="exp-adserver">Ad server</label>
        <select class="exp-ctl" id="exp-adserver" title="Which ad server the HTML5 ZIP is built for. Remembered for next time.">
          <option value="standard" ${getExportAdServer() === 'standard' ? 'selected' : ''}>Standard clickTag</option>
          <option value="adobe" ${getExportAdServer() === 'adobe' ? 'selected' : ''}>Adobe Advertising</option>
        </select>
        <div class="exp-note" id="exp-adserver-note"></div>
      </div>
      <!-- PNG only, in the Ad server column's place: which frames to render. -->
      <div id="exp-pngframes-wrap" style="display:none;">
        <label class="exp-lbl" for="exp-png-frames">Frames</label>
        <select class="exp-ctl" id="exp-png-frames" title="Which frames to export as PNG, for every selected size">
          <option value="current">Current frame (Frame ${Math.max(1, state.frames.findIndex(f => f.id === state.activeFrameId) + 1)})</option>
          <option value="all">All frames (${state.frames.length})</option>
          ${(() => {
            const sk = state.frames.map((f, i) => f.skip ? i + 1 : 0).filter(Boolean);
            return sk.length ? `<option value="skipped">${sk.length === 1 ? `Skipped frame — static fallback (Frame ${sk[0]})` : `Skipped frames — static fallback (${sk.length})`}</option>` : '';
          })()}
          <option value="pick">Choose frames…</option>
        </select>
        <!-- Choose frames: one small numbered toggle per frame, so 3 frames or 30
             fit — they wrap, and scroll after two rows. Skipped frames are dashed. -->
        <div id="exp-png-frame-pick" style="display:none; margin-top:6px;">
          <div id="exp-png-frame-list" style="display:flex; flex-wrap:wrap; gap:4px; max-height:56px; overflow-y:auto; padding:1px;">
            ${state.frames.map((f, i) => `<button type="button" class="exp-frame-chip${f.id === state.activeFrameId ? ' on' : ''}${f.skip ? ' skipped' : ''}" data-fid="${f.id}" aria-pressed="${f.id === state.activeFrameId}" title="Frame ${i + 1}${f.skip ? ' — skipped (often the static fallback)' : ''} · ${f.duration || 2}s">${i + 1}</button>`).join('')}
          </div>
          <div style="display:flex; gap:10px; margin-top:4px; font-size:10px;">
            <a href="#" id="exp-frames-all" style="color:var(--text-accent, var(--accent-base));">All</a>
            <a href="#" id="exp-frames-none" style="color:var(--text-accent, var(--accent-base));">None</a>
          </div>
        </div>
        <div class="exp-note" id="exp-png-frames-note" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">One PNG per size.</div>
      </div>
      ${hasVersions ? `
      <div>
        <label class="exp-lbl" for="exp-version">Data version</label>
        <select class="exp-ctl" id="exp-version" title="Pick which data row to bake into the export.">
          ${dm.rows.map((row, i) => `<option value="${i}" ${i === activeVersionIdx ? 'selected' : ''}>${(versionLabel(i) || '').replace(/[<>&]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]))}</option>`).join('')}
        </select>
        <div class="exp-modes">
          <label title="Export only the version picked above"><input type="radio" name="exp-version-mode" value="single" checked /><span>Single Version</span></label>
          <label title="Export every selected row of the data sheet, each as its own set of banners. HTML5 ZIP and PNG: one folder per version. Preview portal: one file, every version switchable."><input type="radio" name="exp-version-mode" value="all" /><span>All Selected Versions (${selectedCount})</span></label>
        </div>
      </div>
      ` : ''}
    </div>
    ${canExportToFolder() ? `
    <div id="exp-dest-row" style="display:flex; align-items:center; gap:10px; margin:-4px 0 14px; font-size:12px; color:var(--text-main);">
      <label for="exp-multi-dest" style="font-size:11px; color:var(--text-muted); text-transform:uppercase; letter-spacing:.04em; white-space:nowrap;">Several files</label>
      <select id="exp-multi-dest" title="When an export makes more than one file: save them straight into a folder, or pack them into one zip. Remembered." style="height:26px; padding:0 6px; background:var(--bg-input); border:1px solid var(--border-light); border-radius:4px; color:var(--text-main); font-size:12px; font-family:inherit;">
        <option value="folder" ${exportMultiDestination() === 'folder' ? 'selected' : ''}>Into a folder</option>
        <option value="zip" ${exportMultiDestination() === 'zip' ? 'selected' : ''}>As one zip</option>
      </select>
      <span style="font-size:10.5px; color:var(--text-muted);">Applies when an export makes more than one file. A single file is always saved on its own.</span>
    </div>` : ''}
    <div id="exp-video-opts" style="display:none; max-width:560px; margin:-4px 0 14px;">${typeof buildVideoSettingsHTML === 'function' ? buildVideoSettingsHTML('exp') : ''}</div>

    <div id="exp-skip-wrap" style="margin-bottom:14px; padding:8px 10px; background:var(--bg-input); border:1px solid var(--border-light); border-radius:4px;">
      <label style="display:flex; align-items:flex-start; gap:8px; cursor:pointer;">
        <input type="checkbox" id="exp-skip-frames" title="Leave frames marked as skipped out of the exported ad" checked style="margin-top:3px; flex-shrink:0;" ${flaggedFrameCount === 0 ? 'disabled' : ''} />
        <div style="flex:1; min-width:0;">
          <div style="font-size:12px; font-weight:600; color:var(--text-main);">Skip frames marked as skipped${flaggedFrameCount > 0 ? ` (${flaggedFrameCount} flagged)` : ''}</div>
          <div style="font-size:10.5px; color:var(--text-muted); line-height:1.4; margin-top:2px;">${flaggedFrameCount === 0 ? 'No frames are currently flagged. Toggle "Skip Frame" on the timeline to flag one.' : 'On (default): flagged frames are excluded from HTML5 exports. Off: they\'re included. Applies to HTML5, video, GIF and the Preview portal.'}</div>
        </div>
      </label>
    </div>

    <table style="width:100%; text-align:left; border-collapse:collapse; font-size:13px; color:var(--text-main);">
      <thead>
        <tr>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);width:40px;"><input type="checkbox" id="chk-all" checked title="Select/deselect all canvas sizes" /></th>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);color:var(--text-label);font-weight:600;width:180px;">Name</th>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);color:var(--text-label);font-weight:600;width:80px;">Size</th>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);color:var(--text-label);font-weight:600;width:95px;">Est. Weight</th>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);color:var(--text-label);font-weight:600;">Click Tag</th>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);color:var(--text-label);font-weight:600;width:110px;text-align:center;">Ad Compliance</th>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);color:var(--text-label);font-weight:600;width:110px;text-align:center;">Accessibility</th>
          <th style="padding-bottom:8px;border-bottom:1px solid var(--border-light);color:var(--text-label);font-weight:600;width:90px;text-align:center;">Branding</th>
        </tr>
      </thead>
      <tbody>${tbody}</tbody>
    </table>

    <div style="margin-top: 16px; display: flex; gap: 8px; align-items:center; justify-content:space-between;">
      <div style="display: flex; gap: 8px; align-items: center;">
        <button class="btn btn-val-purple-export" id="btn-export-open-validator" title="Open Validation and Audit">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-top:-1px;"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
          Validation and Audit
        </button>
        ${hasVersions ? `
        <button class="btn btn-val-teal-export" id="btn-export-all-versions-validator" title="Batch-validate compliance, accessibility, and branding across all versions">
          All Versions Validator
        </button>
        ` : ''}
        <button class="btn btn-val-green-export" id="btn-export-batch-webp" title="Compress image assets of oversized canvases across selected canvases and versions">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-top:-1px;">
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
            <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
            <line x1="12" y1="22.08" x2="12" y2="12"></line>
          </svg>
          Batch Compression
        </button>
      </div>
      <button class="btn primary" id="btn-export-selected" title="Export the selected canvases in the chosen format using the filename above. Honors version export settings.">Export Selected</button>
    </div>
  `;

  openModal('Export', bodyHTML, false);

  const modalBg = document.body.lastElementChild;
  const modal = modalBg.querySelector('.modal');
  if (modal) {
    modal.style.width = '1200px';
    modal.style.maxWidth = '95vw';
  }

  const chkAll = modalBg.querySelector('#chk-all');
  const chks = modalBg.querySelectorAll('.export-chk');
  chkAll.addEventListener('change', (e) => {
    chks.forEach(chk => 	chk.checked = e.target.checked);
  });

  const btnOpenValidator = modalBg.querySelector('#btn-export-open-validator');
  if (btnOpenValidator) {
    btnOpenValidator.addEventListener('click', () => {
      openValidatorDetails(state.canvases.find(x => x.id === state.activeCanvasId) || state.canvases[0]);
    });
  }

  const btnAllVersionsValidator = modalBg.querySelector('#btn-export-all-versions-validator');
  if (btnAllVersionsValidator) {
    btnAllVersionsValidator.addEventListener('click', () => {
      runAllVersionsValidator();
    });
  }

  const btnBatchWebp = modalBg.querySelector('#btn-export-batch-webp');
  if (btnBatchWebp) {
    btnBatchWebp.addEventListener('click', () => {
      runBatchWebpCompression();
    });
  }

  modalBg.addEventListener('click', (e) => {
    const badge = e.target.closest('.exp-val-badge');
    if (badge) {
      const cid = badge.dataset.cid;
      const tab = badge.dataset.tab;
      const canvas = state.canvases.find(x => x.id === cid);
      if (canvas) {
        openValidatorDetails(canvas, tab);
      }
    }
  });

  const updateExportTableDetails = async () => {
    const versionModeRadio = modalBg.querySelector('input[name="exp-version-mode"]:checked');
    const mode = versionModeRadio ? versionModeRadio.value : 'single';
    const versionSelect = modalBg.querySelector('#exp-version');
    
    if (versionSelect) {
      versionSelect.disabled = (mode === 'all');
    }
    
    const versionChoice = mode === 'all' ? 'all' : (versionSelect ? versionSelect.value : null);
    
    let exportVersionIdx = null;
    if (hasVersions && versionChoice !== 'all' && versionChoice !== null) {
      const idx = parseInt(versionChoice, 10);
      if (!isNaN(idx) && dm.rows[idx]) exportVersionIdx = idx;
    }

    state.canvases.forEach(c => {
      const tr = modalBg.querySelector(`tr[data-cid="${c.id}"]`);
      if (!tr) return;
      const weightTd = tr.querySelector('.exp-weight');
      if (weightTd && !(hasVersions && mode === 'all')) {
        weightTd.textContent = 'calc...';
        weightTd.style.color = 'var(--text-muted)';
      }
    });
    
    const limitKb = state.adSizeLimit || 150;
    
    const sizePromises = state.canvases.map(async (c) => {
      const tr = modalBg.querySelector(`tr[data-cid="${c.id}"]`);
      if (!tr) return null;
      
      const weightTd = tr.querySelector('.exp-weight');
      const clicktagTd = tr.querySelector('.exp-clicktag');
      const specsTd = tr.querySelector('.exp-td-specs');
      const a11yTd = tr.querySelector('.exp-td-a11y');
      const brandTd = tr.querySelector('.exp-td-brand');
      
      if (hasVersions && mode === 'all') {
        if (weightTd) {
          weightTd.textContent = '—';
          weightTd.style.color = 'var(--text-muted)';
        }
        if (clicktagTd) {
          clicktagTd.innerHTML = `
            <div style="font-family:monospace; font-size:10.5px; overflow-x:auto; white-space:nowrap; scrollbar-width:none; -ms-overflow-style:none;">
              <a style="color:var(--text-muted); text-decoration:none;">—</a>
            </div>
          `;
        }
        if (specsTd) { specsTd.innerHTML = '<span style="color:var(--text-muted)">—</span>'; }
        if (a11yTd) { a11yTd.innerHTML = '<span style="color:var(--text-muted)">—</span>'; }
        if (brandTd) { brandTd.innerHTML = '<span style="color:var(--text-muted)">—</span>'; }
        return null;
      }

      const kb = await calculateCanvasZipSize(c, exportVersionIdx);

      let ct = '';
      const savedActive = dm ? dm.activeVersion : null;
      if (dm && exportVersionIdx != null) dm.activeVersion = exportVersionIdx;
      const restore = (dm && dm.enabled && dm.activeVersion != null) ? dmBakeRow(dm.activeVersion) : null;
      try {
        const ctCol = dm ? dm.mappings['clicktag::url'] : null;
        if (dm && ctCol && dm.rows[exportVersionIdx]) {
          ct = dm.rows[exportVersionIdx][ctCol] || state.clickTag || 'No clickTag';
        } else {
          ct = state.clickTag || 'No clickTag';
        }
      } finally {
        if (restore) restore();
        if (dm) dm.activeVersion = savedActive;
      }
      
      let errors = [];
      if (!ct || ct === 'No clickTag') {
        errors.push('Missing clickTag URL');
      } else if (ct !== '—') {
        try {
          const url = new URL(ct);
          if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            errors.push('clickTag URL must start with http:// or https://');
          } else if (!url.hostname.includes('.') || url.hostname.split('.').pop().length < 2) {
            errors.push('clickTag URL must be a valid website name with domain');
          }
        } catch (e) {
          errors.push('clickTag URL format is invalid');
        }
        const adServerIssue = adServerClickTagIssue(ct);
        if (adServerIssue) errors.push(adServerIssue);
      }

      let imageElements = c.elements.filter(el => el.type === 'image');
      let hasMissing = false;
      let hasExt = false;
      imageElements.forEach(el => {
        const overrides = (typeof dmOverridesForRow === 'function') ? dmOverridesForRow(el, exportVersionIdx) : {};
        const activeAssetId = overrides.assetId !== undefined ? overrides.assetId : el.assetId;
        let src = state.assets[activeAssetId] || activeAssetId;
        if (!src) {
          hasMissing = true;
        } else if (src.startsWith('http://') || src.startsWith('https://')) {
          hasExt = true;
        } else if (!state.assets[activeAssetId] && !src.startsWith('data/Elements/')) {
          hasMissing = true;
        }
      });
      if (hasMissing) errors.push('Contains missing assets');
      if (hasExt) errors.push('Contains external URLs');
      if (kb > limitKb) {
        errors.push(`Filesize (${kb.toFixed(1)} KB) exceeds ${limitKb}KB limit`);
      }
      
      c._valErrors = errors;
      c._valKb = kb.toFixed(1);

      const hasErrors = errors.length > 0;
      const hasA11y = c._valA11y && c._valA11y.length > 0;
      const hasBrand = c._valBrand && c._valBrand.length > 0;

      const specsIcon = hasErrors ? getWarningIcon('#ef4444', 13) : getCheckIcon('#10b981', 13);
      const a11yIcon = hasA11y ? getWarningIcon('#f97316', 13) : getCheckIcon('#10b981', 13);
      const brandIcon = hasBrand ? getWarningIcon('#f97316', 13) : getCheckIcon('#10b981', 13);

      const specsTitle = hasErrors ? `${errors.length} compliance errors. Click to view.` : 'All compliance checks passed. Click to view.';
      const a11yTitle = hasA11y ? `${c._valA11y.length} accessibility warnings. Click to view.` : 'All accessibility checks passed. Click to view.';
      const brandTitle = hasBrand ? `${c._valBrand.length} branding warnings. Click to view.` : 'All branding checks passed. Click to view.';

      return {
        cid: c.id,
        weightTd,
        clicktagTd,
        specsTd,
        a11yTd,
        brandTd,
        kb,
        ct,
        specsIcon,
        a11yIcon,
        brandIcon,
        specsTitle,
        a11yTitle,
        brandTitle
      };
    });

    const results = await Promise.all(sizePromises);
    results.forEach(res => {
      if (!res) return;
      if (res.weightTd) {
        res.weightTd.textContent = `${res.kb.toFixed(1)} KB`;
        res.weightTd.style.color = res.kb > limitKb ? '#ef4444' : '#c7ccdb';
      }
      if (res.clicktagTd) {
        const ct = res.ct;
        res.clicktagTd.innerHTML = `
          <div style="font-family:monospace; font-size:10.5px; overflow-x:auto; white-space:nowrap; scrollbar-width:none; -ms-overflow-style:none;">
            <a ${ct && ct !== '—' && ct !== 'No clickTag' ? `href="${ct.startsWith('http') ? ct : 'https://' + ct}" target="_blank" style="color:var(--accent-light, #a78bfa); text-decoration:none; cursor:pointer;" onmouseover="this.style.textDecoration='underline'" onmouseout="this.style.textDecoration='none'"` : `style="color:var(--text-label); text-decoration:none;"`}>${ct}</a>
          </div>
        `;
      }
      if (res.specsTd) {
        res.specsTd.innerHTML = `<span class="exp-val-badge" data-tab="specs" data-cid="${res.cid}" style="cursor:pointer;" title="${res.specsTitle}">${res.specsIcon}</span>`;
      }
      if (res.a11yTd) {
        res.a11yTd.innerHTML = `<span class="exp-val-badge" data-tab="a11y" title="Open Validation &amp; Audit on this canvas so you can fix the problem" data-cid="${res.cid}" style="cursor:pointer;" title="${res.a11yTitle}">${res.a11yIcon}</span>`;
      }
      if (res.brandTd) {
        res.brandTd.innerHTML = `<span class="exp-val-badge" data-tab="brand" title="Open Validation &amp; Audit on this canvas so you can fix the problem" data-cid="${res.cid}" style="cursor:pointer;" title="${res.brandTitle}">${res.brandIcon}</span>`;
      }
    });
  };

  // Trigger async table update to calculate and show exact ZIP sizes
  updateExportTableDetails();

  const runBatchWebpCompression = async () => {
    const dm = state.dataMerge;
    const hasVersions = !!(dm && dm.rows && dm.rows.length);
    const limitKb = state.adSizeLimit || 150;

    // 1. Get selected canvases
    const selectedCids = Array.from(modalBg.querySelectorAll('.export-chk:checked')).map(chk => chk.dataset.cid);
    if (selectedCids.length === 0) {
      showAdflowAlert('Please select at least one canvas size to compress.');
      return;
    }
    const selectedCanvases = selectedCids.map(id => state.canvases.find(x => x.id === id)).filter(Boolean);

    // 2. Get selected version indices
    let versionIndices = [];
    if (hasVersions) {
      const versionModeRadio = modalBg.querySelector('input[name="exp-version-mode"]:checked');
      const mode = versionModeRadio ? versionModeRadio.value : 'single';
      if (mode === 'all') {
        dm.rows.forEach((row, idx) => {
          if (row._selected !== false) {
            versionIndices.push(idx);
          }
        });
      } else {
        const versionSelect = modalBg.querySelector('#exp-version');
        const idx = versionSelect ? parseInt(versionSelect.value, 10) : 0;
        if (!isNaN(idx) && dm.rows[idx]) {
          versionIndices.push(idx);
        }
      }
    } else {
      versionIndices.push(null);
    }

    if (versionIndices.length === 0) {
      showAdflowAlert('No versions selected for compression.');
      return;
    }

    // 3. Open progress modal
    const progressHtml = `
      <div id="batch-compress-progress-container" style="padding:20px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color:var(--text-main); text-align:center; display:flex; flex-direction:column; gap:16px;">
        <div style="font-size:16px; font-weight:600; color:var(--text-bright); display:flex; align-items:center; justify-content:center; gap:8px;">
          <svg class="batch-compress-spinner" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="color:#10b981; animation: batch-compress-spin 1s linear infinite;">
            <line x1="12" y1="2" x2="12" y2="6"></line>
            <line x1="12" y1="18" x2="12" y2="22"></line>
            <line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line>
            <line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line>
            <line x1="2" y1="12" x2="6" y2="12"></line>
            <line x1="18" y1="12" x2="22" y2="12"></line>
            <line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line>
            <line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line>
          </svg>
          Batch Compression
        </div>
        <div style="font-size:12px; color:var(--text-muted); line-height:1.5;">Automatically finding and compressing oversized canvases. Please keep this modal open.</div>
        
        <!-- Progress Bar -->
        <div style="height:8px; background:var(--bg-input); border-radius:4px; overflow:hidden; margin-top:8px; position:relative; width:100%;">
          <div id="batch-compress-progress-bar" style="width:0%; height:100%; background:linear-gradient(135deg, #10b981, #059669); border-radius:4px; transition: width 0.15s ease;"></div>
        </div>
        
        <div id="batch-compress-status-text" style="font-size:13px; font-weight:500; color:#34d399;">Initializing scan...</div>
        
        <div style="margin-top:12px;">
          <button class="btn" id="batch-compress-cancel" title="Stop compressing. Images already processed keep their new size" style="padding:6px 16px; font-size:12px; cursor:pointer;">Cancel</button>
        </div>
      </div>
    `;

    // Inject CSS keyframes if not exists
    if (!document.getElementById('batch-compress-style')) {
      const style = document.createElement('style');
      style.id = 'batch-compress-style';
      style.textContent = `
        @keyframes batch-compress-spin {
          100% { transform: rotate(360deg); }
        }
      `;
      document.head.appendChild(style);
    }

    openModal('Compression Progress', progressHtml, false);
    const progressModalBg = document.body.lastElementChild;
    const progressModal = progressModalBg.querySelector('.modal');
    if (progressModal) {
      progressModal.style.width = '450px';
      progressModal.style.maxWidth = '95vw';
    }

    let isCancelled = false;
    progressModalBg.querySelector('#batch-compress-cancel').onclick = () => {
      isCancelled = true;
      progressModalBg.remove();
    };

    const progressBar = progressModalBg.querySelector('#batch-compress-progress-bar');
    const statusText = progressModalBg.querySelector('#batch-compress-status-text');

    const updateProgress = (pct, text) => {
      if (progressBar) progressBar.style.width = `${pct}%`;
      if (statusText) statusText.textContent = text;
    };

    // Phase 1: Scan
    const compressionQueue = [];
    const totalCombinations = versionIndices.length * selectedCanvases.length;
    let scannedCount = 0;

    for (let vIdx of versionIndices) {
      if (isCancelled) return;
      
      // Through dmRunExport, not a hand-held dmBakeRow: the bake is held across
      // awaits here, and only dmRunExport's lock stops other runs (size badges,
      // image scans) interleaving with it and leaving a row written into the
      // layers. null = the template, as the progress label says.
      await dmRunExport(vIdx, async () => {
        for (let canvas of selectedCanvases) {
          if (isCancelled) return;

          scannedCount++;
          const pct = Math.round((scannedCount / totalCombinations) * 30);
          const verName = vIdx !== null ? `Version ${vIdx + 1}` : 'Template';
          updateProgress(pct, `Scanning ${verName}: ${canvas.name || (canvas.width + 'x' + canvas.height)}...`);

          const kb = await calculateCanvasZipSize(canvas, vIdx);
          if (kb > limitKb) {
            const imageElements = canvas.elements.filter(el => el.type === 'image');
            if (imageElements.length > 0) {
              compressionQueue.push({
                versionIdx: vIdx,
                canvasId: canvas.id,
                canvasName: canvas.name || `${canvas.width}x${canvas.height}`,
                kb: kb
              });
            }
          }
        }
      }, { template: vIdx == null });
    }

    if (isCancelled) return;

    if (compressionQueue.length === 0) {
      updateProgress(100, 'Scan complete. No oversized canvases found.');
      setTimeout(() => {
        progressModalBg.remove();
        showAdflowAlert('All selected versions and canvases are already under the size limit!');
      }, 1200);
      return;
    }

    // Phase 2: Compress
    const totalCompressions = compressionQueue.length;
    let compressedCount = 0;

    const originalLockState = dm ? dm.locked : false;
    if (dm && originalLockState) {
      dm.locked = false;
    }

    try {
      for (let task of compressionQueue) {
        if (isCancelled) break;

        compressedCount++;
        const pct = 30 + Math.round((compressedCount / totalCompressions) * 70);
        const verLabel = task.versionIdx !== null ? `Version ${task.versionIdx + 1}` : 'Template';
        updateProgress(pct, `Compressing ${verLabel}: ${task.canvasName} (${task.kb.toFixed(1)} KB)...`);

        await dmRunExport(task.versionIdx, async () => {
          await autoCompressCanvasImages(task.canvasId);
        });
        
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    } catch (error) {
      console.error('Batch compression error:', error);
      showAdflowAlert('An error occurred during compression: ' + error.message);
    } finally {
      if (dm) {
        dm.locked = originalLockState;
        if (typeof renderVersionSwitcher === 'function') renderVersionSwitcher();
      }
      if (typeof render === 'function') render();
    }

    if (isCancelled) return;

    updateProgress(100, `Done! Compressed ${compressedCount} canvas/version combination(s).`);
    setTimeout(() => {
      progressModalBg.remove();
      if (typeof updateExportTableDetails === 'function') {
        updateExportTableDetails();
      }
    }, 1000);
  };

  if (hasVersions) {
    modalBg.querySelectorAll('input[name="exp-version-mode"]').forEach(r => {
      r.addEventListener('change', updateExportTableDetails);
    });
    modalBg.querySelector('#exp-version')?.addEventListener('change', updateExportTableDetails);
  }

  // Format dropdown: swaps the caption and reveals the settings block for the
  // motion formats (Video / GIF), which share one control panel.
  const FORMAT_NOTES = {
    zip: 'A self-contained HTML5 package per size — the standard ad-server deliverable.',
    png: 'Static images, with every animation finished, of the frames chosen beside this, for every selected size.',
    video: 'Records one loop cycle per size. H.264 MP4; falls back to WebM where MP4 encoding isn’t available.',
    gif: 'Records one loop cycle per size as a looping GIF. Capped at 256 colours, so gradients band — video keeps them clean.',
    portal: 'One offline HTML file for stakeholders with every ticked size. Plays exactly what Full preview shows.'
  };
  const formatSel = modalBg.querySelector('#exp-format');
  const vidSettings = (typeof wireVideoSettings === 'function' && modalBg.querySelector('#exp-video-bitrate'))
    ? wireVideoSettings(modalBg, 'exp', {
        getDurationSec: () => (typeof videoLoopDurationSec === 'function' ? videoLoopDurationSec() : 0),
        getCount: () => Array.from(chks).filter(x => x.checked).length,
        getFormat: () => formatSel.value,
        // Estimate against the largest selected size, the honest worst case.
        getPixels: () => Array.from(chks).filter(x => x.checked)
          .map(x => state.canvases.find(cv => cv.id === x.dataset.cid))
          .filter(Boolean).reduce((mx, cv) => Math.max(mx, cv.width * cv.height), 0)
      })
    : null;
  formatSel.addEventListener('change', () => {
    const fmt = formatSel.value;
    const note = modalBg.querySelector('#exp-format-note');
    const vidOpts = modalBg.querySelector('#exp-video-opts');
    if (note) note.textContent = FORMAT_NOTES[fmt] || FORMAT_NOTES.zip;
    const isMotion = fmt === 'video' || fmt === 'gif';
    if (vidOpts) vidOpts.style.display = isMotion ? 'block' : 'none';
    if (isMotion && typeof setVideoSettingsFormat === 'function') setVideoSettingsFormat(modalBg, 'exp', fmt);
    if (vidSettings) vidSettings.refresh();
    syncAdServerColumn();
  });

  // Ad server: remembered per installation; the table re-measures because the
  // Adobe build converts WebP images and checks the landing-page domain length.
  // Outside HTML5 ZIP the column stays in place, dimmed, so the header never reflows.
  const AD_SERVER_NOTES = {
    standard: 'Clicks open the clickTag URL. For Google CM360, DV360 and most ad servers.',
    adobe: 'Adds Adobe’s AMOLibrary.js click tracking and converts WebP to JPEG/PNG, for upload to Adobe Advertising.',
    off: 'Applies to HTML5 ZIP only.'
  };
  const adServerWrap = modalBg.querySelector('#exp-adserver-wrap');
  const adServerSel = modalBg.querySelector('#exp-adserver');
  const adServerNote = modalBg.querySelector('#exp-adserver-note');
  // PNG puts its Frames picker in this column instead.
  const pngFramesWrap = modalBg.querySelector('#exp-pngframes-wrap');
  const pngFramesSel = modalBg.querySelector('#exp-png-frames');
  const pngFramePick = modalBg.querySelector('#exp-png-frame-pick');
  const pngFramesNote = modalBg.querySelector('#exp-png-frames-note');
  const frameChips = () => Array.from(modalBg.querySelectorAll('.exp-frame-chip'));
  function selectedPngFrameIds() {
    const mode = pngFramesSel ? pngFramesSel.value : 'current';
    if (mode === 'all') return state.frames.map(f => f.id);
    if (mode === 'skipped') return state.frames.filter(f => f.skip).map(f => f.id);
    if (mode === 'pick') {
      return frameChips().filter(x => x.classList.contains('on'))
        .map(x => parseInt(x.dataset.fid, 10)).filter(id => state.frames.some(f => f.id === id));
    }
    return [state.activeFrameId];
  }
  function syncPngFrames() {
    if (!pngFramesSel) return;
    if (pngFramePick) pngFramePick.style.display = pngFramesSel.value === 'pick' ? 'block' : 'none';
    const n = selectedPngFrameIds().length;
    const sizes = Array.from(chks).filter(x => x.checked).length;
    const allV = modalBg.querySelector('input[name="exp-version-mode"]:checked')?.value === 'all';
    const versions = allV && state.dataMerge && Array.isArray(state.dataMerge.rows) ? state.dataMerge.rows.filter(r => r && r._selected !== false).length : 1;
    const total = n * sizes * Math.max(1, versions);
    // One short line; the file naming lives in the tooltip.
    const where = exportsGoToFolder() ? 'into a folder' : 'one zip';
    if (pngFramesNote) {
      pngFramesNote.textContent = !n ? 'Pick at least one frame.'
        : `${total} PNG${total === 1 ? '' : 's'}${total > 1 ? ` · ${where}` : ''}`;
      pngFramesNote.title = n > 1
        ? `${n} frames × ${sizes} size${sizes === 1 ? '' : 's'}${versions > 1 ? ` × ${versions} versions (a subfolder each)` : ''}, named …_300x250_frame1.png, …_frame2.png`
        : `One PNG per size${versions > 1 ? ` for each of ${versions} versions (a subfolder each)` : ''}, named …_300x250.png`;
    }
  }
  const setChip = (chip, on) => { chip.classList.toggle('on', on); chip.setAttribute('aria-pressed', String(on)); };
  frameChips().forEach(chip => chip.addEventListener('click', () => { setChip(chip, !chip.classList.contains('on')); syncPngFrames(); }));
  modalBg.querySelector('#exp-frames-all')?.addEventListener('click', (e) => { e.preventDefault(); frameChips().forEach(c => setChip(c, true)); syncPngFrames(); });
  modalBg.querySelector('#exp-frames-none')?.addEventListener('click', (e) => { e.preventDefault(); frameChips().forEach(c => setChip(c, false)); syncPngFrames(); });
  pngFramesSel?.addEventListener('change', syncPngFrames);
  chks.forEach(x => x.addEventListener('change', syncPngFrames));
  modalBg.querySelector('#chk-all')?.addEventListener('change', () => setTimeout(syncPngFrames, 0));
  // Desktop app: Several files → Into a folder / As one zip (remembered).
  modalBg.querySelector('#exp-multi-dest')?.addEventListener('change', (e) => { setExportMultiDestination(e.target.value); syncPngFrames(); });
  modalBg.querySelectorAll('input[name="exp-version-mode"]').forEach(r => r.addEventListener('change', syncPngFrames));

  function syncAdServerColumn() {
    const on = formatSel.value === 'zip';
    const isPng = formatSel.value === 'png';
    if (adServerWrap) adServerWrap.style.display = isPng ? 'none' : '';
    if (pngFramesWrap) pngFramesWrap.style.display = isPng ? '' : 'none';
    if (isPng) syncPngFrames();
    // Skip frames decides what an animated export contains. PNG renders exactly the
    // frames picked in Frames, so the box would do nothing there — hide it.
    const skipWrap = modalBg.querySelector('#exp-skip-wrap');
    if (skipWrap) skipWrap.style.display = isPng ? 'none' : '';
    if (adServerSel) adServerSel.disabled = !on;
    if (adServerWrap) adServerWrap.classList.toggle('is-off', !on);
    if (adServerNote) adServerNote.textContent = on ? AD_SERVER_NOTES[getExportAdServer()] : AD_SERVER_NOTES.off;
  }
  syncAdServerColumn();
  adServerSel?.addEventListener('change', () => {
    setExportAdServer(adServerSel.value);
    syncAdServerColumn();
    updateExportTableDetails();
  });
  // The size estimate scales with how many sizes are ticked.
  if (vidSettings) {
    chks.forEach(x => x.addEventListener('change', vidSettings.refresh));
    modalBg.querySelector('#chk-all')?.addEventListener('change', () => setTimeout(vidSettings.refresh, 0));
  }

  // Export Selected is only live when the settings can actually be exported; the
  // reason it isn't sits in its tooltip. Re-checked on every change that matters.
  const exportBtn = modalBg.querySelector('#btn-export-selected');
  const exportBtnTitle = exportBtn ? exportBtn.title : '';
  function exportBlocker() {
    const fmt = formatSel.value;
    if (!Array.from(chks).some(x => x.checked)) return 'Tick at least one size to export.';
    if (fmt === 'png' && !selectedPngFrameIds().length) return 'Pick at least one frame to export as PNG.';
    const allVersions = modalBg.querySelector('input[name="exp-version-mode"]:checked')?.value === 'all';
    if (allVersions && (fmt === 'video' || fmt === 'gif')) {
      return `"All Selected Versions" works with HTML5 ZIP, PNG and the Preview portal. Pick Single Version to export ${fmt === 'gif' ? 'GIF' : 'video'}.`;
    }
    return null;
  }
  function updateExportButton() {
    if (!exportBtn) return;
    const why = exportBlocker();
    exportBtn.disabled = !!why;
    exportBtn.style.opacity = why ? '0.5' : '';
    exportBtn.style.cursor = why ? 'not-allowed' : '';
    exportBtn.title = why || exportBtnTitle;
  }
  formatSel.addEventListener('change', updateExportButton);
  pngFramesSel?.addEventListener('change', updateExportButton);
  modalBg.querySelectorAll('.exp-frame-chip, #exp-frames-all, #exp-frames-none').forEach(el => el.addEventListener('click', () => setTimeout(updateExportButton, 0)));
  chks.forEach(x => x.addEventListener('change', updateExportButton));
  modalBg.querySelector('#chk-all')?.addEventListener('change', () => setTimeout(updateExportButton, 0));
  modalBg.querySelectorAll('input[name="exp-version-mode"]').forEach(r => r.addEventListener('change', updateExportButton));
  updateExportButton();

  modalBg.querySelector('#btn-export-selected').addEventListener('click', async () => {
    if (exportBlocker()) { updateExportButton(); return; }
    const selectedIds = Array.from(chks).filter(c => c.checked).map(c => c.dataset.cid);
    if (selectedIds.length === 0) { showAdflowAlert('No ads selected.'); return; }

    const fnameInput = modalBg.querySelector('#exp-filename');
    const filenamePrefix = (fnameInput && fnameInput.value.trim()) ? fnameInput.value.trim() : defaultPrefix;
    const skipChk = modalBg.querySelector('#exp-skip-frames');
    const includeSkippedFrames = !(skipChk && skipChk.checked);
    const format = modalBg.querySelector('#exp-format')?.value || 'zip';
    
    const versionModeRadio = modalBg.querySelector('input[name="exp-version-mode"]:checked');
    const mode = versionModeRadio ? versionModeRadio.value : 'single';
    const versionSelect = modalBg.querySelector('#exp-version');
    const versionChoice = mode === 'all' ? 'all' : (versionSelect ? versionSelect.value : null);
    
    const selectedCanvases = selectedIds.map(id => state.canvases.find(x => x.id === id)).filter(Boolean);

    // PNG: one file per size per chosen frame (the Frames picker), for each data
    // version asked for. Each version is baked in with dmRunExport before its
    // renders, so the PNGs show that version, not whatever the editor shows. With
    // All Selected Versions every version gets its own subfolder, named as the
    // HTML5 all-versions export names them. The whole set is saved together: one
    // file on its own, several into a folder (desktop) or one zip (browser).
    const exportPngSet = async (runs) => {
      const frameIds = selectedPngFrameIds();
      if (!frameIds.length) { showAdflowAlert('Pick at least one frame to export.'); return; }
      const safe = filenamePrefix.replace(/[^a-zA-Z0-9_-]/g, '_');
      const multiFrame = frameIds.length > 1;
      const total = runs.length * selectedCanvases.length * frameIds.length;
      const files = [];
      const progress = (total > 1 && typeof showLoadingProgress === 'function') ? showLoadingProgress('Rendering PNGs…') : null;
      let done = 0;
      try {
        for (const run of runs) {
          await dmRunExport(run.versionIdx, async () => {
            for (const c of selectedCanvases) {
              for (const fid of frameIds) {
                const fNo = state.frames.findIndex(f => f.id === fid) + 1;
                if (progress) progress.setProgress(Math.round(done / total * 100), `${run.folder ? run.folder + ' · ' : ''}${c.width}×${c.height}${multiFrame ? ` · frame ${fNo}` : ''}`);
                const base = multiFrame ? `${safe}_${c.width}x${c.height}_frame${fNo}.png` : `${safe}_${c.width}x${c.height}.png`;
                const r = await exportCanvasAsPng(c, { filenamePrefix, frameId: fid, returnBlob: true, fileName: base });
                if (r) files.push({ name: run.folder ? `${run.folder}/${r.name}` : r.name, blob: r.blob });
                done++;
              }
            }
          });
        }
      } finally {
        if (progress) progress.close();
      }
      const allV = runs.length > 1;
      await saveExportFileSet(files, `${safe || 'exported_ads'}_png${allV ? '_all_versions' : ''}.zip`,
        { title: allV ? `Choose a folder for PNGs of ${runs.length} versions — each gets its own subfolder` : `Choose a folder for ${files.length} PNG files` });
    };

    // One file for the whole set. Data version decides what is inside it:
    // Single Version → just that row, opening on it with no version picker;
    // All Selected Versions → the template plus every selected row, switchable.
    // "Skip frames marked as skipped" applies exactly as it does to the ZIP.
    if (format === 'portal') {
      let versions;
      if (hasVersions) {
        if (versionChoice === 'all') versions = 'selected';
        else {
          const idx = parseInt(versionChoice, 10);
          versions = (!isNaN(idx) && dm.rows[idx]) ? idx : dmActiveRowForOutput();
          if (versions == null) versions = undefined;
        }
      }
      await exportPreviewPortalFile(selectedCanvases, filenamePrefix, { versions, includeSkippedFrames });
      return;
    }

    if (hasVersions && versionChoice === 'all') {
      if (format === 'png') {
        const keyCol = (dm.keyColumn && dm.columns.includes(dm.keyColumn)) ? dm.keyColumn : dm.columns[0];
        const used = {};
        const runs = dm.rows.map((row, i) => ({ row, i })).filter(x => x.row && x.row._selected !== false).map(({ row, i }) => {
          let folder = String(row[keyCol] || ('version_' + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, '_') || ('version_' + (i + 1));
          used[folder] = (used[folder] || 0) + 1;
          if (used[folder] > 1) folder += '_' + used[folder];
          return { versionIdx: i, folder };
        });
        if (!runs.length) { showAdflowAlert('No versions are selected in the data sheet.'); return; }
        await exportPngSet(runs);
        return;
      }
      if (format === 'video' || format === 'gif') {
        showAdflowAlert(`"All selected versions" is not available for ${format === 'gif' ? 'GIF' : 'video'}. Pick a single data version.`);
        return;
      }
      await dmExportAllVersions(selectedCanvases, filenamePrefix);
      return;
    }

    let exportVersionIdx = dmActiveRowForOutput();
    if (hasVersions && versionChoice !== null && versionChoice !== 'all') {
      const idx = parseInt(versionChoice, 10);
      if (!isNaN(idx) && dm.rows[idx]) exportVersionIdx = idx;
    }

    if (format === 'video' || format === 'gif') {
      await exportSelectedVideos(selectedCanvases, {
        format,
        ...readVideoSettings(modalBg, 'exp', format),
        filenamePrefix,
        versionIdx: hasVersions ? exportVersionIdx : null,
        includeSkippedFrames
      });
      return;
    }

    if (format === 'png') {
      await exportPngSet([{ versionIdx: exportVersionIdx, folder: '' }]);
      return;
    }

    // ZIP path: outer-zip of per-canvas inner-zips.
    if (typeof JSZip === 'undefined') { showAdflowAlert('JSZip is not loaded.'); return; }
    const safePrefix = filenamePrefix.replace(/[^a-zA-Z0-9_-]/g, '_');

    const prevIncludeSkipped = state._exportIncludeSkippedFrames;
    if (includeSkippedFrames) state._exportIncludeSkippedFrames = true;
    const adFiles = [];
    try {
      await dmRunExport(exportVersionIdx, async () => {
        for (const c of selectedCanvases) {
          const adZip = new JSZip();
          await addCanvasAssetsToZip(c, adZip);
          const html = generateExportHTML(c, adZip);
          adZip.file('index.html', html);
          const adContent = await adZip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
          adFiles.push({ name: `${safePrefix}_${c.width}x${c.height}.zip`, blob: adContent });
        }
      });
    } finally {
      state._exportIncludeSkippedFrames = prevIncludeSkipped;
    }

    // Each size is its own ad-server zip. Several of them: straight into a folder
    // in the desktop app; one outer zip in a browser (as before). A single size is
    // just its zip, no longer wrapped in a second one.
    await saveExportFileSet(adFiles, `${safePrefix || 'exported_ads'}.zip`, { title: `Choose a folder for ${adFiles.length} HTML5 ZIPs` });
  });

  // Project tabs: picking another tab opens it in the editor and rebuilds this
  // dialog for it, keeping the chosen format.
  const tabSel = modalBg.querySelector('#exp-tab');
  if (tabSel) {
    const tabNote = modalBg.querySelector('#exp-tab-note');
    const syncTabNote = () => {
      if (!tabNote) return;
      tabNote.textContent = formatSel.value === 'portal'
        ? 'The preview portal file holds this one tab only. Export it again for each tab you want to share.'
        : 'Exports cover one tab at a time. The sizes, frames and versions below are this tab\'s.';
    };
    syncTabNote();
    formatSel.addEventListener('change', syncTabNote);
    tabSel.addEventListener('change', () => {
      const fmt = formatSel.value;
      modalBg.remove();
      if (typeof switchProjectTab === 'function') switchProjectTab(tabSel.value);
      openExportModal({ format: fmt });
    });
  }
  if (reopen.format && formatSel.querySelector(`option[value="${reopen.format}"]`) && formatSel.value !== reopen.format) {
    formatSel.value = reopen.format;
    formatSel.dispatchEvent(new Event('change'));
  }
}

document.getElementById('menu-file-export')?.addEventListener('click', openExportModal);
document.getElementById('btn-export-top')?.addEventListener('click', openExportModal);

// ============================================================================
// Web Workers & Streaming Zip Exporter (Bulk Versions)
// ============================================================================

// CRC-32 Lookup Table & Fast Lookup Function
const CRC_TABLE = new Int32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c;
}

function computeCrc32(buf) {
  let crc = 0 ^ -1;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xFF];
  }
  return (crc ^ -1) >>> 0;
}

/**
 * Lightweight, zero-dependency client-side ZIP stream writer.
 * Packs files sequentially using the STORE (no compression) method.
 * Fits perfectly for wrapping sub-ZIPs which are already compressed.
 */
class ZipStreamWriter {
  constructor(underlyingWriter) {
    this.writer = underlyingWriter;
    this.offset = 0;
    this.files = [];
  }

  async addFile(path, dataUint8) {
    const crc = computeCrc32(dataUint8);
    const size = dataUint8.length;
    const pathBytes = new TextEncoder().encode(path);
    const headerOffset = this.offset;
    
    // Convert current time to MS-DOS date/time
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const day = now.getDate();
    const hours = now.getHours();
    const minutes = now.getMinutes();
    const seconds = now.getSeconds();
    const dosTime = (hours << 11) | (minutes << 5) | (seconds >> 1);
    const dosDate = ((year - 1980) << 9) | (month << 5) | day;

    // Create Local File Header (30 bytes + filename size)
    const header = new ArrayBuffer(30 + pathBytes.length);
    const view = new DataView(header);

    view.setUint32(0, 0x04034b50, true);         // local file header signature
    view.setUint16(4, 20, true);                 // version needed to extract (2.0)
    view.setUint16(6, 0x0800, true);             // general purpose flags (UTF-8 filename encoding)
    view.setUint16(8, 0, true);                  // compression method (0 = STORE)
    view.setUint16(10, dosTime, true);           // last mod file time
    view.setUint16(12, dosDate, true);           // last mod file date
    view.setUint32(14, crc, true);               // crc-32
    view.setUint32(18, size, true);              // compressed size
    view.setUint32(22, size, true);              // uncompressed size
    view.setUint16(26, pathBytes.length, true);  // file name length
    view.setUint16(28, 0, true);                 // extra field length

    const u8Header = new Uint8Array(header);
    u8Header.set(pathBytes, 30);

    await this.writer.write(u8Header);
    this.offset += u8Header.length;

    await this.writer.write(dataUint8);
    this.offset += size;

    this.files.push({
      pathBytes,
      crc,
      size,
      headerOffset,
      dosTime,
      dosDate
    });
  }

  async close() {
    const centralDirectoryStart = this.offset;
    let centralDirectorySize = 0;

    // Write Central Directory Headers
    for (const file of this.files) {
      const cdHeader = new ArrayBuffer(46 + file.pathBytes.length);
      const view = new DataView(cdHeader);

      view.setUint32(0, 0x02014b50, true);                 // central file header signature
      view.setUint16(4, 20, true);                         // version made by (2.0)
      view.setUint16(6, 20, true);                         // version needed to extract (2.0)
      view.setUint16(8, 0x0800, true);                     // general purpose flags (UTF-8)
      view.setUint16(10, 0, true);                         // compression method
      view.setUint16(12, file.dosTime, true);              // last mod file time
      view.setUint16(14, file.dosDate, true);              // last mod file date
      view.setUint32(16, file.crc, true);                  // crc-32
      view.setUint32(20, file.size, true);                 // compressed size
      view.setUint32(24, file.size, true);                 // uncompressed size
      view.setUint16(28, file.pathBytes.length, true);      // file name length
      view.setUint16(30, 0, true);                         // extra field length
      view.setUint16(32, 0, true);                         // file comment length
      view.setUint16(34, 0, true);                         // disk number start
      view.setUint16(36, 0, true);                         // internal file attributes
      view.setUint32(38, 0, true);                         // external file attributes
      view.setUint32(42, file.headerOffset, true);         // relative offset of local header

      const u8CdHeader = new Uint8Array(cdHeader);
      u8CdHeader.set(file.pathBytes, 46);

      await this.writer.write(u8CdHeader);
      this.offset += u8CdHeader.length;
      centralDirectorySize += u8CdHeader.length;
    }

    // Write End of Central Directory (EOCD)
    const eocd = new ArrayBuffer(22);
    const view = new DataView(eocd);

    view.setUint32(0, 0x06054b50, true);                 // EOCD signature
    view.setUint16(4, 0, true);                         // number of this disk
    view.setUint16(6, 0, true);                         // number of the disk with the start of the central directory
    view.setUint16(8, this.files.length, true);         // total number of entries in the central directory on this disk
    view.setUint16(10, this.files.length, true);        // total number of entries in the central directory
    view.setUint32(12, centralDirectorySize, true);     // size of the central directory
    view.setUint32(16, centralDirectoryStart, true);    // offset of start of central directory, relative to start of archive
    view.setUint16(20, 0, true);                         // ZIP file comment length

    const u8Eocd = new Uint8Array(eocd);
    await this.writer.write(u8Eocd);
    await this.writer.close();
  }
}

// Background Worker Code String.
// The worker is created from a blob: URL, so a relative path inside it would
// resolve against the blob origin and fail — hand it the absolute URL of the
// vendored JSZip instead. Local edition: no CDN, exports work with no internet.
// Guarded: this file is also embedded in exported preview portals, which can be
// opened from places whose base address is not a usable URL (some viewers give
// the page an opaque address). An exception here would stop the rest of the
// script from loading there.
const EXPORT_WORKER_JSZIP_URL = (() => {
  try { return new URL('lib/jszip.min.js', document.baseURI).href; } catch (e) { return 'lib/jszip.min.js'; }
})();
const EXPORT_WORKER_CODE = `
  importScripts(${JSON.stringify(EXPORT_WORKER_JSZIP_URL)});

  self.onmessage = async (e) => {
    const { type, versionIndex, canvasId, files } = e.data;
    if (type === 'zip_canvas') {
      try {
        const zip = new JSZip();
        for (const file of files) {
          if (file.isBase64) {
            zip.file(file.name, file.content, { base64: true });
          } else {
            zip.file(file.name, file.content);
          }
        }
        const zipData = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
        self.postMessage({
          type: 'zip_canvas_done',
          versionIndex,
          canvasId,
          data: zipData
        }, [zipData]);
      } catch (err) {
        self.postMessage({
          type: 'error',
          versionIndex,
          canvasId,
          error: err.message
        });
      }
    }
  };
`;

/**
 * Wraps worker postMessage into a Promise.
 */
function zipVersionInWorker(worker, versionIndex, canvasId, files) {
  return new Promise((resolve, reject) => {
    const handleMessage = (e) => {
      if (e.data.versionIndex === versionIndex && e.data.canvasId === canvasId) {
        worker.removeEventListener('message', handleMessage);
        if (e.data.type === 'zip_canvas_done') {
          resolve(e.data.data);
        } else if (e.data.type === 'error') {
          reject(new Error(e.data.error));
        }
      }
    };
    worker.addEventListener('message', handleMessage);
    worker.postMessage({
      type: 'zip_canvas',
      versionIndex,
      canvasId,
      files
    });
  });
}

/**
 * Creates and renders the Premium Progress UI Modal.
 */
function showExportProgressModal(onCancel) {
  const overlay = document.createElement('div');
  overlay.id = 'export-progress-overlay';
  overlay.style.cssText = `
    position: fixed;
    inset: 0;
    z-index: 1000000;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(11, 12, 15, 0.82);
    backdrop-filter: blur(8px);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  `;
  
  overlay.innerHTML = `
    <div style="
      background: #15171f;
      border: 1px solid #2a2f3e;
      border-radius: 12px;
      padding: 24px;
      width: 420px;
      max-width: 90vw;
      box-shadow: 0 20px 40px rgba(0,0,0,0.55);
      display: flex;
      flex-direction: column;
      gap: 16px;
    ">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <span style="font-size:14px; font-weight:600; color:#fff; font-family:'Outfit', sans-serif;">Exporting version sets…</span>
        <span id="export-progress-percent" style="font-size:13px; font-weight:700; color:var(--accent-light, #7c5cff);">0%</span>
      </div>
      
      <div style="width:100%; height:6px; background:rgba(255,255,255,0.05); border-radius:3px; overflow:hidden; position:relative;">
        <div id="export-progress-fill" style="width:0%; height:100%; background:linear-gradient(90deg, #7c5cff, #a78bfa); border-radius:3px; transition: width 0.15s ease;"></div>
      </div>
      
      <div style="display:flex; flex-direction:column; gap:4px;">
        <span id="export-progress-status" style="font-size:11.5px; color:#c7ccdb; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">Preparing export pipeline…</span>
        <span id="export-progress-bytes" style="font-size:10.5px; color:var(--text-muted, #8b8f9c); font-family:monospace;">0 bytes written</span>
      </div>
      
      <div style="display:flex; justify-content:flex-end; margin-top:8px;">
        <button id="export-progress-cancel" title="Stop the export. Files already written are kept" class="btn" style="padding: 6px 14px; font-size:11.5px; font-weight:500;">Cancel</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(overlay);
  
  overlay.querySelector('#export-progress-cancel').onclick = async () => {
    if (await showAdflowConfirm('Cancel the current export session? Partials written will be discarded.')) {
      onCancel();
      document.body.removeChild(overlay);
    }
  };
  
  return {
    update: (percent, statusText, bytesText) => {
      overlay.querySelector('#export-progress-percent').textContent = `${Math.round(percent)}%`;
      overlay.querySelector('#export-progress-fill').style.width = `${percent}%`;
      overlay.querySelector('#export-progress-status').textContent = statusText;
      overlay.querySelector('#export-progress-bytes').textContent = bytesText;
    },
    close: () => {
      if (document.body.contains(overlay)) {
        document.body.removeChild(overlay);
      }
    }
  };
}

/**
 * Unified high-performance Streaming and Web Worker-driven export system.
 * Streams ZIP data directly to disk via showSaveFilePicker, or accumulates
 * in-memory on Safari/Firefox.
 */
async function dmExportAllVersionsStreaming(selectedCanvases = state.canvases, filenamePrefix = null) {
  const dm = state.dataMerge;
  if (!dm || !dm.rows.length) { showAdflowAlert('No versions to export. Import a data sheet first.'); return; }
  
  const keyCol = (dm.keyColumn && dm.columns.includes(dm.keyColumn)) ? dm.keyColumn : dm.columns[0];
  const safeProj = (filenamePrefix || exportProjectBaseName('Ad')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const outerName = `${safeProj}_all_versions.zip`;

  // 0. Desktop app: straight into a folder, one subfolder per version, streamed
  //    file by file (openExportFolderWriter has ZipStreamWriter's addFile/close).
  let folderWriter = null;
  if (exportsGoToFolder()) {
    folderWriter = await openExportFolderWriter('Choose a folder for every version — each gets its own subfolder');
    if (!folderWriter) return;
  }

  // 1. Get Writable Stream or fall back to Memory Accumulator
  let underlyingWriter = null;
  let fileHandle = null;
  const isStreamingSupported = !folderWriter && exportUsesPicker();
  
  if (isStreamingSupported) {
    try {
      fileHandle = await window.showSaveFilePicker({
        types: [{ description: 'Exported Ads ZIP', accept: { 'application/zip': ['.zip'] } }],
        suggestedName: outerName
      });
      const stream = await fileHandle.createWritable();
      underlyingWriter = stream.getWriter();
    } catch (e) {
      if (e.name === 'AbortError') return;
      console.error('File system write access denied, falling back to memory collection.', e);
    }
  }
  
  if (!underlyingWriter) {
    // Memory Fallback for Safari/Firefox
    underlyingWriter = {
      chunks: [],
      async write(data) {
        this.chunks.push(data);
      },
      async close() {}
    };
  }

  // 2. Initialize Stream Packager
  const zipWriter = folderWriter || new ZipStreamWriter(underlyingWriter);

  // 3. Setup Worker Thread
  let isCancelled = false;
  const workerCodeBlob = new Blob([EXPORT_WORKER_CODE], { type: 'application/javascript' });
  const worker = new Worker(URL.createObjectURL(workerCodeBlob));
  
  const progressUI = showExportProgressModal(() => {
    isCancelled = true;
    worker.terminate();
    try {
      if (fileHandle && underlyingWriter && underlyingWriter.close) {
        underlyingWriter.close();
      }
    } catch (err) {}
    showCanvasNotification('Export cancelled');
  });

  // 4. Overwrite window.fetch with cloned caching for the duration of bulk generation
  const originalFetch = window.fetch;
  const fetchCache = {};
  window.fetch = async (url, options) => {
    if (fetchCache[url]) {
      return fetchCache[url].clone();
    }
    const resp = await originalFetch(url, options);
    if (resp.ok) {
      fetchCache[url] = resp.clone();
    }
    return resp;
  };

  try {
    const selectedIndices = dm.rows
      .map((r, idx) => ({ row: r, idx }))
      .filter(item => item.row._selected !== false);
    const totalVersions = selectedIndices.length;
    const usedFolders = {};
    let totalBytesWritten = 0;
    
    for (let k = 0; k < totalVersions; k++) {
      if (isCancelled) break;
      const i = selectedIndices[k].idx;
      const row = selectedIndices[k].row;
      
      const folderBase = String(row[keyCol] || ('version_' + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, '_') || ('version_' + (i + 1));
      let folderName = folderBase;
      usedFolders[folderName] = (usedFolders[folderName] || 0) + 1;
      if (usedFolders[folderName] > 1) {
        folderName += '_' + usedFolders[folderName];
      }
      
      progressUI.update(
        (k / totalVersions) * 100,
        `Zipping Version ${k + 1} of ${totalVersions} ("${folderName}")…`,
        `${(totalBytesWritten / (1024 * 1024)).toFixed(2)} MB written`
      );
      
      // Run the transient canvas baking and packaging
      await dmRunExport(i, async () => {
        for (const c of selectedCanvases) {
          if (isCancelled) break;
          
          const filesToPackage = [];
          const mockZip = {
            file: (name, content, options) => {
              filesToPackage.push({
                name,
                content,
                isBase64: !!(options && options.base64)
              });
            },
            // For pruneUnreferencedZipAssets (JSZip's forEach/remove shape).
            forEach: (cb) => filesToPackage.slice().forEach(f => cb(f.name, { dir: false })),
            remove: (name) => {
              const at = filesToPackage.findIndex(f => f.name === name);
              if (at >= 0) filesToPackage.splice(at, 1);
            }
          };
          
          // Gather HTML & assets locally via mockZip callbacks
          await addCanvasAssetsToZip(c, mockZip);
          const html = generateExportHTML(c, mockZip);
          mockZip.file('index.html', html);
          
          // Offload compression to background Web Worker thread
          const subZipBuffer = await zipVersionInWorker(worker, i, c.id, filesToPackage);
          
          // Stream package the sub-zip directly to outer ZIP
          const subZipPath = `${folderName}/${safeProj}_${c.width}x${c.height}.zip`;
          await zipWriter.addFile(subZipPath, new Uint8Array(subZipBuffer));
          totalBytesWritten = zipWriter.offset;
        }
      });
      
      // Yield thread slice to allow UI and overlay refresh
      await new Promise(r => setTimeout(r, 0));
    }
    
    if (!isCancelled) {
      progressUI.update(98, 'Writing central directory records to disk…', `${(totalBytesWritten / (1024 * 1024)).toFixed(2)} MB written`);
      await zipWriter.close();
      
      progressUI.update(100, 'Export complete!', `${(totalBytesWritten / (1024 * 1024)).toFixed(2)} MB written`);
      
      // Trigger download for browser memory fallback (Safari/Firefox)
      if (!folderWriter && (!isStreamingSupported || !fileHandle)) {
        const finalBlob = new Blob(underlyingWriter.chunks, { type: 'application/zip' });
        downloadExportBlob(finalBlob, outerName);
      }

      showCanvasNotification(folderWriter
        ? `All versions exported to ${folderWriter.folder} — ${folderWriter.files} files, a subfolder per version`
        : 'All versions exported successfully');
    }
  } catch (err) {
    console.error('Streaming version export failure:', err);
    showAdflowAlert('Version export failed: ' + err.message);
  } finally {
    // Cancelled or failed: release the export folder without opening it.
    if (folderWriter && !folderWriter.closed) folderWriter.close(false).catch(() => {});
    // Restore clean window environment
    window.fetch = originalFetch;
    worker.terminate();
    URL.revokeObjectURL(workerCodeBlob);
    
    // Leave modal showing success state briefly, then auto-close
    setTimeout(() => progressUI.close(), 1000);
  }
}

// ============================================================================
// Batch Validator (All Versions Validator)
// ============================================================================
function runAllVersionsValidator() {
  const dm = state.dataMerge;
  if (!dm || !dm.enabled || !dm.rows || !dm.rows.length) {
    showAdflowAlert('Data Merge is not enabled or contains no versions to validate.');
    return;
  }

  // Open the Progress loading modal
  const progressHtml = `
    <div id="batch-val-progress-container" style="padding:20px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color:var(--text-main); text-align:center; display:flex; flex-direction:column; gap:16px;">
      <div style="font-size:16px; font-weight:600; color:var(--text-bright);">Batch Validating All Versions</div>
      <div style="font-size:12px; color:var(--text-muted); line-height:1.5;">Please wait while we audit every version against ad compliance, accessibility, and branding rules. This can take a few moments.</div>
      
      <!-- Progress Bar -->
      <div style="height:8px; background:var(--bg-input); border-radius:4px; overflow:hidden; margin-top:8px; position:relative; width:100%;">
        <div id="batch-val-progress-bar" style="width:0%; height:100%; background:linear-gradient(135deg, #14b8a6, #0d9488); border-radius:4px; transition: width 0.15s ease;"></div>
      </div>
      
      <div id="batch-val-status-text" style="font-size:13px; font-weight:500; color:var(--text-accent);">Starting audit...</div>
      
      <div style="margin-top:12px;">
        <button class="btn" id="batch-val-cancel" title="Close without exporting" style="padding:6px 16px; font-size:12px; cursor:pointer;">Cancel Audit</button>
      </div>
    </div>
  `;

  openModal('Validator Progress', progressHtml, false);
  const modalBg = document.body.lastElementChild;
  const modal = modalBg.querySelector('.modal');
  if (modal) {
    modal.style.width = '500px';
    modal.style.maxWidth = '90vw';
  }

  let isCancelled = false;
  const cancelBtn = modalBg.querySelector('#batch-val-cancel');
  if (cancelBtn) {
    cancelBtn.onclick = () => {
      isCancelled = true;
      modalBg.remove();
    };
  }

  const totalRows = dm.rows.length;
  const problems = [];
  let currentIdx = 0;

  const processNextRow = async () => {
    if (isCancelled) return;
    if (currentIdx >= totalRows) {
      // Done processing! Close progress modal
      modalBg.remove();
      // Cache results
      state._latestBatchProblems = problems;
      // Render results modal
      showBatchValidatorResults(problems);
      return;
    }

    const progressPct = Math.round((currentIdx / totalRows) * 100);
    const bar = modalBg.querySelector('#batch-val-progress-bar');
    const txt = modalBg.querySelector('#batch-val-status-text');
    const keyCol = (dm.keyColumn && dm.columns.includes(dm.keyColumn)) ? dm.keyColumn : dm.columns[0];
    const row = dm.rows[currentIdx];
    const rowName = row[keyCol] || `Version ${currentIdx + 1}`;

    if (bar) bar.style.width = `${progressPct}%`;
    if (txt) txt.textContent = `Auditing Row ${currentIdx + 1} of ${totalRows}: "${rowName}"...`;

    // Bake the row for the duration of the checks — through dmRunExport, so the
    // bake is shared with the zip measurement below (same row) and can't
    // interleave with any other run.
    await dmRunExport(currentIdx, async () => {
      for (const c of state.canvases) {
        const ctCol = dm.mappings['clicktag::url'];
        const ct = (ctCol && row[ctCol]) ? row[ctCol] : (state.clickTag || 'No clickTag');

        // Compliance checks. Measure the real zip, exactly as the export does —
        // sizing the raw HTML string here counted base64 images uncompressed and
        // failed ads that ship well under the limit.
        const kb = (await calculateCanvasZipSize(c, currentIdx)).toFixed(1);
        const limitKb = state.adSizeLimit || 150;
        let errors = [];
        if (!ct || ct === 'No clickTag') {
          errors.push('Missing clickTag URL');
        } else {
          try {
            const url = new URL(ct);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') {
              errors.push('clickTag URL must start with http:// or https://');
            } else if (!url.hostname.includes('.') || url.hostname.split('.').pop().length < 2) {
              errors.push('clickTag URL must be a valid website name with domain');
            }
          } catch (e) {
            errors.push('clickTag URL format is invalid');
          }
          const adServerIssue = adServerClickTagIssue(ct);
          if (adServerIssue) errors.push(adServerIssue);
        }

        let imageElements = c.elements.filter(el => el.type === 'image');
        let hasMissing = false;
        let hasExt = false;
        imageElements.forEach(el => {
          const overrides = (typeof dmOverridesForRow === 'function') ? dmOverridesForRow(el, currentIdx) : {};
          const activeAssetId = overrides.assetId !== undefined ? overrides.assetId : el.assetId;
          let src = state.assets[activeAssetId] || activeAssetId;
          if (!src) {
            hasMissing = true;
          } else if (src.startsWith('http://') || src.startsWith('https://')) {
            hasExt = true;
          } else if (!state.assets[activeAssetId] && !src.startsWith('data/Elements/')) {
            hasMissing = true;
          }
        });
        if (hasMissing) errors.push('Contains missing assets');
        if (hasExt) errors.push('Contains external URLs');
        if (parseFloat(kb) > limitKb) {
          errors.push(`Filesize (${kb} KB) exceeds ${limitKb}KB limit`);
        }

        // Run accessibility & branding compliance checks
        runAuditChecks(c);

        const a11y = c._valA11y || [];
        const brand = c._valBrand || [];

        if (errors.length > 0 || a11y.length > 0 || brand.length > 0) {
          problems.push({
            versionIndex: currentIdx,
            versionName: rowName,
            canvasId: c.id,
            canvasSize: `${c.width}×${c.height}`,
            errors: errors,
            a11y: a11y.map(x => x.message),
            brand: brand.map(x => x.message)
          });
        }
      }
    });

    currentIdx++;
    setTimeout(processNextRow, 30);
  };

  setTimeout(processNextRow, 50);
}

function showBatchValidatorResults(problems) {
  if (problems.length === 0) {
    const successHtml = `
      <div style="padding:30px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color:var(--text-main); text-align:center; display:flex; flex-direction:column; gap:16px;">
        <div style="font-size:48px; line-height:1;">🎉</div>
        <div style="font-size:18px; font-weight:600; color:#10b981;">All Versions Passed!</div>
        <div style="font-size:13px; color:var(--text-muted); max-width:400px; margin:0 auto; line-height:1.5;">Every version and canvas size conforms to technical compliance rules, accessibility guidelines, and RMIT branding rules.</div>
        <div style="margin-top:10px; display:flex; gap:8px; justify-content:center;">
          <button class="btn primary" id="batch-val-success-ok" title="Close" style="padding:6px 20px; cursor:pointer; font-size:12px;">Awesome</button>
          <button class="btn" id="btn-batch-rerun" title="Run the batch again with the same settings" style="
            background: linear-gradient(135deg, rgba(20, 184, 166, 0.2), rgba(20, 184, 166, 0.05));
            border: 1px solid rgba(20, 184, 166, 0.35);
            color: #2dd4bf;
            font-weight: 600;
            padding: 6px 20px;
            font-size: 12px;
            cursor: pointer;
            border-radius: 4px;
          ">Re-run</button>
        </div>
      </div>
    `;
    openModal('Batch Validation Results', successHtml, false);
    const bg = document.body.lastElementChild;
    const okBtn = bg.querySelector('#batch-val-success-ok');
    if (okBtn) okBtn.onclick = () => bg.remove();
    
    const rerunBtn = bg.querySelector('#btn-batch-rerun');
    if (rerunBtn) {
      rerunBtn.onclick = () => {
        bg.remove();
        runAllVersionsValidator();
      };
    }
    return;
  }

  // Render list of issues
  let issuesHtml = '';
  problems.forEach(p => {
    issuesHtml += `
      <div style="background:var(--bg-input); border:1px solid var(--border-light); border-radius:8px; padding:14px; display:flex; flex-direction:column; gap:10px; margin-bottom:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid rgba(255,255,255,0.05); padding-bottom:6px;">
          <span style="font-size:13px; font-weight:600; color:var(--text-bright);">Version "${p.versionName}" — ${p.canvasSize}</span>
        </div>
        
        <div style="display:flex; flex-direction:column; gap:8px;">
          ${p.errors.length > 0 ? `
            <div style="font-size:11.5px; color:#ef4444; display:flex; gap:6px; align-items:start;">
              <span style="font-weight:600; min-width:110px; flex-shrink:0;">🔴 Ad Compliance:</span>
              <div style="display:flex; flex-direction:column; gap:2px; flex:1;">
                ${p.errors.map(e => `<span>• ${e}</span>`).join('')}
              </div>
              <button class="btn btn-fix-issue" data-cid="${p.canvasId}" data-vidx="${p.versionIndex}" data-tab="specs" title="Open Validation &amp; Audit on this canvas so you can fix the problem" style="padding:2px 8px; font-size:10px; background:rgba(239, 68, 68, 0.15); border:1px solid rgba(239, 68, 68, 0.3); color:#ef4444; border-radius:4px; cursor:pointer; flex-shrink:0;">Fix</button>
            </div>
          ` : ''}
          
          ${p.a11y.length > 0 ? `
            <div style="font-size:11.5px; color:#f97316; display:flex; gap:6px; align-items:start;">
              <span style="font-weight:600; min-width:110px; flex-shrink:0;">🟠 Accessibility:</span>
              <div style="display:flex; flex-direction:column; gap:2px; flex:1;">
                ${p.a11y.map(w => `<span>• ${w}</span>`).join('')}
              </div>
              <button class="btn btn-fix-issue" data-cid="${p.canvasId}" data-vidx="${p.versionIndex}" data-tab="a11y" title="Open Validation &amp; Audit on this canvas so you can fix the problem" style="padding:2px 8px; font-size:10px; background:rgba(249, 115, 22, 0.15); border:1px solid rgba(249, 115, 22, 0.3); color:#f97316; border-radius:4px; cursor:pointer; flex-shrink:0;">Fix</button>
            </div>
          ` : ''}
          
          ${p.brand.length > 0 ? `
            <div style="font-size:11.5px; color:#f97316; display:flex; gap:6px; align-items:start;">
              <span style="font-weight:600; min-width:110px; flex-shrink:0;">🟡 Branding:</span>
              <div style="display:flex; flex-direction:column; gap:2px; flex:1;">
                ${p.brand.map(w => `<span>• ${w}</span>`).join('')}
              </div>
              <button class="btn btn-fix-issue" data-cid="${p.canvasId}" data-vidx="${p.versionIndex}" data-tab="brand" title="Open Validation &amp; Audit on this canvas so you can fix the problem" style="padding:2px 8px; font-size:10px; background:rgba(249, 115, 22, 0.15); border:1px solid rgba(249, 115, 22, 0.3); color:#f97316; border-radius:4px; cursor:pointer; flex-shrink:0;">Fix</button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  });

  const resultsHtml = `
    <div style="display:flex; flex-direction:column; gap:16px; height:100%; max-height: 550px;">
      <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--border-light); padding-bottom:12px;">
        <div style="flex: 1; min-width: 0; padding-right: 12px;">
          <h3 style="margin:0; font-size:15px; font-weight:600; color:#ef4444; display:flex; align-items:center; gap:6px;">
            <span>⚠️</span> Issues Detected in ${problems.length} Canvas-Version Combinations
          </h3>
          <span style="font-size:11.5px; color:var(--text-muted); display:block; margin-top:4px;">The following combinations failed verification. Click the "Fix" button to automatically load that version/canvas in the editor and open the Validation and Audit.</span>
        </div>
        <button class="btn" id="btn-batch-rerun" style="
          background: linear-gradient(135deg, rgba(20, 184, 166, 0.2), rgba(20, 184, 166, 0.05));
          border: 1px solid rgba(20, 184, 166, 0.35);
          color: #2dd4bf;
          font-weight: 600;
          padding: 6px 12px;
          font-size: 12px;
          cursor: pointer;
          border-radius: 4px;
          flex-shrink: 0;
        " title="Re-run validation checks across all versions">
          Re-run
        </button>
      </div>
      
      <div style="flex:1; overflow-y:auto; padding-right:4px;">
        ${issuesHtml}
      </div>
    </div>
  `;

  openModal('Batch Validation Results', resultsHtml, false);
  const bg = document.body.lastElementChild;
  const modal = bg.querySelector('.modal');
  if (modal) {
    modal.style.width = '750px';
    modal.style.maxWidth = '95vw';
  }

  bg.addEventListener('click', (e) => {
    const rerunBtn = e.target.closest('#btn-batch-rerun');
    if (rerunBtn) {
      bg.remove();
      runAllVersionsValidator();
      return;
    }

    const btn = e.target.closest('.btn-fix-issue');
    if (btn) {
      const cid = btn.dataset.cid;
      const vidx = parseInt(btn.dataset.vidx, 10);
      const tab = btn.dataset.tab;
      
      const canvas = state.canvases.find(x => x.id === cid);
      if (canvas) {
        // Close all modals
        document.querySelectorAll('.modal-bg').forEach(m => m.remove());
        
        // Select active version and canvas
        state.dataMerge.activeVersion = vidx;
        state.activeCanvasId = cid;
        
        if (typeof renderVersionSwitcher === 'function') renderVersionSwitcher();
        if (typeof renderCanvasesList === 'function') renderCanvasesList();
        if (typeof render === 'function') render();
        
        // Open Validator details modal on the tab
        openValidatorDetails(canvas, tab);
      }
    }
  });
}

// ============================================================================
// Preview portal set — the whole project as ONE offline HTML file
// ============================================================================
// Stakeholder review used to be a cloud share link. This replaces it with a
// file: preview.html (the Preview Portal) with the project baked in, every
// script, stylesheet, font and image inlined, so it opens from an email
// attachment or a shared drive with no server and no network at all.
//
// FIDELITY BY PRECOMPUTATION. The portal normally generates each ad itself,
// from a .flow, inside its own page. That is close to the editor but not
// guaranteed identical (its own stubs, its own state normalisation, stock art it
// has to fetch). So the ads are generated HERE, in the editor, with exactly the
// call the editor's Full preview makes (previewFrameNode in canvas-render.js),
// for every canvas × data version × Loop on/off — the three things the portal's
// controls can change. The packed portal returns those strings verbatim; see
// the PACKED block in preview.html.
//
// SIZE. Every image and font is stored once in `res` and referenced from the
// HTML by token (@@ADFLOW_RES_<n>@@), so six sizes sharing one photo carry it
// once. The HTML table itself is DEFLATEd with JSZip, which the portal already
// loads. Zip sizes for the badges are measured here too, with the same
// calculateCanvasZipSize the export dialog uses.
// ============================================================================
const PORTAL_PACK_TOKEN = (i) => `@@ADFLOW_RES_${i}@@`;
// Base64 data URIs only: those are the big, repeated payloads. Plain-text data
// URIs (inline SVG) are small and already self-contained.
const PORTAL_PACK_DATA_URI_RE = /data:[a-z]+\/[a-z0-9.+-]+(?:;[a-z0-9.+=-]+)*;base64,[A-Za-z0-9+/]+=*/gi;
// The relative paths a zipless ad can reference: fonts (fontPrefix
// 'data/fonts/'), brand elements and stock art (state.assets[id] || id).
const PORTAL_PACK_PATH_RE = /(?:\.\/)?data\/(?:fonts|Elements|assets)\/[^"'()\s<>\\&]+/g;

function _portalPackBlobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

async function _portalPackFetchDataUrl(url, mimeOverride) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Could not read ${url} (HTTP ${r.status})`);
  let blob = await r.blob();
  if (mimeOverride) blob = new Blob([blob], { type: mimeOverride });
  return _portalPackBlobToDataUrl(blob);
}

// One instance per export: dedupes resources across every ad it tokenizes.
function makePortalResourceTable() {
  const res = [];
  const indexOf = new Map();
  const pathData = new Map();   // relative path -> Promise<data URL>
  const put = (value) => {
    let i = indexOf.get(value);
    if (i === undefined) { i = res.length; res.push(value); indexOf.set(value, i); }
    return PORTAL_PACK_TOKEN(i);
  };
  const dataUrlForPath = (p) => {
    if (!pathData.has(p)) pathData.set(p, _portalPackFetchDataUrl(p.replace(/^\.\//, '')));
    return pathData.get(p);
  };
  async function tokenize(html) {
    // Data URIs first: base64 can contain "/", so paths are only searched for
    // once every payload has been lifted out.
    html = html.replace(PORTAL_PACK_DATA_URI_RE, (m) => put(m));
    const paths = Array.from(new Set(html.match(PORTAL_PACK_PATH_RE) || []))
      .sort((a, b) => b.length - a.length);           // longest first: no prefix clobbering
    for (const p of paths) {
      const du = await dataUrlForPath(p);
      html = html.split(p).join(put(du));
    }
    return html;
  }
  // Every ad carries a ~40KB runtime <script> and a style block, and across
  // sizes × versions × Loop most of those are identical (312 ads: 15MB of
  // blocks, 1.5MB distinct). Store each distinct block once, by token.
  const blocks = [];
  const blockIndex = new Map();
  function dedupeBlocks(html) {
    return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (b) => {
      if (b.length < 1024) return b;
      let i = blockIndex.get(b);
      if (i === undefined) { i = blocks.length; blocks.push(b); blockIndex.set(b, i); }
      return `@@ADFLOW_BLK_${i}@@`;
    });
  }
  return { res, blocks, tokenize, dedupeBlocks, dataUrlForPath };
}

// Anything an ad would still have to load from beside the file. Returns the
// offending references; an empty list means the ad is self-contained.
function findPortalPackRelativeRefs(html) {
  const bad = [];
  const ok = (v) => v.trim() === '' ||
    /^(?:@@ADFLOW_RES_\d+@@|data:|blob:|about:|javascript:|#|https?:|mailto:|tel:)/i.test(v.trim());
  const re = /\b(?:src|href|poster)\s*=\s*(["'])(.*?)\1|url\(\s*(["']?)([^"')]*)\3\s*\)/gi;
  let m;
  while ((m = re.exec(html))) {
    const v = m[2] !== undefined ? m[2] : m[4];
    if (v === undefined || v.includes('${') || v.includes("' +") || v.includes('" +')) continue; // the ad's own JS building strings
    if (!ok(v)) bad.push(v);
  }
  return Array.from(new Set(bad));
}

// Run fn with exactly one data version active (null = template defaults), the
// way the portal's version switcher sets it. dmRunExport alone would leave the
// editor's current version in place for null.
async function withPortalPackVersion(versionIdx, fn) {
  // template:true for null, so the template really is the template even while
  // the editor has a version active — dmRunExport(null) alone means "whatever
  // is active". Going through dmRunExport keeps this inside its one-bake lock.
  return await dmRunExport(versionIdx, fn, { template: versionIdx == null });
}

// The versions the portal can show. Its lookup key uses the same expression
// (packedVersionKey in preview.html): a version only counts when data merge
// is enabled, so a disabled sheet always shows the template.
function portalPackVersions() {
  const dm = state.dataMerge;
  const out = [null];
  if (dm && dm.enabled && Array.isArray(dm.rows)) dm.rows.forEach((_, i) => out.push(i));
  return out;
}
const portalPackKey = (canvasId, versionIdx, loop) =>
  `${canvasId}|${versionIdx == null ? 'd' : versionIdx}|${loop ? 1 : 0}`;

// Which data versions go into the file, as the Export dialog's Data version
// setting asks, and the key each is stored under. A key is what the portal's
// version picker looks up (packedVersionKey in preview.html): 'd' for the
// template, otherwise the row's position among the rows the FILE carries —
// which after filtering is not its position in the editor's sheet.
//   versions undefined   template + every row (no Data version setting)
//   versions 'selected'  template + every row not deselected in the sheet
//                        ("All Selected Versions")
//   versions <number>    that one row and nothing else ("Single Version"):
//                        stored as the file's only ad, so it opens on it with
//                        no version picker
function portalPackPlan(versions) {
  const dm = state.dataMerge;
  const on = !!(dm && dm.enabled && Array.isArray(dm.rows) && dm.rows.length);
  if (typeof versions === 'number') {
    return { entries: [{ src: on && dm.rows[versions] ? versions : null, key: 'd' }], singleRow: versions, rows: [] };
  }
  const entries = [{ src: null, key: 'd' }];
  const rows = [];
  if (on) dm.rows.forEach((row, i) => {
    if (versions === 'selected' && row && row._selected === false) return;
    entries.push({ src: i, key: rows.length });
    rows.push(i);
  });
  return { entries, singleRow: null, rows };
}

// The frame that holds the static fallback, or null. Teams keep the static
// version of an ad as a SKIPPED frame of the same project — skipped, so it never
// plays in the animated ad — rather than a second project file. With several
// skipped frames the last one is taken (the static usually sits at the end);
// if every frame is skipped there is no animated ad to fall back from.
function staticFallbackFrameOf(frames) {
  const list = frames || [];
  const skipped = list.filter(f => f && f.skip);
  return (skipped.length && skipped.length < list.length) ? skipped[skipped.length - 1] : null;
}

// The static fallback as a still: that frame alone, every animation finished,
// exactly as the PNG static export draws it (image-export mode renders the active
// frame even when it is skipped). Null when the project has no skipped frame.
function generateStaticFallbackHTML(c) {
  const f = staticFallbackFrameOf(state.frames);
  if (!f) return null;
  const prevActive = state.activeFrameId;
  state.activeFrameId = f.id;
  try { return generateExportHTML(c, null, true, {}); }
  finally { state.activeFrameId = prevActive; }
}

// Generate every ad the portal can show, tokenized. Every state flag it
// touches is restored, even on error.
async function buildPortalPackAds(canvases, onProgress, plan = portalPackPlan(), includeSkippedFrames = false) {
  const table = makePortalResourceTable();
  const html = {};
  const kb = {};
  const total = canvases.length * plan.entries.length;
  let done = 0;

  const saved = {
    loopAd: state.loopAd,
    previewCurrentOnly: state.previewCurrentOnly,
    includeSkipped: state._exportIncludeSkippedFrames
  };
  // Full preview plays the whole ad; "Preview current only" is a working view.
  // Skipped frames stay out unless the Export dialog's "Skip frames marked as
  // skipped" is unticked — the same switch, read the same way, as the ZIP.
  state.previewCurrentOnly = false;
  state._exportIncludeSkippedFrames = includeSkippedFrames ? true : undefined;
  try {
    for (const c of canvases) {
      for (const { src: v, key } of plan.entries) {
        // Measure FIRST. addCanvasAssetsToZip subsets this version's fonts into
        // fontSubsetter's cache, and the zipless generator embeds the cached
        // subset when there is one (else the full .woff2). Measuring first
        // makes every ad carry the subset the real export ships, and makes the
        // output deterministic: generated before the measurement, the same ad
        // came out with the full font, after it with the subset.
        state.loopAd = saved.loopAd;
        kb[`${c.id}|${key}`] = await withPortalPackVersion(v, () => calculateCanvasZipSize(c, v));
        for (const loop of [false, true]) {
          state.loopAd = loop;
          const raw = await withPortalPackVersion(v, () => generateExportHTML(c, null, false, { previewControls: true }));
          const tokenized = await table.tokenize(raw);
          const leftovers = findPortalPackRelativeRefs(tokenized);
          if (leftovers.length) {
            throw new Error(`${c.width}×${c.height} still points at files beside it (${leftovers.slice(0, 3).join(', ')}), so it would show broken. Nothing was saved.`);
          }
          html[`${c.id}|${key}|${loop ? 1 : 0}`] = table.dedupeBlocks(tokenized);
        }
        // The static fallback still, for the portal's Static button ('s').
        if (staticFallbackFrameOf(state.frames)) {
          const rawStatic = await withPortalPackVersion(v, () => generateStaticFallbackHTML(c));
          if (rawStatic) {
            const tokStatic = await table.tokenize(rawStatic);
            const leftStatic = findPortalPackRelativeRefs(tokStatic);
            if (leftStatic.length) {
              throw new Error(`${c.width}×${c.height} static fallback still points at files beside it (${leftStatic.slice(0, 3).join(', ')}), so it would show broken. Nothing was saved.`);
            }
            html[`${c.id}|${key}|s`] = table.dedupeBlocks(tokStatic);
          }
        }
        done++;
        if (onProgress) onProgress(done / total, `${c.width}×${c.height}${v == null ? '' : ` · version ${v + 1}`}`);
      }
    }
  } finally {
    state.loopAd = saved.loopAd;
    state.previewCurrentOnly = saved.previewCurrentOnly;
    state._exportIncludeSkippedFrames = saved.includeSkipped;
  }
  return { html, kb, res: table.res, blocks: table.blocks, table };
}

// Inverse of the packing, exactly as preview.html's packedAdHtml does it:
// blocks first (they contain resource tokens), then resources.
function resolvePortalPackAd(tokenized, blocks, res) {
  return tokenized
    .replace(/@@ADFLOW_BLK_(\d+)@@/g, (m, i) => (blocks[+i] === undefined ? m : blocks[+i]))
    .replace(/@@ADFLOW_RES_(\d+)@@/g, (m, i) => (res[+i] === undefined ? m : res[+i]));
}

// The project as the portal reads it: what the controls and the audit list
// need, none of the images (the precomputed ads carry those). Its data sheet
// holds exactly the rows the plan put in the file, so the portal's version
// picker lists those and nothing else.
async function buildPortalPackState(canvases, plan = portalPackPlan(), includeSkippedFrames = false) {
  let s;
  if (plan.singleRow != null) {
    // One version: snapshot with that row baked into the layers (and the
    // clickTag), so the audit list and names describe the version shown, then
    // drop the sheet — there is nothing to switch between.
    s = await withPortalPackVersion(plan.entries[0].src, () => JSON.parse(JSON.stringify(state)));
    if (s.dataMerge) s.dataMerge = { ...s.dataMerge, rows: [], enabled: false, activeVersion: null };
  } else {
    s = JSON.parse(JSON.stringify(state));
    if (s.dataMerge && Array.isArray(s.dataMerge.rows)) {
      s.dataMerge.rows = plan.rows.map(i => s.dataMerge.rows[i]);
      s.dataMerge.activeVersion = null;
    }
  }
  // Frames the ads include must also be in the portal's frame picker.
  if (includeSkippedFrames && Array.isArray(s.frames)) s.frames.forEach(f => { delete f.skip; });
  const keep = new Set(canvases.map(c => c.id));
  s.canvases = s.canvases.filter(c => keep.has(c.id));
  s.assets = {};
  s.assetLibrary = [];
  s.assetFolders = [];
  s.compressedAssetsMap = {};
  s.clipboard = null;
  s.previewCurrentOnly = false;
  delete s.history; delete s.historyIndex; delete s.isTemplate; delete s.user;
  // Project tabs: the pack holds the ads of the tab being exported, so the
  // portal must not offer the other tabs (their ads were never rendered).
  delete s.tabs; delete s.activeTabId;
  delete s._exportIncludeSkippedFrames;
  if (typeof stripLegacyCloudFields === 'function') stripLegacyCloudFields(s);
  return s;
}

// preview.html with every <script src>, stylesheet and markup image inlined.
async function buildPortalPackShell() {
  const pageUrl = new URL('preview.html', document.baseURI);
  const r = await fetch(pageUrl.href, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Could not read preview.html (HTTP ${r.status})`);
  let page = await r.text();

  // Stylesheets: inline their own url() references (fonts) relative to the
  // sheet, then embed the sheet itself.
  const cssToDataUrl = async (href) => {
    const cssUrl = new URL(href, pageUrl);
    const cr = await fetch(cssUrl.href, { cache: 'no-store' });
    if (!cr.ok) throw new Error(`Could not read ${href} (HTTP ${cr.status})`);
    let css = await cr.text();
    const refs = Array.from(new Set(Array.from(css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g), m => m[2])))
      .filter(u => !/^(data:|https?:|#)/i.test(u))
      .sort((a, b) => b.length - a.length);
    for (const ref of refs) {
      const du = await _portalPackFetchDataUrl(new URL(ref, cssUrl).href);
      css = css.split(ref).join(du);
    }
    return _portalPackBlobToDataUrl(new Blob([css], { type: 'text/css' }));
  };

  const linkTags = Array.from(new Set(Array.from(page.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi), m => m[0])));
  for (const tag of linkTags) {
    const href = (tag.match(/\bhref=["']([^"']+)["']/i) || [])[1];
    if (!href || /^(data:|https?:)/i.test(href)) continue;
    const du = await cssToDataUrl(href);
    page = page.split(tag).join(tag.replace(href, du));
  }

  // Scripts as data: URLs: no </script> or <!-- escaping to get wrong, and
  // classic scripts keep their order and their shared global scope.
  const scriptTags = Array.from(page.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi));
  for (const m of scriptTags) {
    const src = m[1];
    if (/^(data:|https?:)/i.test(src)) continue;
    const du = await _portalPackFetchDataUrl(new URL(src, pageUrl).href, 'text/javascript');
    page = page.split(m[0]).join(m[0].replace(src, du));
  }

  // Markup images (favicon, wordmark).
  const attrRefs = Array.from(new Set(Array.from(page.matchAll(/\b(?:src|href)=["']((?:\.\/)?data\/[^"'$]+)["']/gi), m => m[1])));
  for (const ref of attrRefs) {
    const du = await _portalPackFetchDataUrl(new URL(ref, pageUrl).href);
    page = page.split(`"${ref}"`).join(`"${du}"`).split(`'${ref}'`).join(`'${du}'`);
  }
  return page;
}

// Assemble the file in memory. Returns { html, packed, ads }.
// opts.versions: see portalPackPlan. opts.includeSkippedFrames: the Export
// dialog's "Skip frames marked as skipped", unticked.
async function buildPortalPackFile(canvases, onProgress, opts = {}) {
  const plan = portalPackPlan(opts.versions);
  const includeSkipped = !!opts.includeSkippedFrames;
  const progress = onProgress || (() => {});
  progress(0.02, 'Reading the preview portal');
  const shell = await buildPortalPackShell();

  const ads = await buildPortalPackAds(canvases, (f, label) => progress(0.08 + f * 0.82, `Rendering ${label}`), plan, includeSkipped);

  progress(0.92, 'Packing');
  if (typeof JSZip === 'undefined') throw new Error('JSZip is not loaded.');
  const zip = new JSZip();
  zip.file('ads.json', JSON.stringify(ads.html));
  zip.file('blocks.json', JSON.stringify(ads.blocks));
  const htmlZip = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE', compressionOptions: { level: 9 } });

  const packed = {
    v: 1,
    appVersion: (typeof getAppVersion === 'function') ? getAppVersion() : '',
    projectName: state.projectName || 'RMIT_ad',
    exportedAt: new Date().toISOString(),
    state: await buildPortalPackState(canvases, plan, includeSkipped),
    html: htmlZip,
    res: ads.res,
    kb: ads.kb
  };
  // "<" escaped so nothing typed into an ad (a "</script>" in a headline, say)
  // can close the data block early. JSON.parse reads < back as "<".
  const json = JSON.stringify(packed).replace(/</g, '\\u003c');
  const esc = (s) => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  let page = shell.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${esc(packed.projectName)} — Preview</title>`);
  const dataTag = `<script type="application/json" id="adflow-packed">${json}</script>\n  `;
  const marker = '<!-- ENGINE STUBS';
  // Function replacements: the payload is full of "$" sequences.
  page = page.includes(marker)
    ? page.replace(marker, () => dataTag + marker)
    : page.replace(/<\/head>/i, () => dataTag + '</head>');
  progress(1, 'Done');
  return { html: page, packed, ads };
}

async function exportPreviewPortalFile(canvases, filenamePrefix, opts = {}) {
  if (!canvases || !canvases.length) { showAdflowAlert('No ads selected.'); return; }
  const safePrefix = (filenamePrefix || exportProjectBaseName('RMIT_ad')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const suggestedName = `${safePrefix}-preview.html`;

  // Ask where first: building takes a few seconds, and the save dialog has to
  // open while the click that asked for it still counts.
  let handle = null;
  if (exportUsesPicker()) {
    try {
      handle = await window.showSaveFilePicker({
        types: [{ description: 'Preview portal (HTML)', accept: { 'text/html': ['.html'] } }],
        suggestedName
      });
    } catch (e) {
      if (e.name === 'AbortError') return;
      console.warn('Save dialog unavailable, downloading instead:', e);
    }
  }

  const progress = (typeof showLoadingProgress === 'function') ? showLoadingProgress('Building preview portal…') : null;
  try {
    const { html } = await buildPortalPackFile(canvases, (f, msg) => progress && progress.setProgress(Math.round(f * 100), msg), opts);
    const blob = new Blob([html], { type: 'text/html' });
    if (handle) {
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
    } else {
      downloadExportBlob(blob, suggestedName);
    }
    const mb = (blob.size / 1048576).toFixed(1);
    showCanvasNotification(`Preview portal saved (${mb} MB). It opens offline in any browser.`, { type: 'success' });
  } catch (e) {
    console.error('Preview portal export failed:', e);
    showAdflowAlert('Could not build the preview portal: ' + (e.message || e));
  } finally {
    if (progress) progress.close();
  }
}
