# Crews: research-backed agent orchestration in Anvil

Source: "7 agent orchestration patterns backed by research" (CS Dojo, 2026-11-30).
Citations and prompts: https://g.dev/ai/patterns

## Decisions (confirmed)

| Topic | Decision |
| --- | --- |
| Worker model | **Several agent sessions inside one task.** Every worker is a session with its own agent, model and provider logo, shown inside the task |
| What workers receive | The user's request **verbatim**, plus **exact quotes** (validated) and an **orchestrator summary** (labelled as not the user's words) |
| Skills | **Built-in only.** They ship with Anvil and are not editable per project |
| Who runs what | **User-configurable workflow.** The UI lets the user pick the orchestrator, builder, verifiers, council seats, jurors and reviewers (agent + model each). The verifier may be from any provider |
| Pattern choice | **Triage**: a built-in skill run by the orchestrator picks Simple / Medium / Split / Difficult, and the user can always override it (see "Choosing the pattern") |

## Philosophy

More agents is not automatically better. Every extra agent adds a
**coordination tax**, and a coordinating "manager" adds a second one, the
**middle-manager tax**: it paraphrases what the user said and the workers lose
context. Anvil therefore:

1. Offers a small set of **fixed patterns** that each have evidence behind them,
   instead of free-form agent hierarchies.
2. Splits the orchestrator in two. The **pattern engine** is server code: it
   dispatches, waits, scores, enforces round and budget limits, and builds every
   prompt. The **orchestrator agent** (user-chosen model) only makes judgment
   calls: triage, splitting lanes, summaries, synthesis. It never relays the
   user's words itself.
3. **Passes the user's words verbatim** to every worker.
4. Keeps the human at **one checklist** (Done / In progress / Answer / Question)
   instead of N agent threads.

A **crew** is one Anvil task. Inside it run **workers**: agent sessions, each
with its own agent, model, role, events, usage and (where needed) worktree.

---

## The middle-manager problem and the verbatim fix

```
 User request ──► Orchestrator (LLM) ──writes to-do, paraphrases──► Workers
                        ▲  single bottleneck, lossy relay  ▲
```

The orchestrator is a single point of failure. It compresses the request into
its own to-do text, user follow-ups go through it again (lossy twice), and its
context fills up with every worker's chatter.

The fix:

```
 User request (stored once, immutable) ──────────────┬────────────┬──────────┐
        │                                            ▼            ▼          ▼
        ▼                                       Worker A     Worker B   Worker C
 Pattern engine (code) ◄── structure only ──    prompt built by the server:
   · stage, rounds, budget        Orchestrator    verbatim request + follow-ups
   · builds every prompt          agent (LLM)     + validated quotes
   · routes messages              triage/lanes/   + labelled summary
        │                         summary         + role skill
        └──► Coordinator checklist (exportable as COORDINATOR.md)
```

### Verbatim envelope (`orchestration/verbatim.ts`)

Every worker prompt is assembled by the server:

```
<user_request verbatim="true">        exact original prompt, attachments, images,
...                                    file references, design frames
</user_request>
<user_followups verbatim="true">      every later user message routed to this
[2026-12-11 14:02] ...                 worker, exact text, in order
</user_followups>
<assignment source="orchestrator">
role: builder | verifier | reviewer:security | lane:backend | seat:2 | juror
scope: apps/server/**                         (lanes only)
quotes:                                        exact substrings of the user's text
  - "…"
summary (orchestrator's words, not the user's):
  …                                            ≤ 600 chars
</assignment>
<role_skill>…</role_skill>
```

Rules enforced on the server:

- `crews.user_request` is written once at creation and is never updated.
- Every `quotes[]` entry the orchestrator submits must be an **exact
  substring** of the request or a follow-up, after normalizing line endings
  only. If not, the tool call is rejected with an error naming the bad quote,
  and the orchestrator retries. This is the hard guarantee against paraphrase.
