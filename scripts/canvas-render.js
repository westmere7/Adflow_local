// ============================================================================
// Render
// ============================================================================
const workspaceEl = document.getElementById('workspace-canvas');
const canvasArea = document.getElementById('canvas-area');
const layersEl = document.getElementById('layers');
const linkControlEl = document.getElementById('link-control');
const propsEl = document.getElementById('props');
const canvasesListEl = document.getElementById('canvases-list');

// Hover preview (toolbar-import.js owns the toggle + hover wiring; render() reads
// this). Kept OUT of `state` on purpose — it's a transient view mode, so there's
// nothing to strip from autosave snapshots or the saved .flow blob.
let hoverPreviewActive = false;

// Last press on a canvas's size label, so the next one can be recognised as a
// double-click. Keyed by canvas id because render() replaces the label node
// between the two clicks — see the header mousedown handler.
let _lastSizeLabelClick = { id: null, t: 0 };

// setupTextLineBgs() moved to render-runtime.js (shared with preview.html portal).

// hexToRgba() moved to render-runtime.js (shared with preview.html portal).

// parseColorToRGB() moved to render-runtime.js (shared with preview.html portal).

function getColorDistance(rgb1, rgb2) {
  if (!rgb1 || !rgb2) return Infinity;
  const dr = rgb1[0] - rgb2[0];
  const dg = rgb1[1] - rgb2[1];
  const db = rgb1[2] - rgb2[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

// getLuminance() moved to render-runtime.js (shared with preview.html portal).

// getContrastRatio() moved to render-runtime.js (shared with preview.html portal).

const getWarningIcon = (color, size = 12) => `
<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; display: inline-block;">
  <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/>
  <line x1="12" y1="9" x2="12" y2="13"/>
  <line x1="12" y1="17" x2="12.01" y2="17"/>
</svg>`;

const getCheckIcon = (color, size = 12) => `
<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; display: inline-block;">
  <polyline points="20 6 9 17 4 12"/>
</svg>`;

function runAuditChecks(c) {
  if (!c) return;
  const a11yWarnings = [];
  const brandWarnings = [];
  const settings = state.validationSettings || {};

  // 1. Accessibility Checks
  // A. Tiny Text Legibility (textSize)
  if (settings.textSize !== false) {
    c.elements.forEach(el => {
      if (el.type === 'text') {
        const computedSize = el.autoSize && typeof calculateAutoSize === 'function'
          ? calculateAutoSize(el, el.text)
          : (el.fontSize || 14);
        if (computedSize < 5) {
          a11yWarnings.push({
            type: 'text-size',
            layerId: el.id,
            message: `Text layer '${el.customName || el.text}' is too small (${computedSize}px). Minimum readable font size is 5px.`
          });
        }
      }
    });
  }

  // B. Color Contrast (contrast)
  if (settings.contrast !== false) {
    c.elements.forEach(el => {
      if (el.type === 'text') {
        const textRGB = parseColorToRGB(el.color || '#ffffff');
        const bgRGB = parseColorToRGB(el.hasBg ? (el.bg || '#000000') : (c.bgColor || state.defaultBg || '#0f172a'));
        if (textRGB && bgRGB) {
          const ratio = getContrastRatio(textRGB, bgRGB);
          const computedSize = el.autoSize && typeof calculateAutoSize === 'function'
            ? calculateAutoSize(el, el.text)
            : (el.fontSize || 14);
          const requiredRatio = computedSize >= 18 ? 3.0 : 4.5;
          if (ratio < requiredRatio) {
            a11yWarnings.push({
              type: 'contrast',
              layerId: el.id,
              message: `Text layer '${el.customName || el.text}' has low contrast (${ratio.toFixed(1)}:1). WCAG AA requires ${requiredRatio.toFixed(1)}:1 (${computedSize >= 18 ? 'large' : 'normal'} text).`
            });
          }
        }
      } else if (el.type === 'button') {
        const textRGB = parseColorToRGB(el.color || '#ffffff');
        const bgRGB = parseColorToRGB(el.bg || '#7c5cff');
        if (textRGB && bgRGB) {
          const ratio = getContrastRatio(textRGB, bgRGB);
          const requiredRatio = (el.fontSize || 14) >= 18 ? 3.0 : 4.5;
          if (ratio < requiredRatio) {
            a11yWarnings.push({
              type: 'contrast',
              layerId: el.id,
              message: `Button '${el.customName || el.text}' has low contrast (${ratio.toFixed(1)}:1). WCAG AA requires ${requiredRatio.toFixed(1)}:1.`
            });
          }
        }
      }
    });
  }

  // C. Timing & Animation (transitionTiming)
  if (settings.transitionTiming !== false) {
    state.frames.forEach((f, idx) => {
      const trans = f.transition || 'none';
      const dur = f.transitionDuration !== undefined ? f.transitionDuration : 0.5;
      if (trans !== 'none' && dur < 0.2) {
        a11yWarnings.push({
          type: 'transition-duration',
          message: `Frame ${idx + 1} transition duration is too fast (${dur}s). Smooth transitions should be at least 0.2s.`
        });
      }
      const frameDur = f.duration !== undefined ? f.duration : 2.0;
      if (frameDur < 1.0) {
        a11yWarnings.push({
          type: 'frame-duration',
          message: `Frame ${idx + 1} duration is very short (${frameDur}s). Fast-cycling screens can cause reading difficulties and flashing risks.`
        });
      }
    });
  }

  // Infinite looping motion (infiniteMotion)
  if (settings.infiniteMotion !== false) {
    c.elements.forEach(el => {
      if (el.effectType && el.effectType !== 'none' && el.effOnce === false) {
        a11yWarnings.push({
          type: 'infinite-motion',
          layerId: el.id,
          message: `Layer '${el.customName || el.text || baseLayerLabel(el)}' has an infinite loop animation. Consider selecting 'Perform once' to avoid distracting motion.`
        });
      }
    });
  }

  // Touch Target Size and Missing Alt Text checks removed

  // 2. Branding Compliance Checks
  // A. CRICOS Compliance (cricos)
  if (settings.cricos !== false) {
    let hasCricosCode = false;
    c.elements.forEach(el => {
      if (el.type === 'text') {
        const text = (el.text || '').toLowerCase();
        if (text.includes('00122a')) {
          hasCricosCode = true;
        }
      }
    });
    if (!hasCricosCode) {
      brandWarnings.push({
        type: 'cricos',
        message: `RMIT CRICOS provider code '00122A' is missing from the canvas text. All RMIT University marketing materials must display the CRICOS code.`
      });
    }
  }

  // B. RMIT Logo (logo)
  if (settings.logo !== false) {
    let hasLogo = false;
    c.elements.forEach(el => {
      if (el.role === 'rmit-logo') {
        hasLogo = true;
      }
    });
    if (!hasLogo) {
      brandWarnings.push({
        type: 'logo',
        message: `RMIT Logo layer is missing from the canvas. Brand guidelines require the RMIT logo to be present.`
      });
    }
  }

  // C. Brand Colors check (brandColors)
  if (settings.brandColors !== false) {
    const brandRedRGB = [230, 30, 42]; // #E61E2A
    const brandNavyRGB = [0, 0, 84];  // #000054
    const threshold = 20;

    const checkColorField = (rgbVal, hexStr, fieldName, layerName, layerId) => {
      if (!rgbVal) return;
      const dRed = getColorDistance(rgbVal, brandRedRGB);
      const dNavy = getColorDistance(rgbVal, brandNavyRGB);

      if (dRed > 0 && dRed <= threshold) {
        brandWarnings.push({
          type: 'color',
          layerId: layerId,
          message: `Color ${hexStr} in '${layerName}' (${fieldName}) is in proximity of RMIT Red, please use exact brand color (#E61E2A).`
        });
      } else if (dNavy > 0 && dNavy <= threshold) {
        brandWarnings.push({
          type: 'color',
          layerId: layerId,
          message: `Color ${hexStr} in '${layerName}' (${fieldName}) is in proximity of RMIT Navy, please use exact brand color (#000054).`
        });
      }
    };

    // Canvas bg
    const canvasBgRGB = parseColorToRGB(c.bgColor || state.defaultBg || '#0f172a');
    checkColorField(canvasBgRGB, c.bgColor || state.defaultBg || '#0f172a', 'Canvas Background', 'Canvas', null);

    // Elements colors
    c.elements.forEach(el => {
      const name = el.customName || el.text || baseLayerLabel(el);
      if (el.color) {
        const rgb = parseColorToRGB(el.color);
        checkColorField(rgb, el.color, el.type === 'button' ? 'Text Color' : 'Fill Color', name, el.id);
      }
      if (el.bg) {
        if (el.type === 'button' || (el.type === 'text' && el.hasBg)) {
          const rgb = parseColorToRGB(el.bg);
          checkColorField(rgb, el.bg, 'Background Color', name, el.id);
        }
      }
      if (el.strokeWidth > 0 && el.strokeColor) {
        const rgb = parseColorToRGB(el.strokeColor);
        checkColorField(rgb, el.strokeColor, 'Stroke Color', name, el.id);
      }
    });
  }

  // D. Brand Fonts check (brandFonts)
  if (settings.brandFonts !== false) {
    c.elements.forEach(el => {
      if (el.type === 'text' || el.type === 'button') {
        const font = el.fontFamily || 'Arial';
        const isMuseo = font.toLowerCase() === 'museo';
        const isHelvetica = font.toLowerCase().includes('helvetica') || font.toLowerCase().includes('helvatica');

        if (!isMuseo && !isHelvetica) {
          brandWarnings.push({
            type: 'font',
            layerId: el.id,
            message: `Layer '${el.customName || el.text || baseLayerLabel(el)}' uses font '${font}'. Brand guidelines restrict typography to Museo and Helvetica.`
          });
        }
      }
    });
  }

  c._valA11y = a11yWarnings;
  c._valBrand = brandWarnings;
}

// strokeOverlayHTML() moved to render-runtime.js (shared with preview.html portal).

function strokeOverlayNode(el) {
  const html = strokeOverlayHTML(el);
  if (!html) return null;
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  return wrap.firstChild;
}

function applyColorToText(node, colorVal) {
  if (!colorVal) return;
  if (colorVal.includes('gradient')) {
    node.style.background = colorVal;
    node.style.webkitBackgroundClip = 'text';
    node.style.webkitTextFillColor = 'transparent';
    node.style.color = 'transparent';
  } else {
    node.style.background = 'none';
    node.style.webkitBackgroundClip = 'initial';
    node.style.webkitTextFillColor = 'initial';
    node.style.color = colorVal;
  }
}

// Swap the Adflow wordmark SVG based on theme. Light-background themes
// use the dedicated `Adflow_lighttheme.svg` so the wordmark reads against
// a light background; dark themes use `Adflow_logo.svg`. Walks every
// `<img data-adflow-logo>` in the DOM — the splash logo, the top-bar
// logo, the size-overlay logo, and the docs-modal welcome image all have
// this attribute. Add a new light theme by extending LIGHT_BG_THEMES below.
const LIGHT_BG_THEMES = new Set(['light']);

// The editor ships exactly two themes: 'default' (Adflow) and 'light'. Older
// projects and autosaves may still carry a theme id from the retired palettes
// (obsidian, nordic, amber, rmit, …); those have no CSS left, so anything we
// don't recognise is folded back to the default rather than leaving the body
// class pointing at a stylesheet rule that no longer exists.
const VALID_THEMES = new Set(['default', 'light']);
function normalizeTheme(theme) {
  return VALID_THEMES.has(theme) ? theme : 'default';
}

// Single source of truth for putting a theme on <body>. 'default' is the
// bare :root palette, so it deliberately maps to no class at all.
function themeBodyClass(theme) {
  const t = normalizeTheme(theme);
  return t !== 'default' ? 'theme-' + t : '';
}

function syncAdflowLogos() {
  const isLight = LIGHT_BG_THEMES.has(normalizeTheme(state.theme));
  const src = isLight
    ? 'data/Elements/Adflow_lighttheme.svg'
    : 'data/Elements/Adflow_logo.svg';
  document.querySelectorAll('img[data-adflow-logo]').forEach(img => {
    if (img.getAttribute('src') !== src) img.setAttribute('src', src);
  });
}

function renderImmediate(skipProps = false) {
  if (state.isPreviewMode || state.singlePreviewId) {
    if (state.activeTool !== 'select') {
      setActiveTool('select');
    }
    if (state.outlineMode) {
      state.outlineMode = false;
    }
  }
  if (state.canvases) {
    state.canvases.forEach(sanitizeMasks);
    state.canvases.forEach(runAuditChecks);
  }
  // Lazy role auto-assignment — fills el.role on any element missing it.
  // Short-circuits per-element when role is already set, so the cost is
  // a single ID-existence check after the first run.
  ensureRolesAssignedAll();
  if (state.commitRenderTimer) {
    clearTimeout(state.commitRenderTimer);
    state.commitRenderTimer = null;
  }
  _highlightGid = computeHighlightLinkGroupId();
  // Live-link mode propagation
  if (state.layerSelection && state.layerSelection.length > 0) {
    const activeCanvas = getActiveCanvas();
    if (activeCanvas) {
      state.layerSelection.forEach(id => {
        const el = activeCanvas.elements.find(x => x.id === id);
        if (el && el.linkGroupId) {
          const group = state.linkGroups?.[el.linkGroupId];
          if (group && group.liveLink) {
            state.canvases.forEach(c => {
              c.elements.forEach(targetEl => {
                if (targetEl.linkGroupId === el.linkGroupId && targetEl.id !== el.id) {
                  applyLinkSync(el, targetEl, group);
                }
              });
            });
          }
        }
      });
    }
  }

  // "Closest edge" directions follow each layer's position on its own canvas.
  // After the live-link sweep above, which copies the source's concrete
  // direction onto its linked copies; this puts each copy's own edge back.
  if (typeof applyClosestEdgeDirectionsAll === 'function') applyClosestEdgeDirectionsAll(state.canvases);

  document.querySelector('.app').classList.toggle('preview-lock', !!(state.isPreviewMode || state.singlePreviewId));

  const isolationOutline = document.getElementById('workspace-isolation-outline');
  if (isolationOutline) {
    isolationOutline.style.display = state.isolatedGroupId ? 'block' : 'none';
  }

  // Inject split and zoom animation keyframes for active canvas elements
  const activeCanvas = getActiveCanvas();
  if (activeCanvas) {
    let dynamicStyles = '';
    activeCanvas.elements.forEach(el => {
      const animType = el.animType || 'none';
      if (animType === 'split') {
        const fromPoly = getSplitClipPath(el.animAngle || 0);
        const fadeFrom = el.animFade !== false ? 'opacity: 0;' : '';
        const fadeTo = el.animFade !== false ? 'opacity: 1;' : '';
        dynamicStyles += `
@keyframes anim-split-${el.id} {
  from { clip-path: ${fromPoly}; ${fadeFrom} }
  to { clip-path: polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%); ${fadeTo} }
}`;
      } else if (animType === 'zoom' || animType === 'zoom-in' || animType === 'pop-in') {
        const tempEl = { ...el };
        if (animType === 'pop-in') {
          tempEl.zoomFrom = 80;
          tempEl.animFade = true;
        } else if (animType === 'zoom-in') {
          tempEl.zoomFrom = 110;
          tempEl.animFade = true;
        }
        dynamicStyles += '\n' + getZoomKeyframes(tempEl);
      } else if (animType === 'blur') {
        dynamicStyles += '\n' + getBlurKeyframes(el);
      } else if (animType === 'slide' || animType === 'slide-up' || animType === 'slide-down' || animType === 'slide-left' || animType === 'slide-right') {
        const tempEl = { ...el };
        if (animType === 'slide-up') { tempEl.animDirection = 'up'; tempEl.animDistance = 20; }
        else if (animType === 'slide-down') { tempEl.animDirection = 'down'; tempEl.animDistance = 20; }
        else if (animType === 'slide-left') { tempEl.animDirection = 'left'; tempEl.animDistance = 20; }
        else if (animType === 'slide-right') { tempEl.animDirection = 'right'; tempEl.animDistance = 20; }
        dynamicStyles += '\n' + getSlideKeyframes(tempEl);
      }
      if (el.effectType === 'pan' && panUsesOwnKeyframes(el)) {
        dynamicStyles += '\n' + getPanKeyframesFor(el);
      }
    });
    
    let styleTag = document.getElementById('dynamic-anim-styles');
    if (dynamicStyles) {
      if (!styleTag) {
        styleTag = document.createElement('style');
        styleTag.id = 'dynamic-anim-styles';
        document.head.appendChild(styleTag);
      }
      styleTag.textContent = dynamicStyles;
    } else if (styleTag) {
      styleTag.remove();
    }
  }
  // workspace sizing
  const z = state.zoom || 0.6;
  workspaceEl.style.zoom = z;
  workspaceEl.style.setProperty('--z', z);

  const zoomDisp = document.getElementById('zoom-level-display');
  if (zoomDisp) zoomDisp.innerText = 'Zoom ' + Math.round(z * 100) + '%';

  workspaceEl.style.width = BOARD_SIZE + 'px';
  workspaceEl.style.height = BOARD_SIZE + 'px';
  workspaceEl.style.margin = '';

  // which canvases to render
  workspaceEl.innerHTML = '';
  const active = getActiveCanvas();

  // Hover preview renders the SAME iframes as full preview so what you see is
  // byte-identical to the export — it just doesn't touch the camera or the
  // chrome (no preview-active, no zoom-to-fit, panels stay put). Deliberately
  // NOT folded into state.isPreviewMode: that flag also resets the active tool,
  // hides the rulers and drives the full-preview control bar, none of which
  // should happen from a mouse-over.
  if (state.isPreviewMode || hoverPreviewActive) {
    state.canvases.forEach(c => workspaceEl.appendChild(previewFrameNode(c)));
  } else {
    state.canvases.forEach(c => workspaceEl.appendChild(canvasFrameNode(c)));
    drawCanvasSnapGuides();
  }


  // Top-bar name and browser tab title: "RMIT_ad.flow" once saved to a file, a
  // "*" while it differs from that file, otherwise the project name. Driven from
  // render() so every rename / load / new / undo / edit path picks it up with no
  // threading. updateProjectTitle lives in project-io.js (loads later; render()
  // only runs after boot).
  if (typeof updateProjectTitle === 'function') updateProjectTitle();
  if (typeof renderProjectTabBar === 'function') renderProjectTabBar();
  const clicktagEl = document.getElementById('clicktag');
  if (clicktagEl && document.activeElement !== clicktagEl) {
    clicktagEl.value = state.clickTag || 'https://www.rmit.edu.au/';
  }

  renderRulers();
  renderCanvasesList();
  renderLayers();
  renderLinkControl();
  renderAssets();
  renderFrameControls();
  if (typeof renderVersionSwitcher === 'function') renderVersionSwitcher();
  if (typeof renderPreviewVersionBar === 'function') renderPreviewVersionBar();
  updatePreviewZoomNotice();
  const szBtn = document.getElementById('btn-toggle-safezones');
  if (szBtn) szBtn.classList.toggle('active', !!state.showSafezones);
  if (!skipProps) renderProps();
  // Keep the sequencer mirroring state on EVERY render — including render(true)
  // paths that skip renderProps (prop edits, drags). renderSequencer no-ops via
  // an internal signature check when nothing it displays has changed.
  if (typeof renderSequencer === 'function') renderSequencer();

  if (state.isPreviewMode) {
    document.body.classList.add('preview-active');
  } else {
    document.body.classList.remove('preview-active');
  }

  // (View/Snap/Theme menu items moved into the Settings panel — no menu ticks here.)
  const isFs = document.body.classList.contains('fullscreen-mode');
  const isPreview = document.body.classList.contains('preview-active');
  document.body.className = themeBodyClass(state.theme);
  if (isFs) document.body.classList.add('fullscreen-mode');
  if (isPreview) document.body.classList.add('preview-active');
  if (state.outlineMode) document.body.classList.add('outline-mode');
  // Theme-swap the Adflow wordmark — light theme gets a different SVG.
  syncAdflowLogos();

  // Catch-all autosave trigger: render() runs after virtually every state change
  // (element edits, project settings, theme, etc.). Debounced + suspended during the
  // initial restore, so this is cheap and won't fire spuriously on boot.
  // Hover preview changes nothing in state, so skip it — otherwise every mouse-over
  // of the Full preview button would flash the save indicator for an identical write.
  if (!hoverPreviewActive) scheduleAutosave();
}

// ============================================================================
// render() — the public entry point, coalesced to one rebuild per frame.
// ----------------------------------------------------------------------------
// renderImmediate() above tears the workspace down (`workspaceEl.innerHTML = ''`)
// and rebuilds every canvas, panel and ruler. It costs ~10ms on a small project,
// most of a 60fps frame's 16.7ms budget, and it scales with element count.
//
// The ~240 call sites all treat render() as "the state changed, redraw" — which
// is right — but a drag or a zoom fires one per mousemove or wheel tick. A mouse
// reporting at 125Hz+ queues rebuilds faster than they can finish, the event
// backlog grows, and dragging visibly stutters. Measured before this change:
// 60 mousemoves produced 62 full rebuilds and 363ms of render time.
//
// So render() now schedules the rebuild on the next animation frame and folds
// every further call in that frame into it. Callers do not change; the app just
// stops rebuilding faster than it can paint.
//
// skipProps is ANDed across the coalesced calls: the properties panel is skipped
// only if EVERY caller in the frame asked to skip it. Rebuilding it when it was
// not needed costs ~2ms; wrongly skipping it leaves a stale panel on screen.
//
// USE renderNow() INSTEAD when the very next statement (or a setTimeout(0))
// reads DOM that render() creates — the frame has not happened yet, so
// querySelector would see the previous DOM, or nothing. Five call sites need
// this: the three inline-text-edit paths that focus `.editable`, and the two
// canvas-focus paths that measure `.canvas-inner`.
// ============================================================================
let _renderRafId = null;
let _renderSkipProps = true;   // ANDed across coalesced calls; see above

function render(skipProps = false) {
  _renderSkipProps = _renderSkipProps && skipProps;
  if (_renderRafId !== null) return;           // already queued for this frame
  _renderRafId = requestAnimationFrame(() => {
    _renderRafId = null;
    const sp = _renderSkipProps;
    _renderSkipProps = true;
    renderImmediate(sp);
  });
}

// Synchronous render. Cancels any queued frame so the work is not done twice,
// and honours a skipProps request already made by a coalesced caller.
function renderNow(skipProps = false) {
  if (_renderRafId !== null) {
    cancelAnimationFrame(_renderRafId);
    _renderRafId = null;
  }
  const sp = _renderSkipProps && skipProps;
  _renderSkipProps = true;
  renderImmediate(sp);
}

// ============================================================================
// Drag fast path — move the dragged nodes instead of rebuilding the workspace.
// ----------------------------------------------------------------------------
// rAF batching (above) caps a drag at one full rebuild per frame, but a rebuild
// is still ~10ms on a small project and grows with element count, so a drag can
// still miss frames. During a plain move, though, almost nothing that render()
// produces actually changes: the panels, rulers, other canvases and every
// element except the ones under the cursor are identical before and after.
//
// So dragFastRedraw() writes the handful of things that DID change straight to
// the DOM — the dragged nodes' left/top, the selection outline that tracks
// them, and the snap guides. Positions are already committed to state by the
// drag handler, so a later full render() rebuilds to exactly the same result;
// this only skips the work of getting there.
//
// canDragFastPath() is deliberately strict. Anything that changes structure or
// reaches beyond the dragged elements falls back to a full render, because the
// fast path cannot express it:
//   • alt-drag clones      — adds elements to the canvas
//   • cross-canvas drags   — moves elements between canvases
//   • photo-drop targets   — highlights a different element
//   • masks (either side)  — a mask's geometry drives an SVG clip-path built
//                            during render; moving the node alone desyncs it
// A mid-drag change (pressing Alt, crossing a canvas) just fails the check on
// the next mousemove and falls back, and the full render rebuilds from state —
// so the DOM self-heals with no special handling.
//
// LIVE-LINKED GROUPS ARE DELIBERATELY NOT BLOCKED. render() runs a live-link
// sweep that calls applyLinkSync() on every sibling, so skipping render looks
// like it would freeze them — but applyLinkSync never writes targetEl.x or
// targetEl.y. Position is never link-synced: buildSyncFromLiveLink() in
// auto-resize-engine.js forces position/size off on purpose, because
// per-canvas independence is the entire point of Auto-Resize. A drag changes
// only x/y, so that sweep would re-copy unchanged values — a no-op worth
// ~10ms a frame. IF applyLinkSync EVER GAINS POSITION SYNC, add a liveLink
// check back to canDragFastPath().
// ============================================================================
function canDragFastPath(targets, canvasCtx, opts) {
  opts = opts || {};
  if (opts.tempClones) return false;
  if (opts.crossCanvasCtx) return false;
  if (state.dragOverPlaceholderId) return false;
  if (!targets || targets.length === 0) return false;

  for (const t of targets) {
    // Masks, and images that a mask clips.
    if (t.isMask) return false;
    if (canvasCtx.elements.some(o => o.isMask && o.maskTargetId === t.id)) return false;
  }
  return true;
}

// Returns false if the DOM is not in the shape it expected, so the caller can
// fall back to a full render rather than leave a half-updated canvas.
function dragFastRedraw(targets, canvasCtx) {
  const frame = workspaceEl.querySelector(`.canvas-frame[data-canvas-id="${canvasCtx.id}"]`);
  const canvas = frame && frame.querySelector('.canvas');
  if (!canvas) return false;

  for (const t of targets) {
    const node = canvas.querySelector(`.el[data-id="${t.id}"]`);
    if (!node) return false;
    node.style.left = t.x + 'px';
    node.style.top = t.y + 'px';
  }

  // The selection outline is a sibling node, not a child of .el, so it has to
  // be moved too or it lags behind the element it is supposed to be framing.
  if (targets.length === 1) {
    const single = canvas.querySelector('.selection-outline:not(.multi)');
    if (single) {
      single.style.left = (targets[0].x - 1.5) + 'px';
      single.style.top = (targets[0].y - 1.5) + 'px';
    }
  } else {
    const multi = canvas.querySelector('.selection-outline.multi');
    if (multi) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      targets.forEach(t => {
        if (t.x < minX) minX = t.x;
        if (t.y < minY) minY = t.y;
        if (t.x + t.width > maxX) maxX = t.x + t.width;
        if (t.y + t.height > maxY) maxY = t.y + t.height;
      });
      multi.style.left = (minX - 1.5) + 'px';
      multi.style.top = (minY - 1.5) + 'px';
      multi.style.width = (maxX - minX + 3) + 'px';
      multi.style.height = (maxY - minY + 3) + 'px';
    }
  }

  // Snap guides: cheap enough to rebuild, and they come and go constantly.
  canvas.querySelectorAll('.smart-guide').forEach(n => n.remove());
  const g = state.activeSmartGuides;
  if (g && canvasCtx.id === state.activeCanvasId) {
    if (g.x !== null && g.x !== undefined) {
      const gx = document.createElement('div');
      gx.className = 'smart-guide x';
      gx.style.left = g.x + 'px';
      canvas.appendChild(gx);
    }
    if (g.y !== null && g.y !== undefined) {
      const gy = document.createElement('div');
      gy.className = 'smart-guide y';
      gy.style.top = g.y + 'px';
      canvas.appendChild(gy);
    }
  }
  return true;
}

// One-time-per-load migration for the shrunken board. Older projects (and the
// bundled startup templates) anchored canvases near the old ~2050 centre of a
// 5000×5000 board; on the smaller BOARD_SIZE board that content would sit in
// the bottom-right or hang off the edge. This slides the whole cluster so its
// top-left corner lands at BOARD_MARGIN, preserving relative layout. It's
// idempotent — once a project is anchored near the margin it no longer trips
// the trigger — so it's safe to call on every load. Returns true if it moved
// anything (callers drop stale history snapshots when so).
function normalizeCanvasPositions() {
  const cs = state.canvases;
  if (!Array.isArray(cs) || cs.length === 0) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  cs.forEach(c => {
    const x = c.workspaceX || 0, y = c.workspaceY || 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + c.width > maxX) maxX = x + c.width;
    if (y + c.height > maxY) maxY = y + c.height;
  });
  // Only re-home content that's actually off the smaller board — legacy
  // projects authored on the old 5000 board can extend past 3000. Content
  // that already fits (including deliberately centred new projects) is left
  // alone, so this stays idempotent and never fights the new-project centring.
  const needs = minX < 0 || minY < 0 || maxX > BOARD_SIZE || maxY > BOARD_SIZE;
  if (!needs) return false;
  const dx = BOARD_MARGIN - minX;
  const dy = BOARD_MARGIN - minY;
  if (dx === 0 && dy === 0) return false;
  cs.forEach(c => {
    c.workspaceX = Math.round((c.workspaceX || 0) + dx);
    c.workspaceY = Math.round((c.workspaceY || 0) + dy);
  });
  return true;
}

