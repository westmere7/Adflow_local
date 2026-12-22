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
//   * `where: 'main'` tools run in the main process (window screenshots);
//     `readsFile: { arg, exts }` — the main process checks that argument's path
//     against the shared folders and stages the bytes for the page;
//     `timeoutMs` — a longer limit for slow tools (exports); `actionArgs` (and
//     `defaultAction`) — which arguments each `action` takes, enforced by
//     mcpCheckToolArgs. Private fields are never sent to clients (mcpListedTools).
// ============================================================================

(function (root) {
  const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  const ID = { type: 'string', minLength: 1, maxLength: 80 };
  const TAB_ID = { ...ID, description: 'Tab ID from adflow_project_info. Omit for the tab on screen.' };
  // Plain types only (no anyOf/oneOf): Gemini-based agents (Antigravity) and
  // other clients accept a smaller JSON Schema subset than Claude does.
  const VERSION = { type: 'integer', minimum: 0, maximum: 100000, description: 'Data version to show: a row index from adflow_project_info (0-based). Omit for the version on screen.' };
  const TEMPLATE = { type: 'boolean', description: 'true: show the layout without any data row (the template), whatever version is on screen.' };


  // ---- Shared schema pieces for the editing tools ----------------------------
  const num = (min, max, description) => ({ type: 'number', minimum: min, maximum: max, ...(description ? { description } : {}) });
  const bool = (description) => ({ type: 'boolean', ...(description ? { description } : {}) });
  const str = (max, description) => ({ type: 'string', maxLength: max, ...(description ? { description } : {}) });
  const IDS = (description, max = 300) => ({ type: 'array', items: ID, minItems: 1, maxItems: max, description });
  const DIR4 = ['up', 'down', 'left', 'right'];
  const WEIGHTS = ['100', '200', '300', '400', '500', '600', '700', '800', '900'];
  const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
  const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

  // Layer properties, as the props panel edits them (the handler applies the
  // panel's own side rules: font weights, text background, lock ratio, data slots).
  const LAYER_PROPS = {
    type: 'object',
    description: 'Layer properties to set. Positions and sizes are in ad pixels. Only the properties given change.',
    properties: {
      name: str(200, 'Layer name (as in the Layers panel).'),
      x: num(-10000, 10000), y: num(-10000, 10000),
      width: num(1, 10000), height: num(1, 10000),
      rotation: num(-3600, 3600, 'Degrees.'),
      opacity: num(0, 100, 'Percent. For rect, circle and button it is the fill opacity.'),
      hidden: bool(), locked: bool(),
      lockRatio: bool('Keep the width/height ratio when one side changes.'),
      persistence: { type: 'string', enum: ['top', 'bottom', 'frame'], description: 'top / bottom: on every frame (Always Top / Always Bottom). frame: on one frame only (give frameId).' },
      frameId: { type: 'integer', minimum: 1, description: 'The frame a "frame" layer belongs to.' },
      role: str(40, 'Auto-Resize role: background-image, rmit-logo, cta-button, heading, subheading, cricos, main-image, rfwn, extra-info or misc.'),
      text: str(5000, 'Text of a text or button layer. On a data-version slot it writes the version\'s cell.'),
      fontFamily: str(80, 'One of the fonts adflow_list_presets lists.'),
      weight: { type: 'string', enum: WEIGHTS, description: 'Museo has 300/500/700; Helvetica Neue LT Pro has 300/400/500.' },
      fontSize: num(1, 1000), autoSize: bool('Fit the font size to the box (up to maxFontSize).'), maxFontSize: num(1, 1000),
      color: str(2000, 'Text colour (text, button) or fill (shapes, line): hex, rgb()/rgba() or a gradient.'),
      lineHeight: num(0.3, 400, 'A multiplier (e.g. 1.2); values above 3.5 are pixels.'), lineHeightAuto: bool(),
      letterSpacing: num(-100, 500, 'Pixels.'),
      textAlign: { type: 'string', enum: ['left', 'center', 'right'] },
      verticalAlign: { type: 'string', enum: ['top', 'middle', 'bottom'] },
      hasBg: bool('Text background (highlight) on or off.'), bg: str(2000, 'Text background colour, or a button\'s fill.'),
      bgOpacity: num(0, 100), bgPadL: num(0, 500), bgPadV: num(0, 500), bgCoverage: num(0, 100),
      radius: num(0, 5000, 'Corner radius (rect, button, image).'),
      paddingLR: num(0, 500, 'Button side padding.'), paddingTB: num(0, 500, 'Button top/bottom padding.'),
      wrapText: bool('Button text may wrap.'),
      strokeColor: str(200), strokeWidth: num(0, 200), strokeOpacity: num(0, 100), strokeDash: num(0, 500), strokeGap: num(0, 500),
      assetId: str(500, 'Image layers: an asset id from the project, or data/Elements/RMIT_white.svg, RMIT_full.svg or RMIT_RedPixel.svg.'),
      objectFit: { type: 'string', enum: ['contain', 'cover', 'fill'], description: 'Image fit: contain (Fit), cover (Fill), fill (Stretch).' },
      altText: str(1000),
      isClickArea: bool('Button: clicking it opens the clickTag.'),
      autoHug: bool('Button: the box hugs its text (turned off by setting width/height).'),
      wrapMinSize: num(1, 1000, 'Button with wrapText: the smallest font size it may shrink to.'),
      hyphenate: bool('Text: hyphenate long words at line ends.'),
      keepHyphenWords: bool('Text: never break words that already contain a hyphen.'),
      frameVisibility: {
        type: 'object', description: 'Always Top / Always Bottom layers: show (true) or hide (false) on particular frames, keyed by frame id, e.g. {"3": false}. Replaces the layer\'s earlier per-frame settings; {} clears them.',
        additionalProperties: { type: 'boolean' }
      }
    },
    additionalProperties: false
  };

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
      description: 'Every stored property of one layer, exactly as Adflow keeps it, plus the canvas and frame it belongs to. For a data-version slot, dataSlots gives each field\'s column and the value the version on screen shows (the layer\'s own text is the template\'s).',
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
      description: 'Adflow\'s built-in manual as plain text. Without arguments: the table of contents (section ids). With a section or topic id: that text. id "changelog": what changed in the latest versions. Read it to learn how a feature works before using it.',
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
    // ---- Editing (phase 2). Every editing tool is ONE undo step in Adflow
    // (Ctrl+Z puts it back) and acts on the tab on screen. ----
    {
      name: 'adflow_set_background',
      title: 'Set background',
      description: 'Sets the background colour of canvases of the tab on screen, exactly like the canvas Background colour field. With frameId, only that frame gets the colour (a per-frame background; other frames keep theirs). Without frameId, the colour applies to every frame and replaces any per-frame backgrounds. Without canvasIds, every canvas of the tab. One undo step. Check the result with adflow_render or adflow_contact_sheet.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          color: { type: 'string', minLength: 1, maxLength: 2000, description: 'A hex colour (#RRGGBB, #RGB or #RRGGBBAA), rgb()/rgba(), or a linear-gradient()/radial-gradient() as Adflow\'s colour picker writes it.' },
          frameId: { type: 'integer', minimum: 1, description: 'Only this frame (see adflow_project_info for frame ids). Omit for every frame.' },
          canvasIds: { type: 'array', items: ID, maxItems: 50, description: 'Only these canvases. Omit for every canvas of the tab on screen.' }
        },
        required: ['color'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_add_layer',
      title: 'Add layer',
      description: 'Adds a new layer (text, button, rect, circle, line, image, pixel, or a full-canvas background) to canvases of the tab on screen — one copy per canvas. Give props to set it up in the same call. arrange:true places it with Auto-Arrange on each canvas (as "Add to all canvases and auto-arrange"); link:true links the copies into one link group. One undo step. Returns the new layer ids.',
      annotations: EDIT,
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['text', 'button', 'rect', 'circle', 'line', 'image', 'pixel', 'background'] },
          canvasIds: IDS('Canvases to add it to. Omit for the canvas selected on screen.', 50),
          props: LAYER_PROPS,
          arrange: bool('Place it with Auto-Arrange (by its role) on each canvas.'),
          link: bool('Link the new copies across canvases into one link group.')
        },
        required: ['type'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_update_layers',
      title: 'Update layers',
      description: 'Changes properties of one or many layers — position, size, text, font, colours, background, stroke, image, visibility, frame, role… — all as ONE undo step. Applies the props panel\'s own rules (font weights, text background, lock ratio; text on a data-version slot writes the version\'s cell). Locked layers are only changed with allowLocked:true. includeLinked:true then pushes each changed layer to its link group, as "Push changes to group" does (positions never sync).',
      annotations: EDIT,
      inputSchema: {
        type: 'object',
        properties: {
          updates: {
            type: 'array', minItems: 1, maxItems: 300,
            items: {
              type: 'object',
              properties: { layerId: ID, canvasId: { ...ID, description: 'Optional; speeds up the lookup.' }, props: LAYER_PROPS },
              required: ['layerId', 'props'],
              additionalProperties: false
            }
          },
          allowLocked: bool('Allow changes to locked layers (they stay locked).'),
          includeLinked: bool('Push each changed layer to its link group afterwards.')
        },
        required: ['updates'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_delete_layers',
      title: 'Delete layers',
      description: 'Deletes layers from the tab on screen (link groups and data slots left empty are tidied up). Destructive: set confirm:true only after the user agreed. One undo step.',
      annotations: DESTRUCTIVE,
      inputSchema: {
        type: 'object',
        properties: { layerIds: IDS('Layers to delete.'), confirm: bool('Must be true.') },
        required: ['layerIds', 'confirm'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_arrange',
      title: 'Arrange layers',
      description: 'Order, group, align, mask, duplicate or copy layers. front/back/forward/backward move layers within their own section (Always Top, the frame, Always Bottom); a mask moves with its image. group/ungroup: layers on one canvas, same section. align: snap to the canvas (horizontal left|center|right, vertical top|middle|bottom). mask: the given shape (rect, circle or pixel, on a frame) clips the image directly below it; unmask turns it back into a shape. duplicate: copies beside the originals (as Clone). copy-to: copies onto other canvases at the same relative spot (as Paste in Place), on frameId or the frame on screen. reset-transform: rotation 0 and the type\'s default size (as Reset Transform). One undo step.',
      annotations: EDIT,
      actionArgs: { front: ['layerIds'], back: ['layerIds'], forward: ['layerIds'], backward: ['layerIds'], group: ['layerIds'], ungroup: ['layerIds'], align: ['layerIds', 'horizontal', 'vertical'], mask: ['layerIds'], unmask: ['layerIds'], duplicate: ['layerIds'], 'copy-to': ['layerIds', 'canvasIds', 'frameId'], 'reset-transform': ['layerIds'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['front', 'back', 'forward', 'backward', 'group', 'ungroup', 'align', 'mask', 'unmask', 'duplicate', 'copy-to', 'reset-transform'] },
          layerIds: IDS('The layers.'),
          canvasIds: IDS('copy-to: the canvases to copy onto.', 50),
          frameId: { type: 'integer', minimum: 1, description: 'copy-to: the frame for copies of frame layers (default: the frame on screen).' },
          horizontal: { type: 'string', enum: ['left', 'center', 'right'] },
          vertical: { type: 'string', enum: ['top', 'middle', 'bottom'] }
        },
        required: ['action', 'layerIds'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_import_image',
      title: 'Import image',
      description: 'Imports an image file (png, jpg, gif, webp, svg, bmp, avif) from a folder the user shared with agents, into the project. With layerId it replaces that image layer\'s picture (a data-version slot: the picture of the version on screen, on every size; other versions keep theirs); with canvasIds it adds a new image layer to each canvas, fitted to 80% of the canvas and centred (then adjust with adflow_update_layers). One undo step.',
      annotations: EDIT,
      readsFile: { arg: 'path', exts: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.avif'] },
      inputSchema: {
        type: 'object',
        properties: {
          path: str(2000, 'The image file: a path inside a shared folder, or relative to the first shared folder.'),
          layerId: { ...ID, description: 'Replace the picture of this image layer.' },
          canvasIds: IDS('Add a new image layer to these canvases.', 50),
          frameId: { type: 'integer', minimum: 1, description: 'Frame for new layers (default: the frame on screen).' }
        },
        required: ['path'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_image',
      title: 'Compress or crop an image',
      description: 'Image layer tools from the props panel. compress: re-encode the picture at a quality (10–100) and format (auto = JPEG, or PNG when it has transparency, or WebP when the project compresses to WebP), as the Compress dialog. auto-compress: pick the best quality that brings the canvas under its size limit, as the Auto button. crop: crop and/or level the picture (x, y, w, h are fractions 0–1 of the rotated picture; rotation in degrees, baked into the picture), as Crop & Level; the layer keeps its width and takes the new picture\'s proportions. restore: back to the original picture. On a data-version image slot, crop writes the version\'s cell. One undo step.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      actionArgs: { compress: ['layerId', 'quality', 'format'], 'auto-compress': ['layerId'], crop: ['layerId', 'crop', 'rotation'], restore: ['layerId'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['compress', 'auto-compress', 'crop', 'restore'] },
          layerId: ID,
          quality: { type: 'integer', minimum: 10, maximum: 100, description: 'compress.' },
          format: { type: 'string', enum: ['auto', 'jpeg', 'webp', 'png'], description: 'compress (default auto).' },
          crop: {
            type: 'object', description: 'crop: the kept part, as fractions of the (rotated) picture.',
            properties: { x: num(0, 1), y: num(0, 1), w: num(0.001, 1), h: num(0.001, 1) },
            required: ['x', 'y', 'w', 'h'], additionalProperties: false
          },
          rotation: num(-180, 180, 'crop: level the picture by this many degrees.')
        },
        required: ['action', 'layerId'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_animate',
      title: 'Animate layers',
      description: 'Sets entrance (in), exit (out) and FX (continuous effect) animation on layers, as the Animation section of the props panel does. Give only the parts to change; type picks the preset and the other fields its options (adflow_list_presets lists presets; text-only presets need text or button layers). Exit plays only when the entrance is on, and only on frame layers. For Move FX use adflow_move_fx. includeLinked:true applies the same settings to the layers linked with them. One undo step.',
      annotations: EDIT,
      inputSchema: {
        type: 'object',
        properties: {
          layerIds: IDS('The layers.'),
          includeLinked: bool('Also apply to every layer in the same link groups.'),
          entrance: {
            type: 'object',
            properties: {
              enabled: bool(), type: { type: 'string', enum: ['none', 'fade-in', 'slide', 'swipe', 'zoom', 'split', 'blur', 'typing', 'word-pop', 'rise', 'cursor'] },
              duration: num(0.05, 600, 'Seconds.'), delay: num(0, 3600, 'Seconds into the frame.'),
              direction: { type: 'string', enum: [...DIR4, 'closest'], description: 'slide, swipe, rise: where it comes from; closest = nearest canvas edge.' },
              distance: num(1, 5000, 'slide: pixels.'), fade: bool(), bounce: bool('slide, zoom.'),
              rotateOffset: num(-3600, 3600, 'slide: starting rotation, degrees.'),
              zoomFrom: num(0, 1000, 'zoom: starting size, percent.'),
              zoomAnchor: { type: 'string', enum: ['top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'] },
              angle: num(-360, 360, 'split: degrees.'), blurAmount: num(0, 500, 'blur: pixels.'),
              unit: { type: 'string', enum: ['letter', 'word', 'line'], description: 'typing: letter|word; word-pop: word|line; rise: letter|word|line.' },
              animateBg: bool('Text with a background / buttons: animate the background too.'),
              bgOffset: num(-60, 60, 'Text with an animated background: its delay offset, seconds.'),
              stagger: bool('Buttons, zoom: the text follows the button a moment later.'),
              cursorColor: str(200), cursorShow: bool(),
              cursorSplit: { type: 'string', enum: ['block', 'line'], description: 'cursor: the whole text behind one cursor, or one line at a time.' },
              cursorCenter: bool('cursor: keep the text centred as it emerges.')
            },
            additionalProperties: false
          },
          exit: {
            type: 'object',
            properties: {
              enabled: bool(), type: { type: 'string', enum: ['fade-out', 'slide', 'swipe', 'zoom', 'blur', 'untype', 'unreveal'] },
              start: num(0, 3600, 'Seconds after the entrance delay.'), duration: num(0.05, 600),
              direction: { type: 'string', enum: [...DIR4, 'closest'] }, distance: num(1, 5000), fade: bool()
            },
            additionalProperties: false
          },
          fx: {
            type: 'object',
            properties: {
              enabled: bool(), type: { type: 'string', enum: ['none', 'pulse', 'float', 'flash', 'wiggle', 'spin', 'heartbeat', 'zoom', 'underline'] },
              delay: num(0, 3600), speed: num(1, 100000, 'Percent (pulse, float, flash, wiggle, heartbeat, underline).'),
              duration: num(0.1, 3600, 'Seconds (spin, zoom).'), ease: bool(), once: bool('zoom: run once instead of looping.'),
              scale: num(1, 1000, 'pulse / heartbeat: percent.'), range: num(0, 5000, 'float: pixels.'),
              direction: { type: 'string', enum: DIR4, description: 'float.' },
              zoomTarget: num(1, 1000, 'zoom: percent.'), spinTarget: num(-36000, 36000, 'spin: degrees.'), spinRepeat: { type: 'integer', minimum: 1, maximum: 1000 },
              underlineColor: str(200), underlineSize: num(0, 200), underlineOffset: num(-200, 200)
            },
            additionalProperties: false
          }
        },
        required: ['layerIds'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_move_fx',
      title: 'Move FX',
      description: 'Sets the Move FX (a path animation) on layers. single: one move between an offset (fromX, fromY) and the layer\'s position. multi: up to 5 steps, each with its own waypoint (offset from the layer position), transition and stay times, easing and look (scale, rotation, opacity). towards is the panel\'s "Towards target": true starts at the layout position and travels OUT to the offset/waypoints (it ends there); false travels from the offset/waypoints and LANDS on the layout position — use false for a move that settles into the layout. Turning Move off: use adflow_animate with fx.enabled:false. One undo step.',
      annotations: EDIT,
      inputSchema: {
        type: 'object',
        properties: {
          layerIds: IDS('The layers.'),
          mode: { type: 'string', enum: ['single', 'multi'] },
          towards: bool('As the panel\'s "Towards target": true ends AT the offset/waypoints; false lands on the layout position.'), delay: num(0, 600), ease: bool('single: ease in and out.'), once: bool('Run once (otherwise loops).'),
          duration: num(0.1, 600, 'single: seconds. multi: rescales the steps to this total.'),
          fromX: num(-10000, 10000), fromY: num(-10000, 10000), rotate: num(-3600, 3600), zoom: num(1, 1000, 'single: percent at the end.'), fade: bool(),
          ghost: bool('Show the path\'s ghost in the editor (editor only; not in the ad).'),
          segments: {
            type: 'array', minItems: 1, maxItems: 5,
            items: {
              type: 'object',
              properties: {
                x: num(-10000, 10000), y: num(-10000, 10000), duration: num(0.05, 60), stay: num(0, 60),
                ease: { type: 'string', enum: ['linear', 'in', 'out', 'inout', 'bounce'] },
                scale: num(1, 1000), rotation: num(-3600, 3600), opacity: num(0, 100)
              },
              required: ['x', 'y'],
              additionalProperties: false
            }
          },
          layoutLook: {
            type: 'object', description: 'multi: scale/rotation/opacity at the layout position.',
            properties: { scale: num(1, 1000), rotation: num(-3600, 3600), opacity: num(0, 100) },
            additionalProperties: false
          }
        },
        required: ['layerIds', 'mode'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_brand',
      title: 'Add brand elements',
      description: 'Adds an RMIT brand element (CRICOS, RFWN text, RMIT logo white / full colour / red pixel, pixel shape) or the Logo + RFWN + CRICOS set to canvases of the tab on screen, exactly as the Brand Elements / Brand Sets menus do. arrange:true places them with Auto-Arrange. One undo step.',
      annotations: EDIT,
      inputSchema: {
        type: 'object',
        properties: {
          element: { type: 'string', enum: ['cricos', 'rfwn', 'logo_white', 'logo_full', 'logo_red', 'pixel'] },
          set: { type: 'string', enum: ['logo_rfwn_cricos'] },
          canvasIds: IDS('Canvases. Omit for every canvas of the tab.', 50),
          arrange: bool('Place them with Auto-Arrange.')
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_clear_canvases',
      title: 'Clear canvases',
      description: 'Removes every layer from canvases of the tab on screen — like the Clear (Current / Others / All) buttons. The canvases stay. Give canvasIds to clear those, or keepCanvasIds to clear every canvas except those. Destructive: set confirm:true only after the user agreed. One undo step.',
      annotations: DESTRUCTIVE,
      inputSchema: {
        type: 'object',
        properties: {
          canvasIds: IDS('Canvases to clear.', 50),
          keepCanvasIds: IDS('Clear every canvas except these.', 50),
          confirm: bool('Must be true.')
        },
        required: ['confirm'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_canvas',
      title: 'Canvases',
      description: 'Adds, removes, duplicates, resizes, renames or reorders canvases (ad sizes) of the tab on screen, or sets "Use entire canvas as click area". add-guide / clear-guides: the editor\'s ruler guides. move: where the canvas sits on the board (as dragging it). add: a new size, empty (or content:"starter" for Adflow\'s starter layers), placed on the board. duplicate: a full copy with new layer ids (the copy\'s layers stay in their link groups). resize changes the size only — layers do not move (use adflow_auto_resize to re-lay them out). remove needs confirm:true when the canvas has layers; the last canvas cannot be removed. One undo step.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      actionArgs: { add: ['width', 'height', 'name', 'content'], remove: ['canvasId', 'confirm'], duplicate: ['canvasId', 'name'], resize: ['canvasId', 'width', 'height'], rename: ['canvasId', 'name'], reorder: ['canvasId', 'index'], 'click-area': ['canvasId', 'fullClickArea'], 'add-guide': ['orientation', 'position', 'canvasId'], 'clear-guides': [], move: ['canvasId', 'x', 'y'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'remove', 'duplicate', 'resize', 'rename', 'reorder', 'click-area', 'add-guide', 'clear-guides', 'move'] },
          x: num(0, 3000, 'move: the canvas\'s left edge on the board.'), y: num(0, 3000, 'move: its top edge on the board.'),
          orientation: { type: 'string', enum: ['horizontal', 'vertical'], description: 'add-guide.' },
          position: num(-10000, 10000, 'add-guide: board position in pixels (canvasId given: relative to that canvas\'s top-left).'),
          canvasId: { ...ID, description: 'The canvas (all actions but add).' },
          width: { type: 'integer', minimum: 20, maximum: 2900 }, height: { type: 'integer', minimum: 20, maximum: 2900 },
          name: str(120, 'Canvas name (add, rename).'),
          content: { type: 'string', enum: ['empty', 'starter'], description: 'add: empty (default) or Adflow\'s starter layers.' },
          index: { type: 'integer', minimum: 0, maximum: 1000, description: 'reorder: new position, 0 = first.' },
          fullClickArea: bool('click-area: the whole canvas opens the clickTag (true) or only buttons marked as click areas (false).'),
          confirm: bool('remove: must be true when the canvas has layers.')
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_frame',
      title: 'Frames',
      description: 'Adds, duplicates, removes or reorders frames (they apply to every canvas), sets a frame\'s duration, skip flag and transition, or copies a frame\'s layers onto other frames (sync, as Frame Sync). duplicate copies the frame\'s layers on every canvas (new ids, not linked) plus its timing, transition and background. remove deletes that frame\'s layers on every canvas — confirm:true is needed when it has layers; the last frame cannot be removed. skip: at most one frame is skipped (the static fallback); skipping one unskips the others. The transition belongs to the frame arriving; frame 1\'s only plays when the ad loops. One undo step.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      actionArgs: { add: ['index', 'duration', 'skip', 'transition'], duplicate: ['frameId', 'index', 'duration', 'transition'], remove: ['frameId', 'confirm'], move: ['frameId', 'index'], set: ['frameId', 'duration', 'skip', 'transition'], sync: ['frameId', 'targetFrameIds', 'canvasIds', 'clearTargets', 'keepVisibility', 'keepLock', 'keepRoles', 'keepLinks'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'duplicate', 'remove', 'move', 'set', 'sync'] },
          targetFrameIds: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: 50, description: 'sync: frames to copy frameId\'s layers onto (as Frame Sync).' },
          canvasIds: IDS('sync: the canvases (default: every canvas).', 50),
          clearTargets: bool('sync: remove the target frames\' own layers first.'),
          keepVisibility: bool('sync: copies keep hidden/shown (default true).'),
          keepLock: bool('sync: copies keep locked (default true).'),
          keepRoles: bool('sync: copies keep their roles (default true).'),
          keepLinks: bool('sync: copies stay in their link groups (default false).'),
          frameId: { type: 'integer', minimum: 1, description: 'The frame (all actions but add).' },
          index: { type: 'integer', minimum: 0, maximum: 100, description: 'add / move: position, 0 = first. Default: at the end (add), after the source (duplicate).' },
          duration: num(0.1, 600, 'Seconds.'),
          skip: bool('Skip in play and export (the static fallback frame).'),
          transition: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['none', 'fade', 'slide', 'push', 'swipe', 'zoom', 'split', 'iris', 'blur', 'corner-fold', 'parallax', 'lift', 'flip', 'punch'] },
              duration: num(0.1, 10, 'Seconds.'), fade: bool(), bounce: bool('slide, push, zoom.'),
              direction: { type: 'string', enum: ['left', 'right', 'up', 'down', 'short', 'long', 'top-left', 'top-right', 'bottom-left', 'bottom-right'], description: 'slide/push/swipe/split/parallax/lift/flip: left|right|up|down|short|long. corner-fold: a corner.' },
              zoomFrom: num(0, 500), irisShape: { type: 'string', enum: ['circle', 'square', 'diamond', 'rmit-pixel'] },
              irisOrigin: { type: 'string', enum: ['center', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] },
              blurAmount: num(0, 100), blurScale: num(10, 500), punchTo: num(105, 400), punchBlur: num(0, 60),
              excludePersistent: bool('Always Top/Bottom layers stay still during the transition.')
            },
            additionalProperties: false
          },
          confirm: bool('remove: must be true when the frame has layers.')
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_tab',
      title: 'Tabs',
      description: 'Adds, duplicates, renames, deletes, reorders or restores project tabs (each a separate ad set with its own undo history). add: an empty ad set in the same sizes; it comes on screen. duplicate: a full copy; it comes on screen. delete needs confirm:true; restore brings back the last tab deleted this session. Tab changes are not undo steps. To bring a tab on screen use adflow_switch_tab.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      actionArgs: { add: ['name'], duplicate: ['tabId', 'name'], rename: ['tabId', 'name'], delete: ['tabId', 'confirm'], move: ['tabId', 'index'], restore: [] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'duplicate', 'rename', 'delete', 'move', 'restore'] },
          tabId: { ...ID, description: 'The tab (duplicate, rename, delete, move). Omit for the tab on screen.' },
          name: str(60, 'rename / add / duplicate: the tab name.'),
          index: { type: 'integer', minimum: 0, maximum: 100, description: 'move: new position, 0 = first.' },
          confirm: bool('delete: must be true.')
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_history',
      title: 'Undo / redo',
      description: 'Undo or redo in the tab on screen, exactly like Ctrl+Z / Ctrl+Shift+Z (each tab has its own undo history; every editing tool call is one step). Returns how many steps remain each way.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      actionArgs: { undo: ['steps'], redo: ['steps'], status: [] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['undo', 'redo', 'status'] },
          steps: { type: 'integer', minimum: 1, maximum: 100, default: 1 }
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_settings',
      title: 'Settings',
      description: 'Reads or changes settings. Without arguments: returns the current preferences (Settings dialog), project settings (Project Settings dialog) and validation checks. preferences are the user\'s (not undoable, not in the project file\'s content); project settings belong to the open project (clickTag and the other project fields are undo steps; the name too, unless the project has tabs). Change preferences only when the user asked.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          preferences: {
            type: 'object',
            properties: {
              theme: { type: 'string', enum: ['default', 'light'] }, uiScale: num(0.8, 1.5, 'Interface size: 0.8, 0.9, 1, 1.1, 1.25 or 1.5.'),
              showRulers: bool(), cropToCanvas: bool(), tempTopDuringDrag: bool(), zoomStep: num(0.01, 0.5),
              defaultBg: str(20, 'Hex colour for new canvases.'),
              snapEnabled: bool(), snapToElements: bool(), snapToCanvas: bool(), snapToGuides: bool(), snapCanvases: bool(),
              snapDistance: { type: 'integer', minimum: 2, maximum: 25 },
              savedHistoryLimit: { type: 'integer', minimum: 5, maximum: 100 }, autosaveInterval: { type: 'integer', minimum: 5, maximum: 60 },
              adSizeLimit: { type: 'integer', minimum: 50, maximum: 1000, description: 'KB.' },
              showSafezones: bool(), outlineMode: bool(), previewCurrentOnly: bool(),
              savedPalette: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 200, description: 'The colour picker\'s saved swatches (hex).' },
              savedGradients: {
                type: 'array', maxItems: 16, description: 'The colour picker\'s saved gradients.',
                items: { type: 'object', properties: { angle: num(0, 360), stops: { type: 'array', minItems: 2, maxItems: 10, items: { type: 'object', properties: { color: str(20), opacity: num(0, 100), pos: num(0, 100), mid: num(0, 1) }, required: ['color', 'pos'], additionalProperties: false } } }, required: ['angle', 'stops'], additionalProperties: false }
              },
              hoverPreview: bool('Hover preview: pointing at Full preview plays the canvases in place.'),
              timelineGrid: { type: 'number', enum: [0.1, 0.2, 0.3, 0.4, 0.5], description: 'Timeline snap step, seconds (existing timings are not re-snapped).' },
              timelineShowAll: bool('Timeline lists every layer, not only animated ones.'),
              startupMode: str(200, 'What Adflow opens with when there is no autosave: fresh, default-project (the base project) or a startup template file name.'),
              exportAdServer: { type: 'string', enum: ['standard', 'adobe'], description: 'The Export dialog\'s ad server.' },
              autoResize: {
                type: 'object', description: 'Auto-Resize settings (saved with the project): which role rules run, and how it behaves.',
                properties: {
                  rulesEnabled: { type: 'object', additionalProperties: { type: 'boolean' }, description: 'Per role, e.g. {"heading": false}.' },
                  relations: { type: 'object', properties: { r1: bool('Align the RMIT logo and RFWN edges.') }, additionalProperties: false },
                  behaviour: {
                    type: 'object',
                    properties: {
                      lockAutoArranged: bool(), lockBrandElements: bool(), includeUnassigned: bool(), showModalInCtxMenu: bool(), syncCanvasBg: bool(),
                      liveLink: { type: 'object', properties: { enabled: bool('Link each generated layer to its source (Live-Link).') }, additionalProperties: false }
                    },
                    additionalProperties: false
                  }
                },
                additionalProperties: false
              },
              validation: {
                type: 'object',
                properties: { textSize: bool(), contrast: bool(), transitionTiming: bool(), infiniteMotion: bool(), cricos: bool(), logo: bool(), brandColors: bool(), brandFonts: bool() },
                additionalProperties: false
              }
            },
            additionalProperties: false
          },
          clearRecentProjects: bool('File ▸ Clear Recent: trim the Open Recent list to its newest entry.'),
          project: {
            type: 'object',
            properties: {
              name: str(120), clickTag: str(2000, 'The landing page URL (https://…).'), author: str(200), comment: str(2000),
              compressFormat: { type: 'string', enum: ['jpeg', 'webp'] }, loopAd: bool('The ad loops.')
            },
            additionalProperties: false
          }
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_link',
      title: 'Link groups',
      description: 'Links layers across canvases so they stay in step (a link group). create: one group from layerIds (one per layer kind). add / remove: layers to or from a group. delete-group: unlinks every member (the layers stay). push: copies one layer\'s settings to the rest of its group (positions never sync). sync: which properties the group keeps in step. list: every link group (or groupId) with its kind, members, Live-Link and which properties it syncs (including those a data slot forces). auto: Auto-Link — links layers with the same name and kind across all canvases. live: Live-Link on/off for groupId (on also pushes from the first member). delete-group-layers: deletes the group AND all its layers (confirm:true). keep-only: keeps layerIds and deletes the other members of their groups (confirm:true). distribute: copies layerIds (one canvas) to the other canvases, scaled to fit, replacing their matching layers — needs confirm:true when something is replaced; link:true links the copies. One undo step.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      actionArgs: { list: ['groupId'], create: ['layerIds', 'name'], add: ['groupId', 'layerIds'], remove: ['layerIds'], 'delete-group': ['groupId'], push: ['layerId'], sync: ['groupId', 'syncProperties'], auto: [], distribute: ['layerIds', 'canvasIds', 'link', 'confirm'], live: ['groupId', 'live'], 'delete-group-layers': ['groupId', 'confirm'], 'keep-only': ['layerIds', 'confirm'], rename: ['groupId', 'name'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'create', 'add', 'remove', 'delete-group', 'push', 'sync', 'auto', 'distribute', 'live', 'delete-group-layers', 'keep-only', 'rename'] },
          live: bool('live: Live-Link on (every edit reaches the whole group at once) or off.'),
          layerIds: IDS('The layers.'),
          layerId: { ...ID, description: 'push: the layer whose settings are copied.' },
          groupId: { ...ID, description: 'add, delete-group, sync: the link group (adflow_list_layers shows each layer\'s linkGroupId).' },
          name: str(120, 'create / rename: the group name.'),
          syncProperties: {
            type: 'object', description: 'sync: true/false per property. Which exist depends on the kind: text, font, fontSize, color, background, textColor, fill, stroke, radius, transform, rotation, image, variant, thickness, opacity, inAnim, outAnim, effect, visibility, customName.',
            properties: Object.fromEntries(['text', 'font', 'fontSize', 'color', 'background', 'textColor', 'fill', 'stroke', 'radius', 'transform', 'rotation', 'image', 'variant', 'thickness', 'opacity', 'inAnim', 'outAnim', 'effect', 'visibility', 'customName'].map(k => [k, { type: 'boolean' }])),
            additionalProperties: false
          },
          canvasIds: IDS('distribute: only to these canvases (default: every other canvas).', 50),
          link: bool('distribute: link the copies with their originals.'),
          confirm: bool('distribute (when it replaces layers), delete-group-layers, keep-only: must be true.')
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_auto_resize',
      title: 'Auto-Resize',
      description: 'Auto-Resize: rebuilds target canvases from a source canvas, placing each layer by its role (heading, logo, CTA…) with the user\'s Auto-Resize rules. It REPLACES the targets\' Always Top/Bottom layers and the given frame\'s layers (other frames are kept) — confirm:true only after the user agreed. includeUnassigned also lays out layers without a role. One undo step.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          sourceCanvasId: ID,
          targetCanvasIds: IDS('Canvases to rebuild (not the source).', 50),
          frameId: { type: 'integer', minimum: 1, description: 'The frame to resize (default: the frame on screen).' },
          includeUnassigned: bool('Also lay out layers that have no role.'),
          confirm: bool('Must be true.')
        },
        required: ['sourceCanvasId', 'targetCanvasIds', 'confirm'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_auto_arrange',
      title: 'Auto-Arrange',
      description: 'Auto-Arrange: snaps layers into Adflow\'s layout for the canvas size, by their roles (logo, RFWN, CRICOS, heading, CTA…), as the Auto-Arrange button does. Only sizes Adflow has a layout for change; the result says which did. layerIds limits it to those layers. save-placement remembers where the role layers now are, so Auto-Arrange and Auto-Resize put them there next time (scope project: this project; global: every project in this Adflow — confirm:true, as it changes other projects too); clear-placement forgets it. One undo step (global placements are not undoable).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      actionArgs: { arrange: ['canvasIds', 'layerIds'], 'save-placement': ['scope', 'confirm', 'canvasIds', 'layerIds'], 'clear-placement': ['scope', 'confirm', 'canvasIds', 'layerIds'] },
      defaultAction: 'arrange',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['arrange', 'save-placement', 'clear-placement'], description: 'Default: arrange.' },
          scope: { type: 'string', enum: ['project', 'global'], description: 'save/clear-placement (default project).' },
          confirm: bool('Needed for scope global.'),
          canvasIds: IDS('Canvases (default: every canvas of the tab on screen).', 50),
          layerIds: IDS('Only these layers.')
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_data',
      title: 'Data versions',
      description: 'Edits the data sheet behind data versions (one ad set per row). import: replace the sheet with CSV text (first row = column names unless noHeaders). set-cells: write cells. add-row / delete-rows / add-column / rename-column / delete-column. bind: make a layer\'s text, color, bg or image a data slot read from a column (for a linked layer the whole group). unbind: turn the slot off (the active version\'s value stays on the layer). version: show a row on the canvases (row index from 0, or -1 for the template). key-column: the column that names versions. select: tick/untick rows (rows). lock: lock the version on screen. sort: by column. move-row / move-column. get: read the sheet (columns, rows, bindings). Every change is one undo step.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      actionArgs: { get: [], import: ['csv', 'noHeaders'], 'set-cells': ['cells'], 'add-row': ['values'], 'delete-rows': ['rows'], 'add-column': ['column'], 'rename-column': ['column', 'newName'], 'delete-column': ['column'], bind: ['layerId', 'field', 'column'], unbind: ['layerId', 'field'], version: ['row'], 'key-column': ['column'], select: ['rows', 'selected'], lock: ['locked'], sort: ['column', 'direction'], 'move-row': ['row', 'index'], 'move-column': ['column', 'index'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['get', 'import', 'set-cells', 'add-row', 'delete-rows', 'add-column', 'rename-column', 'delete-column', 'bind', 'unbind', 'version', 'key-column', 'select', 'lock', 'sort', 'move-row', 'move-column'] },
          selected: bool('select: tick (true) or untick rows — ticked rows are the ones exported with versions:"selected".'),
          locked: bool('lock: lock the version on screen (as the lock icon).'),
          direction: { type: 'string', enum: ['asc', 'desc'], description: 'sort.' },
          index: { type: 'integer', minimum: 0, maximum: 100000, description: 'move-row / move-column: new position.' },
          csv: str(2000000, 'import: CSV (or tab-separated) text.'),
          noHeaders: bool('import: the first row is data; columns are named Column 1, Column 2…'),
          cells: {
            type: 'array', minItems: 1, maxItems: 5000, description: 'set-cells.',
            items: { type: 'object', properties: { row: { type: 'integer', minimum: 0 }, column: str(200), value: str(20000) }, required: ['row', 'column', 'value'], additionalProperties: false }
          },
          values: { type: 'object', description: 'add-row: column → value.', additionalProperties: { type: 'string', maxLength: 20000 } },
          rows: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1, maxItems: 5000, description: 'delete-rows / select: row indexes.' },
          column: str(200, 'add-column / rename-column / delete-column / bind / key-column.'),
          newName: str(200, 'rename-column.'),
          layerId: { ...ID, description: 'bind / unbind.' },
          field: { type: 'string', enum: ['text', 'color', 'bg', 'image'], description: 'bind / unbind: text and color (text, button), color (shapes), image (image layers).' },
          row: { type: 'integer', minimum: -1, description: 'version: the row to show, counted from 0 (Adflow\'s version list counts from 1, so its version 16 is row 15); -1 = the template. move-row: the row to move.' }
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_project_new',
      title: 'New project',
      description: 'Starts a new project (it replaces the project on screen, all tabs): empty in the given sizes, or from the base project (from:"base-project"), or from a startup template (from: its file name, e.g. "RMIT_Generic_3frames.flow"). When the open project has changes that are in no file, it needs confirm:true — ask the user first (or save with adflow_project_save). Not an undo step: the new project starts its own history.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          name: str(120, 'Project name.'),
          sizes: {
            type: 'array', minItems: 1, maxItems: 50,
            items: { type: 'object', properties: { width: { type: 'integer', minimum: 20, maximum: 2900 }, height: { type: 'integer', minimum: 20, maximum: 2900 }, name: str(120) }, required: ['width', 'height'], additionalProperties: false }
          },
          sizeLimitKb: { type: 'integer', minimum: 1, maximum: 100000, description: 'Maximum ad size in KB (default 150).' },
          bgColor: str(20, 'Background for the canvases (hex, default #0f172a).'),
          clickTag: str(2000, 'Landing page URL (default https://www.rmit.edu.au/).'),
          from: str(200, 'empty (default; needs sizes), base-project, or a startup template\'s file name.'),
          confirm: bool('Needed when the open project has unsaved changes.')
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_project_open',
      title: 'Open project',
      description: 'Opens a project, replacing the one on screen: a .flow file from a folder the user shared with agents (Settings ▸ AI Agents ▸ Folders), or an entry of File ▸ Open Recent (recent: its number, 0 = newest, as adflow_project_info lists them). When the open project has changes that are in no file, it needs confirm:true — ask the user first.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      readsFile: { arg: 'path', exts: ['.flow'] },
      timeoutMs: 300000,
      inputSchema: {
        type: 'object',
        properties: {
          path: str(2000, 'The .flow file: a path inside a shared folder, or relative to the first shared folder.'),
          recent: { type: 'integer', minimum: 0, maximum: 50, description: 'An Open Recent entry instead of a file (0 = newest).' },
          confirm: bool('Needed when the open project has unsaved changes.')
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_project_save',
      title: 'Save project',
      description: 'Saves the whole project (every tab, images included) as a .flow file in a folder the user shared with agents. An existing file is only replaced with overwrite:true. The project then shows as saved.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      timeoutMs: 300000,
      inputSchema: {
        type: 'object',
        properties: {
          path: str(2000, 'Where to save: a .flow path inside a shared folder (or relative to the first one). Default: <project name>.flow in the first shared folder.'),
          overwrite: bool('Replace an existing file.'),
          as: { type: 'string', enum: ['project', 'template', 'base-project', 'browser'], description: 'browser: Save to browser (Adflow\'s own copy, no file; as File ▸ Save to browser). project (default); template: a .template.flow (no undo history; does not change the project\'s saved state); base-project: makes this the base project New Project starts from (in Adflow, no file; replaces the current one — confirm:true).' },
          confirm: bool('Needed for as:"base-project".')
        },
        additionalProperties: false
      }
    },
    {
      name: 'adflow_export',
      title: 'Export',
      description: 'Exports ads from the tab on screen into a folder the user shared with agents, as the Export dialog does. zip: an HTML5 ad zip per canvas (for the ad server set in Adflow). png: a still per canvas (and frame). video: MP4 (or WebM) per canvas. gif: animated GIF per canvas. portal: one preview-portal HTML file with every canvas. versions: also export data versions (all, selected, or one row) — each version in its own sub-folder. Files are named <project>_<W>x<H>…; existing files are only replaced with overwrite:true. Video and GIF take a while: export a few canvases per call.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      timeoutMs: 600000,
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['zip', 'png', 'video', 'gif', 'portal'] },
          canvasIds: IDS('Canvases (default: every canvas of the tab on screen).', 50),
          folder: str(2000, 'Folder for the files: inside a shared folder (or relative to the first one). Default: the first shared folder.'),
          prefix: str(80, 'File name prefix (default: the project name).'),
          frameIds: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: 20, description: 'png: frames to export (default: the frame on screen).' },
          includeSkippedFrames: bool('zip, video, gif, portal: include skipped frames.'),
          versions: { type: 'string', enum: ['none', 'all', 'selected', 'active'], description: 'Data versions: none (the template / what is on screen; default), all rows, rows ticked in the data panel, or the version on screen.' },
          fps: { type: 'integer', enum: [10, 20, 24, 25, 30, 50, 60], description: 'video: 24, 30 or 60 (default 30). gif: 10, 20, 25 or 50 (default 20).' },
          bitrateMbps: num(0.5, 16, 'video (default 5).'),
          colors: { type: 'integer', enum: [32, 64, 128, 256], description: 'gif (default 256).' },
          compression: { type: 'string', enum: ['none', 'light', 'medium', 'strong'], description: 'gif (default none).' },
          tabId: { ...ID, description: 'Export another tab (as the Export dialog\'s Tab picker); it comes on screen for the export and the tab you were on comes back after.' },
          adServer: { type: 'string', enum: ['standard', 'adobe'], description: 'zip / portal: the ad server the HTML5 is built for (default: the one set in Adflow\'s Export dialog; this call does not change it).' },
          overwrite: bool('Replace existing files.')
        },
        required: ['format'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_assets',
      title: 'Asset library',
      description: 'The project\'s Assets panel: saved layers and groups to reuse, in folders. list: every asset (id, name, kind, folder) and folder. folder-create / folder-rename / folder-delete (its assets move out, or are deleted too with deleteContents:true) / move (an asset into a folder, or out with folderId omitted). save: saves layerIds (one canvas; a grouped layer brings its group) as a new asset, with its data-slot bindings. place: puts a copy of an asset on canvases (centred, on the frame on screen or frameId). rename / delete (the RMIT stock assets cannot be deleted). Saving and deleting assets are not undo steps (as in the panel); placing is.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      actionArgs: { list: [], save: ['layerIds', 'name', 'folderId'], place: ['assetId', 'canvasIds', 'frameId'], rename: ['assetId', 'name'], delete: ['assetId'], 'folder-create': ['name'], 'folder-rename': ['folderId', 'name'], 'folder-delete': ['folderId', 'deleteContents'], move: ['assetId', 'folderId'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'save', 'place', 'rename', 'delete', 'folder-create', 'folder-rename', 'folder-delete', 'move'] },
          folderId: { ...ID, description: 'folder-rename / folder-delete / move / save: the folder.' },
          deleteContents: bool('folder-delete: also delete the assets in it.'),
          layerIds: IDS('save: the layers.'),
          assetId: { ...ID, description: 'place / rename / delete.' },
          canvasIds: IDS('place: the canvases (default: the canvas selected on screen).', 50),
          frameId: { type: 'integer', minimum: 1, description: 'place: frame for the copies (default: the frame on screen).' },
          name: str(120, 'save / rename / folder-create / folder-rename: the name.')
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_view',
      title: 'Show a frame, canvas or layers',
      description: 'Changes what is on screen, as clicking around the editor does — not an edit, not an undo step. frame: show that frame (as the frame picker). canvas: select a canvas and zoom to it (as clicking it in the Canvases list). layers: select layers so the user can see which ones you mean (as clicking them in the Layers panel). fit: show every canvas. zoom: zoom to a percentage (on a canvas, or the middle of the board). preview: Full preview on or off. play: play the frame on screen in the editor (the timeline\'s Play) or stop. timeline: open or close the timeline panel. isolate: isolation mode on a layer\'s element group (as double-clicking a group), or off.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      actionArgs: { frame: ['frameId'], canvas: ['canvasId', 'zoom'], layers: ['layerIds'], fit: [], zoom: ['percent', 'canvasId'], preview: ['on'], play: ['on'], timeline: ['open'], isolate: ['layerId', 'on'] },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['frame', 'canvas', 'layers', 'fit', 'zoom', 'preview', 'play', 'timeline', 'isolate'] },
          percent: num(5, 800, 'zoom: the zoom level, percent (100 = actual size).'),
          on: bool('preview / play / isolate: on (true) or off (false).'),
          open: bool('timeline: open (true) or closed (false).'),
          layerId: { ...ID, description: 'isolate: a layer of the element group to isolate.' },
          frameId: { type: 'integer', minimum: 1, description: 'frame: the frame to show.' },
          canvasId: { ...ID, description: 'canvas: the canvas to select.' },
          zoom: bool('canvas: also zoom to it (default true).'),
          layerIds: IDS('layers: the layers to select (all on one canvas).')
        },
        required: ['action'],
        additionalProperties: false
      }
    },
    {
      name: 'adflow_batch',
      title: 'Batch of edits',
      description: 'Runs several editing tools in order as ONE undo step: one Ctrl+Z in Adflow takes the whole batch back. All or nothing — if any step fails, every step is undone and the error says which one failed. Only editing tools can be steps (not reading, tabs, undo/redo, files, export or settings). Use it for a change that belongs together, such as a re-layout of several layers.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array', minItems: 1, maxItems: 100,
            description: 'The edits, in order. Each is { "tool": "<editing tool name>", "arguments": { ...that tool\'s arguments } }.',
            items: {
              type: 'object',
              properties: {
                tool: { type: 'string', minLength: 1, maxLength: 64, description: 'An editing tool, e.g. adflow_update_layers.' },
                arguments: { type: 'object', description: 'That tool\'s arguments.' }
              },
              required: ['tool'],
              additionalProperties: false
            }
          }
        },
        required: ['steps'],
        additionalProperties: false
      }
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

  // The primer every agent receives when it connects (MCP "instructions"). It is
  // the agent's only orientation besides the tool descriptions and the manual, so
  // it carries the workflow, the rules that are easy to get wrong, and RMIT's
  // brand rules (the app's own validation values plus the user's house style).
  // KEEP IN STEP WITH THE APP: change it when a rule or workflow changes.
  const MCP_SERVER_INSTRUCTIONS = [
    'Adflow builds RMIT University HTML5 display ads in several sizes at once. A project has tabs (separate ad sets); a tab has canvases (one per ad size), frames (shared by every canvas, shown one after another, each with a transition) and layers. A layer is on one frame, or on every frame (Always Top / Always Bottom: logo, tagline, CRICOS). Linked layers (link groups) stay in step across sizes. Data versions are rows of a data sheet that change the copy and pictures of bound layers (data slots).',
    '',
    'HOW TO WORK',
    '1. Look first: adflow_project_info, then adflow_contact_sheet (per frame) or adflow_render. adflow_read_manual explains any feature.',
    '2. Edit with IDs from those results; nothing depends on what is selected on screen. Each edit is one undo step (Ctrl+Z in Adflow); a tool that fails changes nothing; adflow_batch makes several edits one step.',
    '3. Check your work: render or contact-sheet EVERY size on EVERY frame you touched (and a few data versions), then adflow_validate. Fix what you see before reporting.',
    '4. To make other sizes from one: adflow_auto_resize (per frame), then lay each size out by hand with adflow_update_layers — the automatic result is a starting point, not a finished layout.',
    '5. Ask the user before anything that sets confirm:true (deleting, replacing a project or file, Auto-Resize, clearing canvases, global placements). Projects are the user\'s work: do not save, export or change settings unless asked.',
    '6. adflow_view shows the user what you mean (a frame, a canvas, selected layers); it is not an edit.',
    '',
    'EASY TO GET WRONG',
    '- Data slots: editing a bound text or picture while a version is on screen writes that version\'s cell (all sizes), not the template. A bound picture is the same on every size of a version by design.',
    '- Versions: Adflow\'s list counts from 1; the data tool\'s row counts from 0 (version 16 = row 15).',
    '- Move FX: towards:false lands on the layout position (use it for moves that settle); towards:true ends away from it.',
    '- Masks: the mask shape (pixel, circle, rect) sits directly above its image and moves with it.',
    '- Timing: an exit\'s start counts from the entrance\'s start; keep every animation within its frame\'s duration (adflow_frame set duration) — the tools warn when one runs past it.',
    '- Locked layers (brand elements) need allowLocked:true and stay locked.',
    '',
    'RMIT BRAND (adflow_validate checks colours, type, logo, CRICOS, contrast and timing; check the layout rules by eye)',
    '- Colours: RMIT Red #E61E2A, RMIT Navy #000054, white. Use the exact values; near-misses are flagged.',
    '- Type: Museo (headlines, weight 700) and Helvetica Neue LT Pro (small copy) only.',
    '- Every ad shows the RMIT logo and the CRICOS line "CRICOS: 00122A | RTO: 3046"; use the white logo on red or navy, the full-colour logo with navy tagline and CRICOS on light or yellow backgrounds.',
    '- The tagline "Ready for what\'s next" runs on at most two lines ("Ready for" / "what\'s next"), never more. Its text aligns to the side it is on: right-aligned on the right of the ad, left-aligned on the left. Stacked above the logo on the right, it ends at the logo\'s right edge, at the top margin with the logo at the bottom margin, its font size about a tenth of the logo\'s width.',
    '- The RMIT pixel (usually masking a photo) is a brand device: the canvas edge may crop about 10% of it at most. On short banners (728×90, 320×50) make the pixel smaller and scale its photo with it, rather than letting it run off.',
    '- Readable: text contrast meets WCAG AA; nothing smaller than the minimum size; frames at least 1s; transitions at least 0.2s; looping effects only when asked (prefer "once").',
    '- Keep text, logo, tagline and CRICOS inside the canvas, clear of each other and of photos.',
    '- Each ad stays under the size limit (adflow_project_info sizeLimitKb, usually 150 KB); adflow_image auto-compress helps.',
    'Ask the user for anything else about their brand or campaign; they may have house rules beyond these.'
  ].join('\n');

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
  // above: type, properties, required, additionalProperties (false or a schema), enum,
  // min/max, minLength/maxLength, items, minItems/maxItems, anyOf). Returns a message the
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
        if (sc.minItems != null && v.length < sc.minItems) fail(`${path} needs at least ${sc.minItems} item${sc.minItems === 1 ? '' : 's'}`);
        if (sc.maxItems != null && v.length > sc.maxItems) fail(`${path} has more than ${sc.maxItems} items`);
        v.forEach((x, i) => check(sc.items, x, `${path}[${i}]`));
      }
      if (ty === 'object') {
        const props = sc.properties || {};
        (sc.required || []).forEach(k => { if (v[k] === undefined) fail(`${k} is required`); });
        const sub = (k) => (path === 'arguments' ? k : `${path}.${k}`);
        Object.keys(v).forEach(k => {
          if (!props[k]) {
            if (sc.additionalProperties === false) {
              const known = Object.keys(props);
              const where = path === 'arguments' ? 'This tool takes' : `${path} takes`;
              fail(`Unknown ${path === 'arguments' ? 'argument' : 'property'} "${sub(k)}". ${known.length ? where + ': ' + known.join(', ') : 'This tool takes no arguments'}.`);
            }
            if (sc.additionalProperties && typeof sc.additionalProperties === 'object') check(sc.additionalProperties, v[k], sub(k));
            return;
          }
          check(props[k], v[k], sub(k));
        });
      }
    }
    try { check(schema, value, 'arguments'); return null; }
    catch (e) { if (e.isArgError) return e.message; throw e; }
  }

  // Tools with an `action` take different arguments per action (private field
  // `actionArgs`). An argument that does not belong to the chosen action is an
  // error, never silently ignored: an agent that sends one has misunderstood.
  function mcpCheckToolArgs(def, value) {
    const msg = mcpCheckArgs(def.inputSchema, value);
    if (msg || !def.actionArgs) return msg;
    const act = (value && value.action !== undefined) ? value.action : def.defaultAction;
    const allowed = def.actionArgs[act];
    if (!allowed) return null;
    const extra = Object.keys(value || {}).filter(k => k !== 'action' && !allowed.includes(k));
    if (!extra.length) return null;
    return `${extra.join(', ')} ${extra.length === 1 ? 'does' : 'do'} not apply to action "${act}". It takes: ${allowed.length ? allowed.join(', ') : 'no other arguments'}.`;
  }

  const api = { MCP_TOOL_DEFS, MCP_SERVER_INSTRUCTIONS, mcpListedTools, mcpCheckArgs, mcpCheckToolArgs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