- Every summary is rendered under "Orchestrator summary: not the user's words",
  both in the prompt and in the UI, and the full verbatim request always comes
  first. So the summary helps the worker but can never stand in for the
  request.
- Routing a follow-up decides **who** receives it (all workers or specific
  ones). It never changes **what** they receive.
- Worker → user questions (`anvil_ask_user`) appear on the checklist. Your
  answer goes back verbatim to that worker's session.

---

## Choosing the pattern (Simple / Medium / Split / Difficult)

Three ways to pick it, all in the composer:

1. **Auto (default): triage.** Before any worker starts, the orchestrator agent
   runs one short, read-only turn with the built-in `triage` skill. That skill
   is the video's flowchart written as a rubric. Its input is the verbatim
   request plus **signals the server computes**, so the decision doesn't rest
   only on the model's guess:
   - the project has a check command or eval command (deterministic tests
     available → best of N is possible)
   - top-level folders or packages in the repo, and which ones the request
     mentions (independent parts → lanes are possible)
   - attached design frames or a design-only request (open-ended → council)
   - request length, and the number of files that @-references touch

   It must call
   `anvil_choose_pattern {complexity: simple|medium|split|difficult,
   pattern, reviewers: bool, reasons[], quotes[]}`. Quotes are validated, so
   the reasons cite your own words.
2. **Confirm before dispatch.** The composer shows a "Triage" chip, e.g.
   *Medium → Builder + verifier · "touches auth" ·* [change]. The user accepts,
   or picks another pattern from the chip. A per-workspace setting can skip the
   confirm step.
3. **Explicit choice.** Pick the pattern directly in the composer, or start the
   prompt with `/single`, `/verify`, `/lanes`, `/best-of`, `/council` or
   `/superteam`. This skips triage.

**Escalation during the run** is decided by code, not the LLM, and each step is
posted to the checklist:

- The verifier fails R times in a row → offer to escalate to best of N (if
  there are tests) or to a council (if not).
- The lane planner can't find disjoint paths → fall back to builder + verifier.
  The video's point: sequential work gets worse with more agents.