function centerWorkspace(behavior = 'smooth') {
  const area = document.getElementById('canvas-area');
  if (!area) return;
  if (!state.canvases || state.canvases.length === 0) {
    area.scrollTo({ left: BOARD_MARGIN, top: BOARD_MARGIN, behavior });
    return;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  state.canvases.forEach(c => {
    if (c.workspaceX < minX) minX = c.workspaceX;
    if (c.workspaceY < minY) minY = c.workspaceY;
    if (c.workspaceX + c.width > maxX) maxX = c.workspaceX + c.width;
    if (c.workspaceY + c.height > maxY) maxY = c.workspaceY + c.height;
  });
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  const z = state.zoom || 0.6;
  const targetScrollLeft = centerX * z - area.clientWidth / 2;
  const targetScrollTop = centerY * z - area.clientHeight / 2;

  area.scrollTo({ left: Math.max(0, targetScrollLeft), top: Math.max(0, targetScrollTop), behavior });
}

function checkCanvasesInView() {
  if (state.isPreviewMode || document.body.classList.contains('fullscreen-mode')) return;
  if (!state.canvases || state.canvases.length === 0) return;

  const area = document.getElementById('canvas-area');
  if (!area || area.clientWidth === 0) return;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  state.canvases.forEach(c => {
    if (c.workspaceX < minX) minX = c.workspaceX;
    if (c.workspaceY < minY) minY = c.workspaceY;
    if (c.workspaceX + c.width > maxX) maxX = c.workspaceX + c.width;
    if (c.workspaceY + c.height > maxY) maxY = c.workspaceY + c.height;
  });

  const zoom = state.zoom || 0.6;
  const viewportLeft = area.scrollLeft;
  const viewportTop = area.scrollTop;
  const viewportRight = viewportLeft + area.clientWidth;
  const viewportBottom = viewportTop + area.clientHeight;

  const canvasesLeft = minX * zoom;
  const canvasesTop = minY * zoom;
  const canvasesRight = maxX * zoom;
  const canvasesBottom = maxY * zoom;

  // Margin threshold of 50px: if less than 50px of the canvas area overlaps, user is considered lost
  const margin = 50;
  const isOutOfBounds = (canvasesRight - margin < viewportLeft) ||
                        (canvasesLeft + margin > viewportRight) ||
                        (canvasesBottom - margin < viewportTop) ||
                        (canvasesTop + margin > viewportBottom);

  if (isOutOfBounds) {
    const now = Date.now();
    if (state.lastOutOfBoundsToastTime && (now - state.lastOutOfBoundsToastTime < 5000)) {
      return;
    }
    state.lastOutOfBoundsToastTime = now;

    showCanvasNotification("Lost your canvases? Bring them back into view.", {
      type: 'info',
      duration: 10000,
      button: {
        text: 'Center & Zoom to 100%',
        onClick: () => {
          const centerX = (minX + maxX) / 2;
          const centerY = (minY + maxY) / 2;
          animateViewTo(1.0, centerX, centerY);
        }
      }
    });
  }
}

// Show a toast offering to jump back to the user's last saved scroll position.
// Called on startup and on Open Project, after we've already centered the view.
function offerResumeView(savedScrollLeft, savedScrollTop, savedZoom) {
  if (savedScrollLeft === undefined || savedScrollTop === undefined) return;
  if (savedScrollLeft === 0 && savedScrollTop === 0) return;
  const area = document.getElementById('canvas-area');
  if (!area) return;
  
  if (Math.abs(area.scrollLeft - savedScrollLeft) < 5 && Math.abs(area.scrollTop - savedScrollTop) < 5) return;

  showCanvasNotification('Jump back to where you left off in this project?', {
    type: 'info',
    button: {
      text: 'Resume View',
      onClick: () => {
        const targetZoom = savedZoom !== undefined ? savedZoom : (state.zoom || 1.0);
        const focusX = (savedScrollLeft + area.clientWidth / 2) / targetZoom;
        const focusY = (savedScrollTop + area.clientHeight / 2) / targetZoom;
        animateViewTo(targetZoom, focusX, focusY);
      }
    }
  });
}

// Smooth view transition: animate zoom + scroll together with rAF, no intermediate
// render() calls. The existing DOM scales via workspaceEl.style.zoom and --z, which is
// cheap; a single render() at the end converges state.zoom and rebuilds (mostly a no-op
// visually since we already arrived there). Use this instead of `state.zoom = x; render();
// setTimeout(scrollTo({behavior:'smooth'}))` — that pattern shows a blackout because the
// DOM jumps to the new zoom *before* the scroll catches up.
let _viewAnimToken = 0;
function animateViewTo(targetZoom, focusX, focusY, duration = 350, onComplete) {
  const area = document.getElementById('canvas-area');
  const startZoom = state.zoom || 0.6;
  const startScrollLeft = area.scrollLeft;
  const startScrollTop = area.scrollTop;
  const targetScrollLeft = Math.max(0, focusX * targetZoom - area.clientWidth / 2);
  const targetScrollTop = Math.max(0, focusY * targetZoom - area.clientHeight / 2);
  const startTime = performance.now();
  const ease = (t) => 1 - Math.pow(1 - t, 3); // easeOutCubic
  const token = ++_viewAnimToken;

  const step = (now) => {
    if (token !== _viewAnimToken) return; // superseded by a later animation
    const t = Math.min(1, (now - startTime) / duration);
    const k = ease(t);
    const z = startZoom + (targetZoom - startZoom) * k;
    workspaceEl.style.zoom = z;
    workspaceEl.style.setProperty('--z', z);
    area.scrollLeft = startScrollLeft + (targetScrollLeft - startScrollLeft) * k;
    area.scrollTop = startScrollTop + (targetScrollTop - startScrollTop) * k;
    if (t < 1) requestAnimationFrame(step);
    else {
      state.zoom = targetZoom;
      render();
      if (onComplete) onComplete();
    }
  };
  requestAnimationFrame(step);
}

function zoomToCanvas(c) {
  const area = document.getElementById('canvas-area');
  const padding = 120; // 60px padding on each side
  const fitZoomX = (area.clientWidth - padding) / c.width;
  const fitZoomY = (area.clientHeight - padding) / c.height;
  const newZoom = Math.min(fitZoomX, fitZoomY, 2.5);

  // Animate zoom and scroll TOGETHER. This used to set state.zoom, render(), and
  // only then smooth-scroll — so the first painted frame showed the board at the
  // new scale while the scroll offsets still pointed where the OLD scale had put
  // things. The view snapped to an unrelated part of the board and then slid to
  // the canvas: a visible jump cut before the transition. animateViewTo
  // interpolates both in one pass and defers the re-render to the end, which is
  // why Full preview already used it.
  const centerX = c.workspaceX + c.width / 2;
  const centerY = c.workspaceY + c.height / 2;
  animateViewTo(Math.max(0.6, newZoom), centerX, centerY, 350);
}

function createCanvasActions(c) {
  const actionsDiv = document.createElement('div');
  actionsDiv.style.display = 'flex';
  actionsDiv.style.gap = '4px';

  const btnReload = document.createElement('button');
  btnReload.style.cssText = 'background:transparent;border:none;cursor:pointer;color:var(--text-muted);display:flex;align-items:center;justify-content:center;padding:2px;border-radius:3px;opacity:0.8;transition:color 0.1s;';
  btnReload.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';
  btnReload.title = 'Reload';
  btnReload.onmouseover = () => btnReload.style.color = '#fff';
  btnReload.onmouseout = () => btnReload.style.color = '#5a6178';
  btnReload.onclick = (e) => {
    e.stopPropagation();
    const frame = document.querySelector(`.canvas-frame[data-canvas-id="${c.id}"]`);
    if (frame) {
      const iframe = frame.querySelector('iframe');
      if (iframe) iframe.srcdoc = iframe.srcdoc;
    }
  };

  const btnDownload = document.createElement('button');
  btnDownload.style.cssText = 'background:transparent;border:none;cursor:pointer;color:var(--text-muted);display:flex;align-items:center;justify-content:center;padding:2px;border-radius:3px;opacity:0.8;transition:color 0.1s;';
  btnDownload.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
  btnDownload.title = 'Download HTML5';
  btnDownload.onmouseover = () => btnDownload.style.color = '#fff';
  btnDownload.onmouseout = () => btnDownload.style.color = '#5a6178';
  btnDownload.onclick = async (e) => {
    e.stopPropagation();
    if (typeof JSZip === 'undefined') { await showAdflowAlert('JSZip is not loaded.'); return; }
    const zip = new JSZip();
    const projName = state.projectName || 'Ad';
    const safeName = projName.replace(/[^a-zA-Z0-9_-]/g, '_');
    await dmRunExport(dmActiveRowForOutput(), async () => {
      await addCanvasAssetsToZip(c, zip);
      zip.file('index.html', generateExportHTML(c, zip));
    });
    const content = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(content);
    a.download = `${safeName}_${c.width}x${c.height}.zip`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  actionsDiv.appendChild(btnReload);
  actionsDiv.appendChild(btnDownload);
  return actionsDiv;
}

function previewFrameNode(c) {
  const frame = document.createElement('div');
  frame.className = 'canvas-frame';
  frame.dataset.canvasId = c.id;

  frame.style.left = c.workspaceX + 'px';
  frame.style.top = c.workspaceY + 'px';

  const html = generateExportHTML(c, null, false, { previewControls: true });

  const header = document.createElement('div');
  header.className = 'canvas-header';

  // The weight shown is the ad's real one: the zipped HTML5 package, the number
  // the Canvases panel, Validation and the export dialog all report (c._valKb,
  // from queueSizeUpdate). It used to be the length of THIS preview page, which
  // is a different thing — uncompressed, every image inlined as base64, plus the
  // preview-only playback driver — so it read several times heavier.
  const limitKb = state.adSizeLimit || 150;
  const kbColor = (kb) => parseFloat(kb) > limitKb ? '#ef4444' : 'var(--accent-base)';
  const titleSpan = document.createElement('div');
  titleSpan.style.display = 'flex';
  titleSpan.style.alignItems = 'center';
  titleSpan.style.gap = '8px';
  const kbNow = c._valKb;
  titleSpan.innerHTML = `<span class="dim" style="font-weight:600; color:var(--text-bright);">${c.width} &times; ${c.height}</span><span class="dim" style="margin-left:8px;">&bull; <span class="pv-kb" title="Zipped HTML5 package — the size the ad server sees" style="color:${kbNow ? kbColor(kbNow) : 'var(--text-muted)'}; font-size:12px; font-weight:700;">${kbNow ? kbNow + ' KB' : 'calc…'}</span></span>`;
  if (!kbNow && typeof updateCanvasSizeSync === 'function') {
    updateCanvasSizeSync(c).then(() => {
      const el = titleSpan.querySelector('.pv-kb');
      if (el && c._valKb) { el.textContent = c._valKb + ' KB'; el.style.color = kbColor(c._valKb); }
    }).catch(() => {});
  }

  header.appendChild(titleSpan);
  frame.appendChild(wrapCanvasChrome(header));

  const canvas = document.createElement('div');
  canvas.className = 'canvas';
  canvas.style.width = c.width + 'px';
  canvas.style.height = c.height + 'px';
  // Canvas-bg leaks (v0.16.39): make the canvas div TRANSPARENT in
  // full preview. The iframe inside already paints c.bgColor on its
  // html/body in the export, and the canvas div's bg used to leak a
  // 1–2px hairline around the iframe at non-100% zoom (browser
  // sub-pixel rounding under the workspace's layout maths). With
  // canvas transparent, the only thing painting the bg is the iframe
  // itself — no double layer means no possible mismatch line.
  canvas.style.background = 'transparent';
  canvas.style.borderTopLeftRadius = '0';
  canvas.style.borderTopRightRadius = '0';
  canvas.style.overflow = 'hidden';
  canvas.style.boxShadow = 'none';
  // Force the canvas onto its own GPU compositing layer + use
  // clip-path:inset(0) for stricter sub-pixel clipping than plain
  // overflow:hidden gives. Both belt-and-braces against the leak.
  canvas.style.transform = 'translateZ(0)';
  canvas.style.clipPath = 'inset(0)';

  const iframe = document.createElement('iframe'); iframe.className = 'preview-iframe';
  // Explicit pixel dims (not %): some browsers compute % iframe
  // dimensions differently from the parent's rendered size under
  // zoom, leaving a sub-pixel gap. Pixel-equal dims to the canvas
  // div remove that source of mismatch.
  iframe.style.width = c.width + 'px';
  iframe.style.height = c.height + 'px';
  iframe.style.border = 'none';
  iframe.style.position = 'absolute';
  iframe.style.left = '0';
  iframe.style.top = '0';
  // Full-preview iframe lands on the first non-skipped frame initially;
  // paint that frame's bg so the first frame doesn't flash the wrong
  // colour before frame-level CSS kicks in.
  {
    const firstF = (state.frames || []).find(f => !f.skip) || (state.frames || [])[0];
    iframe.style.background = getCanvasBg(c, firstF && firstF.id);
  }
  iframe.style.display = 'block';
  iframe.scrolling = 'no';
  iframe.srcdoc = html;

  canvas.appendChild(iframe);
  frame.appendChild(canvas);

  const footer = document.createElement('div');
  footer.className = 'canvas-footer';
  footer.style.display = 'flex';
  footer.style.justifyContent = 'flex-start';
  footer.style.marginTop = '4px';
  footer.appendChild(createCanvasActions(c));
  frame.appendChild(footer);

  return frame;
}

function renderFrameControls() {
  const sel = document.getElementById('frame-select');
  if (!sel) return;
  sel.innerHTML = state.frames.map((f, i) => `<option value="${f.id}" ${f.id === state.activeFrameId ? 'selected' : ''} style="${f.skip ? 'color: var(--text-muted); font-style: italic;' : ''}">Frame ${i + 1}</option>`).join('');

  const currentFrame = state.frames.find(f => f.id === state.activeFrameId);
  const durInput = document.getElementById('frame-duration');

  const btnPrev = document.getElementById('btn-prev-frame');
  const btnNext = document.getElementById('btn-next-frame');
  const fIdx = state.frames.findIndex(f => f.id === state.activeFrameId);
  if (btnPrev) btnPrev.disabled = fIdx <= 0;
  if (btnNext) btnNext.disabled = fIdx >= state.frames.length - 1;

  const btnSkip = document.getElementById('btn-skip-frame');
  if (btnSkip && currentFrame) {
    btnSkip.disabled = state.frames.length <= 1;
    if (currentFrame.skip) {
      btnSkip.classList.add('active');
    } else {
      btnSkip.classList.remove('active');
    }
  }

  const loopChk = document.getElementById('project-loop-ad');
  if (loopChk) {
    if (document.activeElement !== loopChk) loopChk.checked = state.loopAd === true;
    loopChk.onchange = (e) => {
      state.loopAd = e.target.checked;
      pushHistory();
      render();
    };
  }

  const previewCurrentOnlyChk = document.getElementById('project-preview-current-only');
  if (previewCurrentOnlyChk) {
    // "Preview current only" is meaningless with a single playable frame —
    // disable it when 0–1 non-skipped frames exist (covers both a 1-frame
    // project and a 2-frame project with one frame marked Skip). Also clear
    // the flag itself: otherwise skipping a frame while it's on would leave
    // it active (e.g. previewing the skipped frame) with no way to uncheck.
    const singlePlayable = state.frames.filter(f => !f.skip).length <= 1;
    if (singlePlayable && state.previewCurrentOnly) state.previewCurrentOnly = false;
    previewCurrentOnlyChk.disabled = singlePlayable;
    const pcoRow = previewCurrentOnlyChk.closest('.checkbox-row');
    if (pcoRow) {
      pcoRow.style.opacity = singlePlayable ? '0.4' : '1';
      pcoRow.style.pointerEvents = singlePlayable ? 'none' : '';
    }
    if (document.activeElement !== previewCurrentOnlyChk) previewCurrentOnlyChk.checked = state.previewCurrentOnly === true;
    previewCurrentOnlyChk.onchange = (e) => {
      state.previewCurrentOnly = e.target.checked;
      pushHistory();
      render();
    };
  }

  const activeFrames = state.frames.filter(f => !f.skip);
  const isLastFrame = activeFrames.length > 0 && activeFrames[activeFrames.length - 1].id === state.activeFrameId;

  if (durInput && currentFrame && document.activeElement !== durInput) {
    durInput.value = currentFrame.duration || 2;
    if (!state.loopAd && isLastFrame) {
      durInput.disabled = true;
      durInput.style.opacity = '0.4';
    } else {
      durInput.disabled = false;
      durInput.style.opacity = '1';
    }
  }
}

function renderRulers() {
  document.getElementById('ruler-h')?.remove();
  document.getElementById('ruler-v')?.remove();
  document.getElementById('ruler-corner')?.remove();
  document.querySelectorAll('.guide-h, .guide-v').forEach(e => e.remove());

  if (!state.showRulers || state.isPreviewMode || state.singlePreviewId) return;

  const rh = document.createElement('canvas'); rh.id = 'ruler-h';
  const rv = document.createElement('canvas'); rv.id = 'ruler-v';
  const rc = document.createElement('div'); rc.id = 'ruler-corner';

  rh.addEventListener('mousedown', (e) => startGuideDrag(e, 'h'));
  rv.addEventListener('mousedown', (e) => startGuideDrag(e, 'v'));

  canvasArea.insertBefore(rc, workspaceEl);
  canvasArea.insertBefore(rv, workspaceEl);
  canvasArea.insertBefore(rh, workspaceEl);

  const z = state.zoom || 1;
  const w = BOARD_SIZE * z, h = BOARD_SIZE * z;
  rh.width = w; rh.height = 16;
  rh.style.width = w + 'px';
  rv.width = 16; rv.height = h;
  rv.style.height = h + 'px';

  const ctxH = rh.getContext('2d');
  ctxH.font = '9px sans-serif'; ctxH.fillStyle = '#9aa1b6'; ctxH.strokeStyle = '#5a6178';
  for (let x = 0; x <= BOARD_SIZE; x += 100) {
    const px = x * z;
    ctxH.fillText(x.toString(), px + 4, 9);
    ctxH.beginPath(); ctxH.moveTo(px, 12); ctxH.lineTo(px, 16); ctxH.stroke();
    for (let i = 10; i < 100; i += 10) { const p = (x + i) * z; ctxH.beginPath(); ctxH.moveTo(p, 14); ctxH.lineTo(p, 16); ctxH.stroke(); }
  }

  const ctxV = rv.getContext('2d');
  ctxV.font = '9px sans-serif'; ctxV.fillStyle = '#9aa1b6'; ctxV.strokeStyle = '#5a6178';
  for (let y = 0; y <= BOARD_SIZE; y += 100) {
    const py = y * z;
    ctxV.save(); ctxV.translate(8, py + 4); ctxV.rotate(-Math.PI / 2); ctxV.fillText(y.toString(), 0, 0); ctxV.restore();
    ctxV.beginPath(); ctxV.moveTo(12, py); ctxV.lineTo(16, py); ctxV.stroke();
    for (let i = 10; i < 100; i += 10) { const p = (y + i) * z; ctxV.beginPath(); ctxV.moveTo(14, p); ctxV.lineTo(16, p); ctxV.stroke(); }
  }

  (state.guides || []).forEach(g => {
    const d = document.createElement('div');
    d.className = `guide-${g.type}`;
    if (g.type === 'h') {
      d.style.top = g.pos + 'px';
      d.style.height = (1 / z) + 'px';
    } else {
      d.style.left = g.pos + 'px';
      d.style.width = (1 / z) + 'px';
    }
    d.addEventListener('mousedown', (e) => { e.stopPropagation(); startGuideDrag(e, g.type, g.id); });
    workspaceEl.appendChild(d);
  });
}

function startGuideDrag(e, type, existingGuideId = null) {
  const isNew = !existingGuideId;
  const guideId = existingGuideId || uid();
  if (isNew) {
    if (!state.guides) state.guides = [];
    state.guides.push({ id: guideId, type, pos: 0 });
  }
  const guide = state.guides.find(g => g.id === guideId);
  const z = state.zoom || 1;

  // Build snap targets in WORKSPACE coords (guides live in workspace space, not
  // canvas-local). Vertical guides snap along x, horizontal along y.
  const snapTargets = [];
  const snapMaster = state.snapEnabled !== false;
  if (snapMaster) {
    state.canvases.forEach(c => {
      if (state.snapToCanvas !== false) {
        if (type === 'v') {
          snapTargets.push(c.workspaceX, c.workspaceX + c.width / 2, c.workspaceX + c.width);
        } else {
          snapTargets.push(c.workspaceY, c.workspaceY + c.height / 2, c.workspaceY + c.height);
        }
      }
      if (state.snapToElements !== false) {
        c.elements.forEach(el => {
          if (type === 'v') {
            snapTargets.push(c.workspaceX + el.x, c.workspaceX + el.x + el.width / 2, c.workspaceX + el.x + el.width);
          } else {
            snapTargets.push(c.workspaceY + el.y, c.workspaceY + el.y + el.height / 2, c.workspaceY + el.y + el.height);
          }
        });
      }
    });
    if (state.snapToGuides !== false) {
      (state.guides || []).forEach(g => {
        if (g.id === guideId) return;
        if (g.type === type) snapTargets.push(g.pos);
      });
    }
  }

  const onMove = (ev) => {
    const rect = workspaceEl.getBoundingClientRect();
    let pos = (type === 'h' ? (ev.clientY - rect.top) : (ev.clientX - rect.left)) / z;
    if (!ev.ctrlKey && !ev.metaKey && snapTargets.length) {
      let bestDelta = (state.snapDistance !== undefined ? state.snapDistance : 5) / z, snapPos = null;
      snapTargets.forEach(t => {
        const d = Math.abs(pos - t);
        if (d < bestDelta) { bestDelta = d; snapPos = t; }
      });
      if (snapPos !== null) pos = snapPos;
    }
    guide.pos = pos;
    render(true);
  };
  const onUp = (ev) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    const cr = canvasArea.getBoundingClientRect();
    if ((type === 'h' && ev.clientY - cr.top < 20) || (type === 'v' && ev.clientX - cr.left < 20)) {
      state.guides = state.guides.filter(g => g.id !== guideId);
    }
    pushHistory();
    render();
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  onMove(e);
}

// ============================================================================
// Canvas chrome stays the same size on screen at every zoom level.
// ----------------------------------------------------------------------------
// The workspace is scaled with CSS `zoom`, so anything inside it grows and
// shrinks with the zoom level. That is right for the ads and wrong for the
// interface around them: the size label, the auto-arrange button, the frame
// controls and the Preview link were unreadable when zoomed out and huge when
// zoomed in. Both get `zoom: calc(1 / var(--z))` in styles.css, which cancels
// the workspace zoom (render() keeps --z equal to it).
//
// The FOOTER can be counter-zoomed directly: it sits below the canvas, so its
// size moves nothing. The HEADER cannot: it sits ABOVE the canvas in the frame's
// normal flow, so if its height changed with zoom, every canvas would slide up
// and down on the board as you zoomed. So the header box keeps a fixed 28px of
// board space, and its contents go into this absolutely positioned
// `.canvas-chrome`, anchored to the canvas's top edge and counter-zoomed. At
// low zoom it simply grows upward out of that box.
// ============================================================================
function wrapCanvasChrome(header) {
  const chrome = document.createElement('div');
  chrome.className = 'canvas-chrome';
  while (header.firstChild) chrome.appendChild(header.firstChild);
  header.appendChild(chrome);
  return header;
}

// Guides for canvas-to-canvas snapping (interactions.js snapCanvasPosition),
// in workspace units. A canvas's surface sits below its header, so y values get
// the header height added: guides land on the visible canvas edges.
// How far a canvas's visible surface sits below its workspaceY: the header
// above it (28 px in board units, styles.css .canvas-header).
function canvasSurfaceOffsetY() {
  const hdr = workspaceEl && workspaceEl.querySelector('.canvas-frame .canvas-header');
  return (hdr && parseFloat(getComputedStyle(hdr).height)) || 28;
}

function drawCanvasSnapGuides() {
  const guides = state.activeCanvasGuides;
  if (!guides || !guides.length) return;
  const off = canvasSurfaceOffsetY();
  const add = (cls, l, t, w, h, label) => {
    const d = document.createElement('div');
    d.className = 'canvas-snap-guide ' + cls;
    d.style.left = l + 'px';
    d.style.top = (t + off) + 'px';
    if (w != null) d.style.width = w + 'px';
    if (h != null) d.style.height = h + 'px';
    if (label != null) {
      const s = document.createElement('span');
      s.textContent = label;
      d.appendChild(s);
    }
    workspaceEl.appendChild(d);
  };
  guides.forEach(g => {
    if (g.dir === 'v') add('v', g.x, g.y1, null, g.y2 - g.y1);
    else if (g.dir === 'h') add('h', g.x1, g.y, g.x2 - g.x1, null);
    else if (g.dir === 'gap-x') add('gap-x', g.x1, g.y, g.x2 - g.x1, null, g.label);
    else if (g.dir === 'gap-y') add('gap-y', g.x, g.y1, null, g.y2 - g.y1, g.label);
  });
}

function canvasFrameNode(c) {
  const frame = document.createElement('div');
  let frameClass = 'canvas-frame';
  if (c.id === state.activeCanvasId) {
    frameClass += ' active';
  }
  // Part of a Shift-click selection of several canvases (moved together).
  const groupIds = (typeof canvasGroupIds === 'function') ? canvasGroupIds() : [];
  if (groupIds.length > 1 && groupIds.includes(c.id)) frameClass += ' canvas-selected';
  frame.className = frameClass;
  frame.dataset.canvasId = c.id;

  frame.style.left = c.workspaceX + 'px';
  frame.style.top = c.workspaceY + 'px';

  // header
  const isSinglePreview = state.singlePreviewId === c.id;
  const header = document.createElement('div');
  header.className = 'canvas-header';
  header.innerHTML = `
    <span class="dim canvas-size-label" title="Double-click to make this the active canvas and zoom it to fit" style="font-weight:600; color:var(--text-bright); cursor:pointer; display:${state.showCanvasSizes !== false ? 'inline' : 'none'};">${c.width} × ${c.height}</span>
  `;
  if (!isSinglePreview) {
    const autoAlignBtn = document.createElement('button');
    autoAlignBtn.className = "canvas-auto-align-btn";
    // Colour (rest + hover) lives in styles.css so it follows the theme.
    autoAlignBtn.style.cssText = "background:none; border:none; cursor:pointer; display:flex; align-items:center; justify-content:center; transition:color 0.15s; padding:2px; margin:0; margin-left:auto;";
    autoAlignBtn.innerHTML = `
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
      </svg>
    `;
    autoAlignBtn.title = 'Auto-arrange elements';
    autoAlignBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      runAutoArrange(c.id);
    });
    header.appendChild(autoAlignBtn);
  }
  header.addEventListener('mousedown', (e) => {
    if (state.activeTool === 'zoom') return;
    if (e.target.closest('.canvas-auto-align-btn')) return;

    // Double-click the size label → activate this canvas and zoom it to fit,
    // exactly as clicking it in the Canvases panel does.
    //
    // Detected by hand rather than with a 'dblclick' listener, which could never
    // fire here: onCanvasHeaderDrag calls render() on the FIRST mousedown, that
    // rebuilds workspaceEl.innerHTML, and the second click therefore lands on a
    // freshly created node. dblclick requires both clicks on the same element, so
    // the browser never dispatched it. Keyed on the canvas id, which survives the
    // re-render that the DOM node does not.
    if (e.target.closest('.canvas-size-label')) {
      const now = Date.now();
      const isSecondClick = _lastSizeLabelClick.id === c.id && (now - _lastSizeLabelClick.t) < 450;
      _lastSizeLabelClick = isSecondClick ? { id: null, t: 0 } : { id: c.id, t: now };
      if (isSecondClick) {
        e.stopPropagation();
        e.preventDefault();
        state.activeCanvasId = c.id;
        state.selectedElementId = null;
        state.editingElementId = null;
        state.layerSelection = [];
        zoomToCanvas(c);
        return;                     // and do NOT also start dragging the canvas
      }
    }

    onCanvasHeaderDrag(e, c);
  });

  frame.appendChild(wrapCanvasChrome(header));

  if (state.singlePreviewId && !isSinglePreview) {
    frame.style.opacity = '0.3';
    frame.style.pointerEvents = 'none';
    frame.classList.add('locked');
  }

  // canvas surface
  const canvas = document.createElement('div');
  canvas.className = 'canvas' + (state.dropTargetCanvasId === c.id ? ' drop-target' : '');
  canvas.style.width = c.width + 'px';
  canvas.style.height = c.height + 'px';
  // Editor canvas shows the active frame's bg so per-frame overrides
  // are visible during editing.
  canvas.style.background = getCanvasBg(c, state.activeFrameId);

  // In single-preview the canvas should read like the deployed ad — no
  // editor outline. The active-canvas accent box-shadow at
  // `.canvas-frame.active .canvas` would otherwise show as a thin
  // accent-coloured ring around the ad (very visible on solid blue/dark
  // backgrounds in RMIT theme where accent is red).
  if (isSinglePreview) {
    canvas.style.boxShadow = 'none';
    // Canvas-bg leak defence (v0.16.39): transparent canvas + GPU
    // composite + clip-path:inset(0) — see previewFrameNode for the
    // rationale. The iframe paints c.bgColor on its own html/body,
    // so leaving the canvas div transparent removes the double-layer
    // that was producing the 1–2px hairline at non-100% zoom.
    canvas.style.background = 'transparent';
    canvas.style.transform = 'translateZ(0)';
    canvas.style.clipPath = 'inset(0)';
  }

  if (isSinglePreview) {
    const iframe = document.createElement('iframe');
    iframe.srcdoc = generateExportHTML(c);
    // Explicit pixel dims so the iframe can't compute a different
    // sub-pixel rounded size than the canvas div under zoom.
    iframe.style.width = c.width + 'px';
    iframe.style.height = c.height + 'px';
    iframe.style.border = 'none';
    iframe.style.display = 'block';
    // Single-preview iframe lands on the first non-skipped frame —
    // paint that frame's bg so the first paint matches.
    {
      const firstF = (state.frames || []).find(f => !f.skip) || (state.frames || [])[0];
      iframe.style.background = getCanvasBg(c, firstF && firstF.id);
    }
    iframe.style.position = 'absolute';
    iframe.style.left = '0';
    iframe.style.top = '0';
    canvas.appendChild(iframe);
  } else {
    const canvasInner = document.createElement('div');
    canvasInner.className = 'canvas-inner';
    canvasInner.style.width = '100%';
    canvasInner.style.height = '100%';
    // The active canvas normally allows overflow so users can drag elements out of
    // bounds while editing. Crop-to-Canvas (a Settings toggle) forces overflow:hidden
    // on every canvas — the editor preview of the trimmed export.
    canvasInner.style.overflow = (c.id === state.activeCanvasId && !state.cropToCanvas) ? 'visible' : 'hidden';
    canvasInner.style.position = 'absolute';
    canvasInner.style.top = '0';
    canvasInner.style.left = '0';

    const layerBot = document.createElement('div'); layerBot.style.position = 'absolute'; layerBot.style.inset = '0'; layerBot.style.pointerEvents = 'none'; layerBot.style.zIndex = '1'; layerBot.className = 'layer-bot';
    const layerMid = document.createElement('div'); layerMid.style.position = 'absolute'; layerMid.style.inset = '0'; layerMid.style.pointerEvents = 'none'; layerMid.style.zIndex = '2'; layerMid.className = 'layer-mid';
    const layerTop = document.createElement('div'); layerTop.style.position = 'absolute'; layerTop.style.inset = '0'; layerTop.style.pointerEvents = 'none'; layerTop.style.zIndex = '3'; layerTop.className = 'layer-top';
    canvasInner.appendChild(layerBot);
    canvasInner.appendChild(layerMid);
    canvasInner.appendChild(layerTop);

    // elements
    c.elements.forEach(el => {
      const node = elementNode(el, c);
      let targetLayer = null;
      if (el.persistent === 'bottom') targetLayer = layerBot;
      else if (el.persistent === 'top') targetLayer = layerTop;
      else if (el.frameId === state.activeFrameId) targetLayer = layerMid;
      
      if (targetLayer) {
        targetLayer.appendChild(node);

        // Sibling highlight overlay for clipped elements (masked images)
        if (el.linkGroupId && el.linkGroupId === _highlightGid && !(state.layerSelection && state.layerSelection.includes(el.id))) {
          const lg = state.linkGroups && state.linkGroups[el.linkGroupId];
          const overlay = document.createElement('div');
          overlay.className = 'link-group-highlight-overlay el ' + (lg && lg.liveLink ? 'link-highlight-live' : 'link-highlight');
          overlay.style.position = 'absolute';
          overlay.style.left = node.style.left;
          overlay.style.top = node.style.top;
          overlay.style.width = node.style.width;
          overlay.style.height = node.style.height;
          overlay.style.transform = node.style.transform;
          overlay.style.transformOrigin = node.style.transformOrigin;
          overlay.style.pointerEvents = 'none';
          overlay.style.zIndex = '9999';
          targetLayer.appendChild(overlay);
        }
      }
    });
    // If cropping mode is off, draw a black boundary line overlay
    if (!state.cropToCanvas) {
      const boundsOverlay = document.createElement('div');
      boundsOverlay.style.position = 'absolute';
      boundsOverlay.style.inset = '0';
      boundsOverlay.style.border = '1px solid #000000';
      boundsOverlay.style.pointerEvents = 'none';
      boundsOverlay.style.zIndex = '10'; // Above elements layer-top (z-index 3)
      boundsOverlay.style.boxSizing = 'border-box';
      boundsOverlay.className = 'canvas-bounds-overlay';
      canvasInner.appendChild(boundsOverlay);
    }
    canvas.appendChild(canvasInner);

    if (state.showSafezones) canvas.appendChild(safezoneOverlay(c));

    // drag over placeholder highlight overlay
    if (state.dragOverPlaceholderId) {
      const placeholderEl = c.elements.find(e => e.id === state.dragOverPlaceholderId && !isElHiddenNow(e));
      if (placeholderEl) {
        canvas.appendChild(placeholderOverlay(placeholderEl));
      }
    }



    // selection overlay (only if this canvas is active and an element is selected)
    if (c.id === state.activeCanvasId) {
      if (state.isolatedGroupId) {
        const groupElements = c.elements.filter(e => e.groupId === state.isolatedGroupId && !isElHiddenNow(e));
        if (groupElements.length > 0) {
          canvas.appendChild(isolatedGroupOverlay(groupElements));
        }
      }

      // The selection lives in layerSelection for multi AND group clicks (a
      // group click deliberately leaves selectedElementId null), or in
      // selectedElementId alone for a plain single select. Resolve from
      // whichever actually holds it.
      //
      // Previously a ONE-element layerSelection with no selectedElementId fell
      // through both branches and drew nothing: the old outer test required
      // length > 1, and the fallback required selectedElementId. A group reduced
      // to a single member hits exactly that — e.g. a mask whose image was
      // deleted keeps its auto-group id, so clicking it takes the group path and
      // selects one element with no selectedElementId. The layer stayed fully
      // draggable and resizable with no selection box drawn.
      const selIds = (state.layerSelection && state.layerSelection.length)
        ? state.layerSelection
        : (state.selectedElementId ? [state.selectedElementId] : []);
      const sels = c.elements.filter(e => selIds.includes(e.id) && !isElHiddenNow(e));
      if (sels.length > 1) {
        const isGroup = sels[0].groupId && sels.every(e => e.groupId === sels[0].groupId);
        canvas.appendChild(multiSelectionOverlay(sels, isGroup));
      } else if (sels.length === 1) {
        canvas.appendChild(selectionOverlay(sels[0]));
        if (sels[0].effectType === 'pan') {
          canvas.appendChild(moveGuideOverlay(sels[0], c));
        }
      }
    }

    // Draw smart guides
    if (state.activeSmartGuides && c.id === state.activeCanvasId) {
      if (state.activeSmartGuides.x !== null) {
        const gx = document.createElement('div');
        gx.className = 'smart-guide x';
        gx.style.left = state.activeSmartGuides.x + 'px';
        canvas.appendChild(gx);
      }
      if (state.activeSmartGuides.y !== null) {
        const gy = document.createElement('div');
        gy.className = 'smart-guide y';
        gy.style.top = state.activeSmartGuides.y + 'px';
        canvas.appendChild(gy);
      }
    }

    // click empty canvas: make this canvas active, deselect element or start marquee selection
    canvas.addEventListener('mousedown', (e) => {
      if (state.activeTool === 'zoom') return;
      if (isSpaceDown || e.button === 1) return;

      if (state.activeTool === 'text') {
        if (state.editingElementId) {
          const ed = workspaceEl.querySelector(`.el[data-id="${state.editingElementId}"] .editable`);
          if (ed) ed.blur();
          e.stopPropagation();
          e.preventDefault();
          return;
        }

        e.stopPropagation();
        state.activeCanvasId = c.id;
        if (!e.shiftKey) {
          state.selectedElementId = null;
          state.editingElementId = null;
          state.layerSelection = [];
          if (state.isolatedGroupId) state.isolatedGroupId = null;
        }
        renderNow();   // measured synchronously on the next line

        const newCanvasInner = document.querySelector(`.canvas-frame[data-canvas-id="${c.id}"] .canvas-inner`);
        if (!newCanvasInner) return;
        const newCanvas = newCanvasInner.parentElement;
        const rect = newCanvas.getBoundingClientRect();
        const z = state.zoom || 1;
        const startX = (e.clientX - rect.left) / z;
        const startY = (e.clientY - rect.top) / z;

        const selBox = document.createElement('div');
        selBox.style.position = 'absolute';
        selBox.style.border = '1px dashed var(--accent-base, #7c5cff)';
        selBox.style.backgroundColor = 'rgba(124, 92, 255, 0.05)';
        selBox.style.pointerEvents = 'none';
        selBox.style.zIndex = '999999';
        selBox.style.left = startX + 'px';
        selBox.style.top = startY + 'px';
        selBox.style.width = '0px';
        selBox.style.height = '0px';
        newCanvasInner.appendChild(selBox);

        let isDraggingSelection = false;

        const onMove = (ev) => {
          isDraggingSelection = true;
          const curX = (ev.clientX - rect.left) / z;
          const curY = (ev.clientY - rect.top) / z;

          const x = Math.min(startX, curX);
          const y = Math.min(startY, curY);
          const w = Math.abs(curX - startX);
          const h = Math.abs(curY - startY);

          selBox.style.left = x + 'px';
          selBox.style.top = y + 'px';
          selBox.style.width = w + 'px';
          selBox.style.height = h + 'px';
        };
        const onUp = (ev) => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          selBox.remove();

          if (!isDraggingSelection) {
            showCanvasNotification('Drag and draw a box to add text', { type: 'info' });
            return;
          }

          const curX = (ev.clientX - rect.left) / z;
          const curY = (ev.clientY - rect.top) / z;

          const rx = Math.min(startX, curX);
          const ry = Math.min(startY, curY);
          const rw = Math.abs(curX - startX);
          const rh = Math.abs(curY - startY);

          if (rw <= 5 || rh <= 5) {
            showCanvasNotification('Drag and draw a box to add text', { type: 'info' });
            return;
          }

          const el = makeElement('text');
          el.x = rx;
          el.y = ry;
          el.width = rw;
          el.height = rh;
          c.elements.push(el);

          state.selectedElementId = el.id;
          state.layerSelection = [el.id];
          state.editingElementId = el.id;
          
          pushHistory();
          renderNow();   // the setTimeout below focuses DOM this builds

          setTimeout(() => {
            const ed = workspaceEl.querySelector(`.el[data-id="${el.id}"] .editable`);
            if (ed) {
              ed.focus();
              const range = document.createRange();
              range.selectNodeContents(ed);
              const sel = window.getSelection();
              sel.removeAllRanges();
              sel.addRange(range);
            }
          }, 0);
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return;
      }

      if (e.target === canvas || e.target === canvasInner) {
        if (state.isolatedGroupId) {
          const groupElements = c.elements.filter(el => el.groupId === state.isolatedGroupId);
          const rect = canvasInner.getBoundingClientRect();
          const z = state.zoom || 1;
          const clickX = (e.clientX - rect.left) / z;
          const clickY = (e.clientY - rect.top) / z;

          const hitElement = [...groupElements].reverse().find(el => {
            if (isElHiddenNow(el)) return false;
            const cx = el.x + el.width / 2;
            const cy = el.y + el.height / 2;
            const dx = clickX - cx;
            const dy = clickY - cy;
            const rad = -(el.rotation || 0) * Math.PI / 180;
            const rx = dx * Math.cos(rad) - dy * Math.sin(rad) + cx;
            const ry = dx * Math.sin(rad) + dy * Math.cos(rad) + cy;
            return rx >= el.x && rx <= el.x + el.width && ry >= el.y && ry <= el.y + el.height;
          });

          if (hitElement) {
            onElementMouseDown(e, hitElement, c);
            return;
          }
        }
        // Shift+click on the empty part of ANOTHER canvas picks canvases, exactly as
        // Shift+clicking its header does: the canvas you were on and this one become a
        // multi-canvas selection, ready to drag together or right-click. Once several
        // are selected, Shift+click on any canvas's empty area adds or removes it. On
        // the canvas you are working on, Shift keeps its usual job — adding to the
        // layer marquee.
        if (e.shiftKey && e.button === 0 && !state.isolatedGroupId
            && typeof toggleCanvasInSelection === 'function'
            && (c.id !== state.activeCanvasId || canvasGroupIds().length > 1)) {
          e.stopPropagation();
          toggleCanvasInSelection(c);
          render();
          return;
        }
        state.activeCanvasId = c.id;
        if (!e.shiftKey) {
          state.selectedElementId = null;
          state.editingElementId = null;
          state.layerSelection = [];
          if (state.isolatedGroupId) state.isolatedGroupId = null;
        }
        renderNow();   // measured synchronously on the next line

        const newCanvasInner = document.querySelector(`.canvas-frame[data-canvas-id="${c.id}"] .canvas-inner`);
        if (!newCanvasInner) return;
        const newCanvas = newCanvasInner.parentElement;
        const rect = newCanvas.getBoundingClientRect();
        const z = state.zoom || 1;
        const startX = (e.clientX - rect.left) / z;
        const startY = (e.clientY - rect.top) / z;

        const selBox = document.createElement('div');
        selBox.style.position = 'absolute';
        selBox.style.border = '1px solid #7c5cff';
        selBox.style.backgroundColor = 'rgba(124, 92, 255, 0.1)';
        selBox.style.pointerEvents = 'none';
        selBox.style.zIndex = '999999';
        selBox.style.left = startX + 'px';
        selBox.style.top = startY + 'px';
        selBox.style.width = '0px';
        selBox.style.height = '0px';
        newCanvasInner.appendChild(selBox);

        let isDraggingSelection = false;

        const onMove = (ev) => {
          isDraggingSelection = true;
          const curX = (ev.clientX - rect.left) / z;
          const curY = (ev.clientY - rect.top) / z;

          const x = Math.min(startX, curX);
          const y = Math.min(startY, curY);
          const w = Math.abs(curX - startX);
          const h = Math.abs(curY - startY);

          selBox.style.left = x + 'px';
          selBox.style.top = y + 'px';
          selBox.style.width = w + 'px';
          selBox.style.height = h + 'px';
        };

        const onUp = (ev) => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          selBox.remove();

          if (isDraggingSelection) {
            const curX = (ev.clientX - rect.left) / z;
            const curY = (ev.clientY - rect.top) / z;

            const rx = Math.min(startX, curX);
            const ry = Math.min(startY, curY);
            const rw = Math.abs(curX - startX);
            const rh = Math.abs(curY - startY);

            const selectedIds = new Set();
            c.elements.forEach(el => {
              if (isElHiddenNow(el) || el.locked) return;
              if (el.persistent === false && el.frameId !== state.activeFrameId) return;
              if (state.isolatedGroupId && el.groupId !== state.isolatedGroupId) return;

              const intersect = !(
                el.x > rx + rw ||
                el.x + el.width < rx ||
                el.y > ry + rh ||
                el.y + el.height < ry
              );

              if (intersect) {
                if (el.groupId && !state.isolatedGroupId) {
                  c.elements.filter(x => x.groupId === el.groupId).forEach(x => selectedIds.add(x.id));
                } else {
                  selectedIds.add(el.id);
                }
              }
            });

            if (selectedIds.size > 0) {
              if (e.shiftKey) {
                selectedIds.forEach(id => {
                  if (!state.layerSelection.includes(id)) state.layerSelection.push(id);
                });
              } else {
                state.layerSelection = Array.from(selectedIds);
              }
              state.selectedElementId = state.layerSelection[state.layerSelection.length - 1];
              render();
            }
          }
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      }
    });
  } // <-- End of else block for normal element overlay logic

  frame.appendChild(canvas);

  // Single preview footer
  const footer = document.createElement('div');
  footer.className = 'canvas-footer';
  footer.style.marginTop = '4px';
  footer.style.display = 'flex';
  footer.style.justifyContent = 'space-between';
  footer.style.alignItems = 'center';

  let leftSide = document.createElement('div');
  leftSide.style.display = 'flex';
  leftSide.style.alignItems = 'center';

  if (state.activeCanvasId === c.id && !isSinglePreview) {
    const opts = state.frames.map((f, i) => `<option value="${f.id}" ${f.id === state.activeFrameId ? 'selected' : ''} style="${f.skip ? 'color: var(--text-muted); font-style: italic;' : ''}">Frame ${i + 1}</option>`).join('');
    leftSide.innerHTML = `
      <div class="canvas-footer-frames" style="display:flex; align-items:center; gap:3px;">
        <button class="btn-prev-inline" title="Previous frame" style="background:var(--bg-input); border:1px solid var(--border-light); color:var(--text-main); cursor:pointer; padding:0 4px; border-radius:3px; font-size:10px; height:18px; display:flex; align-items:center; justify-content:center;">&lsaquo;</button>
        <select class="frame-select-inline" title="Select active frame" style="background:var(--bg-input); border:1px solid var(--border-light); color:var(--text-main); border-radius:3px; padding:0 2px; font-size:9px; height:18px; outline:none; cursor:pointer;">
          ${opts}
        </select>
        <button class="btn-next-inline" title="Next frame" style="background:var(--bg-input); border:1px solid var(--border-light); color:var(--text-main); cursor:pointer; padding:0 4px; border-radius:3px; font-size:10px; height:18px; display:flex; align-items:center; justify-content:center;">&rsaquo;</button>
        <span class="canvas-footer-frame-edit" style="display:flex; align-items:center; gap:3px; margin-left:2px;">
          <button class="btn-add-frame-inline" title="Add Frame" style="background:var(--bg-input); border:1px solid var(--border-light); color:var(--text-main); cursor:pointer; padding:0 4px; border-radius:3px; font-size:10px; height:18px; display:flex; align-items:center; justify-content:center;">+</button>
          <button class="btn-remove-frame-inline" title="Remove Frame" style="background:var(--bg-input); border:1px solid var(--border-light); color:var(--text-main); cursor:pointer; padding:0 4px; border-radius:3px; font-size:10px; height:18px; display:flex; align-items:center; justify-content:center;">-</button>
        </span>
      </div>
    `;
  } else if (isSinglePreview) {
    leftSide.appendChild(createCanvasActions(c));
  }

  footer.appendChild(leftSide);

  const rightSideBtn = document.createElement('button');
  rightSideBtn.className = "single-preview-btn";
  // Colour (rest + hover) lives in styles.css so it follows the theme.
  // An icon, sized like auto-arrange in the header, and the SAME icon the app
  // already uses for this action (the canvas menu's Preview / Exit Preview and
  // the Canvas Settings Preview button): an outline play triangle, filled while
  // this canvas is previewing. The words live in the tooltip and aria-label.
  rightSideBtn.style.cssText = "background:none; border:none; cursor:pointer; display:flex; align-items:center; justify-content:center; transition:color 0.15s; padding:2px; margin:0;";
  rightSideBtn.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="${isSinglePreview ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>`;
  rightSideBtn.title = isSinglePreview ? 'Exit preview and go back to editing' : 'Preview this canvas — click to play it on its own; with hover preview on, point at it to play it in place';
  rightSideBtn.setAttribute('aria-label', isSinglePreview ? 'Exit preview' : 'Preview this canvas');
  // With hover preview armed, pointing at this link plays THIS canvas in place —
  // the per-canvas counterpart of pointing at "Full preview" (see
  // startCanvasHoverPreview in toolbar-import.js, which loads after this file,
  // hence the call-time lookup). "Back" is a real single-preview already, so
  // there is nothing to preview on hover.
  if (!isSinglePreview) {
    rightSideBtn.addEventListener('mouseenter', () => {
      if (typeof startCanvasHoverPreview === 'function') startCanvasHoverPreview(c);
    });
    rightSideBtn.addEventListener('mouseleave', () => {
      if (typeof stopCanvasHoverPreview === 'function') stopCanvasHoverPreview();
    });
    rightSideBtn.addEventListener('mousedown', () => {
      if (typeof stopCanvasHoverPreview === 'function') stopCanvasHoverPreview();
    });
  }
  footer.appendChild(rightSideBtn);

  if (state.activeCanvasId === c.id && !isSinglePreview) {
    const prevBtn = footer.querySelector('.btn-prev-inline');
    const nextBtn = footer.querySelector('.btn-next-inline');
    const sel = footer.querySelector('.frame-select-inline');
    if (prevBtn) prevBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const idx = state.frames.findIndex(f => f.id === state.activeFrameId);
      if (idx > 0) {
        state.activeFrameId = state.frames[idx - 1].id;
        deselectNonPersistentLayers();
        render();
      }
    });
    if (nextBtn) nextBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const idx = state.frames.findIndex(f => f.id === state.activeFrameId);
      if (idx < state.frames.length - 1) {
        state.activeFrameId = state.frames[idx + 1].id;
        deselectNonPersistentLayers();
        render();
      }
    });
    if (sel) {
      sel.addEventListener('mousedown', e => e.stopPropagation());
      sel.addEventListener('change', (e) => {
        state.activeFrameId = parseInt(e.target.value, 10);
        deselectNonPersistentLayers();
        render();
      });
    }
    const addBtn = footer.querySelector('.btn-add-frame-inline');
    if (addBtn) addBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const newId = Math.max(...state.frames.map(f => f.id), 0) + 1;
      state.frames.push({ id: newId, duration: 2 });
      state.activeFrameId = newId;
      deselectNonPersistentLayers();
      pushHistory();
      render();
    });
    // Same removal path as the top bar's "-" (removeActiveFrame in project-io.js),
    // including the confirmation when the frame still holds layers. This used to
    // be a duplicate of that handler and the two could drift.
    const remBtn = footer.querySelector('.btn-remove-frame-inline');
    if (remBtn) remBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      removeActiveFrame();
    });
  }

  const footerBtn = footer.querySelector('.single-preview-btn');
  footerBtn.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    state.singlePreviewId = isSinglePreview ? null : c.id;
    render();
  });
  frame.appendChild(footer);

  return frame;
}

