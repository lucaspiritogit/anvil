# Design mode

## Goal

A second mode inside Anvil, next to coding, where Anvil's own agents design UI in
plain HTML and CSS on a live canvas, and coding agents implement from those
designs. Single user and local: no presence, cursors, comments, share links or
accounts.

The canvas UX and agent loop follow doop (doop-design/doop) as a behavioral
reference. Doop is AGPL-3.0, so nothing is copied from its source; everything
here is our own implementation of the behavior described.

Decisions:

| Topic | Decision | Status |
| --- | --- | --- |
| Where it lives | Standalone mode inside Anvil, switched to on purpose. No tab in a task | confirmed |
| ASCII aesthetic | Applies to the tool's own chrome. Designs look however the brief says | confirmed |
| Storage | Anvil app data, per workspace, as files. Nothing is written to the project repo | confirmed |
| Multiplayer | None. Live updates are a server push over the existing `/events` stream | confirmed |
| v1 scope | Agent loaders and streaming, self-review loop, tokens and components | confirmed |
| Out of v1 | Frame approval states, per-frame version history, prototyping, drawing tools, asset search | confirmed |
| Design → code | Both a "Hand off to code" button and read access to designs from coding tasks | confirmed |
| MCP reach | Anvil's own tasks only, scoped to their workspace. No external clients | confirmed |
| Redesign approach | Static HTML mockups of the existing app, then a coding task implements them | assumed |

---

## Target UX

```
┌ anvil ── [ code | DESIGN ] ──────────────────────────────────────────────────┐
│ designs   │ ┌ home · 1280 ┐ ◌ claude is designing…   ┌╌ claude is on it ╌┐ │ agent │
│           │ │             │ ┌ pricing · 1280 ─────┐ ╎ ▒▒▒▒▒▒▒▒          ╎ │       │
│ ▸ landing │ │ live frame  │ ╏ hero ✓              ╏ ╎ ▒▒▒▒▒▒            ╎ │ steer │
│   redesign│ │             │ ╏ plans ▌             ╏ ╎ ▒▒▒▒▒▒▒▒▒▒        ╎ │ [h1×] │
│           │ └─────────────┘ └╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍┘ └╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┘ │       │
│ layers    │  ● writing pricing · reviewing hero      [−] 50% [+] [fit]      │       │
│ tokens    │                                                                 │       │
│ components│                                                                 │       │
└───────────┴─────────────────────────────────────────────────────────────────┴───────┘
```

- **Mode switch** in the titlebar, command palette and a keybinding (done).
- **Left panel**: design list, then tabs for Layers (frames on the canvas),
  Tokens and Components of the open design.
- **Canvas**: pan/zoom, frames with chrome that stays the same size on screen.
- **Agent column**: the design task's conversation and steering composer.
  Clicking an element in a frame adds it to the composer as a chip.
- **Hand off to code** sends chosen frames to a coding task in a project.

### Frame chrome

- Name and viewport label above the frame's top-left corner, counter-scaled by
  `1/zoom` so it keeps its screen size; badges drop their text when the frame is
  narrow on screen.
- No border at rest. Hover: 1 screen-pixel ring in the accent color. Selected:
  2 screen-pixel outline. Resizing: a W×H badge under the frame.
- Empty frame: faint diagonal stripes with "empty frame". A frame that fails to
  render: dashed box with Retry.

### Loaders and live-work signals

| Signal | When | Look |
| --- | --- | --- |
| Ghost frame | The design task is running and has not touched a frame this turn | Dashed outline at the next placement spot, "{agent} is on it", three pulsing skeleton bars (staggered), the agent's status line |
| Streaming frame | A streamed write is open on the frame | Dashed accent border pulsing (≈1.1s), title chip "{agent} is designing" with a stepped ellipsis; selection and editing off |
| Reveal | A one-shot write replaced most of a frame | The new HTML types in over 2.5–5s from the point where old and new differ |
| Flash | A small change landed outside a stream | Brief accent outline |
| Status line | Always while the task runs | Text from `design_status`, shown in the canvas footer and the ghost frame |

All animations respect `prefers-reduced-motion` (reveal is skipped, pulses
become static).

---

## Architecture

### Storage

```
~/.anvil-composer/workspaces/<workspace>/designs/<designId>/
  canvas.json             frames: id, name, file, x, y, width, height, hidden
  tokens.json             design tokens (source of truth)
  frames/<frameId>.html   one complete HTML document per frame
  components/<name>.html  one component: root markup plus its <style>
  assets/
  baseline/               captured screens of the existing app (redesigns)
```

Files on disk stay the source of truth, so an agent can also edit them with its
own file tools and the canvas follows. Open streams are the only state held in
memory, and they are written to the file when the stream closes or goes idle.

### Frame rendering without reloads

Today each frame is an iframe pointed at its file and reloaded on change. That
is replaced by:

1. Each frame iframe loads one bootstrap document once from the design file
   route (`sandbox="allow-scripts"`, no `allow-same-origin`, restrictive CSP,
   a `<base>` pointing at the design directory so relative assets resolve).
2. The bootstrap holds a small runtime. The canvas posts the frame's composed
   HTML to it with `postMessage`.
3. The runtime parses the HTML with `DOMParser` and changes the live document
   to match: attributes on `html`/`body`, children walked in order, `<style>`
   and SVG replaced whole, changed scripts re-run. CSS transitions are held
   still while a change is applied.
4. The canvas sends at most one update per 150ms per frame.

Result: no white flash and no flicker while an agent streams or edits.

"Composed HTML" is the frame file with component instances expanded and the
tokens it uses inserted as a managed `<style>`. Composition runs on the server;
the canvas and the agent tools both see the same output.

### Push channel

The server sends over `/events`:

| Event | Payload |
| --- | --- |
| `design:canvas` | `designId`, frame list |
| `design:frame` | `designId`, `frameId`, composed HTML, `phase: 'stream' \| 'reveal' \| 'final'` |
| `design:activity` | `designId`, `taskId`, ghost placement, status text, streaming frame id |

The file watcher stays: an edit made directly to a file is composed and sent as
a `final` frame update.

### Streaming and healing

`design_frame_append` takes one complete section (1–4 KB) per call, in document
order, with `start` and `done` flags. The server keeps the accumulated HTML and,
before each push, heals it for display: a half-written trailing tag is dropped,
an unclosed `<script>` is removed, an unclosed `<style>` is closed. A stream with
no chunk for 30s is closed and written. Only the task that opened a stream may
write that frame until it closes.

### Reveal for one-shot writes

When `design_frame_set` replaces a frame, the server compares old and new by
shared prefix and suffix. If at least half is shared, the change is applied at
once with a flash. Otherwise it plays the new HTML from the point where the
versions differ, sending a healed prefix every 80ms over 2.5–5s. A newer write
cancels a running reveal.

### Tokens

`tokens.json` holds typed tokens (color, font, size, spacing, radius, shadow,
…) with optional themes and aliases. Names follow Tailwind v4 `@theme`
conventions (`--color-primary`, `--spacing-4`) so exports need no renaming.
At composition only the tokens a frame references are inserted. Exports:
`css`, `tailwind` (`@theme` block), `json`, `markdown`.

### Components

A component is `components/<name>.html`: one root element plus a `<style>`.
A frame uses it with `<anvil-use component="name" data-variant="…">`.
Variants are plain CSS on `data-*` attributes of the root; props on the
`anvil-use` element are copied to the expanded root. Content overrides are
named slots (`<template slot="label">`). Editing a component updates every
frame that uses it on the next composition. Detaching an instance writes its
expanded markup into the frame.

### Agent execution

A design's conversation is an ordinary `Task` with a `designId`, run through the
existing `ProcessManager` like project-less tasks today, with `cwd` set to the
design directory and `deliveryStatus: 'unavailable'`. This reuses events,
steering, the prompt queue, usage and `TaskOutput`. Design tasks are filtered
out of the coding sidebar, ship queue and analytics.

For a design linked to a project, the project path is granted read-only so the
agent can read real components and styles.

### `anvil_design` MCP

Hosted by the server like `anvil_issue_tracker`: a per-task capability, enabled
only while the task's agent runs, scoped to its workspace. Design tasks get the
full set; coding tasks get the read-only subset.

| Tool | Purpose | Coding tasks |
| --- | --- | --- |
| `design_guide` | How to design here: workflow, frame sizes, review checklist | ✓ |
| `design_list` | Designs in the workspace | ✓ |
| `design_canvas` | Frames with id, name, size, position | ✓ |
| `design_frame_get` | Frame HTML, composed or raw | ✓ |
| `design_frame_create` | New frame: name, html, size, position, fit to content | |
| `design_frame_append` | Stream one section: `start`, `done` | |
| `design_frame_set` | Replace a frame's HTML (with reveal) | |
| `design_frame_edit` | Exact find-and-replace that must match once | |
| `design_frame_update` | Rename, move, resize, fit, hide | |
| `design_frame_delete` | Remove a frame | |
| `design_screenshot` | PNG of a frame at 1× or 2× | ✓ |
| `design_inspect` | Element boxes, computed styles and problems: overflow past the frame, clipped text, overlaps | ✓ |
| `design_tokens` | Read tokens; export as css, tailwind, json or markdown | ✓ |
| `design_tokens_set` | Create or change tokens | |
| `design_components` | List and read components | ✓ |
| `design_component_set` | Create or change a component | |
| `design_selection` | What the user has selected on the canvas | ✓ |
| `design_status` | Short status text for the canvas | |

