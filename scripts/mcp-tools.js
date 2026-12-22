// ============================================================================
// Adflow MCP — tool definitions (single source of truth)
// ============================================================================
// Read by BOTH sides:
//   * the editor page (scripts/adflow-api.js) — validates arguments and runs the
//     handler of the same name;
//   * the desktop main process (electron/mcp-server.js) — answers tools/list.
// So it must stay plain: no DOM, no Node APIs.
//
// ┌──────────────────────────────────────────────────────────────────────────┐
// │ KEEP THE MCP IN STEP WITH THE APP.                                       │
// │ Whenever an Adflow feature is added or changed — a layer type, an        │
// │ animation/FX preset, an export format, a setting, data-merge or tab      │
// │ behaviour — update the tool(s) here AND the handler in adflow-api.js in  │
// │ the same change, plus the manual's "AI agents (MCP)" section. Features   │
// │ that later phases will cover are listed in MCP-SERVER-RESEARCH.md §8:    │
// │ add new ones there if they are not exposed yet.                          │
// └──────────────────────────────────────────────────────────────────────────┘
//
// Conventions (see MCP-SERVER-RESEARCH.md):
//   * names start with adflow_; every tool names its tab/canvas/layer/frame by
//     ID, never "the selected one" (stateless MCP, 2026-07-28);
//   * inputSchema is JSON Schema 2020-12, additionalProperties:false, so bad
//     arguments come back as a tool error the model can correct. Keep to the
//     subset every major agent accepts (Claude, Codex, Antigravity/Gemini):
//     plain types, enum, min/max, items — no anyOf / oneOf / $ref;
//   * annotations: readOnlyHint / destructiveHint / idempotentHint /
//     openWorldHint; `returnsImage` is ours (main process gates it on the
//     "Allow pictures of ads" setting) and is stripped before tools/list;
//   * `where: 'main'` tools run in the main process (window screenshots).
// ============================================================================