// Global zoom-accuracy notice for single preview mode. Re-evaluated on every render,
// so it appears whenever single preview is active and zoom !== 1, and disappears as
// soon as zoom returns to 100% (or the user exits single preview).
function updatePreviewZoomNotice() {
  let notice = document.getElementById('preview-zoom-notice');
  const show = !!state.singlePreviewId && (state.zoom || 1) !== 1;
  if (!show) { if (notice) notice.remove(); return; }
  if (notice) return; // already shown

  notice = document.createElement('div');
  notice.id = 'preview-zoom-notice';
  notice.style.cssText = 'position:fixed; bottom:32px; left:50%; transform:translateX(-50%); padding:14px 22px; display:flex; align-items:center; gap:18px; font-size:14px; color:var(--accent-base); background:var(--bg-input); border:1px solid var(--accent-base); border-radius:8px; z-index:100; box-shadow:0 6px 28px rgba(0,0,0,0.45);';

  const msg = document.createElement('span');
  msg.innerText = "Preview isn't accurate unless zoom level is set to 100%";

  const setBtn = document.createElement('button');
  setBtn.innerText = 'Set';
  setBtn.style.cssText = 'background:var(--accent-base); border:none; color:var(--text-on-accent, var(--text-bright)); cursor:pointer; padding:6px 18px; border-radius:4px; font-size:13px; font-weight:600;';
  setBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const c = state.canvases.find(x => x.id === state.singlePreviewId);
    if (!c) return;
    animateViewTo(1, c.workspaceX + c.width / 2, c.workspaceY + c.height / 2);
  });

  notice.appendChild(msg);
  notice.appendChild(setBtn);
  document.body.appendChild(notice);
}

