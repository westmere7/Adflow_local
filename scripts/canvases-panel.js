// Left panel — Canvases list
// ============================================================================
function renderCanvasesList() {
  const esc = (s) => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  canvasesListEl.innerHTML = '';
  const groupIds = canvasGroupIds();
  state.canvases.forEach((c, index) => {
    const div = document.createElement('div');
    div.className = 'canvas-item' + (c.id === state.activeCanvasId ? ' active' : '')
      + (groupIds.length > 1 && groupIds.includes(c.id) ? ' canvas-selected' : '');
    div.dataset.canvasId = c.id;

    let sizeHtml = '';
    let warnHtml = '';
    
    const hasSelection = c.id === state.activeCanvasId && state.layerSelection && state.layerSelection.length > 0;

    if (c._valKb) {
      const color = (c._valErrors && c._valErrors.length > 0) ? '#ef4444' : '#10b981';
      if (hasSelection) {
        let combinedSize = 0;
        c.elements.forEach(el => {
          if (state.layerSelection.includes(el.id)) {
            combinedSize += getElementSizeKB(el);
          }
        });
        sizeHtml = `
          <span id="val-size-${c.id}" style="font-size:10px; font-weight:bold; display:inline-flex; align-items:center; transition: color 0.2s;">
            <span style="color:var(--text-label); display:inline-flex; align-items:center;">
              <span>${combinedSize.toFixed(1)}</span>
              <span style="margin: 0 6px;">/</span>
            </span>
            <span style="color:${color};">${c._valKb}KB</span>
          </span>
        `;
      } else {
        sizeHtml = `<span id="val-size-${c.id}" style="color:${color}; font-size:10px; font-weight:bold; transition: color 0.2s;">${c._valKb}KB</span>`;
      }
    } else {
      if (hasSelection) {
        let combinedSize = 0;
        c.elements.forEach(el => {
          if (state.layerSelection.includes(el.id)) {
            combinedSize += getElementSizeKB(el);
          }
        });
        sizeHtml = `
          <span id="val-size-${c.id}" style="font-size:10px; font-weight:bold; display:inline-flex; align-items:center; opacity: 0.5;">
            <span style="color:var(--text-label); display:inline-flex; align-items:center;">
              <span>${combinedSize.toFixed(1)}</span>
              <span style="margin: 0 6px;">/</span>
            </span>
            <span style="color:var(--text-muted);">calc...</span>
          </span>
        `;
      } else {
        sizeHtml = `<span id="val-size-${c.id}" style="color:var(--text-muted); font-size:10px; font-weight:bold; opacity: 0.5;">calc...</span>`;
      }
      if (!window._valInitRun) {
        window._valInitRun = true;
        setTimeout(() => queueSizeUpdate(), 200);
      }
    }

    let btnBg = 'rgba(90, 97, 120, 0.15)';
    let btnColor = 'var(--text-muted)';
    let btnBgHover = 'rgba(90, 97, 120, 0.3)';
    let btnText = '✓';
    let btnTitle = 'Calculating validation status...';

    if (c._valKb) {
      const hasErrors = c._valErrors && c._valErrors.length > 0;
      const hasA11y = c._valA11y && c._valA11y.length > 0;
      const hasBrand = c._valBrand && c._valBrand.length > 0;

      if (hasErrors) {
        btnBg = 'rgba(239, 68, 68, 0.15)';
        btnColor = '#ef4444';
        btnBgHover = 'rgba(239, 68, 68, 0.3)';
        btnText = getWarningIcon('#ef4444', 11);
        btnTitle = 'Ad compliance errors found. Click to open Validation and Audit.';
      } else if (hasA11y || hasBrand) {
        btnBg = 'rgba(249, 115, 22, 0.15)';
        btnColor = '#f97316';
        btnBgHover = 'rgba(249, 115, 22, 0.3)';
        btnText = getWarningIcon('#f97316', 11);
        btnTitle = 'Validation warnings found. Click to open Validation and Audit.';
      } else {
        btnBg = 'rgba(16, 185, 129, 0.15)';
        btnColor = '#10b981';
        btnBgHover = 'rgba(16, 185, 129, 0.3)';
        btnText = getCheckIcon('#10b981', 11);
        btnTitle = 'All validation checks passed. Click to open Validation and Audit.';
      }
    }

    warnHtml = `
      <span id="val-warn-${c.id}">
        <button class="val-status-btn" style="
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 26px;
          height: 18px;
          border: none;
          border-radius: 4px;
          background: ${btnBg};
          color: ${btnColor};
          cursor: pointer;
          font-size: 10px;
          font-weight: bold;
          padding: 0;
          transition: all 0.2s ease;
        " onmouseover="this.style.background='${btnBgHover}'" onmouseout="this.style.background='${btnBg}'" title="${btnTitle}">
          ${btnText}
        </button>
      </span>
    `;

    div.innerHTML = `
      <div style="flex:1; display:flex; flex-direction:row; align-items:center; gap:8px; overflow:hidden;">
        <span class="ci-name" style="font-family:'JetBrains Mono', ui-monospace, monospace; font-size:12px;">${index + 1}. ${c.width}×${c.height}</span>
        <div style="display:flex; align-items:center; gap:4px; margin-left:auto;">
          ${sizeHtml}
          ${warnHtml}
        </div>
      </div>
    `;

    const statusBtn = div.querySelector('.val-status-btn');
    if (statusBtn) {
      statusBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openValidatorDetails(c);
      });
    }

    div.addEventListener('click', (e) => {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        // Pick several canvases to move together; no zoom.
        toggleCanvasInSelection(c);
        render();
        return;
      }
      state.canvasSelection = [];
      state.activeCanvasId = c.id;
      state.selectedElementId = null;
      state.editingElementId = null;
      // layerSelection was left pointing at the OLD canvas's layers, which is
      // inconsistent with selectedElementId being cleared right above. Harmless
      // in practice (ids resolve against the active canvas) but it meant this and
      // the identical double-click on a canvas's size label could not be the same
      // code path without one of them being wrong.
      state.layerSelection = [];
      zoomToCanvas(c);
    });
    canvasesListEl.appendChild(div);
  });
  updateCanvasesHeaderStatus();
}

