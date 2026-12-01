# Design mode

## Goal

A second mode inside Anvil, next to coding, where you direct agents that design
UI in plain HTML, CSS and JavaScript on a live canvas. You use it to design a new
product from nothing or to redesign an app you already have, and then hand the
result to a coding task.

It is a deliberate switch, not a pane in a coding session: entering design mode
replaces the sidebar and the whole center area, the way Settings does today.

Decisions:

| Topic | Decision | Status |
| --- | --- | --- |
| Where it lives | Standalone mode inside Anvil, switched to on purpose. No tab in a task | confirmed |
| ASCII aesthetic | Applies to the tool's own chrome. Designs look however the brief says | confirmed |
| Storage | Anvil app data, per workspace. Nothing is written to the project repo | confirmed |
| Redesign approach | Static HTML mockups of the existing app, then a coding task implements them. No live-source editing | assumed |
| Web/headless mode | The canvas works in the browser UI too, not only Electron | assumed |

---

## Target UX

```
┌ anvil ── [ code | DESIGN ] ───────────────────────────────────────────────────┐
│ designs  │┌─ home.html · 1280 ────────┐ ┌─ pricing.html · 1280 ─┐ │ agent     │
│          ││                           │ │░░░░ writing ░░░░░░░░░░│ │           │
│ ▸ anvil  ││   live frame              │ │░░░░░░░░░░░░░░░░░░░░░░░│ │ output /  │
│   redesign│                           │ │                       │ │ tool calls│
│ ▸ landing││      ┌╌╌╌╌╌╌╌╌╌╌╌┐        │ └───────────────────────┘ │           │
│          ││      ╎ selected  ╎        │ ┌─ home.html · 390 ─┐     │ ┌───────┐ │
│ + new    ││      └╌╌╌╌╌╌╌╌╌╌╌┘        │ │                   │     │ │[h1 ×] │ │
│          │└───────────────────────────┘ └───────────────────┘     │ │steer… │ │
│          │  zoom 50%  ·  3 frames  ·  ▓▓▓▓░░ agent working        │ └───────┘ │
└──────────┴────────────────────────────────────────────────────────┴───────────┘
```

- **Mode switch** in the titlebar, the command palette and a keybinding. The last
  mode is remembered. Running coding tasks keep running while you are in design
  mode and still raise their notifications.
- **Sidebar** lists designs for the active workspace instead of tasks. A design
  is either blank or linked to a project (for redesigns).
- **Canvas** is pan/zoom with one frame per screen and viewport. Frames update as
  the agent writes; a frame whose file is changing shows an ASCII overlay.
- **Agent column** is the conversation and steering composer. Clicking an
  element in a frame adds it to the composer as a chip.
- **Hand off to code** on a linked design creates a normal coding task in that
  project with the approved frames attached as the spec.

---

## Architecture

### Storage

```
~/.anvil-composer/workspaces/<workspace>/designs/<designId>/
  canvas.json        frame list: file, viewport, x, y
  tokens.css         shared colors, type, spacing
  home.html
  pricing.html
  baseline/          captured screens of the existing app (redesigns)
  assets/
```

Files on disk are the source of truth. The canvas never holds unsaved design
state, so agent edits and user edits cannot diverge. A new `designs` table holds
`id`, `workspaceId`, `projectId?`, `name`, `taskId`, `createdAt`.

History: each agent turn that changes files ends with a snapshot (a private git
repo inside the design directory), so a turn can be undone. This is invisible to
the user's project.

### Agent execution

A design's conversation is an ordinary `Task` with a `designId`, run through the
existing `ProcessManager`. Anvil already runs project-less tasks in a workspace
directory (`resolveProjectlessTaskDirectory` in `tasks/start.ts`); a design task
follows the same path with `cwd` set to the design directory and
`deliveryStatus: 'unavailable'`. This reuses events, steering, the prompt queue,
usage tracking and `TaskOutput` rendering without change.

Design tasks are filtered out of the coding sidebar, ship queue and analytics
task lists.

For a linked design the project path is granted to the agent as an extra
read-only directory, so it can read the real components and styles. The design
prompt forbids writing there.

### Serving and realtime

- `GET /design-files/<token>/<designId>/*` serves the design directory. HTML
  responses get one injected `<script>` (the frame bridge). The token is per
  design and short-lived, carried in the path so relative CSS and JS links
  resolve.
- Frames are `<iframe sandbox="allow-scripts">` without `allow-same-origin`, so
  agent-written JavaScript cannot reach Anvil's API or credentials.