// Layer-based mask helpers — only rect/circle/pixel shapes can act as masks,
// and only when they're not pinned to a persistent layer. The mask always
// targets the IMAGE directly beneath it in z-order (previous index in the
// canvas's elements array; later indices = higher in stack).
const MASKABLE_SHAPE_TYPES = new Set(['rect', 'circle', 'pixel']);
function canShapeBeMask(el) {
  return !!el && MASKABLE_SHAPE_TYPES.has(el.type) && !el.persistent;
}
// isActiveMask() moved to render-runtime.js (shared with preview.html portal).

function findImageBeneath(c, maskEl) {
  if (!c || !maskEl) return null;
  const idx = c.elements.indexOf(maskEl);
  if (idx <= 0) return null;
  const below = c.elements[idx - 1];
  return (below && below.type === 'image') ? below : null;
}
// findMaskAbove() moved to render-runtime.js (shared with preview.html portal).

// Which image a dropped photo should replace, given the element actually hit by
// document.elementsFromPoint. A mask shape sits directly above the image it
// clips and deliberately stays hit-testable so it can be moved/resized (see the
// `.el-mask` branch when building element nodes), so a drop aimed at the visible
// masked photo lands on the SHAPE, whose type isn't 'image' — which used to
// abort the replace entirely. Retarget to the image beneath.
//
// Positional lookup, not maskTargetId: that field is absent on legacy (v0.16.26)
// masks, so findImageBeneath's convention is the only one that covers every
// project. Returns null when the hit can't accept a photo.
function resolvePhotoDropTarget(c, el) {
  if (!el) return null;
  if (el.type === 'image') return el;
  if (isActiveMask(el)) return findImageBeneath(c, el);
  return null;
}