**Review loop.** Every write result says the agent has not seen the output yet
and should call `design_screenshot`, then `design_inspect` for problems. The
guide makes review mandatory (fit, spacing, hierarchy, contrast, alignment,
realistic content) and asks for the first section of a streamed frame to be
checked before streaming the rest.

**Placement.** New frames default to 1280×800 and are placed to the right of the
right-most frame. Named presets in the guide: mobile 390×844, desktop 1280×800,
card 480×360. `fit` measures rendered content and resizes the frame.

### Screenshots and inspection

Both need a real renderer. In Electron they run in an offscreen window whose
blank host page holds the frame bootstrap in a sandboxed iframe, exactly like
the canvas (a top-level window cannot load a document with a CSP `sandbox`
directive). The host posts the composed HTML, waits for fonts and images, then
captures a PNG resized to the requested scale or runs the inspection script
inside the frame. The standalone server asks the desktop host
through the existing browser host connection; with no desktop host the tools
answer that rendering is unavailable.

### Design → code

- **Hand off to code**: from a design (or selected frames), pick a project and
  start a coding task. Its prompt lists the frames by id and name, includes
  their screenshots, and tells the agent to read HTML and tokens through
  `anvil_design`.
- **Read access**: every coding task in the workspace gets the read-only
  `anvil_design` tools, so it can look up frames, tokens and components on its
  own, and `design_tokens` with `format: tailwind` gives ready-to-paste theme
  values.

### Existing-app redesign

1. The agent opens the running app with `anvil_browser`.
2. A capture step serializes the DOM with computed styles inlined into
   `baseline/<screen>.html`, shown as a locked frame.
3. The agent writes the redesign beside it, taking token values from the
   project's real styles.

---

## Files

| Area | Change |
| --- | --- |
| `packages/protocol/src/design.ts` | Frame ids and names, tokens, components, activity and event payloads |
| `packages/protocol/src/types.ts` | `Task.designId` |
| `apps/server/src/design/` | Layout, composition, healing, reveal, streams, tokens, components, watcher, file route, frame bootstrap and runtime |
| `apps/server/src/design-tools/` | `anvil_design` MCP server |
| `apps/server/src/handlers/designs.ts` | Create, list, rename, delete, hand off |
| `apps/server/src/tasks/start.ts` | Start path for design tasks |
| `apps/server/src/agents/task-prompts.ts` | Design and hand-off prompts |
| `apps/server/src/runtime.ts` | Attach `anvil_design` to tasks |
| `apps/desktop/src/main/` | Offscreen frame rendering for screenshots and inspection |
| `apps/web/src/components/design/` | `DesignFrame` (bootstrap iframe), frame chrome, ghost frames, layers, tokens and components panels, agent column |

---

## Phases

Each phase ends in something you can use.

1. **Mode and viewer.** Done: mode switch, design list, create/delete, canvas,
   file route, watcher, live reload.
2. **Flicker-free frames.** Done. Frame ids in `canvas.json`, bootstrap iframe with the
   morph runtime, server composition, `design:frame` pushes, frame chrome.
   *Done when:* saving a file by hand updates its frame in place with no flash.
3. **Agent and streaming.** Built; needs a run with a real agent. Design tasks, agent column, `anvil_design` write
   tools, streaming with healing, reveal, ghost frames, status line.
   *Done when:* "design a pricing page" fills a frame section by section with
   the streaming border and chip, and a later small edit lands without a reveal.
4. **Self-review.** Built; needs a run with a real agent. Offscreen renderer, `design_screenshot`, `design_inspect`,
   review nudges and guide.
   *Done when:* the agent screenshots its frame, `design_inspect` reports a
   deliberately overflowing element, and the agent fixes it unprompted.
5. **Tokens and components.** Built. `tokens.json`, composition, exports, Tokens panel;
   components, `anvil-use` expansion, Components panel.
   *Done when:* changing a color token or a component updates every frame that
   uses it.
6. **Point and steer.** Built. Frame bridge, selection outline, composer chips,
   `design_selection`.
   *Done when:* selecting a heading and typing "tighter" changes only that
   heading.
7. **Design → code.** Built. Read-only tools for coding tasks, Hand off to code.
   *Done when:* a handed-off coding task's first turn reads the frames and
   Tailwind tokens through `anvil_design` and starts in the linked project.
8. **Redesign.** Built; capture tool is `design_capture`, linked-project access is by instruction, not enforced. Linked designs, read-only project access, baseline capture.

## Risks

- **Morph edge cases.** Scripts that build their own DOM fight the morph. The
  runtime re-runs changed scripts; frames whose scripts mutate the DOM may
  need a full reset, offered as Retry.
- **Many frames.** Each frame is a live document. Frames outside the viewport
  should be frozen into a still image when the canvas gets slow.
- **Headless rendering.** Without a desktop host there are no screenshots;
  the review loop degrades to `design_frame_get` only.
- **Design JavaScript.** The sandbox blocks access to Anvil but not network
  requests; the CSP on the file route limits them to the design's own files.