- Final diff above the project's size threshold, or a blocking risk flag from
  `taskRiskFlags` → the Reviewers stage is added (the flowchart's "Large
  change?").

So the answer to "is it a skill or does the orchestrator decide?" is both. The
**skill** is the rubric, the **orchestrator** runs it once, code supplies the
facts and enforces escalation, and the user has the final say.

---

## Patterns → Anvil mechanics

| # | Pattern | Flowchart branch | Workers | Decided by |
|---|---|---|---|---|
| 0 | Single thread | Simple | one builder (today's task) | n/a |
| 1 | Builder + verifier | Medium | builder (worktree) + verifier(s) (fresh session, read-only) | verifier verdict tool; loop ≤ R rounds |
| 2 | Split into lanes | Independent parts | orchestrator defines lanes → K lane builders, one worktree each | code merges lanes; conflicts → merge-repair agent |
| 3 | Best of N | Difficult + deterministic tests | N builders, same envelope, any models | check + eval command; tiebreak smaller diff, then orchestrator judge |
| 4 | Council of models | Difficult + open-ended | seats propose; anonymized; jurors vote blind; orchestrator synthesizes | code tallies votes (Borda), then synthesis |
| 5 | Team of reviewers | Large change | one reviewer per lens, read-only on the final diff | findings → diff notes → fix round |
| 6 | Pass verbatim | Always | every worker | server envelope |
| 7 | Super team | Preset | council → builder + verifier → reviewers → fix loop | pipeline in code |

---

## Architecture

### Several sessions per task (process manager change)

Today everything in `AgentProcessManager` is keyed by `taskId`: `procs`,
`serverExecutions` and `steeringExecutors`. `start()` throws "This task is
already running", and `IssueToolServer` allows one tool connection per task.
`generateText` already runs concurrent sessions without a task row, so the
executors can handle it.

Changes:

- Introduce `SessionKey = { taskId, workerId }`. `workerId` is `'main'` for
  plain tasks, so nothing changes for them. All maps are keyed by
  `sessionKey(taskId, workerId)`. `start`, `steer`, `cancel`, `isRunning` and
  `runSessionTurn` take an optional `workerId`.
- `ExitInfo`, `TaskEvent` and the `task:event` payload gain `workerId`.
  `task_events` gets a `worker_id` column, next to the existing `issueId` tag.
- `tasks/task-execution.ts` and `finishTaskTurn`: a crew task's exits go to the
  pattern engine instead of the issue loop. `'main'` keeps today's behavior.
- `IssueToolServer` and the new crew tool server issue a token per
  `(taskId, workerId)` and only accept it during that worker's turn.
- **Agent and model are per worker.** `task.agentId` and `task.model` become
  the orchestrator's for crew tasks. Each worker row carries its own.
- **Cancel** stops all of a task's sessions. **Restart recovery** marks running
  workers as `blocked`, the same as `store.ts:1295`.
- **Concurrency cap**: at most `settings.maxParallelSessions` sessions at once
  per workspace (default 4). Extra workers wait.

### Worktrees

- Crew branch / main worktree: `<worktrees>/<taskId>` (as today). The builder
  in builder + verifier works here.
- Workers that need isolation (lanes, best-of-N candidates) get
  `<worktrees>/<taskId>/w-<workerId>` on branch
  `anvil-tmp/<taskId>-<workerId>`, created from the crew's `baseCommit` through
  `prepareBranch`.
- Read-only workers (verifier, reviewers, jurors) run with `cwd` set to the
  worktree they inspect and `readOnly: true` (already in `TaskInput`). The
  engine never runs them while a writer is mid-turn in that worktree.
- Council seats and the orchestrator's triage/synthesis turns are read-only
  and write through tools, not files.
- Settling the task releases every worker worktree.

### Schema (`apps/server/src/db/schema.ts`, then `npm run db:generate`)

- `crews`: `task_id (pk), pattern, workflow json (roles → agent/model), stage,
  round, status, user_request (immutable), triage json, created_at`.
- `crew_workers`: `id, task_id, role, lens?, lane?, agent_id, model,
  reasoning_effort, session_id, cwd, branch_name, base_commit, head_commit,
  status, usage fields (tokens, cost, context), started_at, finished_at`.
- `crew_messages`: append-only verbatim user messages plus `targets`.
- `crew_items`: checklist `kind: done|in_progress|answer|question, title, body,
  worker_id, reply, resolved_at`.
- `crew_results`: `kind: triage|verdict|finding|proposal|vote|score|lane_plan,
  worker_id, round, payload json`.
- `task_events.worker_id` (nullable, default `'main'`).
- Task totals (`inputTokens`, `costUsd`, …) are the sum over workers, updated
  on each worker usage event.

### Engine (`apps/server/src/orchestration/`)

- `engine.ts`: `registerCrews(context)` starts crews, receives worker exits,
  calls the pattern module, persists stage changes and broadcasts
  `crew:updated`. It also applies the budget guard: when the crew's cost or
  token cap is reached, it stops dispatching and posts a Question.
- `patterns/{single,builder-verifier,lanes,best-of-n,council,reviewers,super-team}.ts`
  each implement `start`, `onWorkerFinished`, `onUserMessage`, `finish`.
- `triage.ts`: computes the server signals and runs the triage turn.
- `verbatim.ts`: envelope builder and substring validator.
- `anonymize.ts`: shuffles proposals, labels them A/B/C, and strips model and
  provider names and self-references.
- `integrate.ts` (lanes): merges lane branches into the crew branch under
  `withRepoLock`, reusing `git/merge.ts` and `mergeConflictRepairPrompt`.
- `scoring.ts` (best of N): `project.checkCommand` plus the workflow
  `evalCommand` per candidate worktree, reusing `task-checks.ts`.

### Crew MCP tools (`orchestration/tools.ts`, registered in `runtime.ts openTaskTools`)

Each tool is enabled only for the roles that need it:

| Tool | Roles | Payload |
|---|---|---|
| `anvil_choose_pattern` | orchestrator (triage) | `{complexity, pattern, reviewers, reasons[], quotes[]}` |
| `anvil_define_lanes` | orchestrator | `lanes[{name, paths[], quotes[], summary}]`; disjoint paths; quotes validated |
| `anvil_submit_verdict` | verifier | `{verdict: pass\|fail, findings[{file?, line?, severity, body}]}` |
| `anvil_submit_findings` | reviewer | `findings[{file, line, severity, body}]` |
| `anvil_submit_proposal` | seat, orchestrator (synthesis) | `{title, body}` |
| `anvil_cast_vote` | juror | `{ranking: ["B","A","C"], rationale}`; labels only |
| `anvil_ask_user` | any | `{question}` → checklist Question |
| `anvil_report` | any | `{status, summary}` → checklist In progress / Done |

If a worker ends its turn without making the tool call its role requires, it is
resumed once with a short reminder. If it still doesn't make the call, the
worker is marked failed and the pattern decides what happens next (best of N
continues with N-1).

---

## Built-in skills

Each role prompt and reviewer lens is one markdown file that ships with Anvil:

```
apps/server/src/orchestration/skills/
  triage.md          the flowchart as a rubric
  orchestrator.md    lane splitting, summaries, synthesis; quoting rules
  builder.md  verifier.md (adversarial)  lane-builder.md
  seat.md  juror.md
  reviewers/security.md  edge-cases.md  simplicity.md  ux.md  tests.md  performance.md
```

They are bundled at build time. The prompt functions in
`agents/task-prompts.ts` (`builderPrompt`, `verifierPrompt`,
`reviewerPrompt(lens)`, …) combine the verbatim envelope with the role's skill.
Each lens file stays narrow on purpose, because the research behind pattern 5
says the gain comes from each reviewer specializing. Settings shows the skills
read-only, so the user can see what each role is told.

---

## UI

### Workflow configuration

- **Settings → Crews** (new entry in `settings-sections.ts`, body in
  `SettingsPage.tsx` using `SettingRow` / `OptionCards`):
  - **Default workflow**: one row per role (Orchestrator, Builder,
    Verifier(s), Council seats, Jurors, Reviewers per lens). Each row uses the
    existing `ProviderModelSelect` to pick agent + model + reasoning, and shows
    the provider logo through `ProviderIcon` / `AgentIcon`.
  - **Saved workflows**: named presets, e.g. "Cheap verify" or "Max council".
  - **Limits**: max rounds (default 1), cost cap per crew, maximum parallel
    sessions, the "Large change" threshold, and "confirm triage before
    starting".
  - **Skills**: read-only viewer.
- **Composer** (`TaskComposer.tsx`):
  - A **Pattern** chip next to `ComposerModelPicker`: Auto · Single ·
    Builder + verifier · Lanes · Best of N · Council · Super team, plus a
    "+ Reviewers" toggle.
  - A **Workflow** button opens a dialog built on `PickerDialog` with the
    roles for the chosen pattern. It is prefilled from the default or a saved
    preset and can be changed for this task only. Example for a council: three
    seat rows, a juror row and an orchestrator row, each with its logo.
  - Optional nudge: if every seat comes from one provider, show "the council
    works best with different providers". It never blocks starting the task.
  - Preferences are kept per workspace in `composer-preferences.ts`.

### Task view: **Crew** panel (`TaskPanel` += `'crew'`)

The layout follows the second diagram, with the verbatim fix:

```
┌ User request (verbatim, pinned) ┐ ┌ Triage: Medium → Builder + verifier ┐ ┌ For human review ┐
│ "exact text…"  📎 2 · 🖼 1       │ │ BUILD · round 2/3                   │ │ ✓ Done        3  │
│ follow-ups (3) ▸                │ │ [◆] Orchestrator · Opus 5.5         │ │ ◐ In progress 1  │
└─────────────────────────────────┘ │ [G] Builder · Gemini 4   12k $0.21  │ │ ◆ Answer      1  │
                                    │  ↳ [F] ✕ Verifier · Fable 5.1  ▸    │ │ ? Question    1  │
                                    │ REVIEWERS (queued) security · ux    │ │ [reply inline]   │
                                    └─────────────────────────────────────┘ └──────────────────┘
```

- **Worker rows** show the provider logo, role, model, `StatusGlyph`, tokens
  and cost (`format.ts`). Clicking a row filters `TaskOutput` to that worker's
  events (`workerId`). The Output tab gets a worker filter with the same logo
  chips, so one task holds every conversation.
- Each assignment can be expanded to show its quotes, highlighted inside the
  pinned request, and its labelled orchestrator summary. That makes the
  orchestrator's relay auditable.
- **Best of N**: a candidates table with check/eval score, diff size, a winner
  badge and a "pick this instead" override. Comparison reuses `PatchFiles`.
- **Council**: proposals A/B/C with logos hidden until the vote is done, then
  revealed. Rankings use `AsciiMeter`, followed by the synthesis and a
  "Send to builder" action (automatic in Super team).
- **Reviewers**: findings grouped by lens and severity. Each finding becomes a
  draft diff note (`task_comments`), so it flows into the steering composer the
  same way user comments do.
- **Checklist**: items from `crew_items`. Answering a Question routes the reply
  verbatim to the asking worker. "Export COORDINATOR.md" writes the list as
  markdown.
- **Steering composer** on a crew task: a "Send to: All · Builder · Verifier ·
  Lane backend …" selector with logos. The text is always sent verbatim.

### Sidebar

The task row shows a pattern glyph, the stage ("Verify 2/3") and a stack of
provider logos for the active workers. Open Questions raise
`taskAttentionRank`.

### Design mode (later)

A council for frames: 2–3 design agents each produce a variant, jurors vote
blind on `design_capture` screenshots, and the winner is kept.

---

## Phases

Each phase ships on its own. **Check** = `npm run typecheck` plus the focused
tests listed.

### Phase 0: Multi-session foundations (built)

As built, differences from the outline below:
- Crews start through `tasks:start` with a `crew: { pattern, workflow }` field,
  which reuses its validation for images, attachments and file references.
  Stop goes through `tasks:cancel`, and the steering composer goes through
  `tasks:steer`; for crew tasks both are routed to the engine. The only new
  channels are `crews:get`, `crews:message` and `crews:answer`, plus the
  `crew:updated` push.
- Worker turns run under the execution key `<taskId>:<workerId>` and emit
  `worker-exit`, `worker-session`, `worker-usage` and `worker-context`, so
  the plain task lifecycle never sees them. Workers need a server-protocol
  agent (ACP, Codex, Claude).
- The parallel session cap applies per crew
  (`workflow.maxParallelSessions`, default 4), not per workspace.
- Only the `single` pattern runs; it exists to prove the machinery end to
  end. Crew tasks have no project-memory preamble yet.
- No composer UI yet (Phase 1), so crews can only be started through the
  API for now.
- The migration is split into three parts (`crews`, `crew_worker_events`,
  `crew_task_pattern`) so the projectless migration test can re-run the
  `tasks` change on its own.

- `SessionKey` throughout `process-manager.ts`, the executors' callers, the
  tool servers and `task-execution.ts`. `task_events.worker_id`. Plain tasks
  are unchanged (`workerId: 'main'`).
- Schema plus migrations; protocol types (`Crew`, `CrewWorker`, `CrewItem`,
  `CrewResult`, `CrewPattern`, `CrewWorkflow`); IPC `crews:start`,
  `crews:get`, `crews:message`, `crews:answer`, `crews:cancel` in
  `ipc-requests.ts` and `handlers/validation.ts`, plus client-api.
- `verbatim.ts`, the crew tool server, the engine skeleton with budget guard and
  concurrency cap, restart recovery.
- UI: the Output worker filter with logos; the Crew panel with the pinned
  request, worker rows and the checklist.
- Check: two concurrent sessions on one task with fake executors (events tagged,
  exits routed, cancel stops both); envelope and substring validation (unicode,
  whitespace, CRLF); plain-task regression tests.

### Phase 1: Builder + verifier + workflow config (built)
- Settings → Crews (default workflow, limits); the composer Pattern chip and
  Workflow dialog.
- Verifier session(s) run read-only on the crew worktree, run the checks and
  must submit a verdict. Fail → findings go verbatim to the builder session,
  up to R rounds.
- Check: pass, fail→fix→pass, max rounds, two verifiers that disagree (any
  fail = fail).

As built:
- Verifiers do not use the executors' `readOnly` mode: Claude's drops every
  MCP server, so the verdict tool would be missing, and ACP's cancels every
  permission. Instead, when the builder finishes, the engine commits the work
  with `finalizeBranch`, and each verifier gets its own disposable detached
  checkout of that commit (`addInspectionWorktree`). Verifiers can run tests
  there without touching the builder's worktree. The checkout is removed when
  the round ends or the crew finishes.
- The verifier prompt carries Anvil-added facts (the commit under review, the
  base commit with a `git diff` hint, the project check command, and the
  round) in a section separate from the user's and orchestrator's words.
- `anvil_submit_verdict {verdict, summary, findings[{severity, body, file?,
  line?}]}` is the verifier's only tool. It accepts one verdict per round, and
  a fail needs at least one finding. A verifier that ends without a verdict is
  reminded once in its own session. If no verifier returns a verdict, the work
  is delivered with a Question item.
- Any fail sends every failing verdict verbatim to the builder's own session,
  labelled as the verifiers' words (stage Fix). New verifier sessions then
  check the fix (labelled "· round N"). Once the fix rounds run out, the crew
  is still delivered for review, with the open findings as a Question.
- Follow-ups go only to the builder, and each one starts a new cycle with a
  fresh fix budget.
- Crew defaults (`Settings.crewDefaults`: the workflow plus presets, with
  presets stored but not yet shown in the UI) are saved as one JSON setting.
  The composer's chosen model is the builder; verifiers come from the
  defaults or the per-task dialog, and an empty role falls back to the
  composer's model. The last pattern picked is kept in localStorage.
- The crew panel shows each verifier's verdict and findings.

### Phase 1.5: Dependency setup in new worktrees (built)
- `tasks/setup.ts` detects the install command from the lockfile (npm ci,
  pnpm, yarn, bun, uv, poetry, pipenv, bundler, composer), or uses the
  project's own **Setup command**. **Install dependencies in new worktrees**
  (on by default) lives in Settings → Source control → Dependencies.
- Normal tasks install after `prepareBranch`, and again on resume when the
  worktree was recreated. The outcome is a task event.
- Crew checkouts: read-only inspection checkouts link `node_modules`, `.venv`
  and `vendor` from the task worktree with junctions/symlinks when the
  lockfile fingerprints match, and install otherwise. Isolated worker
  worktrees always install. Links are removed before a checkout is deleted,
  and never followed.
- Each worker's prompt gets a dependency line: installed, linked, failed, or
  not installed.
- Agents keep a private home per workspace, but now get
  `PLAYWRIGHT_BROWSERS_PATH` and `npm_config_cache` pointing at the user's
  real caches, so browsers and installs from the user's machine work.

### Phase 2: Triage (built)
- The composer's **Pattern** menu offers **Auto** plus every pattern. Auto
  creates the crew with `workflow.auto`, and stage `Triage` runs the
  orchestrator seat (or the builder's model) in a read-only checkout with
  the `triage` skill and server signals: check command, repository parts
  (workspace packages, else top-level folders), the parts the request names,
  word count, @-references, images, and design wording.
- `anvil_choose_pattern` validates the quotes. Code overrules two choices:
  best of N without a check command becomes a council, and lanes with fewer
  than two parts become builder + verifier. A silent orchestrator gets one
  reminder, then the crew falls back to builder + verifier (or single).
- With **Ask me before starting the pattern triage picks**, the crew waits in
  stage `Confirm`, and the Crew panel offers the pattern (`crews:choose`).
  Prefixes `/single`, `/verify`, `/lanes`, `/best-of`, `/council` and
  `/superteam` pick a pattern for one task and are removed from the prompt.
- A stopped crew can switch pattern from the Crew panel; the new pattern
  runs on the work already in the task worktree.

### Phase 3: Team of reviewers (built)
- Reviewer seats take a lens: security, edge cases, simplicity, UX, tests or
  performance. Each lens's skill is the shared reviewer text plus the lens
  text. Any pattern can add reviewers. They run in parallel in read-only
  checkouts at the final commit, after the pattern completes.
- When no reviewers were chosen, a change of at least **Review changes over
  (lines)** (default 400) gets security + edge-case reviewers.
- Findings are deduplicated by file, line and text, keeping the worst
  severity. Findings with a file and line become draft diff notes, the same
  as the user's own notes. High and medium findings go back to the builder
  session once (`reviewFix`, on by default); the review never loops.

### Phase 4: Best of N (built)
- Candidates build at the same time in their own worktrees, on `anvil-tmp/*`
  branches from the base commit. Each is committed and scored with the
  check command, then the optional **eval command**, in its own worktree.
- Ranking: checks pass > eval passes > smaller diff > finished first. The task
  worktree is reset to the winner's commit and the candidate worktrees are
  released. The branches stay, so **Keep this** in the Crew panel
  (`crews:pick`) can switch to another candidate later.

### Phase 5: Lanes (built)
- The orchestrator plans in a read-only checkout and calls
  `anvil_define_lanes`. Code rejects lanes whose paths overlap, paths that
  are not repository-relative, and duplicate names. A plan with fewer than
  two lanes falls back to one builder.
- Lane builders work in parallel in their own worktrees. Each gets its
  quotes, summary and scope, plus the other lanes' names and paths. Anvil
  merges lanes into the task worktree one at a time. On a conflict, a
  merge-repair builder (`merge-repair` skill) resolves it in place, then the
  merge resumes. Files changed outside a lane's paths are listed for the
  user.

### Phase 6: Council, Super team (built)
- Seats propose in parallel in read-only checkouts. Proposals are shuffled,
  labelled A, B, … and stripped of provider, model and agent names before
  jurors see them. Jurors must rank every label exactly once. The Borda tally
  and the authors are shown only after voting. The orchestrator writes the
  final plan in stage `Synthesis`. The builder gets it as Anvil context,
  marked "not the user's words"; if synthesis is silent, the top proposal is
  used.
- Super team: council → builder + verifier → required reviewers.

### UI as built
- Composer: Pattern menu (Auto + six patterns, with their prefixes). A crew
  button shows the logos of every non-builder seat and opens the per-task
  workflow dialog: every role of the pattern, the reviewer lens, and limits.
- Settings → Crews: every default role (all optional), limits, the review
  threshold, the eval command, confirm-triage, review-fix, and a read-only
  viewer for the built-in skills (`crews:skills`).
- Crew panel: badges for verdict, findings, proposal label, vote and score;
  the triage card; the candidates table; the council tally; item details;
  and the pattern switch.