// Put a photo onto an image element, honouring dynamic data.
//
// This is the ONLY correct way to apply a dropped photo. When the element is a
// dynamic image slot and a version is active, the picture belongs to THAT ROW's
// cell: `el.assetId` is only the template default, and elementNode() renders
// `_dm.assetId` in preference to it (see dAssetId). So writing el.assetId while
// a version is active changes a value nothing is displaying — the drop silently
// appears to do nothing, which is exactly how this presented.
//
// Mirrors the props panel's replace-image button (props-panel.js) and the
// compress/crop paths (modals.js), so every route to "change this picture"
// behaves identically. Returns false when the write was refused.
function applyPhotoToElement(el, assetId, name) {
  if (!el || !assetId) return false;
  const isDyn = typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, 'image');
  if (isDyn) {
    if (state.dataMerge && state.dataMerge.locked) {
      showCanvasNotification('Data lock is on — unlock to change this version’s image.', { type: 'warning' });
      return false;
    }
    dmWriteCell(el, 'image', assetId);
  } else {
    el.assetId = assetId;
  }
  if (name) el.name = name;
  return true;
}

// Keep mask relationships honest. Runs for every canvas at the top of render().
//
// Positional adjacency alone is not enough to decide a mask is still valid. If
// the masked image is DELETED and another image happens to sit underneath — a
// background image, which nearly every ad has — the mask used to silently adopt
// it and stay a mask. The shape's body is hidden while it's a mask, so the user
// was left with an invisible, effectively unselectable layer that still showed in
// the Layers panel, now clipping the wrong picture.
//
// So masks also record WHICH image they clip (`maskTargetId`) and revert to a
// normal shape when that specific image is gone. Legacy masks that predate the
// field get it backfilled from their current neighbour on first render, which is
// safe because at that moment adjacency IS the truth.
function sanitizeMasks(c) {
  if (!c || !c.elements) return;
  c.elements.forEach(el => {
    if (!el.isMask) return;

    const below = findImageBeneath(c, el);
    if (!below) {
      // Nothing left to clip at all — back to being a plain shape.
      delete el.isMask;
      delete el.maskTargetId;
      return;
    }

    if (el.maskTargetId && el.maskTargetId !== below.id) {
      // The image directly beneath isn't the one we recorded. Either our image
      // was deleted (and this one slid under), or the pair was copied/duplicated
      // /reordered. Search every canvas: if the recorded image still exists
      // somewhere the mask was cloned or moved, so adopt the new neighbour —
      // only a genuinely deleted target reverts the mask.
      const recordedStillExists = state.canvases.some(cv =>
        cv.elements && cv.elements.some(x => x.id === el.maskTargetId));
      if (!recordedStillExists) {
        delete el.isMask;
        delete el.maskTargetId;
        return;
      }
    }

    // Valid pairing — record/refresh which image this mask clips.
    el.maskTargetId = below.id;
  });
}
// Replace one named @keyframes block in the editor's dynamic style tag (used by
// the hover/drag preview, which re-injects as values change).
function upsertPanKeyframes(name, css) {
  let styleTag = document.getElementById('dynamic-anim-styles');
  if (!styleTag) {
    styleTag = document.createElement('style');
    styleTag.id = 'dynamic-anim-styles';
    document.head.appendChild(styleTag);
  }
  const esc = name.replace(/[-]/g, '\\-');
  const regex = new RegExp(`@keyframes\\s+${esc}\\s*\\{[\\s\\S]*?\\n\\s*\\}`, 'g');
  styleTag.textContent = styleTag.textContent.replace(regex, '') + '\n' + css;
}