function updateCanvasesHeaderStatus() {
  const headerStatusEl = document.getElementById('canvases-header-status');
  if (!headerStatusEl) return;

  let passed = 0;
  let warnings = 0;
  let errors = 0;
  let pending = 0;

  state.canvases.forEach(c => {
    if (!c._valKb) {
      pending++;
    } else {
      const hasErrors = c._valErrors && c._valErrors.length > 0;
      const hasA11y = c._valA11y && c._valA11y.length > 0;
      const hasBrand = c._valBrand && c._valBrand.length > 0;

      if (hasErrors) {
        errors++;
      } else if (hasA11y || hasBrand) {
        warnings++;
      } else {
        passed++;
      }
    }
  });

  let html = '';
  if (errors > 0) {
    html += `<span class="canvas-status-tag error" title="Ad compliance errors">${getWarningIcon('#ef4444', 12)} ${errors}</span>`;
  }
  if (warnings > 0) {
    html += `<span class="canvas-status-tag warning" title="Validation warnings">${getWarningIcon('#f97316', 12)} ${warnings}</span>`;
  }
  if (passed > 0) {
    html += `<span class="canvas-status-tag pass" title="All checks passed">${getCheckIcon('#10b981', 12)} ${passed}</span>`;
  }
  if (pending > 0) {
    html += `<span class="canvas-status-tag pending" title="Calculating validation status...">... ${pending}</span>`;
  }

  headerStatusEl.innerHTML = html;

  // Make the tags clickable to open Validation & Audit, stopping propagation to avoid toggling the collapse state of the panel
  headerStatusEl.querySelectorAll('.canvas-status-tag').forEach(tag => {
    tag.onclick = (e) => {
      e.stopPropagation();
      const activeCanvas = getActiveCanvas() || (state.canvases && state.canvases[0]);
      if (activeCanvas) {
        openValidatorDetails(activeCanvas);
      }
    };
  });

  const summaryParts = [];
  if (errors > 0) summaryParts.push(`${errors} Error${errors > 1 ? 's' : ''}`);
  if (warnings > 0) summaryParts.push(`${warnings} Warning${warnings > 1 ? 's' : ''}`);
  if (passed > 0) summaryParts.push(`${passed} Passed`);
  if (pending > 0) summaryParts.push(`${pending} Pending`);

  headerStatusEl.title = `Canvases validation summary: ` + (summaryParts.join(', ') || 'No canvases');
}

document.getElementById('btn-validator-dashboard-trigger').addEventListener('click', () => {
  const activeCanvas = getActiveCanvas();
  if (activeCanvas) {
    openValidatorDetails(activeCanvas);
  }
});

// Where a newly added canvas goes: in free space near the ones already there, never on
// top of one. The old rule was a fixed diagonal cascade off BOARD_MARGIN, which took no
// account of where the existing canvases actually were — move the group once and the next
// canvas you added landed straight on it.
//
// Returns { x, y, offBoard }. offBoard is true only when the board has no room for this
// size at all; the caller says so rather than letting it be discovered later.
function placeNewCanvas(w, h) {
  const GAP = 60;
  const others = (state.canvases || []).filter(o => o && o.width > 0 && o.height > 0);
  if (!others.length) return { x: BOARD_MARGIN, y: BOARD_MARGIN, offBoard: false };

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  others.forEach(o => {
    minX = Math.min(minX, o.workspaceX);
    minY = Math.min(minY, o.workspaceY);
    maxX = Math.max(maxX, o.workspaceX + o.width);
    maxY = Math.max(maxY, o.workspaceY + o.height);
  });

  // On the board, and `pad` clear of everything already on it.
  const fits = (x, y, pad) => {
    if (x < 0 || y < 0 || x + w > BOARD_SIZE || y + h > BOARD_SIZE) return false;
    return !others.some(o =>
      x - pad < o.workspaceX + o.width && o.workspaceX < x + w + pad &&
      y - pad < o.workspaceY + o.height && o.workspaceY < y + h + pad);
  };

  // Carrying on from the group is the tidiest answer, so try that first, then carrying on
  // from each canvas in it.
  const preferred = [{ x: maxX + GAP, y: minY }, { x: minX, y: maxY + GAP }];
  others.forEach(o => {
    preferred.push({ x: o.workspaceX + o.width + GAP, y: o.workspaceY });
    preferred.push({ x: o.workspaceX, y: o.workspaceY + o.height + GAP });
  });

  // Then a coarse sweep of the board, ordered by how close each spot lands to the group,
  // so an addition that cannot simply continue the block still stays clustered with it
  // rather than jumping to a far corner.
  const sweep = [];
  for (let y = 0; y + h <= BOARD_SIZE; y += 40) {
    for (let x = 0; x + w <= BOARD_SIZE; x += 40) sweep.push({ x, y });
  }
  const near = (p) => (p.x - minX) * (p.x - minX) + (p.y - minY) * (p.y - minY);
  sweep.sort((a, b) => near(a) - near(b));

  // Full clearance first; settle for merely not touching before giving up.
  for (const pad of [GAP, 8, 0]) {
    const hit = preferred.find(p => fits(p.x, p.y, pad)) || sweep.find(p => fits(p.x, p.y, pad));
    if (hit) return { x: hit.x, y: hit.y, offBoard: false };
  }

  // No room anywhere. Continue below the group and run past the edge rather than dropping
  // this on top of something: an overlap hides work that is already there, where running
  // long leaves both canvases whole and draggable.
  return { x: minX, y: maxY + GAP, offBoard: true };
}

function addCanvasOfSize(size) {
  const c = seedCanvas(size, state.canvases.length);
  if (state.defaultBg) c.bgColor = state.defaultBg;
  const at = placeNewCanvas(size.width, size.height);
  c.workspaceX = at.x;
  c.workspaceY = at.y;
  state.canvases.push(c);
  state.activeCanvasId = c.id;
  pushHistory();
  render();
  if (at.offBoard && typeof showCanvasNotification === 'function') {
    showCanvasNotification(
      `Added ${size.width} × ${size.height}, but the board has no free space that size — it sits below the others and runs past the edge. Move or resize a canvas to bring it fully on.`,
      { type: 'warning' }
    );
  }
}

