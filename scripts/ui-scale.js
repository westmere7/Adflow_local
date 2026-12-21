// ============================================================================
// Interface size (UI scale) — editor only
// ============================================================================
// Makes Adflow's own interface — toolbar, panels, tab bar, timeline, menus,
// dialogs — larger or smaller. It never touches the ads:
//
//   * The board (#canvas-area) is given the exact opposite zoom, so the two
//     cancel out and the board renders at true pixels: at 100% board zoom one
//     ad pixel is one screen pixel at every interface size, exactly as before.
//     All of the board's own maths (zoom, mouse → canvas coordinates, rulers,
//     guides) therefore runs unchanged.
//   * Exports, previews and the portals never read this: it is a class and a
//     CSS variable on the editor's <html> element and nothing else.
//
// How the rest is scaled (styles.css, "Interface size"):
//   .app          CSS zoom — the main layout
//   .modal-bg     CSS zoom — dialogs (they fill the window, so zoom fits them)
//   .ui-pop       CSS scale from the anchor corner — popups placed by script at
//                 a mouse or button position, so their positions stay right
//
// Stored per browser in localStorage ('adflow-ui-scale'), carried by settings
// files (local-library.js SETTINGS_STORAGE_KEYS). Not part of any .flow.
// ============================================================================

const UI_SCALE_KEY = 'adflow-ui-scale';
const UI_SCALE_OPTIONS = Object.freeze([0.8, 0.9, 1, 1.1, 1.25, 1.5]);

function normalizeUiScale(v) {
  const n = Number(v);
  return UI_SCALE_OPTIONS.includes(n) ? n : 1;
}

// The size the user chose (stored), whatever is on screen right now.
function getUiScale() {
  try { return normalizeUiScale(localStorage.getItem(UI_SCALE_KEY) || 1); }
  catch (e) { return 1; }
}

// Put a size on screen without storing it (the Settings dialog's live preview).
function applyUiScale(v) {
  const s = normalizeUiScale(v);
  const root = document.documentElement;
  root.style.setProperty('--ui-scale', String(s));
  root.classList.toggle('ui-scaled', s !== 1);
  return s;
}

// Store and apply.
function setUiScale(v) {
  const s = applyUiScale(v);
  try { localStorage.setItem(UI_SCALE_KEY, String(s)); } catch (e) { /* private mode */ }
  return s;
}

// The factor on screen now. Script that turns a mouse movement into a length
// INSIDE a scaled area (a drag in the timeline or in a dialog) divides by this;
// the board never needs it.
function uiScaleFactor() {
  const root = document.documentElement;
  if (!root.classList.contains('ui-scaled')) return 1;
  return parseFloat(root.style.getPropertyValue('--ui-scale')) || 1;
}

applyUiScale(getUiScale());