function startEffectPreview(el, tempVal) {
  if (!el) return;
  const val = tempVal !== undefined ? tempVal : (el.effectType || 'none');
  if (val === 'none') return;
  document.body.classList.add('previewing-animation-hover');

  let elementsToPreview = [];
  const gid = el.linkGroupId;
  const lg = gid ? state.linkGroups?.[gid] : null;
  const isSyncActive = lg && lg.liveLink === true && lg.syncProperties?.effect === true;

  if (isSyncActive) {
    state.canvases.forEach(c => {
      c.elements.forEach(targetEl => {
        if (targetEl.linkGroupId === gid) {
          elementsToPreview.push(targetEl);
        }
      });
    });
  } else {
    elementsToPreview = state.layerSelection.length > 1 && state.layerSelection.includes(el.id)
      ? state.canvases.flatMap(c => c.elements).filter(e => state.layerSelection.includes(e.id))
      : [el];
  }

  elementsToPreview.forEach(targetEl => {
    const node = document.querySelector(`.el[data-id="${targetEl.id}"]`);
    if (!node) return;

    const targetCanvas = state.canvases.find(c => c.elements.some(e => e.id === targetEl.id)) || getActiveCanvas();
    const isMaskedImg = targetCanvas && findMaskAbove(targetCanvas, targetEl);
    const targetNode = isMaskedImg ? node.querySelector('img') : node;

    const mergedEl = {
      ...targetEl,
      effectType: val,
      effDuration: el.effDuration,
      panFromX: el.panFromX,
      panFromY: el.panFromY,
      panDist: el.panDist,
      panDir: el.panDir,
      panTowards: el.panTowards,
      panMulti: el.panMulti,
      panSegments: el.panSegments,
      panMidX: el.panMidX,
      panMidY: el.panMidY,
      panRotate: el.panRotate,
      panZoom: el.panZoom,
      panFade: el.panFade,
      effEase: el.effEase,
      effOnce: el.effOnce,
      zoomTarget: el.zoomTarget,
      spinTarget: el.spinTarget,
      spinRepeat: el.spinRepeat,
      pulseScale: el.pulseScale,
      effSpeed: el.effSpeed,
      heartbeatScale: el.heartbeatScale,
      floatRange: el.floatRange,
      floatDirection: el.floatDirection,
      ulColor: el.ulColor,
      ulSize: el.ulSize,
      ulOffset: el.ulOffset,
      effDelay: el.effDelay
    };

    const applyEffAnim = (tNode) => {
      const effDur = mergedEl.effDuration !== undefined ? mergedEl.effDuration : 2;
      if (val === 'pan') {
        let px = mergedEl.panFromX !== undefined ? mergedEl.panFromX : 0;
        let py = mergedEl.panFromY !== undefined ? mergedEl.panFromY : 0;
        if (mergedEl.panFromX === undefined && mergedEl.panFromY === undefined) {
          const dist = mergedEl.panDist !== undefined ? mergedEl.panDist : 50;
          if (mergedEl.panDir === 'L') px = dist;
          else if (mergedEl.panDir === 'R') px = -dist;
          else if (mergedEl.panDir === 'U') py = dist;
          else if (mergedEl.panDir === 'D') py = -dist;
          else px = dist;
        }
        let animName = 'eff-pan';
        const ownKf = panUsesOwnKeyframes(mergedEl);
        if (ownKf) {
          animName = `eff-pan-${mergedEl.id}`;
          upsertPanKeyframes(`eff-pan-${mergedEl.id}`, getPanKeyframesFor(mergedEl));
        }
        const angle = (mergedEl.rotation || 0) * Math.PI / 180;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const pxLocal = px * cos + py * sin;
        const pyLocal = -px * sin + py * cos;

        tNode.style.setProperty('--pan-x', pxLocal.toFixed(1) + 'px');
        tNode.style.setProperty('--pan-y', pyLocal.toFixed(1) + 'px');
        const rot = mergedEl.panRotate !== undefined ? mergedEl.panRotate : 0;
        const opStart = mergedEl.panFade ? 0 : 1;
        tNode.style.setProperty('--pan-rotate', rot + 'deg');
        tNode.style.setProperty('--pan-opacity-start', opStart);
        tNode.style.setProperty('--pan-zoom', panZoomFactor(mergedEl));
        let ease = mergedEl.effEase !== false ? 'ease-in-out' : 'linear';
        if (ownKf) ease = 'linear';
        const panDur = panMultiActive(mergedEl) ? panSegTotal(mergedEl) : effDur;
        const fill = mergedEl.effOnce ? 'forwards' : 'infinite';
        tNode.style.animation = `${animName} ${panDur}s ${ease} 0s ${fill}`;
      } else if (val === 'zoom') {
        const zt = mergedEl.zoomTarget !== undefined ? mergedEl.zoomTarget / 100 : 1.5;
        tNode.style.setProperty('--zoom-target', zt);
        const ease = mergedEl.effEase !== false ? 'ease-in-out' : 'linear';
        const fill = mergedEl.effOnce ? 'forwards' : 'infinite';
        tNode.style.animation = `eff-zoom ${effDur}s ${ease} 0s ${fill}`;
      } else if (val === 'spin') {
        const spinT = mergedEl.spinTarget !== undefined ? mergedEl.spinTarget : 360;
        tNode.style.setProperty('--spin-target', spinT + 'deg');
        const ease = mergedEl.effEase !== false ? 'ease-in-out' : 'linear';
        const repeat = mergedEl.spinRepeat !== undefined ? mergedEl.spinRepeat : 1;
        const fill = Math.max(1, repeat);
        tNode.style.animation = `eff-spin ${effDur}s ${ease} 0s ${fill} both`;
      } else if (val === 'pulse') {
        const scaleVal = mergedEl.pulseScale !== undefined ? mergedEl.pulseScale / 100 : 1.05;
        tNode.style.setProperty('--pulse-scale', scaleVal);
        tNode.style.setProperty('--pulse-scale-inverse', (1 / scaleVal).toFixed(4));
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-pulse ${duration}s ease-in-out 0s infinite`;
      } else if (val === 'heartbeat') {
        const scaleVal = mergedEl.heartbeatScale !== undefined ? mergedEl.heartbeatScale / 100 : 1.3;
        tNode.style.setProperty('--heartbeat-scale', scaleVal);
        tNode.style.setProperty('--heartbeat-scale-inverse', (1 / scaleVal).toFixed(4));
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-heartbeat ${duration}s ease-in-out 0s infinite`;
      } else if (val === 'float') {
        const range = mergedEl.floatRange !== undefined ? mergedEl.floatRange : 10;
        const dir = mergedEl.floatDirection || 'up';
        let fx = 0, fy = 0;
        if (dir === 'up') fy = -range;
        else if (dir === 'down') fy = range;
        else if (dir === 'left') fx = -range;
        else if (dir === 'right') fx = range;
        tNode.style.setProperty('--float-x', fx + 'px');
        tNode.style.setProperty('--float-y', fy + 'px');
        tNode.style.setProperty('--float-x-inverse', -fx + 'px');
        tNode.style.setProperty('--float-y-inverse', -fy + 'px');
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-float ${duration}s ease-in-out 0s infinite`;
      } else {
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-${val} ${duration}s ease-in-out 0s infinite`;
        // Underline reads its look from custom properties and paints on the text
        // span, not the layer box. Both come from the shared helpers so the
        // preview can't drift from what the export and the timeline produce.
        const fxVars = typeof fxSurfaceVarMap === 'function' ? fxSurfaceVarMap(mergedEl, val) : null;
        if (fxVars) {
          // The hover preview ignores configured delays, like every other preset here.
          Object.keys(fxVars).forEach(k => tNode.style.setProperty(k, k === '--fx-delay' ? '0s' : fxVars[k]));
          const cls = fxOverlayClass(val);
          const fxNode = cls ? fxOverlayTarget(tNode, val) : null;
          if (fxNode) fxNode.classList.add(cls);
        }
      }
    };

    const applyInverseEffAnim = (tNode, imgEl) => {
      const effDur = mergedEl.effDuration !== undefined ? mergedEl.effDuration : 2;
      if (val === 'pan') {
        let px = mergedEl.panFromX !== undefined ? mergedEl.panFromX : 0;
        let py = mergedEl.panFromY !== undefined ? mergedEl.panFromY : 0;
        if (mergedEl.panFromX === undefined && mergedEl.panFromY === undefined) {
          const dist = mergedEl.panDist !== undefined ? mergedEl.panDist : 50;
          if (mergedEl.panDir === 'L') px = dist;
          else if (mergedEl.panDir === 'R') px = -dist;
          else if (mergedEl.panDir === 'U') py = dist;
          else if (mergedEl.panDir === 'D') py = -dist;
          else px = dist;
        }
        let rx = -px;
        let ry = -py;
        if (imgEl) {
          const imgRot = imgEl.rotation || 0;
          const rad = imgRot * Math.PI / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          rx = -px * cos - py * sin;
          ry = px * sin - py * cos;
        }
        const fill = mergedEl.effOnce ? 'forwards' : 'infinite';
        if (panUsesOwnKeyframes(mergedEl)) {
          // Same per-layer inverse keyframes the export uses (getPanInverseKeyframes).
          upsertPanKeyframes(`eff-pan-inv-${mergedEl.id}`, getPanInverseKeyframes(mergedEl));
          const rad = (imgEl ? (imgEl.rotation || 0) : 0) * Math.PI / 180;
          tNode.style.setProperty('--pan-ic', Math.cos(rad).toFixed(5));
          tNode.style.setProperty('--pan-is', Math.sin(rad).toFixed(5));
          const dur = panMultiActive(mergedEl) ? panSegTotal(mergedEl) : effDur;
          tNode.style.animation = `eff-pan-inv-${mergedEl.id} ${dur}s linear 0s ${fill}`;
          return;
        }
        tNode.style.setProperty('--pan-x', rx + 'px');
        tNode.style.setProperty('--pan-y', ry + 'px');
        const rot = mergedEl.panRotate !== undefined ? mergedEl.panRotate : 0;
        tNode.style.setProperty('--pan-rotate', (-rot) + 'deg');
        tNode.style.setProperty('--pan-opacity-start', 1);
        tNode.style.setProperty('--pan-zoom-inverse', 1 / panZoomFactor(mergedEl));
        const ease = mergedEl.effEase !== false ? 'ease-in-out' : 'linear';
        tNode.style.animation = `eff-pan-inverse ${effDur}s ${ease} 0s ${fill}`;
      } else if (val === 'zoom') {
        const zt = mergedEl.zoomTarget !== undefined ? mergedEl.zoomTarget / 100 : 1.5;
        tNode.style.setProperty('--zoom-target-inverse', 1 / zt);
        const ease = mergedEl.effEase !== false ? 'ease-in-out' : 'linear';
        const fill = mergedEl.effOnce ? 'forwards' : 'infinite';
        tNode.style.animation = `eff-zoom-inverse ${effDur}s ${ease} 0s ${fill}`;
      } else if (val === 'spin') {
        const spinT = mergedEl.spinTarget !== undefined ? mergedEl.spinTarget : 360;
        tNode.style.setProperty('--spin-target-inverse', (-spinT) + 'deg');
        const ease = mergedEl.effEase !== false ? 'ease-in-out' : 'linear';
        const repeat = mergedEl.spinRepeat !== undefined ? mergedEl.spinRepeat : 1;
        const fill = Math.max(1, repeat);
        tNode.style.animation = `eff-spin-inverse ${effDur}s ${ease} 0s ${fill} both`;
      } else if (val === 'pulse') {
        const scaleVal = mergedEl.pulseScale !== undefined ? mergedEl.pulseScale / 100 : 1.05;
        tNode.style.setProperty('--pulse-scale-inverse', (1 / scaleVal).toFixed(4));
        tNode.style.setProperty('--pulse-scale', scaleVal);
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-pulse-inverse ${duration}s ease-in-out 0s infinite`;
      } else if (val === 'heartbeat') {
        const scaleVal = mergedEl.heartbeatScale !== undefined ? mergedEl.heartbeatScale / 100 : 1.3;
        tNode.style.setProperty('--heartbeat-scale-inverse', (1 / scaleVal).toFixed(4));
        tNode.style.setProperty('--heartbeat-scale', scaleVal);
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-heartbeat-inverse ${duration}s ease-in-out 0s infinite`;
      } else if (val === 'float') {
        const range = mergedEl.floatRange !== undefined ? mergedEl.floatRange : 10;
        const dir = mergedEl.floatDirection || 'up';
        let fx = 0, fy = 0;
        if (dir === 'up') fy = -range;
        else if (dir === 'down') fy = range;
        else if (dir === 'left') fx = -range;
        else if (dir === 'right') fx = range;
        tNode.style.setProperty('--float-x-inverse', -fx + 'px');
        tNode.style.setProperty('--float-y-inverse', -fy + 'px');
        tNode.style.setProperty('--float-x', fx + 'px');
        tNode.style.setProperty('--float-y', fy + 'px');
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-float-inverse ${duration}s ease-in-out 0s infinite`;
      } else if (typeof isSurfaceFx === 'function' && isSurfaceFx(val)) {
        // No inverse for the surface effects — nothing moves, so there is
        // nothing for a masked image to counter (see getInverseEffectCSS).
        tNode.style.animation = '';
      } else {
        const speedStr = mergedEl.effSpeed !== undefined ? mergedEl.effSpeed : 100;
        const speed = Math.max(1, Number(speedStr));
        const duration = 2 / (speed / 100);
        tNode.style.animation = `eff-${val}-inverse ${duration}s ease-in-out 0s infinite`;
      }
    };

    applyEffAnim(targetNode);

    if (mergedEl.isMask && targetCanvas) {
      // Compare against targetEl (the original state object) — findMaskAbove
      // returns originals, so comparing against the mergedEl spread copy never
      // matched and the FX preview silently skipped masks.
      const imgEl = targetCanvas.elements.find(x => findMaskAbove(targetCanvas, x) === targetEl);
      if (imgEl) {
        const imgDom = document.querySelector(`.el[data-id="${imgEl.id}"]`);
        if (imgDom) {
          const maskCenterX = mergedEl.x + mergedEl.width / 2 - imgEl.x;
          const maskCenterY = mergedEl.y + mergedEl.height / 2 - imgEl.y;
          imgDom.style.transformOrigin = `${maskCenterX}px ${maskCenterY}px`;
          applyEffAnim(imgDom);
          const innerImg = imgDom.querySelector('img');
          if (innerImg) {
            innerImg.style.transformOrigin = `${maskCenterX}px ${maskCenterY}px`;
            applyInverseEffAnim(innerImg, imgEl);
          }
        }
      }
    }
  });
}

// getElementAnimationCSS() moved to render-runtime.js (shared with preview.html portal).

// getInverseElementAnimationCSS() moved to render-runtime.js (shared with preview.html portal).

// svgFillForCssColor() moved to render-runtime.js (shared with preview.html portal).

// ----- Mask clip-path helpers (v0.16.50) -------------------------------------
// Adflow used to mask an image via inline SVG `<mask>` + CSS `mask: url(#…)`.
// That works on the browser that saved the project but is browser-flaky for
// every other reader because CSS fragment-URL resolution against an SVG mask
// is the most brittle paint operation a browser has (Chromium nested-defs
// scope, Safari zero-size-SVG paint context, Firefox shorthand-not-
// propagating-to-mask-image, etc — all reproducible in the wild). The new
// system clips the image with CSS `clip-path` using INLINE shape functions
// (`inset()`, `ellipse()`, `polygon()`, `path()`) — no fragment URL, no SVG
// defs, no per-browser quirks. Same data model (`isMask: true` + shape
// geometry + image-below pairing), same visual result for the binary
// hard-edged clips Adflow actually uses.

function elementNode(el, canvasCtx) {
  const d = document.createElement('div');
  d.className = 'el';

  // Identify properties to color-code in outline mode
  let isDynamic = false;
  if (typeof dmFieldActive === 'function' && typeof dmFieldsForType === 'function') {
    isDynamic = dmFieldsForType(el.type).some(f => dmFieldActive(el, f));
  }
  const isAnimated = (el.animType && el.animType !== 'none') || (el.effectType && el.effectType !== 'none');

  if (isDynamic) d.classList.add('dynamic-el');
  if (isAnimated) d.classList.add('animated-el');

  if (isElHiddenNow(el)) d.style.display = 'none';
  // Mask layers are functionally invisible — their geometry only drives the
  // mask SVG below — but stay selectable in the editor so the user can move /
  // resize / animate them. In preview / export the wrapper is dropped entirely.
  const _isActiveMask = isActiveMask(el);
  if (_isActiveMask) {
    d.classList.add('el-mask');
    d.dataset.isMask = '1';
  }
  d.dataset.id = el.id;
  // Tag link-group membership so hovering a group row can highlight siblings directly.
  if (el.linkGroupId) d.dataset.linkGroup = el.linkGroupId;
  // Highlight (visual only) the linked siblings of the current selection — but not the
  // selected elements themselves, which already show a selection outline.
  if (el.linkGroupId && el.linkGroupId === _highlightGid && !(state.layerSelection && state.layerSelection.includes(el.id))) {
    d.classList.add('link-highlight');
    const lg = state.linkGroups && state.linkGroups[el.linkGroupId];
    if (lg && lg.liveLink) {
      d.classList.add('link-highlight-live');
    }
  }
  d.style.left = el.x + 'px';
  d.style.top = el.y + 'px';
  d.style.width = el.width + 'px';
  d.style.height = el.height + 'px';
  d.style.transform = `rotate(${el.rotation || 0}deg)`;
  // For shapes (rect/circle) and buttons, `opacity` is a *fill* opacity and gets
  // baked into a dedicated fill layer below — so the wrapper stays at full opacity
  // and stroke/text aren't dragged down with it. Other element types use the
  // wrapper-level opacity as a general dim.
  const isFillTypeWithStroke = el.type === 'rect' || el.type === 'circle' || el.type === 'button';
  if (!isFillTypeWithStroke) {
    d.style.opacity = el.opacity !== undefined ? el.opacity / 100 : 1;
  }
  if (state.tempTopDuringDrag && state.isDragging && state.layerSelection && state.layerSelection.includes(el.id)) {
    d.style.zIndex = '99999';
  }
  if (el.locked) d.style.pointerEvents = 'none';

  // Data-merge overlay: when a version is active, dynamic-flagged fields display the
  // active row's value (non-destructively — the element keeps its template default).
  const _dm = (typeof dmDisplay === 'function') ? dmDisplay(el) : {};
  const dText = _dm.text !== undefined ? _dm.text : el.text;
  const dColor = _dm.color !== undefined ? _dm.color : el.color;
  const dBg = _dm.bg !== undefined ? _dm.bg : el.bg;
  const dAssetId = _dm.assetId !== undefined ? _dm.assetId : el.assetId;

  const editing = state.editingElementId === el.id;
  if (editing) d.classList.add('editing');

  if (el.type === 'text') {
    d.classList.add('text');
    d.style.display = 'flex';
    d.style.flexDirection = 'column';
    const vAlignMap = { top: 'flex-start', middle: 'center', bottom: 'flex-end' };
    d.style.justifyContent = vAlignMap[el.verticalAlign || 'top'];
    
    const computedFontSize = el.autoSize ? calculateAutoSize(el, dText) : (el.fontSize || 14);

    if (editing) {
      const ed = document.createElement('div');
      ed.className = 'editable';
      ed.contentEditable = 'true';
      applyColorToText(ed, dColor);
      ed.style.fontSize = computedFontSize + 'px';
      ed.style.fontWeight = el.weight;
      ed.style.fontFamily = el.fontFamily || 'Arial';
      ed.style.lineHeight = getResolvedLineHeight(el);
      ed.style.letterSpacing = (el.letterSpacing || 0) + 'px';
      ed.style.textAlign = el.textAlign || 'left';
      ed.style.width = '100%';
      ed.style.outline = 'none';
      ed.style.whiteSpace = 'pre-wrap';
      ed.style.wordBreak = 'normal';
      ed.style.overflowWrap = 'normal';
      applyTextHyphens(ed, el);
      ed.innerText = dText;
      wireInlineEdit(ed, el, 'text');
      d.appendChild(ed);
    } else {
      // Multi-line static BG: inline span + `box-decoration-break: clone` and a
      // linear-gradient background so each wrapped line gets its own background
      // rectangle that hugs that line's content + padding. background-size
      // encodes horizontal coverage. The animated path (when animateBg + a typing
      // anim) takes over at hover-preview time via setupTextLineBgs(), which
      // measures the laid-out lines and stages per-line overlays.
      const textBlock = document.createElement('div');
      textBlock.style.textAlign = el.textAlign || 'left';
      textBlock.style.width = '100%';
      // Prevent the div's strut (inherited body font-size ~16px) from being taller
      // than the actual text content and pushing it downward. Match the span's values.
      textBlock.style.fontSize = computedFontSize + 'px';
      textBlock.style.lineHeight = getResolvedLineHeight(el);

      const span = document.createElement(el.htmlTag || 'span');
      span.innerText = displayTextFor(el, dText);
      applyColorToText(span, dColor);
      span.style.fontSize = computedFontSize + 'px';
      span.style.fontWeight = el.weight;
      span.style.fontFamily = el.fontFamily || 'Arial';
      span.style.lineHeight = getResolvedLineHeight(el);
      span.style.letterSpacing = (el.letterSpacing || 0) + 'px';
      span.style.wordBreak = 'normal';
      span.style.overflowWrap = 'normal';
      applyTextHyphens(span, el);

      if (el.hasBg) {
        const lr = el.bgPadL !== undefined ? el.bgPadL : 8;
        const tb = el.bgPadV !== undefined ? el.bgPadV : 4;
        const cov = el.bgCoverage !== undefined ? el.bgCoverage : 100;
        const opa = (el.bgOpacity !== undefined ? el.bgOpacity : 100) / 100;
        const bgRgba = hexToRgba(el.bg || '#000000', opa);
        span.style.display = 'inline';
        span.style.backgroundImage = `linear-gradient(${bgRgba}, ${bgRgba})`;
        span.style.backgroundRepeat = 'no-repeat';
        span.style.backgroundPosition = 'left center';
        span.style.backgroundSize = `${cov}% 100%`;
        span.style.padding = `${tb}px ${lr}px`;
        span.style.setProperty('box-decoration-break', 'clone');
        span.style.setProperty('-webkit-box-decoration-break', 'clone');
      }

      textBlock.appendChild(span);
      d.appendChild(textBlock);
    }
  } else if (el.type === 'rect') {
    d.classList.add('shape-rect');
    d.style.borderRadius = (el.radius || 0) + 'px';
    const fill = document.createElement('div');
    fill.style.cssText = `position:absolute;inset:0;background:${dColor};border-radius:${el.radius || 0}px;opacity:${(el.opacity !== undefined ? el.opacity : 100) / 100};pointer-events:none;`;
    d.appendChild(fill);
    const stroke = strokeOverlayNode(el);
    if (stroke) d.appendChild(stroke);
  } else if (el.type === 'circle') {
    d.classList.add('shape-circle');
    d.style.borderRadius = '50%';
    const fill = document.createElement('div');
    fill.style.cssText = `position:absolute;inset:0;background:${dColor};border-radius:50%;opacity:${(el.opacity !== undefined ? el.opacity : 100) / 100};pointer-events:none;`;
    d.appendChild(fill);
    const stroke = strokeOverlayNode(el);
    if (stroke) d.appendChild(stroke);
  } else if (el.type === 'pixel') {
    d.classList.add('shape-pixel');
    const fillOpacity = (el.opacity !== undefined ? el.opacity : 100) / 100;
    const fill = document.createElement('div');
    fill.style.cssText = `position:absolute;inset:0;opacity:${fillOpacity};pointer-events:none;`;
    // Gradient support for pixel shapes: SVG fill="" can't accept CSS
    // linear-gradient strings, so we materialise the gradient as an
    // inline <linearGradient> def and reference it via url(#id).
    const svgGrad = svgFillForCssColor(dColor, el.id);
    const pathFillAttr = svgGrad ? svgGrad.fillAttr : dColor;
    const defs = svgGrad ? svgGrad.defs : '';
    fill.innerHTML = `<svg viewBox="0 0 578.52 556.76" width="100%" height="100%" preserveAspectRatio="none">${defs}<path fill="${pathFillAttr}" d="M290.78,0h-74.15v60.23h-123.75v125.78H0v184.74h92.88v125.78h123.5v60.23h65.55c152.85,0,287.74-123.5,287.74-277.62S444.14,0,290.78,0"/></svg>`;
    d.appendChild(fill);
    const stroke = strokeOverlayNode(el);
    if (stroke) d.appendChild(stroke);
  } else if (el.type === 'line') {
    d.classList.add('shape-line');
    d.style.background = dColor;
  } else if (el.type === 'button') {
    d.classList.add('button');
    d.style.color = dColor;
    const computedFontSize = el.autoSize ? calculateAutoSize(el, dText) : (el.fontSize || 14);
    d.style.fontSize = computedFontSize + 'px';
    d.style.fontFamily = el.fontFamily || 'Arial';
    d.style.borderRadius = (el.radius || 0) + 'px';
    const paddingTB = el.paddingTB !== undefined ? el.paddingTB : 0;
    const paddingLR = el.paddingLR !== undefined ? el.paddingLR : 16;
    d.style.padding = `${paddingTB}px ${paddingLR}px`;
    d.style.display = 'flex';
    const vAlignMap = { top: 'flex-start', middle: 'center', bottom: 'flex-end' };
    d.style.alignItems = vAlignMap[el.verticalAlign || 'middle'];
    const alignMap = { left: 'flex-start', center: 'center', right: 'flex-end' };
    d.style.justifyContent = alignMap[el.textAlign || 'center'];
    d.style.textAlign = el.textAlign || 'center';
    // Fill goes on a dedicated absolute layer so its opacity is independent of
    // the text and the stroke overlay.
    const fill = document.createElement('div');
    fill.style.cssText = `position:absolute;inset:0;background:${dBg};border-radius:${el.radius || 0}px;opacity:${(el.opacity !== undefined ? el.opacity : 100) / 100};pointer-events:none;`;
    d.appendChild(fill);
    if (editing) {
      const ed = document.createElement('span');
      ed.className = 'editable';
      ed.contentEditable = 'true';
      applyColorToText(ed, dColor);
      ed.style.fontSize = computedFontSize + 'px';
      ed.style.fontFamily = el.fontFamily || 'Arial';
      ed.style.fontWeight = el.weight || '600';
      ed.style.letterSpacing = (el.letterSpacing || 0) + 'px';
      ed.style.outline = 'none';
      // override .editable defaults so we match the non-edit <span> layout —
      // the editable also needs an inline display so its content sizes to
      // the text rather than stretching to the wrapper's full width.
      ed.style.display = 'inline';
      ed.style.width = 'auto';
      ed.style.wordBreak = 'normal';
      if (el.wrapText) {
        ed.style.whiteSpace = 'normal';
        ed.style.maxWidth = '100%';
      }
      // position:relative makes the text stack above the absolute fill child,
      // since positioned elements paint after non-positioned ones by default.
      ed.style.position = 'relative';
      ed.innerText = dText;
      wireInlineEdit(ed, el, 'text');
      d.appendChild(ed);
    } else {
      const span = document.createElement('span');
      span.innerText = displayTextFor(el, dText);
      applyColorToText(span, dColor);
      span.style.fontWeight = el.weight || '600';
      span.style.letterSpacing = (el.letterSpacing || 0) + 'px';
      span.style.position = 'relative';
      if (el.wrapText) {
        span.style.wordBreak = 'normal';
        span.style.whiteSpace = 'normal';
        span.style.maxWidth = '100%';
      } else {
        span.style.whiteSpace = 'nowrap';
      }
      d.appendChild(span);
    }
    const stroke = strokeOverlayNode(el);
    if (stroke) d.appendChild(stroke);
  } else if (el.type === 'image') {
    d.classList.add('image');
    const holder = document.createElement('div');
    holder.style.width = '100%';
    holder.style.height = '100%';
    holder.style.borderRadius = (el.radius || 0) + 'px';
    holder.style.overflow = 'hidden';
    holder.style.position = 'relative';

    if (dAssetId) {
      const img = document.createElement('img');
      img.src = state.assets[dAssetId] || dAssetId;
      img.style.objectFit = el.objectFit || 'contain';
      img.style.width = '100%';
      img.style.height = '100%';
      holder.appendChild(img);
    } else {
      holder.style.background = 'repeating-linear-gradient(45deg, #1f2330, #1f2330 6px, #272c3a 6px, #272c3a 12px)';
      holder.style.display = 'flex';
      holder.style.alignItems = 'center';
      holder.style.justifyContent = 'center';
      holder.style.color = '#9aa1b6';
      holder.style.fontSize = '11px';
      holder.textContent = 'Drag image here';
    }
    d.appendChild(holder);
  }


  // Dimming elements not in isolated group
  if (state.isolatedGroupId) {
    if (el.groupId !== state.isolatedGroupId) {
      d.style.opacity = '0.3';
      d.style.pointerEvents = 'none';
    } else {
      d.style.zIndex = '1000'; // pop it to front visually
    }
  }

  // mouse interactions (drag, select)
  d.addEventListener('mousedown', (e) => onElementMouseDown(e, el, canvasCtx));

  d.addEventListener('dblclick', (e) => {
    e.stopPropagation();

    // Enter Isolation Mode if it's a group
    if (el.groupId && state.isolatedGroupId !== el.groupId) {
      state.isolatedGroupId = el.groupId;
      // Mask + image groups: when the dbl-click hits the IMAGE side of
      // the pair (which happens whenever the user clicks the visible
      // masked area — the mask shape's own children are visibility:
      // hidden, so hits often land on the image wrapper), re-route the
      // selection to the mask SHAPE. The shape's silhouette IS the
      // visible content the user is targeting, so selecting the image
      // and surfacing image props was confusing. The earlier symptom
      // was: outline shows the mask, properties panel shows the image.
      let targetEl = el;
      if (el.type === 'image' && typeof findMaskAbove === 'function') {
        const maskAbove = findMaskAbove(canvasCtx, el);
        if (maskAbove && maskAbove.isMask) targetEl = maskAbove;
      }
      state.layerSelection = [targetEl.id];
      state.selectedElementId = targetEl.id;
      render();
      return;
    }

    // Enter inline edit for text/button
    if (el.type === 'text' || el.type === 'button') {
      // Data lock: a dynamic text slot is read-only while locked — select but don't edit.
      if (state.dataMerge && state.dataMerge.locked && typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, 'text')) {
        state.activeCanvasId = canvasCtx.id;
        state.selectedElementId = el.id;
        state.layerSelection = [el.id];
        render(true);
        showCanvasNotification('This element is a dynamic slot and editing is locked.', {
          type: 'warning',
          button: {
            text: 'Unlock data edit',
            onClick: () => {
              state.dataMerge.locked = false;
              pushHistory();
              renderVersionSwitcher();
              render();
              showCanvasNotification('Data editing unlocked');
            }
          }
        });
        return;
      }
      state.activeCanvasId = canvasCtx.id;
      state.selectedElementId = el.id;
      state.editingElementId = el.id;
      renderNow();   // the setTimeout below focuses DOM this builds
      // focus and select content
      setTimeout(() => {
        const ed = workspaceEl.querySelector(`.el[data-id="${el.id}"] .editable`);
        if (ed) {
          ed.focus();
          const r = document.createRange();
          r.selectNodeContents(ed);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
        }
      }, 0);
    }
  });
  if (isElHiddenNow(el)) d.style.setProperty('display', 'none', 'important');

  // Mask layer: the shape's visible body is suppressed (fills, strokes etc.
  // already rendered above are hidden). The wrapper stays in the DOM so the
  // user can still select / move / resize the mask via the Layers panel —
  // when selected, the normal selection outline + handles appear.
  if (_isActiveMask) {
    Array.from(d.children).forEach(child => {
      if (child.style) child.style.visibility = 'hidden';
    });
  }

  // Image masking (v0.16.50 revamp): clip the image with CSS `clip-path`
  // using inline shape functions (`inset`, `ellipse`, `polygon`, `path`).
  // Replaces the old inline-SVG `<mask>` + `mask: url(#…)` approach which
  // was browser-flaky any time the file was opened on a browser other
  // than the one that saved it. See `buildMaskClipPath` for the full
  // rationale. Same data model, same visual result — every shape Adflow
  // supports (rect, circle, pixel) maps cleanly to a clip-path inline
  // shape, including non-zero rotation.
  if (el.type === 'image' && canvasCtx) {
    const maskAbove = findMaskAbove(canvasCtx, el);
    if (maskAbove) {
      const cp = buildMaskClipPath(maskAbove, el);
      d.style.setProperty('clip-path', cp);
      d.style.setProperty('-webkit-clip-path', cp);
    }
  }

  return d;
}

function wireInlineEdit(ed, el, key) {
  const isDyn = typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, key);
  const originalVal = isDyn ? (state.dataMerge.rows[state.dataMerge.activeVersion]?.[state.dataMerge.mappings[dmSlotKey(el) + '::' + key]] || '') : el[key];
  const originalWidth = el.width;

  const commit = () => {
    ed.removeEventListener('blur', commit);
    const isDynNow = typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, key);
    const newVal = ed.innerText;
    if (originalVal !== newVal) {
      if (isDynNow) {
        if (!state.dataMerge.locked) dmWriteCell(el, key, newVal);
      } else {
        el[key] = newVal;
      }
      if (el.linkGroupId) {
        const group = state.linkGroups?.[el.linkGroupId];
        if (group && group.liveLink) {
          state.canvases.forEach(c => {
            c.elements.forEach(targetEl => {
              if (targetEl.linkGroupId === el.linkGroupId && targetEl.id !== el.id) {
                applyLinkSync(el, targetEl, group);
              }
            });
          });
        }
      }
      pushHistory();
      if (typeof checkButtonFontSizeWarning === 'function') checkButtonFontSizeWarning(el);
    }
    state.editingElementId = null;
    state.commitRenderTimer = setTimeout(() => {
      state.commitRenderTimer = null;
      render(true);
    }, 0);
  };
  const cancel = () => {
    ed.removeEventListener('blur', commit);
    const isDynNow = typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, key);
    if (!isDynNow) {
      el[key] = originalVal;
      if (el.type === 'button' && el.autoHug) {
        el.width = originalWidth;
      }
    }
    state.editingElementId = null;
    render();
  };
  ed.addEventListener('blur', commit);
  ed.addEventListener('keydown', (e) => {
    e.stopPropagation(); // don't fire global shortcuts while typing
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  ed.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.originalEvent || e).clipboardData.getData('text/plain');
    if (document.queryCommandSupported('insertText')) {
      document.execCommand('insertText', false, text);
    } else {
      const selection = window.getSelection();
      if (!selection.rangeCount) return;
      selection.deleteFromDocument();
      const range = selection.getRangeAt(0);
      const textNode = document.createTextNode(text);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.setEndAfter(textNode);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  });
  ed.addEventListener('input', () => {
    // A field that is a dynamic slot must never write the template here: when unlocked
    // the cell write happens on commit; when locked it's read-only (write nothing).
    const isDyn = typeof dmIsDynamicEditable === 'function' && dmIsDynamicEditable(el, key);
    if (!isDyn) el[key] = ed.innerText;
    if (el.type === 'button' && el.autoHug) {
      const probe = isDyn ? Object.assign({}, el, { text: ed.innerText }) : el;
      el.width = measureButtonWidth(probe);
      const wrapper = ed.closest('.el');
      if (wrapper) wrapper.style.width = el.width + 'px';
    }
    if (el.type === 'text' && el.autoSize) {
      const probe = isDyn ? Object.assign({}, el, { text: ed.innerText }) : el;
      const size = calculateAutoSize(probe, ed.innerText);
      ed.style.fontSize = size + 'px';
      const sizeInput = propsEl.querySelector('[data-k="fontSize"]');
      if (sizeInput) sizeInput.value = size;
    }
    if (el.type === 'button' && el.autoSize) {
      const probe = isDyn ? Object.assign({}, el, { text: ed.innerText }) : el;
      const size = calculateAutoSize(probe, ed.innerText);
      ed.style.fontSize = size + 'px';
      const sizeInput = propsEl.querySelector('[data-k="fontSize"]');
      if (sizeInput) sizeInput.value = size;
      if (size < 6) {
        showCanvasNotification('Text size will be unreadable', { type: 'warning' });
      }
    }
  });
  // don't let mouse-drag inside the editor move the element
  ed.addEventListener('mousedown', (e) => e.stopPropagation());
}

function createBadge(el) {
  const _isDynSlot = !!(el.dynamic && Object.keys(el.dynamic).some(k => el.dynamic[k])) ||
    (typeof dmFieldActive === 'function' && dmFieldsForType(el.type).some(f => dmFieldActive(el, f)));
  if (_isDynSlot || el.linkGroupId) {
    const badge = document.createElement('div');
    badge.className = 'dm-badge';
    let icons = '';
    if (el.linkGroupId) {
      // Filled chain glyph so it matches the bolt's solid silhouette (same visual weight).
      icons += '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>';
    }
    if (_isDynSlot) {
      icons += '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
    }
    badge.innerHTML = icons;
    return badge;
  }
  return null;
}

function multiSelectionOverlay(elements, isGroup = false) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  elements.forEach(el => {
    if (el.x < minX) minX = el.x;
    if (el.y < minY) minY = el.y;
    if (el.x + el.width > maxX) maxX = el.x + el.width;
    if (el.y + el.height > maxY) maxY = el.y + el.height;
  });

  const w = document.createElement('div');
  w.className = 'selection-outline multi';
  if (isGroup) w.classList.add('group');
  w.style.left = (minX - 1.5) + 'px';
  w.style.top = (minY - 1.5) + 'px';
  w.style.width = (maxX - minX + 3) + 'px';
  w.style.height = (maxY - minY + 3) + 'px';
  if (isGroup) w.style.borderColor = '#ffab00';

  if (isGroup) {
    elements.forEach(el => {
      const childBox = document.createElement('div');
      childBox.style.position = 'absolute';
      childBox.style.left = (el.x - minX) + 'px';
      childBox.style.top = (el.y - minY) + 'px';
      childBox.style.width = el.width + 'px';
      childBox.style.height = el.height + 'px';
      childBox.style.border = 'calc(1px / var(--z, 1)) solid rgba(255, 171, 0, 0.3)';
      childBox.style.pointerEvents = 'none';
      w.appendChild(childBox);
    });
  }

  // Draw badges for elements inside the multi-selection outline.
  // Using static badge wrappers positioned relative to the outer bounding box.
  elements.forEach(el => {
    const badge = createBadge(el);
    if (badge) {
      const badgeWrapper = document.createElement('div');
      badgeWrapper.style.position = 'absolute';
      badgeWrapper.style.left = (el.x - minX) + 'px';
      badgeWrapper.style.top = (el.y - minY) + 'px';
      badgeWrapper.style.width = el.width + 'px';
      badgeWrapper.style.height = el.height + 'px';
      badgeWrapper.style.transform = `rotate(${el.rotation || 0}deg)`;
      badgeWrapper.style.pointerEvents = 'none';
      badgeWrapper.appendChild(badge);
      w.appendChild(badgeWrapper);
    }
  });

  ['top', 'right', 'bottom', 'left'].forEach(edge => {
    const eDiv = document.createElement('div');
    eDiv.className = 'selection-edge ' + edge;
    eDiv.style.position = 'absolute';
    eDiv.style.pointerEvents = 'all';
    eDiv.style.cursor = 'move';
    eDiv.style.backgroundColor = 'rgba(0,0,0,0)';
    if (edge === 'top') {
      eDiv.style.top = 'calc(-4px / var(--z, 1))';
      eDiv.style.left = '0';
      eDiv.style.width = '100%';
      eDiv.style.height = 'calc(8px / var(--z, 1))';
    } else if (edge === 'bottom') {
      eDiv.style.bottom = 'calc(-4px / var(--z, 1))';
      eDiv.style.left = '0';
      eDiv.style.width = '100%';
      eDiv.style.height = 'calc(8px / var(--z, 1))';
    } else if (edge === 'left') {
      eDiv.style.top = '0';
      eDiv.style.left = 'calc(-4px / var(--z, 1))';
      eDiv.style.width = 'calc(8px / var(--z, 1))';
      eDiv.style.height = '100%';
    } else if (edge === 'right') {
      eDiv.style.top = '0';
      eDiv.style.right = 'calc(-4px / var(--z, 1))';
      eDiv.style.width = 'calc(8px / var(--z, 1))';
      eDiv.style.height = '100%';
    }
    eDiv.addEventListener('mousedown', (e) => {
      onElementMouseDown(e, elements[0], getActiveCanvas());
    });
    w.appendChild(eDiv);
  });

  ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(corner => {
    const h = document.createElement('div');
    h.className = 'handle ' + corner;
    h.addEventListener('mousedown', (e) => onMultiResizeMouseDown(e, elements, { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, corner));
    w.appendChild(h);
  });
  const rot = document.createElement('div');
  rot.className = 'handle rot';
  rot.addEventListener('mousedown', (e) => onMultiRotateMouseDown(e, elements, { x: minX, y: minY, w: maxX - minX, h: maxY - minY }));
  w.appendChild(rot);
  return w;
}

// Safezone overlay: a faint cyan rect inset from the canvas edges + a centerpoint
// crosshair. Inset is a percentage of the smaller canvas dimension. Skinny smaller
// banners (160×600, 728×90) get a slightly larger factor — at 5% they end up with
// barely-visible margins, but bumping them to 8% keeps the safezone readable without
// affecting larger formats like 970×250.
function safezoneOverlay(c) {
  const w = document.createElement('div');
  w.className = 'safezone-overlay';
  const minDim = Math.min(c.width, c.height);
  const aspect = Math.max(c.width, c.height) / minDim;
  const standardFactor = (state.safezoneStandard !== undefined ? state.safezoneStandard : 5) / 100;
  const narrowFactor = (state.safezoneNarrow !== undefined ? state.safezoneNarrow : 8) / 100;
  const factor = (minDim < 200 && aspect > 3) ? narrowFactor : standardFactor;
  const inset = Math.max(4, Math.round(minDim * factor));
  w.style.left = inset + 'px';
  w.style.top = inset + 'px';
  w.style.width = (c.width - inset * 2) + 'px';
  w.style.height = (c.height - inset * 2) + 'px';
  const cross = document.createElement('div');
  cross.className = 'safezone-cross';
  w.appendChild(cross);
  return w;
}

function isolatedGroupOverlay(elements) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  elements.forEach(el => {
    if (el.x < minX) minX = el.x;
    if (el.y < minY) minY = el.y;
    if (el.x + el.width > maxX) maxX = el.x + el.width;
    if (el.y + el.height > maxY) maxY = el.y + el.height;
  });

  const w = document.createElement('div');
  w.className = 'selection-outline isolated';
  w.style.left = (minX - 1.5) + 'px';
  w.style.top = (minY - 1.5) + 'px';
  w.style.width = (maxX - minX + 3) + 'px';
  w.style.height = (maxY - minY + 3) + 'px';
  w.style.border = 'calc(1.5px / var(--z, 1)) solid rgba(255, 171, 0, 0.4)';
  w.style.pointerEvents = 'none';
  return w;
}

// Move FX position preview (el.panGhost, the "Preview position" switch in Animation FX): a faint copy of
// the layer drawn at the point the Move handle sets, as the layer will look when
// it is there, so it can be lined up with other layers. Editor chrome only — it
// lives in this overlay, which previews and exports never build, and the layer's
// export ignores panGhost.
//
// Which end of the move that point is depends on Towards target, and so does how
// the layer looks there (the keyframes in getPanCurveKeyframes: rotation offset
// fades out over the move, target zoom grows in):
//   Towards target ON   the layer travels TO the point → the ghost is the END:
//                       full target zoom, rotation offset already gone.
//   Towards target OFF  the layer starts AT the point → the ghost is the START:
//                       rotation offset applied, zoom still 100%.
// look (optional, multi-segment): { r, s } — the exact rotation offset and zoom
// the layer has at the waypoint the ghost marks, overriding the two cases above.
function buildMoveGhost(el, c, towards, look) {
  let node;
  try { node = elementNode(el, c).cloneNode(true); } catch (e) { return null; }
  // A copy, not the layer: drop every id so nothing finds it as the layer, and
  // make it unclickable throughout so hit-testing passes straight through it.
  [node, ...node.querySelectorAll('*')].forEach(n => {
    n.removeAttribute('data-id');
    n.removeAttribute('id');
    n.removeAttribute('contenteditable');
    n.style.pointerEvents = 'none';
    n.style.animation = 'none';
  });
  node.querySelectorAll('[class*="handle"], .selection-outline').forEach(h => h.remove());
  node.classList.remove('selected', 'animated-el', 'dynamic-el', 'link-highlight', 'link-highlight-live');
  node.classList.add('move-fx-ghost');
  node.style.display = '';
  node.style.opacity = '0.4';
  node.style.outline = '1px dashed var(--accent-base)';
  node.style.outlineOffset = '0';
  if (look) {
    if (Math.abs(look.s - 1) > 0.0001) node.style.scale = String(Number(look.s.toFixed(4)));
    if (Math.abs(look.r) > 0.05) node.style.rotate = look.r.toFixed(1) + 'deg';
    return node;
  }
  const rot = el.panRotate || 0;
  const zoom = (typeof panZoomFactor === 'function') ? panZoomFactor(el) : 1;
  if (towards) { if (zoom !== 1) node.style.scale = String(zoom); }
  else if (rot) node.style.rotate = rot + 'deg';
  return node;
}

// Which waypoint of a multi-segment Move is selected (canvas handle ↔ panel row).
let panSegSelection = { elId: null, idx: -1 };
function panSelectedSegIndex(el) {
  const n = panSegments(el).length;
  if (panSegSelection.elId === el.id && panSegSelection.idx >= 0 && panSegSelection.idx < n) return panSegSelection.idx;
  return n - 1;
}

// Canvas guide for a multi-segment Move: dashed path through every waypoint,
// a hollow ring at the layout position, numbered draggable handles, and the
// optional position preview at the selected waypoint.
function moveGuideOverlayMulti(el, c) {
  const container = document.createElement('div');
  container.className = 'move-guide-overlay';
  // Above the selection outline (z 999999): a waypoint often lands on a resize
  // handle, and the waypoint must win so it can still be grabbed and read.
  container.style.cssText = 'position:absolute; inset:0; pointer-events:none; z-index:1000000;';
  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;
  const towards = !!el.panTowards;
  const SVGNS = 'http://www.w3.org/2000/svg';

  const svg = document.createElementNS(SVGNS, 'svg');
  svg.style.cssText = 'position:absolute; inset:0; width:100%; height:100%; pointer-events:none; overflow:visible;';
  const markerId = `pan-arrow-${el.id}`;
  svg.innerHTML = `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--accent-base)"/></marker></defs>`;
  const path = document.createElementNS(SVGNS, 'path');
  path.setAttribute('stroke', 'var(--accent-base)');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-dasharray', '4,4');
  path.setAttribute('fill', 'none');
  path.setAttribute('class', 'move-guide-path-anim');
  path.setAttribute('marker-end', `url(#${markerId})`);
  svg.appendChild(path);
  container.appendChild(svg);

  const absPts = () => panPathPoints(el).map(p => ({ x: cx + p.x, y: cy + p.y }));
  const drawPath = () => {
    const pts = absPts();
    path.setAttribute('d', pts.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' '));
  };
  drawPath();

  // The layout position: where the move starts (Towards ON) or lands (OFF).
  const anchor = document.createElement('div');
  anchor.className = 'move-guide-anchor';
  anchor.style.cssText = `position:absolute; left:${cx}px; top:${cy}px; width:10px; height:10px; border-radius:50%; border:2px solid var(--accent-base); background:var(--bg-panel, #fff); transform:translate(-50%,-50%); pointer-events:none;`;
  anchor.title = towards ? 'Layout position — the move starts here' : 'Layout position — the move ends here';
  container.appendChild(anchor);

  // Position preview at the selected waypoint.
  const selIdx = panSelectedSegIndex(el);
  let ghost = null;
  // The step's own look at its waypoint (scale and rotation; the copy keeps
  // its fixed faint opacity so it stays readable).
  const lookAt = (i) => {
    const s = panSegments(el)[i];
    return { r: s.r, s: s.s / 100 };
  };
  if (el.panGhost) {
    ghost = buildMoveGhost(el, c, towards, lookAt(selIdx));
    if (ghost) {
      const s = panSegments(el)[selIdx];
      ghost.style.left = (el.x + s.x) + 'px';
      ghost.style.top = (el.y + s.y) + 'px';
      ghost.title = `Waypoint ${selIdx + 1} — position preview, editor only`;
      container.insertBefore(ghost, svg);
    }
  }

  panSegments(el).forEach((seg, i) => {
    const h = document.createElement('div');
    h.className = 'move-guide-handle move-guide-seg-handle' + (i === selIdx ? ' is-selected' : '');
    h.dataset.seg = String(i);
    h.textContent = String(i + 1);
    h.style.left = (cx + seg.x) + 'px';
    h.style.top = (cy + seg.y) + 'px';
    h.title = `Waypoint ${i + 1} — drag to move it (Shift snaps the angle). Click to edit its segment in the panel.`;
    h.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const z = state.zoom || 1;
      const canvasRect = e.target.closest('.canvas').getBoundingClientRect();
      const before = JSON.stringify(el.panSegments);
      let moved = false;
      // The point before this one in travel order (for Shift angle snapping).
      const travelIdx = towards ? i + 1 : i;
      const onMove = (ev) => {
        let nx = Math.round((ev.clientX - canvasRect.left) / z - cx);
        let ny = Math.round((ev.clientY - canvasRect.top) / z - cy);
        if (ev.shiftKey && travelIdx > 0) {
          const prev = panPathPoints(el)[travelIdx - 1];
          const dx = nx - prev.x, dy = ny - prev.y;
          const dist = Math.hypot(dx, dy);
          const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          nx = Math.round(prev.x + dist * Math.cos(ang));
          ny = Math.round(prev.y + dist * Math.sin(ang));
        }
        moved = true;
        const segs = panSegments(el);
        segs[i] = { ...segs[i], x: nx, y: ny };
        el.panSegments = segs;
        if (i === 0) { el.panFromX = nx; el.panFromY = ny; }
        h.style.left = (cx + nx) + 'px';
        h.style.top = (cy + ny) + 'px';
        drawPath();
        if (ghost && i === selIdx) { ghost.style.left = (el.x + nx) + 'px'; ghost.style.top = (el.y + ny) + 'px'; }
        const xi = document.getElementById(`prop-pan-seg-x-${i}`);
        const yi = document.getElementById(`prop-pan-seg-y-${i}`);
        if (xi) xi.value = nx;
        if (yi) yi.value = ny;
        startEffectPreview(el);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        panSegSelection = { elId: el.id, idx: i };
        if (typeof panSegOpenStep === 'function') panSegOpenStep(el, i);   // expand its card in the panel
        if (moved && JSON.stringify(el.panSegments) !== before) pushHistory();
        renderProps();
        render(true);
        if (moved) startEffectPreview(el);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    container.appendChild(h);
  });
  return container;
}

function moveGuideOverlay(el, c) {
  if (panMultiActive(el)) return moveGuideOverlayMulti(el, c);
  const container = document.createElement('div');
  container.className = 'move-guide-overlay';
  container.style.position = 'absolute';
  container.style.inset = '0';
  container.style.pointerEvents = 'none';
  container.style.zIndex = '9998';

  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;

  // Initialize or fallback to old panDist/panDir if undefined:
  if (el.panFromX === undefined && el.panFromY === undefined) {
    const dist = el.panDist !== undefined ? el.panDist : 50;
    if (el.panDir === 'L') { el.panFromX = dist; el.panFromY = 0; }
    else if (el.panDir === 'R') { el.panFromX = -dist; el.panFromY = 0; }
    else if (el.panDir === 'U') { el.panFromX = 0; el.panFromY = dist; }
    else if (el.panDir === 'D') { el.panFromX = 0; el.panFromY = -dist; }
    else { el.panFromX = 0; el.panFromY = -50; }
  }

  const dx = el.panFromX;
  const dy = el.panFromY;
  const px = cx + dx;
  const py = cy + dy;

  // 1. Create SVG path (straight line since Curve inputs are removed)
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.style.position = 'absolute';
  svg.style.inset = '0';
  svg.style.width = '100%';
  svg.style.height = '100%';
  svg.style.pointerEvents = 'none';

  const towards = !!el.panTowards;
  const xStart = towards ? cx : px;
  const yStart = towards ? cy : py;
  const xEnd = towards ? px : cx;
  const yEnd = towards ? py : cy;
  const xMid = (xStart + xEnd) / 2;
  const yMid = (yStart + yEnd) / 2;
  const angleRad = Math.atan2(yEnd - yStart, xEnd - xStart);
  const angleDeg = angleRad * 180 / Math.PI;

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', `M ${xStart} ${yStart} L ${xEnd} ${yEnd}`);
  path.setAttribute('stroke', 'var(--accent-base)');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-dasharray', '4,4');
  path.setAttribute('fill', 'none');
  path.setAttribute('class', 'move-guide-path-anim');

  svg.appendChild(path);
  container.appendChild(svg);

  // Ghost of the layer at the handle point (under the guide line and handle).
  const ghost = el.panGhost ? buildMoveGhost(el, c, towards) : null;
  const placeGhost = (gdx, gdy) => {
    if (!ghost) return;
    ghost.style.left = (el.x + gdx) + 'px';
    ghost.style.top = (el.y + gdy) + 'px';
  };
  if (ghost) {
    ghost.title = towards ? 'Where the move ends — position preview, editor only' : 'Where the move starts — position preview, editor only';
    placeGhost(dx, dy);
    container.insertBefore(ghost, svg);
  }

  // 2. Create start circle handle
  const handle = document.createElement('div');
  handle.className = 'move-guide-handle';
  handle.style.position = 'absolute';
  handle.style.left = px + 'px';
  handle.style.top = py + 'px';
  handle.style.width = '12px';
  handle.style.height = '12px';
  handle.style.borderRadius = '50%';
  handle.style.background = 'var(--accent-base)';
  handle.style.border = '2px solid var(--text-bright)';
  handle.style.transform = 'translate(-50%, -50%)';
  handle.style.cursor = 'move';
  handle.style.pointerEvents = 'all';
  handle.style.boxShadow = '0 2px 6px rgba(0,0,0,0.5)';
  handle.title = towards
    ? 'Drag to change target location for Move effect'
    : 'Drag to change starting location for Move effect';

  // 3. Add drag listeners for start handle
  handle.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const z = state.zoom || 1;
    const canvasDom = e.target.closest('.canvas');
    const canvasRect = canvasDom.getBoundingClientRect();
    const startDx = el.panFromX;
    const startDy = el.panFromY;

    const onMove = (ev) => {
      const mouseCanvasX = (ev.clientX - canvasRect.left) / z;
      const mouseCanvasY = (ev.clientY - canvasRect.top) / z;
      let newDx = Math.round(mouseCanvasX - cx);
      let newDy = Math.round(mouseCanvasY - cy);

      if (ev.shiftKey) {
        const dist = Math.hypot(newDx, newDy);
        let ang = Math.atan2(newDy, newDx);
        const snapStep = Math.PI / 4; // 45 degrees
        ang = Math.round(ang / snapStep) * snapStep;
        newDx = Math.round(dist * Math.cos(ang));
        newDy = Math.round(dist * Math.sin(ang));
      }

      el.panFromX = newDx;
      el.panFromY = newDy;

      const px = cx + newDx;
      const py = cy + newDy;

      // Update SVG path
      const xStart = towards ? cx : px;
      const yStart = towards ? cy : py;
      const xEnd = towards ? px : cx;
      const yEnd = towards ? py : cy;

      path.setAttribute('d', `M ${xStart} ${yStart} L ${xEnd} ${yEnd}`);

      // Update handle position, and the ghost with it
      handle.style.left = px + 'px';
      handle.style.top = py + 'px';
      placeGhost(newDx, newDy);

      // Update input elements in Sidebar if they are visible
      const fromXInput = document.getElementById('prop-pan-from-x');
      const fromYInput = document.getElementById('prop-pan-from-y');
      if (fromXInput) fromXInput.value = newDx;
      if (fromYInput) fromYInput.value = newDy;

      // Trigger temporary preview update during drag
      startEffectPreview(el);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (el.panFromX !== startDx || el.panFromY !== startDy) {
        pushHistory();
        renderProps();
      }
      render(true);
      startEffectPreview(el);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  container.appendChild(handle);
  return container;
}

function findElementById(id) {
  for (const c of state.canvases) {
    const found = c.elements.find(e => e.id === id);
    if (found) return { element: found, canvas: c };
  }
  return null;
}

function placeholderOverlay(el) {
  const w = document.createElement('div');
  w.className = 'placeholder-highlight-overlay';
  w.style.position = 'absolute';
  w.style.left = (el.x - 2) + 'px';
  w.style.top = (el.y - 2) + 'px';
  w.style.width = (el.width + 4) + 'px';
  w.style.height = (el.height + 4) + 'px';
  w.style.transform = `rotate(${el.rotation || 0}deg)`;
  w.style.pointerEvents = 'none';
  w.style.zIndex = '99999';

  const hint = document.createElement('div');
  hint.className = 'placeholder-hint-text';
  hint.textContent = 'Drop to replace image';
  w.appendChild(hint);

  return w;
}

function createAssetDragImage(asset) {
  const src = asset.elements || [];
  if (src.length === 0) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  src.forEach(e => {
    minX = Math.min(minX, e.x); minY = Math.min(minY, e.y);
    maxX = Math.max(maxX, e.x + e.width); maxY = Math.max(maxY, e.y + e.height);
  });
  const bw = maxX - minX, bh = maxY - minY;

  const padding = 4;
  const canvas = document.createElement('canvas');
  canvas.width = bw + padding * 2;
  canvas.height = bh + padding * 2;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  let accentColor = '#7c5cff';
  const computedStyle = getComputedStyle(document.documentElement);
  const accentVal = computedStyle.getPropertyValue('--accent-base').trim();
  if (accentVal) accentColor = accentVal;

  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 4]);

  const offX = padding - minX;
  const offY = padding - minY;

  src.forEach(e => {
    ctx.save();
    const cx = e.x + offX + e.width / 2;
    const cy = e.y + offY + e.height / 2;
    ctx.translate(cx, cy);
    ctx.rotate(((e.rotation || 0) * Math.PI) / 180);
    ctx.beginPath();
    const w = e.width;
    const h = e.height;
    if (e.type === 'circle') {
      const r = Math.min(w, h) / 2;
      ctx.arc(0, 0, r, 0, Math.PI * 2);
    } else {
      const rad = e.radius || 0;
      if (rad > 0 && typeof ctx.roundRect === 'function') {
        ctx.roundRect(-w / 2, -h / 2, w, h, rad);
      } else {
        ctx.rect(-w / 2, -h / 2, w, h);
      }
    }
    ctx.stroke();
    ctx.restore();
  });

  return {
    canvas,
    offsetX: bw / 2 + padding,
    offsetY: bh / 2 + padding
  };
}