// The Add-canvas menu. Grouped into submenus rather than one flat list — the catalogue
// runs to 43 sizes, and a 43-item dropdown is a list nobody reads. A custom W × H row
// sits at the bottom, so this stays a way to make any canvas and not merely a picker of
// the ones we thought of.
function buildAddCanvasPopup() {
  const popup = document.createElement('div');
  popup.id = 'canvas-size-popup';
  popup.style.position = 'absolute';
  popup.style.background = 'var(--bg-panel)';
  popup.style.border = '1px solid var(--border-light)';
  popup.style.borderRadius = '6px';
  popup.style.padding = '4px 0';
  popup.style.zIndex = '2000';
  popup.style.boxShadow = '0 8px 24px var(--shadow-medium)';

  const close = () => { popup.style.display = 'none'; };

  const groups = (typeof CANVAS_SIZE_CATALOG !== 'undefined' && CANVAS_SIZE_CATALOG.length)
    ? CANVAS_SIZE_CATALOG
    : [{ group: 'Standard sizes', sizes: PRESET_SIZES }];

  groups.forEach(g => {
    const row = document.createElement('div');
    row.className = 'dropdown-item has-sub';
    row.title = `${g.group} — ${g.sizes.length} sizes`;
    row.innerHTML = `<span>${g.group}</span><span style="margin-left:12px; font-size:8px; opacity:0.5;">▶</span>`;

    const sub = document.createElement('div');
    sub.className = 'sub-dropdown';
    g.sizes.forEach(sz => {
      const item = document.createElement('div');
      item.className = 'dropdown-item';
      item.title = `Add a ${sz.width} × ${sz.height} canvas`;
      item.innerHTML = `<span>${sz.name}</span><span style="margin-left:14px; opacity:0.65; font-variant-numeric:tabular-nums;">${sz.width} × ${sz.height}</span>`;
      item.addEventListener('click', () => { addCanvasOfSize(sz); close(); });
      sub.appendChild(item);
    });

    row.appendChild(sub);
    popup.appendChild(row);
  });

  // Custom size, inline rather than behind a dialog: it is two numbers, and a modal for
  // two numbers is a modal too many. Not a .dropdown-item — those fill with accent on
  // hover, which is wrong for a row you are meant to type in.
  const custom = document.createElement('div');
  custom.style.cssText = 'border-top:1px solid var(--border-light); margin-top:4px; padding:8px 10px 6px;';
  custom.innerHTML = `
    <div style="font-size:9px; font-weight:600; letter-spacing:.08em; text-transform:uppercase; color:var(--text-muted); margin-bottom:6px;">Custom size</div>
    <div style="display:flex; align-items:center; gap:6px;">
      <input type="number" id="add-canvas-w" min="20" max="2900" placeholder="W" title="Width in pixels" style="width:70px; background:var(--bg-input); border:1px solid var(--border-light); color:var(--text-main); border-radius:5px; padding:4px 6px; font-size:11px; outline:none; text-align:center;" />
      <span style="font-size:11px; color:var(--text-muted);">×</span>
      <input type="number" id="add-canvas-h" min="20" max="2900" placeholder="H" title="Height in pixels" style="width:70px; background:var(--bg-input); border:1px solid var(--border-light); color:var(--text-main); border-radius:5px; padding:4px 6px; font-size:11px; outline:none; text-align:center;" />
      <button class="btn" id="add-canvas-go" title="Add a canvas of this size" style="padding:4px 10px; font-size:11px; white-space:nowrap;">Add</button>
    </div>`;
  popup.appendChild(custom);

  const wInp = custom.querySelector('#add-canvas-w');
  const hInp = custom.querySelector('#add-canvas-h');
  const addCustom = () => {
    const w = Math.round(Number(wInp.value) || 0);
    const h = Math.round(Number(hInp.value) || 0);
    if (!(w >= 20 && h >= 20 && w <= 2900 && h <= 2900)) {
      showAdflowAlert('Enter a width and height between 20 and 2900 pixels.');
      return;
    }
    // A hand-typed standard size gets its proper name, same as in the New Project
    // dialog — it is the same canvas either way, and the name is what labels it after.
    const match = PRESET_SIZES.find(p => p.width === w && p.height === h)
      || groups.flatMap(g => g.sizes).find(p => p.width === w && p.height === h);
    addCanvasOfSize({ name: match ? match.name : 'Custom', width: w, height: h });
    wInp.value = '';
    hInp.value = '';
    close();
  };
  custom.querySelector('#add-canvas-go').onclick = addCustom;
  [wInp, hInp].forEach(inp => {
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); addCustom(); }
    });
  });

  document.addEventListener('mousedown', (ev) => {
    if (!popup.contains(ev.target) && ev.target.id !== 'btn-add-canvas' && !ev.target.closest('#btn-add-canvas')) {
      close();
    }
  });
  popup.classList.add('ui-pop');   // interface size: scale from its anchor (ui-scale.js)
  document.body.appendChild(popup);
  return popup;
}

document.getElementById('btn-add-canvas').addEventListener('click', (e) => {
  const popup = document.getElementById('canvas-size-popup') || buildAddCanvasPopup();
  popup.style.display = 'block';
  // currentTarget, not target — clicking the icon inside the button would otherwise
  // anchor the menu to the icon's box rather than the button's.
  const rect = e.currentTarget.getBoundingClientRect();
  popup.style.left = rect.left + 'px';
  popup.style.top = (rect.bottom + 5) + 'px';
});

// Helper to find properties forced to sync because elements in the link group are bound to dynamic data slots
function getForcedLinkSyncProps(groupId) {
  const forced = {};
  if (!groupId || !state.linkGroups || !state.linkGroups[groupId]) return forced;
  const group = state.linkGroups[groupId];
  const cat = group.category;
  
  state.canvases.forEach(c => {
    if (c.elements) {
      c.elements.forEach(el => {
        if (el.linkGroupId === groupId && el.dynamic) {
          if (cat === 'text') {
            if (el.dynamic.text) forced.text = true;
            if (el.dynamic.color) forced.color = true;
          } else if (cat === 'button') {
            if (el.dynamic.text) forced.text = true;
            if (el.dynamic.color) forced.textColor = true;
            if (el.dynamic.bg) forced.fill = true;
          } else if (cat === 'image') {
            if (el.dynamic.image) forced.image = true;
          } else if (cat === 'shape') {
            if (el.dynamic.color) forced.fill = true;
          }
        }
      });
    }
  });
  return forced;
}

// ============================================================================
// Link Control panel
// ============================================================================
// ---- Link Groups header actions ---------------------------------------------
// Auto-Link and Distribute & Link live as icons in the Link Groups header (built
// in initCollapsiblePanels, app-boot.js), not as buttons under the list.

