# Adflow MCP server: research and design

Status: **phases 0–1 built in v0.68.0** (see "Build status" below). Research written against v0.67.0.

## Build status (v0.70.0)

Built and tested with the official MCP TypeScript SDK client (v1.32.3, protocol 2025-11-25) over both transports:

| Piece | File |
|---|---|
| Tool definitions (single source of truth, shared by page and main process) | `scripts/mcp-tools.js` |
| Command layer: argument checks, one-at-a-time queue, handlers, activity pill | `scripts/adflow-api.js` |
| MCP server: Streamable HTTP, stateless, JSON responses, token, Origin/Host checks | `electron/mcp-server.js` |
| stdio bridge for Claude Desktop / Claude Code (runs with Adflow's own exe) | `electron/mcp-stdio-bridge.js` |
| Settings ▸ AI Agents panel; preload `adflowDesktop.mcp` | `scripts/project-dialogs.js`, `electron/preload.js` |
| Test hook: `ADFLOW_USER_DATA=<folder>` runs on a separate data folder | `electron/main.js` |

Tools so far (10): `adflow_project_info`, `adflow_list_layers`, `adflow_get_layer`, `adflow_render`, `adflow_contact_sheet`, `adflow_validate`, `adflow_list_presets`, `adflow_read_manual`, `adflow_switch_tab`, `adflow_render_editor`.

Changes from the plan below:

- **No SDK dependency.** Adflow ships no runtime npm packages, so the server speaks the (small) tools-only protocol itself. It was verified against the official client.
- **The stdio bridge was built now, not in phase 5,** so Claude Desktop and Claude Code can connect today. An `.mcpb` package is still to do.
- **Window screenshots force a repaint first.** A covered or minimized window keeps showing its last frame otherwise; verified current even when minimized.
- **Phase-1 rendering works on the tab on screen.** Reading works on any tab; `adflow_switch_tab` brings another on screen.

**Testing (before the v0.68.0 commit).** 149 automated checks, all passing, against a separate test instance of the desktop app with its own data folder, using the official SDK client:

| Suite | Checks | What it covers |
|---|---|---|
| Tools | 96 | Every tool on 5 projects (empty, starter template, SEM, Carmen with 25 data versions, a 3-tab project), checked against the app's own state. 288 layers read back exactly. 90 renders, every one byte-identical to Adflow's PNG export (all frames, data versions, template). Contact sheets, validation against Validation and Audit, tabs (read parked tabs, switch with undo history intact), presets, all 93 manual topics. Read-only: nothing in the project changes. |
| Protocol | 37 | Security (token, Origin, DNS-rebinding Host, methods, paths, 127.0.0.1 only, 413 over 4 MB); version negotiation; batches, notifications and ids; 157 fuzzed bad calls across all tools, every one a tool error with a message; 20 parallel calls; HTTP and stdio at once; renders identical at interface sizes 100/125/150%. |
| Lifecycle | 16 | Pictures switch; new key, which a connected bridge picks up by itself; access off and on without reconnecting; activity pill and Stop; app killed and restarted under a connected agent; starting with access off; bridge edge cases (garbage input, missing config, stdout purity). |

The browser build's command layer was also checked.

Fixed during testing:
- `adflow_render_editor` didn't reject unknown arguments. The argument checker is now shared and runs in the main process for every call.
- Chromium's background-timer throttling made each render take about 2 s while Adflow sat behind the agent's window. Throttling is now off only while access is on, and renders take about 0.2 s.
- Oversized requests now get a 413 instead of a dropped connection.

**Any MCP agent, with priority clients.** It is plain MCP, so any MCP client works. Settings ▸ AI Agents ▸ Connect has ready-made, tested settings for the priority clients:

- **Claude** (Desktop and Code)
- **Codex** (`~/.codex/config.toml`, `[mcp_servers.adflow]`)
- **Antigravity** (`mcp_config.json`, `mcpServers`)
- **Other MCP app** (a generic stdio entry or HTTP + Bearer)

Each copied snippet was parsed the way its app parses it (TOML or JSON), and the server was launched from it with the official SDK client.

Tool schemas stay within the JSON Schema subset every major agent accepts: no anyOf/oneOf/$ref (Gemini-based agents are the strictest). Sources: [Codex MCP docs](https://developers.openai.com/codex/mcp), [Antigravity MCP docs](https://antigravity.google/docs/mcp).

**Keeping it current:** see the box at the top of `scripts/mcp-tools.js`. Every Adflow feature change updates the tools and handlers, and the manual's "AI Agents (MCP)" section, in the same change. Brand elements, brand sets and fonts already come from shared lists, so additions reach agents automatically.

**v0.69.0, phase 2 started:** `adflow_set_background` is the first editing tool. It does what the canvas Background field does, plus a "one frame only" guarantee: frame 1 also writes the base colour, so other frames that inherit it are pinned to their current colour first. It is one undo step and refuses anything that isn't a colour. 20 dedicated checks: stored state, real pixels in renders and the export HTML, one undo step, undo/redo exact, every colour form, injection attempts, and tabs.

**v0.70.0, full coverage (phases 2–4):** 36 tools. An agent can build a complete set from an empty project through export with tools alone. A coverage audit listed every `data-k` control the props panel shows (for every layer type and state), every `ctx-*` menu command, every toolbar button, and the Settings, Project Settings, Export, Data, Assets, Crop and Compress dialogs, and mapped each one to a tool. Added in this pass: layers (`adflow_add_layer`, `adflow_update_layers`, `adflow_delete_layers`, `adflow_arrange` with duplicate / copy-to / reset), `adflow_import_image`, `adflow_image` (compress, auto-compress, crop & level, restore), `adflow_animate`, `adflow_move_fx`, `adflow_brand`, `adflow_clear_canvases`, `adflow_canvas` (+ guides), `adflow_frame` (+ Frame Sync), `adflow_tab`, `adflow_history`, `adflow_settings` (+ palette, Auto-Resize settings), `adflow_link` (+ Live-Link, distribute, deletes, rename), `adflow_auto_resize`, `adflow_auto_arrange` (+ saved placements), `adflow_data`, `adflow_assets`, `adflow_project_new` (empty / base project / startup template), `adflow_project_open`, `adflow_project_save` (project / template / base project), `adflow_export` (zip, png, video, gif, portal; per data version; ad server).

Design points added:
- every editing call is all or nothing (snapshot before, restored if the tool throws), one undo step, and the undo step includes render()'s normalisers so undo/redo are exact;
- agent edits go through Live-Link groups (render() re-syncs live groups from the user's selection and would otherwise revert them);
- action tools refuse arguments that belong to another action (private `actionArgs`);
- files only in folders the user shares (`electron/mcp-files.js`), every target checked before slow exports, `overwrite` explicit;
- a teal frame + badge over the canvas area while an agent works (follows the timeline; sits inside Isolation mode's outline).

**Control coverage map.** Every control in Adflow, and the tool that does it. Keep this table current: a new control without a row is a missing tool.

| Where | Controls | Tool |
|---|---|---|
| Top bar | New / Open / Open Recent / Clear Recent / Save / Save As / Save template / Save to browser / base project | `adflow_project_new`, `adflow_project_open` (path or recent), `adflow_project_save` (as: project / template / base-project / browser), `adflow_settings` clearRecentProjects |
| Top bar | Frame picker, prev / next, add / remove frame, Skip, Duration, Loop, Preview current only | `adflow_view` frame, `adflow_frame`, `adflow_settings` (loopAd, previewCurrentOnly) |
| Top bar | Version picker, prev / next, lock | `adflow_data` version / lock |
| Top bar | Full preview, hover preview, Export | `adflow_view` preview, `adflow_settings` hoverPreview, `adflow_export` |
| Edit / Project menus | Undo / Redo, New tab, Duplicate tab, Project settings, Settings | `adflow_history`, `adflow_tab`, `adflow_settings` |
| View menu / canvas menu | Outline, rulers, safezones, snap, crop, clear guides | `adflow_settings` preferences, `adflow_canvas` clear-guides |
| Tab bar | add, duplicate, rename, move, delete, restore, switch | `adflow_tab`, `adflow_switch_tab` |
| Canvases panel | add size, select / zoom to, rename, duplicate, remove, reorder, board position, background, click area, Auto-Resize, Auto-Arrange, export this canvas, clear current / others / all | `adflow_canvas`, `adflow_view` canvas, `adflow_set_background`, `adflow_auto_resize`, `adflow_auto_arrange`, `adflow_export`, `adflow_clear_canvases` |
| Add Element | text, image, rectangle, circle, line, button, background, brand elements, brand sets, add-to-all + arrange | `adflow_add_layer`, `adflow_import_image`, `adflow_brand` |
| Layers panel | select, rename, hide / show, lock, per-frame visibility (Alt+eye), reorder, sections, group / ungroup, isolation, delete | `adflow_view` layers / isolate, `adflow_update_layers`, `adflow_arrange`, `adflow_delete_layers` |
| Props panel | every `data-k` control for every layer type and state, logo variant, data-slot ticks | `adflow_update_layers`, `adflow_data` bind / unbind |
| Animation section | IN / OUT / FX switches, every preset and option, Move (single / multi, ghost) | `adflow_animate`, `adflow_move_fx` (panel-vs-tool differential: 0 gaps) |
| Image tools | replace, compress, auto-compress, crop & level, restore | `adflow_import_image`, `adflow_image` |
| Timeline | play / stop, open / close, grid, show all, bar timing | `adflow_view` play / timeline, `adflow_settings` timelineGrid / timelineShowAll, `adflow_animate` |
| Context menus | every `ctx-*` command (clone, copy / paste in place, reset transform, mask on / off, distribute (& link), Frame Sync, link group actions, placements, save asset, clear, toggles) | `adflow_arrange`, `adflow_link`, `adflow_frame` sync, `adflow_auto_arrange`, `adflow_assets`, `adflow_clear_canvases`, `adflow_settings` |
| Link Groups panel | list, rename, sync properties, Live-Link, push, select members, delete group (with / without layers), keep only | `adflow_link`, `adflow_view` layers |
| Assets panel | list, save selection, place, rename, delete, folders (create / rename / delete / move) | `adflow_assets` |
| Data & Versions | import CSV, cells, rows, columns, sort, reorder, ticks, key column, bindings, version on screen, lock | `adflow_data` |
| Export dialog | format, canvases, frames, versions, tab, ad server, file name, skipped frames, video / GIF options | `adflow_export` |
| Validation | dashboard, per-canvas weight and checks | `adflow_validate` |
| Settings / Project settings | every field, palette, gradients, Auto-Resize settings, startup mode, interface size, theme | `adflow_settings` |
| Help | manual, changelog | `adflow_read_manual` (id "changelog") |
| Workspace | zoom, fit, Agent frame | `adflow_view` zoom / fit |

Deliberately not tools: Settings ▸ AI Agents (on/off, pictures, folders, key — an agent must never widen its own access); keyboard shortcuts and pointer tools / gestures (Select, Text, Zoom tools, drag, resize, marquee — routes to the actions above); the colour picker's UI (colours are values; saved swatches and gradients are settings); Help ▸ Shortcuts and About (information); the Batch Operation portal (a separate page doing project_open + data + export).

**v0.70.0 test record** (official MCP SDK client over HTTP and stdio, separate test instance, never the user's data): 466 checks, all passing —
| Suite | Checks | What |
|---|---|---|
| protocol | 63 | versions, headers, security, argument fuzzing of every property of all 36 tools, per-action arguments |
| tools (read) | 96 | every read tool on 4 projects, renders byte-identical to the PNG export, read-only fingerprint |
| edit / layers / project / links / coverage | 127 | every editing action: state as the panel writes it, exactly one undo step, undo and redo exact, refusals change nothing, all-or-nothing rollback |
| animation differential | 33 (2,096 cases) | for 8 layer types × every entrance / exit / FX preset × every control the panel shows: panel on layer A, tool on twin B, layers identical; 0 gaps |
| animation playback | 99 | every preset exported and frame-captured: entrances settle, exits leave, FX move, off is still |
| files / export | 15 | save / open / new, overwrite, path escapes refused, zip (same size as the app's), png, gif, video, portal, data versions |
| end to end | 17 | MCP only: 5 sizes × 3 frames × 4 versions, brand, pixel mask (pixel-checked on every size), animation, Auto-Resize, links, CSV data, save + reopen identical, 20 version zips each with its own copy |
| lifecycle | 16 | on/off, pictures switch, Stop, agent frame over the canvas area and above the expanded timeline, bridge across restarts |

App issues the tests found, all fixed in the app in v0.70.0 (suite `appfix`, 13 checks through the app's own UI paths): a button with an Untype / Unreveal exit leaves its box on screen after the text has gone; Distribute & Link with some canvases picked also copies onto the canvases that were not picked (the tool links only the chosen copies); Auto-Arrange needs two passes to settle on 970×250 (the tool repeats until stable); New Project keeps the previous project's link groups (the tool clears them); single-canvas Clone does not remap mask targets (the tool's duplicate does); removing a frame leaves its per-frame background slot (the tool prunes it); the Isolation mode label overlaps the tab bar.

## 1. What "full tool use" means here

An AI agent (Claude Desktop, Claude Code, Cowork or any MCP client) should be able to do anything a designer does in Adflow. That covers:

- opening, creating and saving projects and tabs
- building ads across every canvas size: layers, text, images, animation and FX
- using link groups, Auto-Resize and data versions
- seeing the result and fixing validation problems
- exporting the deliverables

Two properties matter most:

1. **The agent must be able to see its work.** Without rendered pictures of the ads, an agent edits blind. Rendering the ad as an image is the most important tool in the set.
2. **Everything the agent does must be ordinary Adflow work.** It goes into the same undo history, shows on screen as it happens, and exports through the same pipeline. Agent output should be indistinguishable from hand-made work, so a designer can take over at any point.

## 2. What the app offers today (inventory)

| Area | Where it lives | Notes for an API |
|---|---|---|
| Project new/open/save | `createNewProject`, `loadProjectFromBlob`, `buildFlowBlob` (project-io.js, project-dialogs.js) | Save and open go through file pickers; an API needs path-based versions. |
| Tabs | `addProjectTab`, `duplicateProjectTab`, `switchProjectTab`, `renameProjectTab`, `deleteProjectTab` (project-tabs.js) | Each tab has its own undo history. |
| Canvases | `addCanvasOfSize`, `PRESET_SIZES`, canvas props (`bgColor`, `bgByFrame`, …) | |
| Frames | `state.frames` (duration, skip, transitions), `removeActiveFrame` | Removing a frame deletes that frame's layers on every canvas. |
| Layers | `makeElement(type)` for `text`, `image`, `rect`, `circle`, `line`, `button`, `pixel`, plus groups and masks; persistence `top`/`bottom`/frame | The props panel has hundreds of properties. |
| Animation | `ANIM_IN_PRESETS` (fade-in, slide, swipe, zoom, split, blur, typing, word-pop, rise, cursor), `ANIM_OUT_PRESETS` (fade-out, slide, swipe, zoom, blur, untype, unreveal), `ANIM_FX_PRESETS` (pulse, float, flash, wiggle, spin, heartbeat, pan (Move), zoom, underline) in render-runtime.js | Move FX multi-segment uses the `panSegments` helpers. |
| Brand | `addBrandElement`, `addBrandSet`, `syncRmitAssets`, RMIT library | |
| Link groups | `autoLinkElements`, `createAndLinkGroup`, `pushGroupChanges`, `distributeElements` (link-system.js) | |
| Auto-Resize / Arrange | `runRuleBasedAutoResize`, `runAutoArrange`, roles (`autoAssignRole`), placements library | |
| Data & versions | `dmImportCSV`/`dmParseCSV`, `dmToggleField`, `dmSetActiveVersion`, `dmAddRow`/`dmWriteCell`, `dmExportAllVersions` (data-merge.js) | |
| Validation | `runAuditChecks`, `queueSizeUpdate` → `c._valErrors`, size estimate `calculateCanvasZipSize` | |
| Rendering | `exportCanvasAsPng(c, { returnBlob, frameId })`, `buildAdSnapshotSvg`, `generateExportHTML` | `returnBlob` already hands back PNG bytes without a download. |
| Export | `exportCanvasAsZip`, `generateExportHTML` + `addCanvasAssetsToZip`, PNG, `captureCanvasVideo`/`captureCanvasGif`, `buildPortalPackFile`, `dmExportAllVersions` | Most end in a download or a save dialog; an API needs a "write to this folder" version. |
| Settings | `SETTINGS_PREF_FIELDS`, `buildSettingsBundle`/`applySettingsBundle`, `setUiScale` | |

Two things make this tractable:

- **State is in one place.** The whole project is in `state`, and every change ends in `pushHistory()` + `render()`, so a command layer only has to follow the same pattern.
- **The engine is already reusable.** The core does not depend on the UI: the portals (preview.html, batch.html) already reuse render-runtime, export-pipeline, data-merge and auto-resize without the editor.

What gets in the way: many actions sit behind dialogs (`showAdflowConfirm`, `showAdflowPrompt`), file pickers and toasts. The API must call the logic underneath them, never the dialogs.

## 3. Current MCP facts that shape the design

- **Spec revisions.** The latest stable revision is **2026-07-28**; the previous one is 2025-11-25. In 2026-07-28 ([changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)):
  - Sessions and `initialize` are gone, so cross-call state must travel as IDs in tool arguments.
  - `tools/list` must not vary per connection and should come back in a deterministic order.
  - Tasks (long-running operations) moved to an extension.
  - Server-initiated elicitation/sampling became `input_required` results.
  - Roots, sampling and logging are deprecated.
- **2025-11-25** ([changelog](https://modelcontextprotocol.io/specification/2025-11-25/changelog)) added:
  - tool icons
  - URL-mode elicitation
  - experimental tasks
  - a rule that **input validation errors are returned as tool execution errors** (`isError: true`), so the model can correct itself.
- **Tool features to use:**
  - `outputSchema` + `structuredContent` (since 2025-06-18)
  - image results (`{ type: "image", data, mimeType: "image/png" }`)
  - `resource_link` for large files
  - annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`
- **TypeScript SDK.** `@modelcontextprotocol/sdk` v1 is the stable line ([server docs](https://ts.sdk.modelcontextprotocol.io/server)), with `registerTool`, `StdioServerTransport` and Streamable HTTP; v2 is in beta. v1 includes Host-header (DNS-rebinding) validation for `127.0.0.1`/`localhost` and `requireBearerAuth`. It runs on Node 20, which Electron 33 embeds.
- **Local HTTP security** ([Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md)): validate `Origin` on every request (403 if invalid), bind to 127.0.0.1 only, and authenticate every connection.
- **Packaging for Claude Desktop.** An **MCP Bundle (.mcpb)** is a zip of a stdio server plus a `manifest.json`, installed by double-click or Settings ▸ Extensions ([docs](https://claude.com/docs/connectors/building/mcpb), [repo](https://github.com/modelcontextprotocol/mcpb)). The extensions directory no longer takes MCPB submissions; distribution is by file or inside a Claude plugin ([announcement](https://www.anthropic.com/engineering/desktop-extensions)).

## 4. Architecture options

### A. Live-app bridge (recommended)

```
MCP client ──stdio──▶ adflow-mcp shim ──HTTP 127.0.0.1 + token──▶ Electron main (MCP server)
                                                                          │ IPC (invoke)
                                                                          ▼
                                                              renderer: AdflowAPI (command layer)
                                                                          │
                                                         existing state / pushHistory / render / export
```

How it works:

- **Electron main** hosts the MCP server (SDK v1, Streamable HTTP, stateless) on 127.0.0.1, behind a random port, a bearer token and Origin/Host checks.
- **Tool calls** are forwarded to the page over a new preload channel (`adflow:api` → `ipcRenderer`) and run by an **AdflowAPI** command layer in the renderer.
- **The renderer** owns `state`, the undo history, fonts and the export pipeline.
- **A tiny stdio shim** (`adflow-mcp`) is what Claude Desktop and Claude Code launch. It reads the port and token from the app's user-data folder and relays to the HTTP endpoint. It is packaged as an .mcpb and run with Electron's own Node (`ELECTRON_RUN_AS_NODE=1`), so nothing extra needs installing. If Adflow isn't running, it starts it. Claude Code can also connect to the HTTP endpoint directly (`claude mcp add --transport http …`).

Strengths:

- full fidelity: the same rendering, fonts, export and validation as the app
- every change is visible live and undoable with Ctrl+Z
- a designer can take over mid-task

Cost: the app must be running, either visible or as a hidden window (option D).

### B. Headless file-level server (secondary, read-mostly)

A plain Node server that opens `.flow` zips (`project.json`) and edits the JSON.

- Strengths: fast, needs no app, good for listing and inspecting projects or editing data sheets in bulk.
- Weaknesses:
  - It can't render or export, since the pipeline needs a browser: fonts, canvas, layout.
  - It would duplicate engine logic.
  - It can write states the app would never make.

Use it only for read-only inspection, or as a fallback.

### C. Web build bridge (later)

The browser/Docker build can't host a server. A local companion process would run the MCP server and the page would connect to it over `ws://127.0.0.1` with a pairing code. It's worth doing only if agents must drive the web build. It reuses the same AdflowAPI.

### D. Headless Electron (for batch/CI)

Start Adflow with `--mcp-headless`, which opens a hidden window with the same AdflowAPI. It suits unattended jobs such as "build 40 versions and export". It shares option A's code; only the window visibility differs.

**Recommendation:** A, with D as a flag. B only if quick offline inspection turns out to be valuable. C later, if needed.

## 5. The command layer (the real work)

A new `scripts/adflow-api.js` in the renderer would be the single place agents act through. It's also reusable for scripting, macros or tests later.

- **One command = one undo step.** Each mutating command:
  1. validates input against its schema
  2. changes `state`
  3. runs the existing normalisers (`sanitizeMasks`, `cleanupLinkGroups`, role assignment)
  4. calls `pushHistory()` once and `render()`

  `adflow_batch` runs several commands as **one** undo step, so a whole layout change is one Ctrl+Z.
- **No dialogs.** Call the logic under the UI. Where the UI asks for confirmation (deleting frames or tabs, clearing canvases), the command needs `confirm: true`, carries `destructiveHint`, and otherwise returns a tool error explaining the impact. The model then has to ask the user.
- **Errors the model can fix.** Unknown IDs, values out of range, or text that won't fit return `isError: true` with the valid choices, e.g. "Unknown preset 'fade'. Use one of: fade-in, slide, …".
- **Stable, explicit IDs.** Every command takes or returns `tabId`, `canvasId`, `elementId` and `frameId`; nothing depends on "the selected layer". This also matches the stateless 2026-07-28 spec.
- **Tabs.** A command addressed to a tab that isn't open switches to it first, visibly, the way a person would. That keeps undo per-tab and correct.
- **Concurrency with a human.** Commands queue, one at a time. If the user is mid-drag or editing text, the command waits briefly and then returns "busy". A banner reads "An AI agent is editing", with a Stop button that rejects further calls.
- **Compact reads.** A tab's state is about 50 KB of JSON for six sizes, so reads return summaries (IDs, names, types, positions, text, animation) with filters, never the raw `state`.
- **Data versions.** Writes respect the data lock and dynamic slots: writing to a slot edits the active version's cell, as Edit-in-place does today.

## 6. Proposed tool catalogue (~38 tools)

Names use the `adflow_` prefix. **RO** = `readOnlyHint`, **D** = `destructiveHint`. Most tools return `structuredContent` with an `outputSchema`; render tools return images.

**Project and tabs**

| Tool | Does | Hints |
|---|---|---|
| `adflow_project_info` | name, file, tabs, canvases per tab, frames, data rows, modified flag | RO |
| `adflow_project_new` | sizes, name, clickTag, size limit, background | D (replaces the open project) |
| `adflow_project_open` | open a .flow from an allowed folder | D |
| `adflow_project_save` | save to its file, or to a path in an allowed folder | |
| `adflow_tab` | `action`: add / duplicate / rename / delete / move / switch | delete = D |
| `adflow_undo` / `adflow_redo` | step the open tab's history | |

**Reading and seeing**

| Tool | Does | Hints |
|---|---|---|
| `adflow_list_layers` | layers of a canvas or all canvases: id, type, name, frame/persistence, box, text, role, link group, animation summary | RO |
| `adflow_get_layer` | every property of one layer, with its schema | RO |
| `adflow_render` | PNG of one canvas: frame, time (seconds into the ad), data version, scale; returns an image | RO |
| `adflow_contact_sheet` | every canvas of a tab in one image, labelled with size and weight | RO |
| `adflow_render_editor` | screenshot of the editor window (`webContents.capturePage`), for "what is the user looking at" | RO |
| `adflow_validate` | compliance, accessibility and branding checks plus estimated weight per canvas, with fix hints | RO |
| `adflow_list_presets` | animation/FX presets, brand elements and sets, fonts, preset sizes | RO |

**Building**

| Tool | Does | Hints |
|---|---|---|
| `adflow_canvas` | add (size or preset) / remove / resize / background (per frame) / reorder | remove = D |
| `adflow_frame` | add / remove / duration / skip / transition | remove = D |
| `adflow_add_layer` | type + props; on one canvas, or all canvases with auto-arrange | |
| `adflow_update_layers` | patch properties on one or many layers (typed property schema) | |
| `adflow_delete_layers` | delete by IDs | D |
| `adflow_arrange` | order, group/ungroup, align/distribute, persistence (top/bottom/frame), lock/hide | |
| `adflow_set_text` | text, font, size, weight, colour, line height, auto-size/fit | |
| `adflow_set_image` | from library asset, brand asset, URL or allowed file; crop/fit/mask | |
| `adflow_animate` | entrance / exit / FX on layers: preset, duration, delay, ease and preset options | |
| `adflow_move_fx` | Move FX in single or multi-segment form: waypoints, transition/stay, ease, look | |
| `adflow_brand` | add a brand element or brand set (RMIT logo, CRICOS, CTA, …) | |
| `adflow_batch` | run a list of the commands above as one undo step | |

**Across sizes**

| Tool | Does | Hints |
|---|---|---|
| `adflow_link` | auto-link, link/unlink, push group changes, distribute to other canvases | |
| `adflow_auto_resize` | run Auto-Resize from a source canvas to targets, with options | |
| `adflow_roles` | read/assign Auto-Resize roles; save or forget placements | |

**Data and versions**

| Tool | Does | Hints |
|---|---|---|
| `adflow_data_import` | CSV text or an allowed file → data sheet | D (replaces the sheet) |
| `adflow_data_edit` | add/delete rows and columns, write cells, sort | delete = D |
| `adflow_data_slots` | mark/unmark dynamic slots (layer field ↔ column) | |
| `adflow_data_version` | set the active version, or lock/unlock data | |

**Export** (files go only into folders the user has allowed; see §7)

| Tool | Does | Hints |
|---|---|---|
| `adflow_export` | format zip / png / video / gif / portal; canvases; version(s); frames; ad server; skip-frames; returns `resource_link`s and sizes | |
| `adflow_export_status` | progress of a long export (video, all versions) | RO |

**Settings**

| Tool | Does | Hints |
|---|---|---|
| `adflow_settings` | read or set preferences (snapping, validation toggles, interface size, …) | |

**Resources**

- `adflow://manual/{section}`: the built-in manual, so the agent learns Adflow's rules.
- `adflow://project/summary`
- `adflow://canvas/{id}/preview.png`

**Prompts**

- "Build an RMIT ad set from a brief"
- "Make versions from this sheet"
- "QA and fix this tab before export"

### Why ~38 tools and not 150

Model accuracy drops as tools multiply, and every tool definition costs context. Two ways to keep the set small:

- **Batch by action or property.** Pass `action` and property patches through typed schemas rather than one tool per setting. The props panel's hundreds of fields map onto a single `adflow_update_layers` with a typed property schema generated from the element model.
- **Rely on tool search where the client has it.** Claude Code loads tools on demand, so a larger set would cost less there. Claude Desktop sends every tool definition with each message, which argues for keeping the list tight.

If the long tail grows anyway, a describe/run catalogue tool pair keeps the visible list small: `adflow_describe(names)` returns schemas and `adflow_run(name, args)` executes. The PowerPoint connector in this environment uses that pattern.

## 7. Security and trust

- **Off by default.** It is turned on in Settings ▸ "Allow AI agents to control Adflow", and an indicator shows when an agent is connected, with a Stop button.
- **Network:**
  - 127.0.0.1 only, random port, per-install bearer token stored in the user's app-data folder and rotatable
  - reject any `Origin` header from a browser (403) and validate Host, to block DNS rebinding from web pages
  - stateless, with no session IDs to steal
- **File system.** The agent names a path; the main process checks it against folders the user has allowed. These are the Projects folder and the Export folder, picked once in Settings, the same token approach as today's export-to-folder bridge. Nothing outside them can be read or written. Images come from the library, brand assets, allowed folders or https URLs. Fetching from a URL is `openWorldHint`, and the user can switch it off.
- **Destructive actions.** Replacing the project, deleting tabs, frames or layers, replacing data, or overwriting a file all need `confirm: true` and carry `destructiveHint`. Clients like Claude ask the user before running these. Undo still covers in-project changes.
- **Privacy.** Renders send pictures of unreleased campaign creative to the model provider. The settings note should say so, and render tools can be switched off separately.

## 8. Build plan

| Phase | Scope | Rough size |
|---|---|---|
| 0 | `adflow-api.js` skeleton: queue, IDs, schemas, one-undo-step rule, errors; preload `adflow:api`; main-process MCP server (SDK v1, stateless HTTP, token, Origin/Host); Settings switch and indicator | 3–4 days |
| 1 | Read and see: project_info, list/get layers, render, contact_sheet, validate, list_presets. Already useful for "review my ads". | 2–3 days |
| 2 | Build: canvas, frame, add/update/delete layers, arrange, text, image, animate, brand, batch, undo/redo | 5–7 days |
| 3 | Move FX, link groups, Auto-Resize, roles, data import/edit/slots/version, tabs | 4–6 days |
| 4 | Export with allowed folders and progress; project new/open/save | 3–4 days |
| 5 | stdio shim + .mcpb; Claude Code config; docs page in the manual; prompts and resources | 2 days |
| 6 | Tests: MCP Inspector; Playwright `_electron` end-to-end; golden export hashes (the byte-identical worktree check used for tabs and UI scale) to prove agent-built ads equal hand-built ones | 2–3 days |

Total is roughly **4–5 weeks** for one developer. Phase 1 alone gives a reviewing agent, which is low risk and immediately useful.

## 9. Open questions

1. **Clients:** Claude Desktop, Claude Code, or both? Both suggests the stdio shim plus direct HTTP.
2. **Web build:** must agents drive the browser/Docker build too (option C), or only the desktop app?
3. **Visibility:** visible window only, or headless batch runs too (option D)?
4. **Scope:** which Adflow features are out of bounds for agents, e.g. Auto-Resize placement library writes, or settings?
5. **Spec version:** target SDK v1 (2025-11-25 behaviour) now and move to 2026-07-28 when the SDK and clients do. The stateless, ID-based design already fits both.
