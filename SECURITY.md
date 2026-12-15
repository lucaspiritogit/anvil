# Security

## Agent permissions

Anvil runs agent CLIs with full access to the task worktree and host machine.

- Codex runs with the `dangerFullAccess` sandbox policy, equivalent to
  `--dangerously-skip-permissions`. It executes commands without asking for
  approval.
- Antigravity runs through its ACP server. Anvil allows the tool permission
  requests it raises during a task. Its Google sign-in is stored in the
  workspace profile, and Google credential variables from the host environment
  are not passed to it.

Only run tasks from prompts and repositories you trust. Every task gets its own
Git worktree, but the agent process itself is not sandboxed by Anvil.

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

## Unsigned builds

Release builds are unsigned for now, so your OS may warn on first launch.
Building from source is recommended until signing is set up.
