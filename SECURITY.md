# Security

## Agent permissions

Anvil runs agent CLIs with full access to the task worktree and host machine.

- Codex runs with the `dangerFullAccess` sandbox policy, equivalent to
  `--dangerously-skip-permissions`. It executes commands without asking for
  approval.
- Claude Code runs the installed CLI. Ordinary task turns skip tool permission prompts. Read-only turns restrict available tools.
- Antigravity uses its native CLI with explicit workspace opt-in. Its OS login may be shared across workspaces. Disconnecting disables Anvil's integration for that workspace and leaves the CLI signed in. Google credential variables from the host environment are excluded. The CLI controls tool permissions. Local tasks can modify the current checkout.

Only run tasks from prompts and repositories you trust. A Git worktree does not sandbox the agent process.

## Network exposure

Anvil listens on loopback without authentication. Keep that listener private.
For remote access, enable Tailscale HTTPS and restrict access to trusted tailnet members.

The Electron **Connect to remote server** setting changes which Anvil server the
desktop client trusts and uses. Only enter addresses for servers you control or
trust. Plain HTTP can expose credentials and Anvil activity to other devices on
the network, so reserve HTTP remote targets for trusted LANs. Use HTTPS for
remote, shared, or untrusted networks and verify that the certificate belongs to
the intended server. Anvil accepts only an HTTP or HTTPS origin without embedded
credentials, a path, query string, or fragment.

The desktop target is stored in the local Electron profile, outside server and
workspace data. A saved local or remote selection takes precedence over
`ANVIL_SERVER_URL`; the environment value is used only when no saved selection
exists. This prevents a later environment change from silently redirecting a
client whose target was chosen explicitly.

## Build signing

Release builds of the macOS app are signed with Anvil's own self-signed
certificate. They are not notarized by Apple, and macOS does not trust the
certificate by default, so it may block the first launch until you allow it.
Windows and Linux builds are unsigned, and Windows may also warn on first launch.

Each release includes `SHA256SUMS.txt`. Compare your download against it, or build
from source if you prefer not to rely on the published builds.