(function (root) {
  const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  const ID = { type: 'string', minLength: 1, maxLength: 80 };
  const TAB_ID = { ...ID, description: 'Tab ID from adflow_project_info. Omit for the tab on screen.' };
  // Plain types only (no anyOf/oneOf): Gemini-based agents (Antigravity) and
  // other clients accept a smaller JSON Schema subset than Claude does.
  const VERSION = { type: 'integer', minimum: 0, maximum: 100000, description: 'Data version to show: a row index from adflow_project_info (0-based). Omit for the version on screen.' };
  const TEMPLATE = { type: 'boolean', description: 'true: show the layout without any data row (the template), whatever version is on screen.' };

  const MCP_TOOL_DEFS = [
    {
      name: 'adflow_project_info',
      title: 'Project overview',
      description: 'Overview of the open Adflow project: name and file, whether it has unsaved changes, its tabs (each a separate ad set), and for the tab on screen its canvases (ad sizes), frames, data versions, clickTag and size limit. Start here: other tools take the IDs it returns.',
      annotations: RO,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'adflow_list_layers',
      title: 'List layers',
      description: 'Layers of one canvas, or every canvas, of a tab: id, name, type, which frame they belong to (or "top"/"bottom" for layers on every frame), position and size in ad pixels, text, image asset, role, link group, mask, and a summary of their entrance, exit and FX animation. Use adflow_get_layer for every property of one layer.',
      annotations: RO,
      inputSchema: {
        type: 'object',
        properties: {
          tabId: TAB_ID,
          canvasId: { ...ID, description: 'Only this canvas. Omit for every canvas.' },
          frameId: { type: 'integer', minimum: 1, description: 'Only layers shown on this frame (frame layers of that frame plus top/bottom layers). Omit for all.' },
          includeHidden: { type: 'boolean', default: true }
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_get_layer',
      title: 'Get layer',
      description: 'Every stored property of one layer, exactly as Adflow keeps it, plus the canvas and frame it belongs to.',
      annotations: RO,
      inputSchema: {
        type: 'object',
        properties: { layerId: ID, canvasId: { ...ID, description: 'Speeds up the lookup; optional.' }, tabId: TAB_ID },
        required: ['layerId'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_render',
      title: 'Render ad',
      description: 'Picture (PNG) of one canvas of the tab on screen, exactly as the exported ad looks at the end of a frame (every animation of that frame finished) — the same renderer as Adflow\'s PNG export. Use it to check your work.',
      annotations: RO,
      returnsImage: true,
      inputSchema: {
        type: 'object',
        properties: {
          canvasId: { ...ID, description: 'Canvas to render. Omit for the canvas selected on screen.' },
          frameId: { type: 'integer', minimum: 1, description: 'Frame to render. Omit for the frame on screen.' },
          version: VERSION,
          template: TEMPLATE,
          scale: { type: 'number', minimum: 0.25, maximum: 2, default: 1, description: 'Picture scale; 1 = ad pixels.' }
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_contact_sheet',
      title: 'Render all sizes',
      description: 'One picture with every canvas (ad size) of the tab on screen side by side, labelled with size and name, rendered like adflow_render. Best first look at a whole ad set.',
      annotations: RO,
      returnsImage: true,
      inputSchema: {
        type: 'object',
        properties: {
          frameId: { type: 'integer', minimum: 1, description: 'Frame to render. Omit for the frame on screen.' },
          version: VERSION,
          template: TEMPLATE,
          canvasIds: { type: 'array', items: ID, maxItems: 50, description: 'Only these canvases. Omit for all.' },
          maxWidth: { type: 'integer', minimum: 400, maximum: 2400, default: 1600, description: 'Width of the sheet in pixels; ads are scaled down to fit when needed.' }
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_validate',
      title: 'Validate',
      description: 'Runs Adflow\'s Validation and Audit on the tab on screen: per canvas the estimated HTML5 ZIP weight against the size limit, compliance errors (clickTag, missing or external images), accessibility warnings (text size, contrast, timing, looping motion) and brand warnings (logo, CRICOS, colours, fonts). Errors block delivery; warnings should be reviewed.',
      annotations: RO,
      inputSchema: {
        type: 'object',
        properties: { canvasIds: { type: 'array', items: ID, maxItems: 50, description: 'Only these canvases. Omit for all.' } },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_list_presets',
      title: 'List presets',
      description: 'What Adflow offers: layer types, entrance / exit / FX animation presets (with the values tools expect), standard ad sizes, fonts, and RMIT brand elements and sets.',
      annotations: RO,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'adflow_read_manual',
      title: 'Read the manual',
      description: 'Adflow\'s built-in manual as plain text. Without arguments: the table of contents (section ids). With a section or topic id: that text. Read it to learn how a feature works before using it.',
      annotations: RO,
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', maxLength: 80, description: 'A section id (e.g. "animation") or topic id (e.g. "project-tabs") from the table of contents.' } },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_switch_tab',
      title: 'Switch tab',
      description: 'Brings another tab of the project on screen, exactly as clicking it does (each tab is a separate ad set with its own undo history). Rendering and validation work on the tab on screen. Changes nothing in the project.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: { tabId: ID }, required: ['tabId'], additionalProperties: false }
    },
    {
      name: 'adflow_render_editor',
      title: 'Screenshot the editor',
      description: 'Screenshot of the whole Adflow window as the user sees it (panels, board, timeline). Use adflow_render for the ads themselves.',
      annotations: RO,
      returnsImage: true,
      where: 'main',
      inputSchema: {
        type: 'object',
        properties: { maxWidth: { type: 'integer', minimum: 400, maximum: 2400, default: 1600 } },
        additionalProperties: false
      }
    }
  ];

  const MCP_SERVER_INSTRUCTIONS =
    'Adflow builds HTML5 display ads in several sizes at once (each size is a "canvas"; a project can hold several tabs, each a separate ad set). ' +
    'Start with adflow_project_info, look at the ads with adflow_contact_sheet or adflow_render, and check them with adflow_validate. ' +
    'Read adflow_read_manual for how features work. Every tool takes IDs from earlier results; nothing depends on what is selected on screen. ' +
    'Positions and sizes are in ad pixels.';

  // tools/list entries: our private fields (returnsImage, where) stripped.
  // Used by electron/mcp-server.js and electron/mcp-stdio-bridge.js alike.
  function mcpListedTools() {
    return MCP_TOOL_DEFS.map(d => {
      const t = { name: d.name, title: d.title, description: d.description, inputSchema: d.inputSchema };
      if (d.annotations) t.annotations = { title: d.title, ...d.annotations };
      return t;
    });
  }

  // Check tool arguments against a definition's inputSchema (the subset used
  // above: type, properties, required, additionalProperties:false, enum,
  // min/max, minLength/maxLength, items, maxItems, anyOf). Returns a message the
  // model can act on, or null when the arguments are fine. Used by BOTH the
  // main process (before forwarding) and the page (scripts/adflow-api.js).
  function mcpCheckArgs(schema, value) {
    const fail = (m) => { const e = new Error(m); e.isArgError = true; throw e; };
    const article = (t) => (/^[aeiou]/.test(t) ? 'an ' : 'a ') + t;
    function check(sc, v, path) {
      if (!sc) return;
      if (sc.anyOf) {
        const errs = [];
        for (const alt of sc.anyOf) { try { check(alt, v, path); return; } catch (e) { errs.push(e.message); } }
        fail(`${path} is not valid: ${errs.join(' or ')}`);
      }
      const ty = sc.type;
      const ok = ty === undefined
        || (ty === 'object' && v !== null && typeof v === 'object' && !Array.isArray(v))
        || (ty === 'array' && Array.isArray(v))
        || (ty === 'string' && typeof v === 'string')
        || (ty === 'integer' && Number.isInteger(v))
        || (ty === 'number' && typeof v === 'number' && isFinite(v))
        || (ty === 'boolean' && typeof v === 'boolean');
      if (!ok) fail(`${path} must be ${ty === 'integer' ? 'a whole number' : article(ty)}`);
      if (sc.enum && !sc.enum.includes(v)) fail(`${path} must be one of: ${sc.enum.join(', ')}`);
      if (typeof v === 'string') {
        if (sc.minLength != null && v.length < sc.minLength) fail(`${path} is empty`);
        if (sc.maxLength != null && v.length > sc.maxLength) fail(`${path} is longer than ${sc.maxLength} characters`);
      }
      if (typeof v === 'number') {
        if (sc.minimum != null && v < sc.minimum) fail(`${path} must be at least ${sc.minimum}`);
        if (sc.maximum != null && v > sc.maximum) fail(`${path} must be at most ${sc.maximum}`);
      }
      if (Array.isArray(v)) {
        if (sc.maxItems != null && v.length > sc.maxItems) fail(`${path} has more than ${sc.maxItems} items`);
        v.forEach((x, i) => check(sc.items, x, `${path}[${i}]`));
      }
      if (ty === 'object') {
        const props = sc.properties || {};
        (sc.required || []).forEach(k => { if (v[k] === undefined) fail(`${k} is required`); });
        Object.keys(v).forEach(k => {
          if (!props[k]) {
            if (sc.additionalProperties === false) {
              const known = Object.keys(props);
              fail(`Unknown argument "${k}". ${known.length ? 'This tool takes: ' + known.join(', ') : 'This tool takes no arguments'}.`);
            }
            return;
          }
          check(props[k], v[k], k);
        });
      }
    }
    try { check(schema, value, 'arguments'); return null; }
    catch (e) { if (e.isArgError) return e.message; throw e; }
  }

  const api = { MCP_TOOL_DEFS, MCP_SERVER_INSTRUCTIONS, mcpListedTools, mcpCheckArgs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