function selectionOverlay(el) {
  const w = document.createElement('div');
  w.className = 'selection-outline';
  w.style.left = (el.x - 1.5) + 'px';
  w.style.top = (el.y - 1.5) + 'px';
  w.style.width = (el.width + 3) + 'px';
  w.style.height = (el.height + 3) + 'px';
  w.style.transform = `rotate(${el.rotation || 0}deg)`;

  // A line is a stroke, not a box: 2 endpoint handles (drag to change length/angle),
  // the standard rotation handle, and a distinct thickness handle opposite it.
  if (el.type === 'line') {
    ['w', 'e'].forEach(end => {
      const h = document.createElement('div');
      h.className = 'handle ' + end;
      h.style.cursor = 'move';
      h.addEventListener('mousedown', (e) => onLineEndpointMouseDown(e, el, end));
      w.appendChild(h);
    });
    const rotL = document.createElement('div');
    rotL.className = 'handle rot';
    rotL.addEventListener('mousedown', (e) => onRotateMouseDown(e, el));
    w.appendChild(rotL);
    const thick = document.createElement('div');
    thick.className = 'handle thickness';
    thick.title = 'Drag to change line thickness';
    thick.style.cssText = 'bottom:calc(-20px / var(--z, 1));left:50%;transform:translateX(-50%);border-radius:50%;background:#10b981;cursor:ns-resize;';
    thick.addEventListener('mousedown', (e) => onLineThicknessMouseDown(e, el));
    w.appendChild(thick);
    const lineBadge = createBadge(el);
    if (lineBadge) w.appendChild(lineBadge);
    return w;
  }

  ['top', 'right', 'bottom', 'left'].forEach(edge => {
    const eDiv = document.createElement('div');
    eDiv.className = 'selection-edge ' + edge;
    eDiv.style.position = 'absolute';
    eDiv.style.pointerEvents = 'all';
    eDiv.style.cursor = 'move';
    eDiv.style.backgroundColor = 'rgba(0,0,0,0)';
    if (edge === 'top') {
      eDiv.style.top = 'calc(-4px / var(--z, 1))';
      eDiv.style.left = '0';
      eDiv.style.width = '100%';
      eDiv.style.height = 'calc(8px / var(--z, 1))';
    } else if (edge === 'bottom') {
      eDiv.style.bottom = 'calc(-4px / var(--z, 1))';
      eDiv.style.left = '0';
      eDiv.style.width = '100%';
      eDiv.style.height = 'calc(8px / var(--z, 1))';
    } else if (edge === 'left') {
      eDiv.style.top = '0';
      eDiv.style.left = 'calc(-4px / var(--z, 1))';
      eDiv.style.width = 'calc(8px / var(--z, 1))';
      eDiv.style.height = '100%';
    } else if (edge === 'right') {
      eDiv.style.top = '0';
      eDiv.style.right = 'calc(-4px / var(--z, 1))';
      eDiv.style.width = 'calc(8px / var(--z, 1))';
      eDiv.style.height = '100%';
    }
    eDiv.addEventListener('mousedown', (e) => {
      onElementMouseDown(e, el, getActiveCanvas());
    });
    w.appendChild(eDiv);
  });

  const baseAngles = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 };
  const cursors = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'];

  ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(corner => {
    const h = document.createElement('div');
    h.className = 'handle ' + corner;
    
    // Calculate rotated cursor style
    const rotation = el.rotation || 0;
    const baseAngle = baseAngles[corner];
    const finalAngle = (baseAngle + rotation) % 360;
    const normalizedAngle = (finalAngle + 360) % 180;
    const index = Math.round(normalizedAngle / 45) % 4;
    h.style.cursor = cursors[index];

    h.addEventListener('mousedown', (e) => onResizeMouseDown(e, el, corner));
    w.appendChild(h);
  });
  const rot = document.createElement('div');
  rot.className = 'handle rot';
  rot.addEventListener('mousedown', (e) => onRotateMouseDown(e, el));
  w.appendChild(rot);

  if (['rect', 'button', 'image'].includes(el.type)) {
    const radHandle = document.createElement('div');
    radHandle.className = 'handle radius';
    radHandle.title = 'Corner Radius';
    const r = Math.min(el.radius || 0, el.width / 2, el.height / 2);
    radHandle.style.left = `calc(${r}px + 4px / var(--z, 1))`;
    radHandle.style.top = `calc(${r}px + 4px / var(--z, 1))`;
    radHandle.addEventListener('mousedown', (e) => onRadiusMouseDown(e, el));
    w.appendChild(radHandle);
  }

  // Draw badge for single element selection outline
  const badge = createBadge(el);
  if (badge) {
    w.appendChild(badge);
  }

  return w;
}

