# Design handoff

"Hand off to code" starts a coding task in a project from design mode using only
the prompt entered by the user. It does not block when no frames changed since
the previous handoff, and it does not prepend or inject a default handoff
prompt. The coding task has read-only access to workspace designs through the
`anvil_design` MCP tools so the agent can inspect whichever design, frames,
tokens, or components the user's prompt asks for.

Main files:

- `apps/web/src/components/design/DesignHandoffDialog.tsx`: the dialog.
- `apps/server/src/handlers/designs.ts`: `designs:handoff`.
- `apps/server/src/design/designs.ts`: `handoffPlan`, `recordHandoff`, `frameChanges`, `handoffFile`, `libraryRevision`.
- `apps/server/src/design/handoff.ts`: the baseline type and `lineDiff`.
- `apps/server/src/design-tools/server.ts`: `CODE_DESIGN_TOOLS`.
- `apps/server/src/handlers/projects.ts`: `projects:create`.
- `tests/design-tools.test.ts`: "handing off sends only the user prompt without requiring design changes".

## The dialog

The dialog has a project picker, a prompt field, and a model picker.

The picker defaults to the project the design is linked to. With no linked
project it defaults to "New app from this design…", which shows a project name
field prefilled from the design name (lowercased, non `[a-z0-9._-]` runs turned
into dashes, at most 64 characters, `app` if nothing is left).

The main button reads "Create app" or "Hand off", and is enabled as soon as an
agent is available, the prompt is non-empty, and (when creating a new project)
the project name is non-empty.

On confirm the dialog creates the project first if needed, links the design to
the target project when it is not already linked to it (`designs:link`), then
calls `designs:handoff` with the trimmed prompt and the selected agent, model,
and reasoning effort. It then closes, switches to code mode and opens the new
task.

## What the agent receives

The task is started through the normal `tasks:start` path in the chosen project
with only the user's trimmed `prompt`.

Tools: every task in a workspace that has designs gets the `anvil_design` MCP
server (`openTaskTools` in `apps/server/src/runtime.ts`). Coding tasks, which
have no `designId`, get `CODE_DESIGN_TOOLS`: `design_list` plus the read tools
`design_reference`, `design_canvas`, `design_frame_get`, `design_preview`,
`design_inspect`, `design_tokens`, and `design_components`, each taking a
required `design_id`. Writing tools are refused with "Only reading designs is
available outside design mode".

## The baseline

Each successful handoff still snapshots the design's current frame state to
`<workspace directory>/design-handoffs/<designId>.json` (`handoffFile`) via
`recordHandoff`. That is beside, not inside, `designs/<designId>/`, so it is not
part of the design files or a design bundle. Deleting the design deletes the
file.

When an agent calls `design_frame_get` with `view: "diff"`, `frameChanges`
compares `before[frame_id]` from the stored baseline against the frame's current
HTML as written.

## Creating a new app

`projects:create` takes a name matching `^[A-Za-z0-9][A-Za-z0-9._-]*$` (at most
64 characters per the IPC contract), creates
`<workspace directory>/projects/<name>` with mode 0700, runs `git init` there and
registers it as a project. An existing folder of that name is an error; any
other failure removes the folder again. The dialog then links the design to the
new project and hands off with the user's prompt. If the handoff itself fails,
the dialog switches its picker to the created project so a retry does not create
a second one.
