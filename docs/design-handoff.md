# Design handoff

"Hand off to code" turns a design from design mode into a coding task in a
project. The user does not pick frames. The server remembers what it last
handed off for each design and works out the scope itself: the first handoff
to a project builds everything, and later handoffs send only what changed. The
prompt names frames by name and id only. The agent pulls the content it needs
through the read-only `anvil_design` MCP tools, reading diffs rather than whole
frames on updates, so the coding task's context stays small.

Main files:

- `apps/web/src/components/design/DesignHandoffDialog.tsx`: the dialog.
- `apps/server/src/handlers/designs.ts`: `designs:handoffPlan` and `designs:handoff`.
- `apps/server/src/design/designs.ts`: `handoffPlan`, `recordHandoff`, `frameChanges`, `handoffFile`, `libraryRevision`.
- `apps/server/src/design/handoff.ts`: the baseline type and `lineDiff`.
- `apps/server/src/agents/task-prompts.ts`: `designHandoffPrompt` and `designHandoffUpdatePrompt`.
- `apps/server/src/design-tools/server.ts`: `CODE_DESIGN_TOOLS`.
- `apps/server/src/handlers/projects.ts`: `projects:create`.
- `tests/design-tools.test.ts`: "handing off builds every frame first and then sends only what changed".

## The dialog

The dialog has a project picker, a one-line summary of what will be sent, an
optional "Send the whole design again" checkbox, and a notes field.

The picker defaults to the project the design is linked to. With no linked
project it defaults to "New app from this design…", which shows a project name
field prefilled from the design name (lowercased, non `[a-z0-9._-]` runs turned
into dashes, at most 64 characters, `app` if nothing is left).

Each time the selected project changes, the dialog calls `designs:handoffPlan`
(without a `projectId` for a new app) and shows the result:

- First build: "Builds N frames: A, B, C", or "This design has no frames to build yet."
- Update: "Sends only what changed since the last handoff: 1 changed (Pricing), 1 new (Checkout), tokens or components changed.", or "Nothing changed since the last handoff."

"Send the whole design again" only appears for an update. Ticking it sends
`full: true`, which makes the server treat the handoff as a first build. The
main button reads "Send update", "Create app" or "Hand off", and is disabled
when there is nothing to send and `full` is off.

On confirm the dialog creates the project first if needed, links the design to
the target project when it is not already linked to it (`designs:link`), then
calls `designs:handoff` with the agent, model and reasoning effort from the
composer preferences and the trimmed notes. It then closes, switches to code
mode and opens the new task.

## Create or update

`handoffPlan(workspaceId, designId, projectId?, full)` decides. It only ever
considers unlocked frames. Locked frames are baselines captured from the running
app (`design_capture`), not design work, so they are never built.

The plan is a first build (`update: false`, every unlocked frame in `added`)
when any of these hold:

- `full` is set,
- there is no `projectId` (new app),
- there is no stored baseline for the design,
- the stored baseline belongs to a different project.

Otherwise it is an update. Each unlocked frame is compared with the baseline:
missing from the baseline means added, different HTML (as written, not
composed) means changed. Frames in the baseline that are no longer on the canvas
are listed as removed, by name. A frame that was handed off and then locked is
not removed: its baseline entry is carried forward unchanged, so unlocking it
later compares against what was last sent. `library` is true when the hash of
`tokens.json` and every file in `components/` differs from the hash stored with
the baseline (`libraryRevision`, built on `frameRevision`).

`designs:handoffPlan` returns the same shape to the web UI with frame names in
place of frame objects (`DesignHandoffPlan` in `packages/protocol/src/design.ts`).

`designs:handoff` recomputes the plan on the server; the dialog's copy is only
for display. It rejects with "Nothing changed since the last handoff" (update)
or "Add a frame before handing off" (first build) when there are no added,
changed or removed frames and the library is unchanged, and with "Unknown agent"
for a bad `agentId`.

## What the agent receives

The task is started through the normal `tasks:start` path in the chosen project.

First build, `designHandoffPrompt`: the design name, a list of frames as
`- Name (frame_id id, WxH)`, an instruction to read each frame with
`design_frame_get` (`composed: true`), tokens with `design_tokens` and pieces
with `design_components`, an instruction to scaffold an app first with a
current, widely used stack if the project has none (unless the notes name one),
and to build with the project's own stack rather than pasting HTML.

