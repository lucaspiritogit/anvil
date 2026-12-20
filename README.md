# Anvil

**An open source platform for building and shipping software with coding agents.**

![Anvil demo showing the sidebar, a live task session with inline edits and a queued follow-up, hold-to-ship, and the analytics dashboard](./public/showcase/anvil-demo.gif)

Run parallel tasks in Git worktrees, review changes, and ship from your own server.
Use the desktop app or run a standalone server locally or through Tailscale HTTPS.

## What it does

- **Runs tasks, not conversations.** Give an agent a job, follow the run when you
  want, and return when there is code or a decision waiting.
- **Keeps parallel work isolated.** Every task gets its own Git branch and
  worktree, so agents never collide with your checkout or each other.
- **Shows you what is happening.** Follow live output, task status, issues,
  elapsed time, context usage, tokens, and cost.
- **Puts the diff first.** Review one cumulative diff, comment on exact lines,
  request changes, merge the branch, or open a pull request.
- **Ships from a server you own.** Anvil runs agents, Git
  worktrees, and storage on your host, so the whole product stack stays open
  source and self-hosted.
- **Separates your workspaces.** Each workspace keeps its own projects,
  agent accounts, credentials, task history, and settings.
- **Runs locally, opens anywhere.** Agents, repositories, and data stay on the
  host machine. Use Anvil from its desktop app or connect through a browser over
  Tailscale HTTPS.
- **Makes each workspace recognizable.** Choose a color or import an image for
  the project background.

## Install

Install the macOS app with Homebrew:

```sh
brew update
brew install --cask lucaspiritogit/tap/anvil
```

Upgrade an existing install with:

```sh
brew update
brew upgrade --cask lucaspiritogit/tap/anvil
```