- The server watches the design directory and sends `design:changed`
  (`designId`, `paths`) over the existing `/events` stream. The canvas reloads
  the affected frames; a CSS-only change swaps the stylesheet without a reload.

### Frame bridge and selection

The injected script reports hover and click targets to the canvas with
`postMessage`: a stable CSS selector, the bounding box and a trimmed
`outerHTML`. The canvas draws the outline in its own layer above the iframe.
Because designs are plain HTML, file plus selector is the source location; no
build-time instrumentation or AST mapping is needed.

### Agent tools

A new `anvil_design` MCP server, built like `apps/desktop/src/main/browser-tools.ts`
but hosted by the server so it works headless:

| Tool | Purpose |
| --- | --- |
| `design_frames` | List frames with file, viewport and position |
| `design_frame_set` | Add, move, resize or remove a frame in `canvas.json` |
| `design_selection` | What the user currently has selected |
| `design_screenshot` | PNG of a frame, so the agent can check its own work |

`design_screenshot` needs a renderer. In Electron it uses an offscreen
`WebContents`; headless it is unavailable and the tool says so.

`anvil_browser` stays available in linked designs for viewing the running app.

### Existing-app redesign

1. The agent opens the running app with `anvil_browser`.
2. A capture step serializes the DOM with computed styles inlined into
   `baseline/<screen>.html`, shown as a locked frame.
3. The agent writes the redesign beside it, reusing values it finds in the
   project's real styles for `tokens.css`.

---

## Files

| Area | Change |
| --- | --- |
| `packages/protocol/src/design.ts` | New: `Design`, `DesignFrame`, `DesignSelection`, event payloads |
| `packages/protocol/src/types.ts` | `Task.designId`, `design:*` events |
| `apps/server/src/db/` | `designs` table and migration |
| `apps/server/src/design/` | New: directory layout, watcher, file route, bridge script, snapshots, MCP tools |
| `apps/server/src/handlers/designs.ts` | New: create, list, rename, delete, hand off |
| `apps/server/src/tasks/start.ts` | Start path for design tasks |
| `apps/server/src/agents/task-prompts.ts` | Design-mode prompt |
| `apps/server/src/runtime.ts` | Attach `anvil_design` to design tasks |
| `apps/web/src/state/store.ts` | `mode: 'code' \| 'design'`, designs, active design |
| `apps/web/src/components/design/` | New: `DesignMode`, `DesignCanvas`, `DesignFrame`, `DesignSidebar`, `DesignAgentPanel` |
| `apps/web/src/App.tsx`, `Sidebar.tsx`, `WindowTitlebar.tsx`, `CommandPalette.tsx` | Mode switch and conditional rendering |
| `apps/desktop/src/main/` | Offscreen frame screenshots |

---

## Phases

Each phase ends in something you can use.

1. **Mode and viewer.** Mode switch, design list, create/delete, canvas with
   pan/zoom, file route, watcher and live reload.
   *Done when:* a file saved by hand into a design directory appears in its frame
   within a second, and switching modes leaves running coding tasks untouched.
2. **Agent.** Design tasks, design prompt, agent column, `design_frames` and
   `design_frame_set`, per-turn snapshots, working overlay.
   *Done when:* "design a pricing page" produces a frame that fills in while the
   agent works, and undoing the turn restores the previous files.
3. **Point and steer.** Frame bridge, selection outline, composer chips,
   `design_selection`, `design_screenshot`.
   *Done when:* selecting a heading and typing "tighter" changes only that
   heading.
4. **Redesign.** Linked designs, read-only project access, baseline capture,
   locked frames.
   *Done when:* Anvil's own task view is captured as a baseline and redesigned
   beside it.
5. **Hand off.** "Hand off to code" creates a coding task with the frames as
   spec.
   *Done when:* the coding task's first prompt contains the frame files and
   screenshots and the task starts in the linked project.
6. **Direct edits.** Inline text editing and a small style inspector that patch
   the HTML file on disk. Needs HTML parsing and write-back, so it is last.

## Risks to settle in phase 1

- **Auth for frames.** Sandboxed frames do not send Anvil's session cookie, so
  the path token must be the only credential and must grant read access to one
  design only. How the Electron renderer reaches the server origin needs
  checking before the route is built.
- **Design JavaScript.** Agent-written scripts run in the frames. The sandbox
  blocks access to Anvil, but not network requests; a restrictive
  `Content-Security-Policy` on the file route should limit those to the design's
  own files.
- **Many frames.** Each frame is a live document. Frames outside the viewport
  should be paused or replaced by a still image if the canvas gets slow.