Update, `designHandoffUpdatePrompt`: says the design is already implemented and
lists only the relevant sections: changed frames, new frames, and removed frames
by name ("should go unless something else uses it"). Changed frames are to be
read with `design_frame_get` and `changes: true`, new ones with
`composed: true`. If `library` is true it asks the agent to re-read tokens and
components and carry the differences over. It ends by asking the agent to apply
only these changes and leave the rest alone.

Both prompts append "Notes from the user: ..." when notes were given. Neither
contains frame HTML.

Screenshots: when the server has a renderer and the agent's execution protocol
is `acp`, `codex-app-server` or `claude-code`, the handler renders up to six
frames (`MAX_HANDOFF_SCREENSHOTS`), changed frames first and then added ones,
and attaches them as `<frame_id>.png`. The first render error stops further
screenshots without failing the handoff. The prompt mentions screenshots only if
at least one was attached.

Tools: every task in a workspace that has designs gets the `anvil_design` MCP
server (`openTaskTools` in `apps/server/src/runtime.ts`). Coding tasks, which
have no `designId`, get `CODE_DESIGN_TOOLS`: `design_list` plus the read tools
`design_reference`, `design_canvas`, `design_frame_get`, `design_screenshot`,
`design_inspect`, `design_tokens`, `design_components` and `design_selection`,
each taking a required `design_id`. Writing tools are refused with "Only reading
designs is available outside design mode".

## The baseline

`handoffPlan` builds the next baseline from the same frame HTML it compared, and
returns it with the plan. `recordHandoff` writes that baseline, with the task
id, to
`<workspace directory>/design-handoffs/<designId>.json` (`handoffFile`). That is
beside, not inside, `designs/<designId>/`, so it is not part of the design
files or a design bundle. Deleting the design deletes the file.

The shape is `DesignHandoffBaseline` in `apps/server/src/design/handoff.ts`:

- `projectId`, `taskId`, `at`: which project and task it was sent to, and when.
- `library`: the library hash at that moment.
- `frames`: name and as-written HTML of every unlocked frame, plus the carried
  entries of frames locked since they were handed off.
- `before`: for each frame an update reported as changed, its HTML in the
  previous baseline. This is what the diff tool compares against. It is empty
  after a first build or a full resend.

There is one baseline per design. It is overwritten on every successful handoff,
right after `startTask` returns and before the handler responds. It is not
written if starting the task fails.

## Reading changes

`design_frame_get` with `changes: true` calls `frameChanges`. It takes
`before[frame_id]` from the stored baseline and the frame's current HTML as
written, and returns `{ frame_id, diff }`.

`lineDiff` trims the common prefix and suffix, runs an LCS over the remaining
lines, and prints hunks with two lines of context, each headed
`@@ line N @@` where N is the line number in the new version. Lines start with
` `, `-` or `+`. If the middle section is larger than 4,000,000 cells
(`MAX_CELLS`), it skips the LCS and prints the whole old middle as removed and
the whole new middle as added.

Fallbacks: when there is no `before` entry for the frame, or the diff is not
shorter than the current HTML, `frameChanges` returns `null` and the tool
returns `{ frame_id, html }` instead, composed only if `composed: true` was also
passed.

## Creating a new app

`projects:create` takes a name matching `^[A-Za-z0-9][A-Za-z0-9._-]*$` (at most
64 characters per the IPC contract), creates
`<workspace directory>/projects/<name>` with mode 0700, runs `git init` there and
registers it as a project. An existing folder of that name is an error; any
other failure removes the folder again. The dialog then links the design to the
new project and hands off as a first build, whose prompt tells the agent to
scaffold an app. If the handoff itself fails, the dialog switches its picker to
the created project so a retry does not create a second one.

## Known limitations

- The baseline advances when the task starts, not when it succeeds. If the task
  fails or is cancelled, the next handoff reports "Nothing changed". Use "Send
  the whole design again" to recover.
- One baseline per design. Handing off to a different project is a first build,
  and it replaces the baseline, so going back to the first project is a first
  build again. The dialog also relinks the design to whichever project it hands
  off to.
- `frameChanges` reads whatever baseline is stored now. If a second handoff
  happens while the first task is still running, the first task's
  `changes: true` calls see the second handoff's `before`, which is the HTML as
  of the first handoff, not what the first task was asked to implement against.
- The diff compares `before` with the frame's current HTML, not with the HTML
  recorded at handoff. Edits made after a handoff show up in that task's diffs,
  and are reported again as changed by the next handoff.
- Diffs are of frame HTML as written. Component and token changes are flagged
  only as a whole through `library`, without a diff.