function onRadiusMouseDown(e, el) {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const startY = e.clientY;
  const startRadius = el.radius || 0;
  const z = state.zoom || 1;
  const maxR = Math.min(el.width, el.height) / 2;

  function move(me) {
    const dx = (me.clientX - startX) / z;
    const dy = (me.clientY - startY) / z;
    const delta = (dx + dy) / 2;
    let newR = Math.round(startRadius + delta);
    newR = Math.max(0, Math.min(maxR, newR));
    el.radius = newR;
    render();
  }
  function up() {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    pushHistory();
  }
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

// Line endpoint drag — the grabbed end follows the cursor while the opposite end
// stays pinned, so length (width) and angle (rotation) both update from the two
// points. Dragging mostly sideways changes length; up/down rotates the line.
function onLineEndpointMouseDown(e, el, end) {
  if (isSpaceDown) return;
  e.stopPropagation();
  e.preventDefault();
  const z = state.zoom || 1;
  const canvasRect = e.target.closest('.canvas').getBoundingClientRect();
  const o = { x: el.x, y: el.y, w: el.width, h: el.height, rot: el.rotation || 0 };
  const rad = o.rot * Math.PI / 180;
  const dir = { x: Math.cos(rad), y: Math.sin(rad) };
  const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
  // The endpoint that stays put while the other follows the cursor.
  const anchor = (end === 'e')
    ? { x: cx - (o.w / 2) * dir.x, y: cy - (o.w / 2) * dir.y }
    : { x: cx + (o.w / 2) * dir.x, y: cy + (o.w / 2) * dir.y };

  const onMove = (ev) => {
    const px = (ev.clientX - canvasRect.left) / z;
    const py = (ev.clientY - canvasRect.top) / z;
    let len = Math.hypot(px - anchor.x, py - anchor.y);
    if (len < 4) len = 4;
    // Axis angle is always measured left-end -> right-end.
    let ang = Math.atan2(py - anchor.y, px - anchor.x);
    if (end === 'w') ang += Math.PI;
    if (ev.shiftKey) ang = Math.round(ang * 180 / Math.PI / 15) * 15 * Math.PI / 180;
    const nd = { x: Math.cos(ang), y: Math.sin(ang) };
    const sign = (end === 'e') ? 1 : -1;
    const ncx = anchor.x + sign * (len / 2) * nd.x;
    const ncy = anchor.y + sign * (len / 2) * nd.y;
    el.width = Math.round(len);
    el.rotation = ((Math.round(ang * 180 / Math.PI) % 360) + 360) % 360;
    el.x = Math.round(ncx - el.width / 2);
    el.y = Math.round(ncy - o.h / 2);
    render();
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (el.width !== o.w || el.rotation !== o.rot || el.x !== o.x || el.y !== o.y) pushHistory();
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

// Line thickness drag — the bottom handle grows/shrinks `height` symmetrically
// around the line's center, so the stroke thickens in place.
function onLineThicknessMouseDown(e, el) {
  if (isSpaceDown) return;
  e.stopPropagation();
  e.preventDefault();
  const z = state.zoom || 1;
  const startX = e.clientX, startY = e.clientY;
  const o = { h: el.height };
  const cyFixed = el.y + el.height / 2;
  const rad = (el.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(-rad), sin = Math.sin(-rad);

  const onMove = (ev) => {
    const dx = (ev.clientX - startX) / z;
    const dy = (ev.clientY - startY) / z;
    const ldy = dx * sin + dy * cos;            // perpendicular (local-y) drag
    const nh = Math.max(1, Math.round(o.h + 2 * ldy));
    el.height = nh;
    el.y = Math.round(cyFixed - nh / 2);
    render();
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (el.height !== o.h) pushHistory();
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

