# Anvil

**An open source platform for building and shipping software with coding agents.**

![Anvil demo showing the new task screen, a live task with inline edits and a queued follow-up, changes beside the output, hold-to-ship, a session with its tasks and timeline, and the analytics dashboard](./public/showcase/anvil-demo.gif)

Run parallel tasks in Git worktrees, review changes, and ship from your own server.
Use the desktop app or run a standalone server locally or through Tailscale HTTPS.

## What it does

- **Runs tasks, not conversations.** Give an agent a job, follow the run when you
  want, and return when there is code or a decision waiting.
- **Keeps parallel work isolated.** Every task gets its own Git branch and
  worktree, so agents never collide with your checkout or each other.
- **Shows you what is happening.** Follow live output, task status, issues,
  elapsed time, context usage, tokens, and cost.
- **Combines agents when one is not enough.** Run a factory that builds and
  verifies a change, or define your own stages.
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

The macOS app is signed with Anvil's own self-signed certificate and is not
notarized by Apple, so macOS may block the first launch until you allow it. The
Windows and Linux builds are unsigned. Each release includes `SHA256SUMS.txt` to
check your download, or you can build from source.

## Supported agents

Anvil runs the provider CLIs installed on the machine hosting your workspace. Connect each workspace under **Settings → Providers**. The CLI handles authentication and determines which models and permissions your account has. Existing model choices are preserved. Check the selected account and billing method before starting work.