You can also download the latest DMG from
[Releases](https://github.com/lucaspiritogit/anvil/releases), open it, drag Anvil
into Applications, and launch it there.

The builds are unsigned for now, so your OS may warn on first launch. I recommend building from source first until i get signing going.

## Supported agents

Anvil runs the provider CLIs installed on the machine hosting your workspace. Connect each workspace under **Settings → Providers**. The CLI handles authentication and determines which models and permissions your account has. Existing model choices are preserved. Check the selected account and billing method before starting work.

- **Codex** uses the [Codex app server](https://developers.openai.com/codex/app-server) over stdio. Connect with ChatGPT or your own API key. New workspaces have no hardcoded model.
- **Claude Code** uses the installed CLI and its streaming interface. Choose [Claude Code default or Anthropic Console](https://code.claude.com/docs/en/cli-reference) when signing in. Console uses API billing. Subscription usage windows only appear for supported subscription profiles.
- **Antigravity** uses the [native CLI](https://antigravity.google/docs/cli/reference/) for sign-in, models and usage. Click **Connect** once per workspace to allow use of the current CLI account. The CLI can share its login across workspaces. **Disconnect** removes this workspace's access. To sign out on the machine, use `agy logout` directly. Install a current version of `agy` with stream-json input and output. Choose **Local** for text tasks in the current checkout. Anvil does not attach project tools or override the CLI's tool permissions. Use Codex or Claude Code for sessions, worktrees, crews, factories, read-only drafting, images or live steering. Old task history remains available. Old session identifiers may require starting a new task.

Provider terms and account limits apply. Review [OpenAI's app-server authentication guidance](https://developers.openai.com/codex/app-server#auth-endpoints) and [Anthropic's Claude Code terms](https://code.claude.com/docs/en/legal-and-compliance) before deploying. This integration targets personal, user-operated installations. Do not offer app-server authentication as a hosted or commercial service.

## Usage

1. Add a project folder from the sidebar.
2. Start a new task, pick an agent, describe the work, and dispatch.
3. Follow execution in Output. Issues advance automatically after validation.
4. When the task finishes, open Changes to review the cumulative diff, leave
   comments, or approve.

Each task creates its own branch and worktree from the project's current commit,
so tasks can run in parallel in the same repository. Local project changes stay
in the project checkout. Use the branch selector above the composer to switch
the project branch for new tasks. Branches checked out in other worktrees appear
as in use. Anvil saves one cumulative final diff and keeps each task's worktree
through completion, restart, and follow-ups. Worktrees are removed only when the
task is deleted or settled; committed branches remain available. Approved tasks
settle automatically two days after review, and no-change tasks two days after
completion. Tasks can also be settled manually.

## Server and remote access

The server runs agents, Git worktrees, storage, and the browser interface on the
host machine. Remote devices only need a browser.

| Mode | Start | Access |
| --- | --- | --- |
| Desktop | Launch Anvil, then open **Settings > Connections** | Built-in local server or a saved remote Anvil server |
| Headless local | `npm run serve` | `http://127.0.0.1:4780`, without authentication |
| Headless Tailscale | `npm run serve:tailscale` | Private HTTPS address managed by Tailscale |

GitHub releases also include self-contained `Anvil-server-*` archives. They
include Node.js, native dependencies, the browser UI, and database migrations,
so the server machine does not need Node.js or build tools installed. Extract
the archive and run:

```sh
./anvil-server
./anvil-server --tailscale
```

On Windows, use `anvil-server.cmd`.

An Electron client can instead use **Connect to remote server** in **Settings >
Connections** to select an Anvil HTTP or HTTPS base URL. Anvil verifies the new
server before saving it and reloading the client, so a failed connection leaves
the working server active. The saved desktop choice is restored on future
launches. It takes precedence over `ANVIL_SERVER_URL`; that environment variable
is only the initial fallback when no desktop choice has been saved. Choosing
**Built-in local server** is also saved and intentionally overrides
`ANVIL_SERVER_URL` until the desktop preference file is removed.

Enable **Tailscale HTTPS** to access the desktop server from another network.
Install and connect Tailscale on both devices, then open the HTTPS address shown
by Anvil. Tailscale controls access without an Anvil password. Anyone who can
reach this address has full access to Anvil. Restrict access to trusted devices
and users in your tailnet policy.

See [SECURITY.md](SECURITY.md) for agent permissions and
network exposure details.

### Connecting a subscription account on a remote server

Anvil supports connecting your subscription using a one-time device code. If device-code login is unavailable or you prefer browser sign-in, use an encrypted SSH tunnel to forward the OAuth callback to your server.

```sh
ssh -N -L 1455:localhost:1455 your-user@your-server
```

## Philosophy

Your tasks and diffs live on hardware you control. You can run and extend both the client and the server.

Coding agents have changed programming, but an agent is still a tool.
In Anvil, it is an instrument you point at a problem, like a compiler or a test
runner. There is no chat window or persona to interact with.

Treating agents as teammates, with personalities and conversations you steer
turn by turn, shifts decisions away from the developer. Anvil keeps the focus on
the work and the diff you review.

Anvil runs against agent CLIs on your own machines, keeps storage and
repositories local, and ships the server as something you can run yourself. Your
work outlives any single model or vendor.

Researching and asking questions are completely valid ways to use AI. But
following an agent's suggestion without investigating it yourself means accepting
a decision you may not understand. You still need the context to know what
you're building and why.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, storage, migrations, and
commit conventions.

### Client and session architecture

The web store and client API share HTTP, streaming subscriptions, machine routing, and task history through `@anvil/client-runtime`. Provider capabilities live in `packages/protocol/src/agent-capabilities.ts`. The UI uses them to offer actions and the server checks them before dispatch. Forks and side chats use portable handoffs.

Each workspace stores routing and inherited handoffs in `task_conversations`, keyed by task ID. Opening an older workspace moves those fields out of execution records in a transaction. Execution records track work in progress. Provider session IDs and context counters remain on the task so a worker can be replaced without clearing conversation history.

### Context and performance checks

Run `npm run benchmark` to check prompt budgets and measure a generated lockfile diff, a 500-turn session, and a stream of 8,000 events. Each timing is the median of five runs after warmup, with a one-second regression threshold per workload. Sizes count characters or events. Actual token usage depends on the model.

### Replay agent output

Run `npm run dev:replay -- approval` to open the web app with a simulated agent and an in-memory workspace. The loopback Vite server starts on port 4175 or the next free port. Set `BROWSER=none` to print the link without launching a browser. Stop the server with Ctrl+C.

The scenario menu offers `approval`, `long-task`, `tool-failure`, `factory-revision`, and `context-compaction`. These synthetic timelines exercise the normal task renderer and event subscriptions. Pause, step, change speed or restart from the toolbar. Append `&paused` to the replay URL to inspect the initial state. Actions in the fixture do not dispatch to real agents.

For a local recording, use `npm run dev:replay -- captured` and choose a sanitized JSON array of Anvil task events from a single task, in arrival order. The browser reads up to 16 MiB and 50,000 events. Each event needs `taskId`, `id`, `ts` (milliseconds), `kind`, `stream`, `category`, and `text`. Remove credentials, personal data and private file contents before loading. The player remaps IDs, preserves relative timestamps and repeated snapshots, and omits attachments and metadata. It displays the supplied text as agent output. Captures contain no task status changes. Restarting a capture asks you to choose the file again.

To author a reusable fixture, pass the event array and a text redaction function to `captureEvents` in `tests/e2e/fixture/replay.ts`. Review the returned recording before adding it to `recordings`. A frame can include a task state change and an output event, with `after` specifying the delay in milliseconds since the previous frame.

## Acknowledgments

These videos from Jaymin and Brett helped me put Anvil's philosophy into words.
If you feel like Anvil's idea is great, please, check both of them out and their projects.

- [stop treating your ai like a human](https://youtu.be/wWd3AZ9vJmI?si=4_auq5vhYpBoGSQU)
- [I'm done coding with AI](https://www.youtube.com/watch?v=2ZU3j4GQ4K8)