// Auto-Link: a small menu anchored under the icon — Selected layers or All
// layers — in place of the old "Selected only" checkbox. Clicking the icon
// again, clicking anywhere else or pressing Esc closes it.
function showAutoLinkMenu(anchor) {
  const existing = document.getElementById('lnk-autolink-menu');
  if (existing) { existing.remove(); return; }

  const n = (state.layerSelection && state.layerSelection.length) || (state.selectedElementId ? 1 : 0);
  const menu = document.createElement('div');
  menu.id = 'lnk-autolink-menu';
  menu.className = 'anchored-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <div class="ctx-item${n ? '' : ' disabled'}" role="menuitem" data-mode="selected"
      title="${n ? 'Link the selected layers to their matches on the other canvases' : 'Select one or more layers first'}">Selected layers${n ? ` (${n})` : ''}</div>
    <div class="ctx-item" role="menuitem" data-mode="all"
      title="Link every matching layer across the canvases, by name and type">All layers</div>`;
  document.body.appendChild(menu);

  // Under the icon, right edges aligned, kept on screen.
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  menu.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
  menu.style.top = (r.bottom + 4) + 'px';

  const close = () => {
    menu.remove();
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onDown = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);

  menu.querySelectorAll('.ctx-item').forEach(item => {
    item.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (item.classList.contains('disabled')) return;
      close();
      await autoLinkElements(item.dataset.mode === 'selected');
    });
  });
}

// Distribute & Link: the same action as the canvas right-click menu, so the
// whole selection travels as one composition and conflicts get a prompt.
function distributeAndLinkFromHeader() {
  const n = (state.layerSelection && state.layerSelection.length) || (state.selectedElementId ? 1 : 0);
  if (!n) {
    showCanvasNotification('Select the layers to distribute first.', { type: 'info' });
    return;
  }
  distributeSelection({ link: true });
}

function renderLinkControl() {
  const panel = document.getElementById('link-control');
  if (!panel) return;

  if (!state.linkGroups) state.linkGroups = {};
  
  cleanupLinkGroups();

  const c = getActiveCanvas();
  let selectedElements = [];
  if (c && state.layerSelection?.length) {
    selectedElements = c.elements.filter(el => state.layerSelection.includes(el.id));
  }
  const groups = Object.values(state.linkGroups);
  let html = '';
  let isRmitLogo = false;

  // 1. ACTIVE LINK GROUPS LIST AT THE TOP
  if (groups.length > 0) {
    groups.forEach(g => {
      let count = 0;
      let allHidden = true;
      let hasElements = false;
      state.canvases.forEach(cv => {
        cv.elements.forEach(el => {
          if (el.linkGroupId === g.id) {
            count++;
            hasElements = true;
            if (!el.hidden) allHidden = false;
          }
        });
      });

      let exactType = null;
      for (const canv of state.canvases) {
        const found = canv.elements.find(el => el.linkGroupId === g.id);
        if (found) {
          exactType = found.type;
          break;
        }
      }
      if (!exactType) {
        exactType = g.category === 'shape' ? 'rect' : g.category;
      }
      const iconPath = layerIcon(exactType);
      const iconHtml = `<svg class="layer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--text-muted); width: 13px; height: 13px; flex-shrink: 0;">${iconPath}</svg>`;

      const isGroupSelected = selectedElements.some(el => el.linkGroupId === g.id);

      html += `
        <div class="link-group-row ${isGroupSelected ? 'selected' : ''}" data-group-id="${g.id}">
          <div style="display:flex; align-items:center; gap:5px; flex:1; min-width:0;">
            ${iconHtml}
            <span class="layer-name" style="font-size:10.5px; font-weight:500; color:var(--text-main); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${g.name}</span>
          </div>
          <div style="display:flex; align-items:center; gap:2px; flex-shrink:0;">
            <span style="font-size:9.5px; font-weight:600; color:var(--text-main); background:rgba(255,255,255,0.06); padding:2px 4px; border-radius:8px; margin-right:2px; display:inline-block; line-height:1;">${count}</span>
            <button class="icon-btn ${g.liveLink ? 'active' : ''} lg-live-btn" data-group-id="${g.id}" title="Toggle Live-Link Mode (Instant Sync)" style="background:none; border:none; cursor:pointer; padding:2px; display:flex; align-items:center; color:${g.liveLink ? 'var(--text-accent)' : 'var(--text-muted)'};">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="23 4 23 10 17 10"></polyline>
                <polyline points="1 20 1 14 7 14"></polyline>
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
              </svg>
            </button>
            <button class="icon-btn ${hasElements && !allHidden ? 'active' : ''} lg-eye-btn" data-group-id="${g.id}" title="Toggle group visibility" style="background:none; border:none; cursor:pointer; padding:2px; display:flex; align-items:center; color:${hasElements && !allHidden ? 'var(--text-bright)' : 'var(--text-muted)'};">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
            </button>
            <button class="icon-btn active lg-delete-btn" data-group-id="${g.id}" title="Unlink group" style="background:none; border:none; cursor:pointer; padding:2px; display:flex; align-items:center; color:var(--text-muted);">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M15 7h3a5 5 0 0 1 5 5 5 5 0 0 1-5 5h-3m-6 0H6a5 5 0 0 1-5-5 5 5 0 0 1 5-5h3"></path>
                <line x1="2" y1="2" x2="22" y2="22"></line>
              </svg>
            </button>
          </div>
        </div>
      `;
    });
  } else {
    html += `
      <div style="font-size:10px; font-style:italic; color:var(--text-muted); text-align:center; padding:12px 0;">No active link groups.</div>
    `;
  }

  // Auto-Link and Distribute & Link moved to icons in the Link Groups header
  // (initCollapsiblePanels in app-boot.js); Auto-Link asks Selected or All in
  // a pop-up there instead of a "Selected only" checkbox here.

  if (selectedElements.length > 0) {
    const firstEl = selectedElements[0];
    const cat = getElementCategory(firstEl);
    const sameCat = selectedElements.every(el => getElementCategory(el) === cat);
    isRmitLogo = selectedElements.some(el => el.role === 'rmit-logo' || (el.customName && el.customName.toLowerCase().includes('rmit') && el.customName.toLowerCase().includes('logo')));

    if (sameCat && cat) {
      const groupIds = [...new Set(selectedElements.map(el => el.linkGroupId).filter(Boolean))];

      html += `<div style="padding: 10px; border: 1px dashed var(--bg-input); border-radius: 4px; display:flex; flex-direction:column; gap:8px; background:rgba(255,255,255,0.02); align-items:stretch;">`;

      if (groupIds.length === 0) {
        html += `<div style="font-size: 11px; color:var(--text-muted);">Not linked to any group.</div>`;
        
        const existingGroups = Object.values(state.linkGroups).filter(g => g.category === cat);
        if (existingGroups.length > 0) {
          html += `<div style="display:flex; flex-direction:column; gap:4px; margin-top:4px;">
            <select id="lnk-select-group" title="Select an existing link group to join" style="width:100%; background:var(--bg-panel); border:1px solid var(--bg-input); color:var(--text-main); font-size:11px; padding:6px; border-radius:4px; outline:none; box-sizing:border-box;">
              ${existingGroups.map(g => `<option value="${g.id}">${g.name}</option>`).join('')}
            </select>
            <button id="lnk-btn-join" class="btn" title="Add selected elements to the selected link group" style="width:100%; font-size:11px; padding:6px 12px; margin-top:2px; box-sizing:border-box;">Link to Selected Group</button>
          </div>`;
        }

        html += `<div style="display:flex; gap:6px; align-items:center; margin-top:8px;">
          <input type="text" id="lnk-new-name" placeholder="New group name..." title="Name for the new link group" style="flex:1; min-width:0; background:var(--bg-panel); border:1px solid var(--bg-input); color:var(--text-main); font-size:11px; padding:6px; border-radius:4px; outline:none; box-sizing:border-box;" />
          <button id="lnk-btn-create" class="btn primary" title="Create a new link group for the selected elements" style="font-size:11px; padding:6px 12px; white-space:nowrap; box-sizing:border-box;">Create Link</button>
        </div>`;

      } else if (groupIds.length === 1) {
        const gid = groupIds[0];
        const group = state.linkGroups[gid];
        if (group) {
          const sync = group.syncProperties || {};
          
          const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
          const forcedProps = getForcedLinkSyncProps(gid);
          
          // Auto-enable forced properties in sync object
          Object.keys(forcedProps).forEach(prop => {
            sync[prop] = true;
          });

          const renderPropChk = (propName, labelText, titleText) => {
            if (propName === 'inAnim' && typeof animInEnabled === 'function' && !animInEnabled(firstEl)) {
              return '';
            }
            if (propName === 'outAnim' && typeof animOutEnabled === 'function' && !animOutEnabled(firstEl)) {
              return '';
            }
            if (propName === 'effect' && typeof animFxEnabled === 'function' && !animFxEnabled(firstEl)) {
              return '';
            }
            const isForced = !!forcedProps[propName];
            let isChecked = false;
            if (propName === 'fontSize') {
              isChecked = isForced || !!(sync.fontSize !== undefined ? sync.fontSize : sync.font);
            } else if (propName === 'background') {
              isChecked = isForced || !!(sync.background !== undefined ? sync.background : sync.color);
            } else {
              isChecked = isForced || !!sync[propName];
            }
            const checkedAttr = isChecked ? 'checked' : '';
            const labelStyle = isForced ? 'cursor:default;' : 'cursor:pointer;';
            const controlHtml = isForced
              ? `<svg viewBox="0 0 24 24" fill="currentColor" style="width: 13px; height: 13px; color: var(--text-accent); flex-shrink: 0;" title="Locked to sync (active dynamic data mapping)"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`
              : `<input type="checkbox" class="lnk-sync-prop" data-prop="${propName}" ${checkedAttr} title="Sync ${propName} across every canvas in this link group" />`;
            const finalTitle = isForced ? `${titleText} (Locked — bound to dynamic data)` : titleText;
            return `<label title="${esc(finalTitle)}" style="display:flex; align-items:center; gap:5px; font-size:10px; font-weight:500; color:var(--text-muted); ${labelStyle} user-select:none; white-space:nowrap;">${controlHtml} ${esc(labelText)}</label>`;
          };

          let keys = [];
          if (cat === 'text') keys = ['customName', 'visibility', 'text', 'font', 'fontSize', 'color', 'background', 'opacity', 'inAnim', 'outAnim', 'effect'];
          else if (cat === 'button') keys = ['customName', 'visibility', 'text', 'textColor', 'font', 'fill', 'stroke', 'radius', 'transform', 'opacity', 'inAnim', 'outAnim', 'effect'];
          else if (cat === 'image') {
            keys = ['customName', 'visibility', 'image', 'radius', 'transform', 'opacity', 'rotation', 'inAnim', 'outAnim', 'effect'];
            if (isRmitLogo) keys.push('variant');
          }
          else if (cat === 'shape') keys = ['customName', 'visibility', 'fill', 'stroke', 'radius', 'transform', 'opacity', 'inAnim', 'outAnim', 'effect'];
          else if (cat === 'line') keys = ['customName', 'visibility', 'color', 'thickness', 'opacity', 'inAnim', 'outAnim', 'effect'];

          const anyChecked = keys.some(k => {
            if (k === 'fontSize') return !!(sync.fontSize !== undefined ? sync.fontSize : sync.font);
            if (k === 'background') return !!(sync.background !== undefined ? sync.background : sync.color);
            return !!sync[k];
          });

          html += `<div style="padding-top:4px;">`;
          html += `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <div style="font-size:10px; font-weight:600; color:var(--text-label); text-transform:uppercase; letter-spacing:0.05em;">Link Properties</div>
            <button id="lnk-toggle-all-props" title="Select or deselect all sync properties" style="background:none; border:none; color:var(--text-accent); font-size:10px; cursor:pointer; padding:0; text-decoration:underline;">${anyChecked ? 'Unselect all' : 'Select all'}</button>
          </div>`;
          
          if (cat === 'text') {
            html += `<div style="display:grid; grid-template-columns:1fr 1fr; gap:5px 6px; width:100%;">
              ${renderPropChk('customName', 'Layer name', 'Layer name: the layer\'s own name. If another layer on that canvas already has it, a number is added.')}
              ${renderPropChk('visibility', 'Layer visibility', 'Visibility: whether the layer is shown or hidden (the eye), including per-frame overrides on Always Top / Always Bottom layers.')}
              ${renderPropChk('text', 'Text content', 'Text content: the words in the layer, not their styling.')}
              ${renderPropChk('font', 'Font settings', 'Font settings: typeface, weight, leading, tracking, horizontal and vertical alignment, Hyphenate and Join hyphens. Not the size, which has its own option. Alignment is left alone on logo, RFWN and CRICOS layers.')}
              ${renderPropChk('fontSize', 'Font size', 'Font size: the size, Auto size and Max size.')}
              ${renderPropChk('color', 'Colors', 'Colors: the text colour. The text background has its own option.')}
              ${renderPropChk('background', 'Background', 'Background: the text background (on/off, colour, opacity, L/R and T/B padding, coverage) and whether it sweeps in with a typing entrance.')}
              ${renderPropChk('opacity', 'Opacity', 'Opacity: the layer\'s overall opacity.')}
              ${renderPropChk('inAnim', 'IN Animation', 'IN animation: the entrance (on/off, type, duration, delay, direction, distance, fade, bounce, zoom start, letter/word stagger and the other entrance options).')}
              ${renderPropChk('outAnim', 'OUT Animation', 'OUT animation: the exit (on/off, type, start time, duration, direction, distance and fade).')}
              ${renderPropChk('effect', 'Animation FX', 'Animation FX: the effect and all its settings (on/off, type, duration, delay, ease, perform once, speed, Move offsets, rotation, target zoom, fade and Towards target, zoom/spin/pulse/float amounts).')}
            </div>`;
          } else if (cat === 'button') {
            html += `<div style="display:grid; grid-template-columns:1fr 1fr; gap:5px 6px; width:100%;">
              ${renderPropChk('customName', 'Layer name', 'Layer name: the layer\'s own name. If another layer on that canvas already has it, a number is added.')}
              ${renderPropChk('visibility', 'Layer visibility', 'Visibility: whether the layer is shown or hidden (the eye), including per-frame overrides on Always Top / Always Bottom layers.')}
              ${renderPropChk('text', 'Button text', 'Button text: the label words.')}
              ${renderPropChk('textColor', 'Text color', 'Text color: the label colour.')}
              ${renderPropChk('font', 'Font settings', 'Font settings: typeface, weight, size, Auto size and Max size, tracking, L/R and T/B padding, horizontal and vertical alignment, Wrap text and its minimum size, and Join hyphens.')}
              ${renderPropChk('fill', 'Fill', 'Fill: the button background colour.')}
              ${renderPropChk('stroke', 'Stroke', 'Stroke: colour, thickness, opacity and dash pattern.')}
              ${renderPropChk('radius', 'Corner radius', 'Corner radius.')}
              ${renderPropChk('transform', 'Size (W+H)', 'Size (W+H): width, height, the aspect-ratio lock and Auto-hug (the button fits its label).')}
              ${renderPropChk('opacity', 'Opacity', 'Opacity: the layer\'s overall opacity.')}
              ${renderPropChk('inAnim', 'IN Animation', 'IN animation: the entrance (on/off, type, duration, delay, direction, distance, fade, bounce, zoom start, letter/word stagger and the other entrance options).')}
              ${renderPropChk('outAnim', 'OUT Animation', 'OUT animation: the exit (on/off, type, start time, duration, direction, distance and fade).')}
              ${renderPropChk('effect', 'Animation FX', 'Animation FX: the effect and all its settings (on/off, type, duration, delay, ease, perform once, speed, Move offsets, rotation, target zoom, fade and Towards target, zoom/spin/pulse/float amounts).')}
            </div>`;
          } else if (cat === 'image') {
            html += `<div style="display:grid; grid-template-columns:1fr 1fr; gap:5px 6px; width:100%;">
              ${renderPropChk('customName', 'Layer name', 'Layer name: the layer\'s own name. If another layer on that canvas already has it, a number is added.')}
              ${renderPropChk('visibility', 'Layer visibility', 'Visibility: whether the layer is shown or hidden (the eye), including per-frame overrides on Always Top / Always Bottom layers.')}
              ${renderPropChk('image', 'Image asset', 'Image asset: which picture is shown, and how it fits its frame (contain or cover).')}
              ${isRmitLogo ? renderPropChk('variant', 'Variant', 'Variant: which version of the logo is used (white, full colour, red pixel), with its layer name.') : ''}
              ${renderPropChk('radius', 'Corner radius', 'Corner radius.')}
              ${renderPropChk('transform', 'Size (W+H)', 'Size (W+H): width, height and the aspect-ratio lock.')}
              ${renderPropChk('opacity', 'Opacity', 'Opacity: the layer\'s overall opacity.')}
              ${renderPropChk('rotation', 'Rotation', 'Rotation: the rotation angle.')}
              ${renderPropChk('inAnim', 'IN Animation', 'IN animation: the entrance (on/off, type, duration, delay, direction, distance, fade, bounce, zoom start, letter/word stagger and the other entrance options).')}
              ${renderPropChk('outAnim', 'OUT Animation', 'OUT animation: the exit (on/off, type, start time, duration, direction, distance and fade).')}
              ${renderPropChk('effect', 'Animation FX', 'Animation FX: the effect and all its settings (on/off, type, duration, delay, ease, perform once, speed, Move offsets, rotation, target zoom, fade and Towards target, zoom/spin/pulse/float amounts).')}
            </div>`;
          } else if (cat === 'shape') {
            html += `<div style="display:grid; grid-template-columns:1fr 1fr; gap:5px 6px; width:100%;">
              ${renderPropChk('customName', 'Layer name', 'Layer name: the layer\'s own name. If another layer on that canvas already has it, a number is added.')}
              ${renderPropChk('visibility', 'Layer visibility', 'Visibility: whether the layer is shown or hidden (the eye), including per-frame overrides on Always Top / Always Bottom layers.')}
              ${renderPropChk('fill', 'Color', 'Color: the fill colour or gradient.')}
              ${renderPropChk('stroke', 'Stroke', 'Stroke: colour, thickness, opacity and dash pattern.')}
              ${renderPropChk('radius', 'Corner radius', 'Corner radius.')}
              ${renderPropChk('transform', 'Size (W+H)', 'Size (W+H): width, height and the aspect-ratio lock.')}
              ${renderPropChk('opacity', 'Opacity', 'Opacity: the layer\'s overall opacity.')}
              ${renderPropChk('inAnim', 'IN Animation', 'IN animation: the entrance (on/off, type, duration, delay, direction, distance, fade, bounce, zoom start, letter/word stagger and the other entrance options).')}
              ${renderPropChk('outAnim', 'OUT Animation', 'OUT animation: the exit (on/off, type, start time, duration, direction, distance and fade).')}
              ${renderPropChk('effect', 'Animation FX', 'Animation FX: the effect and all its settings (on/off, type, duration, delay, ease, perform once, speed, Move offsets, rotation, target zoom, fade and Towards target, zoom/spin/pulse/float amounts).')}
            </div>`;
          } else if (cat === 'line') {
            html += `<div style="display:grid; grid-template-columns:1fr 1fr; gap:5px 6px; width:100%;">
              ${renderPropChk('customName', 'Layer name', 'Layer name: the layer\'s own name. If another layer on that canvas already has it, a number is added.')}
              ${renderPropChk('visibility', 'Layer visibility', 'Visibility: whether the layer is shown or hidden (the eye), including per-frame overrides on Always Top / Always Bottom layers.')}
              ${renderPropChk('color', 'Color', 'Color: the line colour.')}
              ${renderPropChk('thickness', 'Thickness', 'Thickness: how thick the line is.')}
              ${renderPropChk('opacity', 'Opacity', 'Opacity: the layer\'s overall opacity.')}
              ${renderPropChk('inAnim', 'IN Animation', 'IN animation: the entrance (on/off, type, duration, delay, direction, distance, fade, bounce, zoom start, letter/word stagger and the other entrance options).')}
              ${renderPropChk('outAnim', 'OUT Animation', 'OUT animation: the exit (on/off, type, start time, duration, direction, distance and fade).')}
              ${renderPropChk('effect', 'Animation FX', 'Animation FX: the effect and all its settings (on/off, type, duration, delay, ease, perform once, speed, Move offsets, rotation, target zoom, fade and Towards target, zoom/spin/pulse/float amounts).')}
            </div>`;
          }
          html += `</div>`;
          
          html += `<div style="padding-top:8px; border-top:1px solid var(--bg-input);">
            <label class="live-link-toggle-btn ${group.liveLink ? 'active' : ''}" title="Sync changes instantly across all canvases as you edit">
              <div style="display:flex; align-items:center; gap:8px;">
                <span style="font-size:11px; font-weight:600;">Live-link mode</span>
              </div>
              <div class="toggle-slider">
                <div class="toggle-knob"></div>
              </div>
              <input type="checkbox" id="lnk-live-toggle" title="Push every edit to the rest of the group as you make it, instead of waiting for a manual push" style="display: none !important;" ${group.liveLink ? 'checked' : ''} />
            </label>
          </div>`;

          html += `<button id="lnk-btn-push" class="btn primary" title="Force push properties from selection to all other members in the group" style="width:100%; font-size:11px; padding:6px 12px; font-weight:600; box-sizing:border-box;">Push Changes to Group</button>`;
          html += `<button id="lnk-btn-unlink" class="btn" title="Remove selected element(s) from link groups" style="width:100%; font-size:11px; padding:6px 12px; box-sizing:border-box;">Unlink Selected</button>`;
        }
      } else {
        html += `<div style="font-size: 11px; color:#ef4444; width:100%; box-sizing:border-box;">Selection contains multiple link groups.</div>`;
        html += `<button id="lnk-btn-unlink-all" class="btn" title="Remove selected element(s) from link groups" style="width:100%; font-size:11px; padding:6px 12px; box-sizing:border-box;">Unlink All</button>`;
      }
    } else {
      html += `<div style="padding: 8px; border: 1px dashed var(--bg-input); border-radius: 4px; margin-bottom: 12px; font-size: 11px; color:#ef4444; background:rgba(239, 68, 68, 0.05); text-align:center;">Cannot link different types of elements.</div>`;
    }
    html += `</div>`;
  }
  // Nothing selected: no placeholder, the group list says enough.

  panel.innerHTML = html;

  const btnCreate = document.getElementById('lnk-btn-create');
  if (btnCreate) {
    btnCreate.onclick = () => {
      const inp = document.getElementById('lnk-new-name');
      if (inp && inp.value.trim()) {
        createAndLinkGroup(inp.value.trim());
      }
    };
  }

  const btnJoin = document.getElementById('lnk-btn-join');
  if (btnJoin) {
    btnJoin.onclick = () => {
      const select = document.getElementById('lnk-select-group');
      if (select && select.value) {
        linkSelectionToGroup(select.value);
      }
    };
  }

  const btnUnlink = document.getElementById('lnk-btn-unlink');
  if (btnUnlink) {
    btnUnlink.onclick = () => {
      removeSelectionFromGroup();
    };
  }

  const btnUnlinkAll = document.getElementById('lnk-btn-unlink-all');
  if (btnUnlinkAll) {
    btnUnlinkAll.onclick = () => {
      removeSelectionFromGroup();
    };
  }

  const btnPush = document.getElementById('lnk-btn-push');
  if (btnPush) {
    btnPush.onclick = () => {
      pushGroupChanges();
    };
  }

  const btnToggleAll = document.getElementById('lnk-toggle-all-props');
  if (btnToggleAll) {
    btnToggleAll.onclick = () => {
      const groupIds = [...new Set(selectedElements.map(el => el.linkGroupId).filter(Boolean))];
      if (groupIds.length === 1) {
        const gid = groupIds[0];
        const group = state.linkGroups[gid];
        if (group) {
          if (!group.syncProperties) group.syncProperties = {};
          const sync = group.syncProperties;
          const cat = group.category;
          
          let keys = [];
          if (cat === 'text') keys = ['customName', 'visibility', 'text', 'font', 'fontSize', 'color', 'background', 'opacity', 'inAnim', 'outAnim', 'effect'];
          else if (cat === 'button') keys = ['customName', 'visibility', 'text', 'textColor', 'font', 'fill', 'stroke', 'radius', 'transform', 'opacity', 'inAnim', 'outAnim', 'effect'];
          else if (cat === 'image') {
            keys = ['customName', 'visibility', 'image', 'radius', 'transform', 'opacity', 'rotation', 'inAnim', 'outAnim', 'effect'];
            if (isRmitLogo) keys.push('variant');
          }
          else if (cat === 'shape') keys = ['customName', 'visibility', 'fill', 'stroke', 'radius', 'transform', 'opacity', 'inAnim', 'outAnim', 'effect'];
          else if (cat === 'line') keys = ['customName', 'visibility', 'color', 'thickness', 'opacity', 'inAnim', 'outAnim', 'effect'];

          const anyChecked = keys.some(k => {
            if (k === 'fontSize') return !!(sync.fontSize !== undefined ? sync.fontSize : sync.font);
            if (k === 'background') return !!(sync.background !== undefined ? sync.background : sync.color);
            return !!sync[k];
          });
          const targetVal = !anyChecked;
          const forcedProps = getForcedLinkSyncProps(gid);
          
          keys.forEach(k => {
            if (forcedProps[k]) {
              sync[k] = true;
            } else {
              sync[k] = targetVal;
              if (!targetVal) {
                if (k === 'fontSize') sync.fontSize = false;
                if (k === 'background') sync.background = false;
              }
            }
          });
          
          pushHistory();
          render();
        }
      }
    };
  }

  panel.querySelectorAll('.lnk-sync-prop').forEach(cb => {
    cb.onchange = () => {
      const prop = cb.dataset.prop;
      const groupIds = [...new Set(selectedElements.map(el => el.linkGroupId).filter(Boolean))];
      if (groupIds.length === 1) {
        const gid = groupIds[0];
        const group = state.linkGroups[gid];
        if (group && group.syncProperties) {
          const forcedProps = getForcedLinkSyncProps(gid);
          if (forcedProps[prop]) return;
          group.syncProperties[prop] = cb.checked;
          if (group.liveLink && cb.checked) {
            pushGroupChangesForId(gid);
          } else {
            pushHistory();
            render();
          }
        }
      }
    };
  });

  const chkLive = document.getElementById('lnk-live-toggle');
  if (chkLive) {
    chkLive.onchange = (e) => {
      const groupIds = [...new Set(selectedElements.map(el => el.linkGroupId).filter(Boolean))];
      if (groupIds.length === 1) {
        const group = state.linkGroups[groupIds[0]];
        if (group) {
          group.liveLink = e.target.checked;
          if (group.liveLink) {
            pushGroupChangesForId(groupIds[0]);
          } else {
            pushHistory();
            render();
          }
        }
      }
    };
  }

  panel.querySelectorAll('.lg-live-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const gid = btn.dataset.groupId;
      const group = state.linkGroups[gid];
      if (group) {
        group.liveLink = !group.liveLink;
        if (group.liveLink) {
          pushGroupChangesForId(gid);
        } else {
          pushHistory();
          render();
        }
      }
    };
  });

  panel.querySelectorAll('.lg-eye-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const gid = btn.dataset.groupId;
      toggleGroupVisibility(gid);
    };
  });

  panel.querySelectorAll('.lg-delete-btn').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const gid = btn.dataset.groupId;
      if (await showAdflowConfirm(`Are you sure you want to unlink all elements in the group "${state.linkGroups[gid]?.name || ''}"?`)) {
        removeGroupEntirely(gid);
      }
    };
  });

  panel.querySelectorAll('.link-group-row').forEach(row => {
    // Hovering a group row highlights its members across all canvases (visual only).
    row.addEventListener('mouseenter', () => {
      const gid = row.dataset.groupId;
      const lg = state.linkGroups && state.linkGroups[gid];
      
      // Clean up any remaining overlays first
      document.querySelectorAll('.link-group-highlight-overlay').forEach(n => n.remove());

      document.querySelectorAll(`.el[data-link-group="${gid}"]`).forEach(elNode => {
        elNode.classList.add('link-highlight-hover');
        if (lg && lg.liveLink) {
          elNode.classList.add('link-highlight-hover-live');
        }

        // Add a non-clipped sibling overlay to render the dashed outline cleanly (especially for masked elements)
        const overlay = document.createElement('div');
        overlay.className = 'link-group-highlight-overlay el ' + (lg && lg.liveLink ? 'link-highlight-hover-live' : 'link-highlight-hover');
        overlay.style.position = 'absolute';
        overlay.style.left = elNode.style.left;
        overlay.style.top = elNode.style.top;
        overlay.style.width = elNode.style.width;
        overlay.style.height = elNode.style.height;
        overlay.style.transform = elNode.style.transform;
        overlay.style.transformOrigin = elNode.style.transformOrigin;
        overlay.style.pointerEvents = 'none';
        overlay.style.zIndex = '9999';
        
        if (elNode.parentElement) {
          elNode.parentElement.appendChild(overlay);
        }
      });
    });
    row.addEventListener('mouseleave', () => {
      document.querySelectorAll('.el.link-highlight-hover').forEach(el => el.classList.remove('link-highlight-hover'));
      document.querySelectorAll('.el.link-highlight-hover-live').forEach(el => el.classList.remove('link-highlight-hover-live'));
      document.querySelectorAll('.link-group-highlight-overlay').forEach(n => n.remove());
    });
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const nameSpan = row.querySelector('.layer-name');
      if (nameSpan.contentEditable === 'true') return;

      const clickCount = e.detail;
      if (clickCount === 1) {
        row.clickTimeoutId = setTimeout(() => {
          const gid = row.dataset.groupId;
          selectGroupElements(gid);
        }, 220);
      } else if (clickCount >= 2) {
        if (row.clickTimeoutId) {
          clearTimeout(row.clickTimeoutId);
        }
      }
    });

    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      e.stopPropagation();
      const gid = row.dataset.groupId;
      const group = state.linkGroups[gid];
      if (!group) return;

      const nameSpan = row.querySelector('.layer-name');
      if (nameSpan.dataset.scrollInterval) {
        clearInterval(parseInt(nameSpan.dataset.scrollInterval, 10));
        nameSpan.dataset.scrollInterval = '';
        nameSpan.scrollLeft = 0;
      }

      nameSpan.contentEditable = 'true';
      nameSpan.focus();
      const sel = window.getSelection();
      sel.selectAllChildren(nameSpan);

      const finishEdit = () => {
        nameSpan.contentEditable = 'false';
        const newName = nameSpan.innerText.trim();
        if (newName) {
          group.name = newName;
          pushHistory();
        }
        render();
      };

      nameSpan.addEventListener('blur', finishEdit, { once: true });
      nameSpan.addEventListener('keydown', (ek) => {
        if (ek.key === 'Enter') {
          ek.preventDefault();
          nameSpan.blur();
        }
        if (ek.key === 'Escape') {
          ek.preventDefault();
          nameSpan.innerText = group.name;
          nameSpan.blur();
        }
      });
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const gid = row.dataset.groupId;
      const group = state.linkGroups[gid];
      if (!group) return;

      selectGroupElements(gid);

      const menu = document.getElementById('ctx-menu');
      if (!menu) return;

      menu.innerHTML = `
        <div class="ctx-item" id="ctx-lg-select">Select Elements</div>
        <div class="ctx-item" id="ctx-lg-push">Push Changes to Group</div>
        <div class="ctx-divider"></div>
        <div class="ctx-item" id="ctx-lg-unlink" style="color:#ef4444;">Unlink Group</div>
        <div class="ctx-item" id="ctx-lg-delete-all" style="color:#ef4444; font-weight:600;">Delete Group & Elements</div>
      `;

      menu.style.display = 'flex';
      const mw = (menu.offsetWidth || 180) * (typeof uiScaleFactor === 'function' ? uiScaleFactor() : 1);
      const mh = (menu.offsetHeight || 120) * (typeof uiScaleFactor === 'function' ? uiScaleFactor() : 1);
      let left = e.clientX, top = e.clientY;
      if (left + mw > window.innerWidth) left -= mw;
      if (top + mh > window.innerHeight) top -= mh;
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';

      const bind = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.onclick = (ev) => { fn(ev); menu.style.display = 'none'; };
      };

      bind('ctx-lg-select', () => {
        selectGroupElements(gid);
      });
      bind('ctx-lg-push', () => {
        pushGroupChangesForId(gid);
      });
      bind('ctx-lg-unlink', async () => {
        if (await showAdflowConfirm(`Are you sure you want to remove link group "${group.name}"? This will unlink all its elements.`)) {
          removeGroupEntirely(gid);
        }
      });
      bind('ctx-lg-delete-all', () => {
        deleteGroupAndElements(gid);
      });
    });

    row.addEventListener('mouseenter', () => {
      const nameSpan = row.querySelector('.layer-name');
      if (nameSpan.contentEditable === 'true') return;
      if (nameSpan.scrollWidth > nameSpan.clientWidth) {
        let pos = 0;
        nameSpan.dataset.scrollInterval = setInterval(() => {
          pos += 1;
          if (pos > nameSpan.scrollWidth - nameSpan.clientWidth + 20) {
            pos = 0;
            nameSpan.scrollLeft = 0;
          } else {
            nameSpan.scrollLeft = pos;
          }
        }, 30);
      }
    });

    row.addEventListener('mouseleave', () => {
      const nameSpan = row.querySelector('.layer-name');
      if (nameSpan.dataset.scrollInterval) {
        clearInterval(nameSpan.dataset.scrollInterval);
        nameSpan.dataset.scrollInterval = '';
        nameSpan.scrollLeft = 0;
      }
    });
  });
}