- **Codex** uses the [Codex app server](https://developers.openai.com/codex/app-server) over stdio. Connect with ChatGPT or your own API key. New workspaces have no hardcoded model.
- **OpenRouter** runs [OpenRouter models](https://openrouter.ai/models) with Anvil's built-in agent, so no CLI is needed. Connect with an OpenRouter API key. The key stays in the workspace profile and usage is billed to OpenRouter. Only models that support tools are listed. Commands and file edits run without approval prompts.
- **Claude Code** uses the installed CLI and its streaming interface. Choose [Claude Code default or Anthropic Console](https://code.claude.com/docs/en/cli-reference) when signing in. Console uses API billing. Subscription usage windows only appear for supported subscription profiles.
- **Antigravity** uses the [native CLI](https://antigravity.google/docs/cli/reference/) for sign-in, models and usage. Click **Connect** once per workspace to allow use of the current CLI account. The CLI can share its login across workspaces. **Disconnect** removes this workspace's access. To sign out on the machine, use `agy logout` directly. Install a current version of `agy` with stream-json input and output. Choose **Local** for text tasks in the current checkout. Anvil does not attach project tools or override the CLI's tool permissions. Use Codex or Claude Code for sessions, worktrees, factories, read-only drafting, images or live steering. Old task history remains available. Old session identifiers may require starting a new task.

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
through completion, restart, and follow-ups. Worktrees are removed when the task
is deleted or settled, or when you delete them in **Settings → Worktrees**;
committed branches remain available. That section lists the worktrees Anvil
manages for every project in the workspace, with their size and state, and can
remove all the safe ones at once. Approved tasks
settle automatically two days after review, and no-change tasks two days after
completion. Tasks can also be settled manually.

## Factories

A task runs one agent by default. A factory runs several steps for the same task,
in stages that you define in YAML and Markdown. A stage can pause to ask you a
question or wait for you to approve a plan. Factories work with Codex and Claude
Code.

Tasks that already ran with a crew keep their **Crew** tab.

### Run a factory

Anvil installs two factories. **Builder** has one stage. **Factory** triages the
request, then implements and verifies the change. It asks you to approve a plan
first when the change spans services or a shared contract.

1. Open **Factories** from the sidebar and write what you want in the prompt.
   **Create new** drafts a factory, and **Change this** changes the open one, for
   example "add a security review after the build". The model shown in the prompt
   does the work, and nothing is kept until you save it.
2. To change details yourself, select a step for its instructions and model. The
   **⋯** menu has the files, the model strategy, **Duplicate**, **New blank factory**
   and **Delete**.
3. In the task composer, open the **Single agent** menu and pick the factory.

In a session, use the **Auto** menu to pick a factory for one message. If you leave
it on **Auto**, the agent chooses a factory when it starts a task. **Set active**
marks the factory it falls back to in that workspace.

When a run reaches an approval, choose **Approve plan**, **Request changes**, or
**Stop**. If a stage fails, use **Retry stage**.

Factories are shared by all workspaces and stored in the `factories` folder of
Anvil's data directory. **⋯ → Models and description** shows the full path. Each factory needs a `factory.yaml` with a blueprint
and a `workers/<name>/worker.md` for each worker. Exactly one worker must have
`workerRole: foreman`, and the blueprint must name it as its `worker`. To add an
existing factory, copy its folder there and select **Reload from disk**. **Delete**
removes a factory and its files for every workspace. Tasks that already use it keep
their own copy. Changes made in one client show up in the others that are open.

## Server and remote access

The server runs agents, Git worktrees, storage, and the browser interface on the
host machine. Remote devices only need a browser.

| Mode | Start | Access |
| --- | --- | --- |
| Desktop | Launch Anvil, then open **Settings > Connections** | Built-in local server, plus tasks on machines you add |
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

The desktop app always uses the server built into it. To run tasks on another
computer as well, add its Anvil server under **Settings > Connections >
Machines**, or from the machine picker in the composer. Enter the HTTP or HTTPS
base URL; Anvil checks the server before adding it.

When Tailscale is connected on this computer, **Machines** also lists the devices on
your tailnet that run Anvil, so you can select the ones to add. A device shows up when
Anvil runs there with **Tailscale HTTPS** turned on. Anvil looks when you open the
section or click **Refresh**, on ports 443, 8443 and 10000. For any other port, enter
the address.

The sidebar shows the sessions and tasks from the active workspace of every added
machine, next to your local ones. Each row names the computer it runs on. Tasks
go to your workspace with the same name, or to the open one when no name matches.
Their projects match by Git remote, or by name when neither has one. Tasks in the
machine's other workspaces are not shown; Settings names those workspaces, and you
can open the machine's URL in a browser to see them.

An offline machine does not hold up Anvil. Its last known open tasks stay in the
sidebar, marked offline. **Remove** hides a machine's tasks and deletes nothing on
it. Adding it again brings them back.

While the desktop app is running, agents on added machines can use its built-in browser,
except Antigravity, which takes no Anvil tools. `localhost` in such a task means the
machine the task runs on; its pages cannot reach services on your computer or private
network. If two desktop apps are connected to one machine, a task keeps using the app
that opened its browser, and new tasks use the app that connected last. Without a
desktop app, agents are told that the browser is unavailable. The machine needs an
Anvil version that supports this.

If the desktop app was connected to a remote server before this version, it
switches to the built-in server and keeps the remote one as an added machine. When
nothing has been saved yet, the desktop app adds `ANVIL_SERVER_URL` as a machine
once, then ignores it.

Enable **Tailscale HTTPS** to access the desktop server from another network.
Install and connect Tailscale on both devices, then open the HTTPS address shown
by Anvil. Tailscale controls access without an Anvil password. Anyone who can
reach this address has full access to Anvil. Restrict access to trusted devices
and users in your tailnet policy.

See [SECURITY.md](SECURITY.md) for agent permissions and
network exposure details.

### Android app

`apps/android` is a native client for the same server. Use it to follow tasks,
reply to agents, answer approval requests, start tasks, review diffs and ship.
Settings, the factory editor, the board, analytics and terminals stay in the
desktop and browser clients.

There is no published APK yet. Build and install it from source with JDK 17 or
later, the Android SDK (platform 37.2) and a phone with USB debugging on Android 8
or later:

```sh
cd apps/android
./gradlew assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

Connect Tailscale on the phone, enable **Tailscale HTTPS** in Anvil, then enter
that HTTPS address in the app. The app refuses plain HTTP except for
`127.0.0.1`. The active workspace belongs to the server, so switching it on the
phone also switches it on your other clients.

### Terminal app

`anvil-tui` runs Anvil in a terminal. It shows your tasks, the chain of commands and
edits behind each reply, changes and context use. You do not need the Anvil app,
Node.js or a copy of this repository.

Releases after 3.0.0 include it for macOS, Linux x64 and Windows x64. Install the latest
one on macOS or Linux with:

```sh
mkdir -p ~/.local/bin
curl -fsSL "https://github.com/lucaspiritogit/anvil/releases/latest/download/Anvil-tui-$(uname -s)-$(uname -m).tar.gz" | tar -xz -C ~/.local/bin anvil-tui
```

If your shell then cannot find `anvil-tui`, add `~/.local/bin` to your `PATH`.

On Windows 10 or 11, in PowerShell. WSL is not needed:

```powershell
$dir = "$env:LOCALAPPDATA\Programs\anvil-tui"
mkdir $dir -Force | Out-Null
curl.exe -fsSL https://github.com/lucaspiritogit/anvil/releases/latest/download/Anvil-tui-Windows-x86_64.zip -o "$dir\anvil-tui.zip"
& "$env:SystemRoot\System32\tar.exe" -xf "$dir\anvil-tui.zip" -C $dir
$path = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($path -notlike "*$dir*") { [Environment]::SetEnvironmentVariable('Path', "$path;$dir", 'User') }
```

Then open a new terminal. Windows Terminal works best. The build is unsigned.

You can also build it from source with [Rust](https://rustup.rs) 1.94 or later and a C
compiler (on macOS, run `xcode-select --install`; on Windows, install the Visual Studio
C++ build tools):

```sh
cargo install --locked --git https://github.com/lucaspiritogit/anvil anvil-tui
```

Then run it in the folder of a project:

```sh
anvil-tui
```

If an Anvil server is already running on this computer, for example because the app is
open, `anvil-tui` uses it. If not, it asks before it downloads the self-contained server
(about 66 MB) from [Releases](https://github.com/lucaspiritogit/anvil/releases), checks
it against `SHA256SUMS.txt` and installs it in `~/.anvil-composer/server`. Server
downloads exist for macOS, Linux x64 and Windows x64. When it starts the server again later, it
offers each newer version once.

On the first run, add your project and sign in to a provider (`Ctrl+P`, then Providers).
Then write a message and press `Enter`. `Tab` moves to the provider, model, effort,
workflow, project and the choice between a task and a session. `F2` switches the workspace, for the
Anvil app too when it uses the same server. Codex, Claude Code and Antigravity need their own command-line tool, and
`anvil-tui` tells you when one is missing. Press `F1` for the keys and `Ctrl+P` for all
commands. One of them opens Anvil in the browser for everything the terminal app does
not cover.

The workflow runs a task with one agent or a factory. `F3` opens **Factories**, where you can see the steps of each factory, change its
models, and create, duplicate, generate, activate or delete factories. Prompts and other
files open in the editor set in `VISUAL` or `EDITOR`, and the server checks them before it
saves. Workflows, model changes and deleting need a server newer than 3.0.0.

The server shares its tasks with the Anvil app and keeps running after you quit, so
tasks continue. Check or stop it with:

```sh
anvil-tui status
anvil-tui stop
```

To use a server on another computer:

```sh
anvil-tui --server https://your-machine.your-tailnet.ts.net
```

Run the install command again to update the terminal app. To remove it and its server
but keep your tasks and settings:

```sh
anvil-tui stop
rm ~/.local/bin/anvil-tui
rm -rf ~/.anvil-composer/server
```

On Windows, delete `%LOCALAPPDATA%\Programs\anvil-tui` and
`%USERPROFILE%\.anvil-composer\server` instead. If you installed it with Cargo, run `cargo uninstall anvil-tui` instead of the `rm` for
`~/.local/bin/anvil-tui`.

From a clone of this repository, `npm run tui` builds and starts it without installing.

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
