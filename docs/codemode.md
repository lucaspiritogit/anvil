# Codemode in Anvil

Anvil's OpenRouter agent can send one `codemode` tool call with a `code` string containing an async JavaScript function body. Anvil runs the body in a fresh QuickJS WebAssembly context. The model can decide what to read, how to combine results and which details to return in one round trip.

For example, given two package manifests, the agent can check which dependencies they share.

```js
const paths = ['package.json', 'apps/server/package.json']
const packages = await Promise.all(paths.map(async path => {
  const { text } = await tools.read_file({ path })
  return JSON.parse(text.replace(/^\d+\t/gm, ''))
}))
const [root, server] = packages.map(pkg => Object.keys(pkg.dependencies ?? {}))
return server.filter(name => root.includes(name))
```

The model sees the script and the shared names. The manifest contents stay out of its conversation. Anvil still records nested tool activity and tracks edits. The script itself costs tokens, so a direct local tool call can be cheaper for a single small result.

## Discovery and results

Local tools stay in the model's tool list. Anvil connects to the turn's MCP servers and keeps their schemas on the server. A script can narrow the list before requesting a schema.

```js
return ALL_TOOLS.filter(t => t.name.includes('browser')).map(t => t.name)
```

Use `describeTool(name)` for the description and JSON Schema in `parameters`. Call `await tools[name](args)` using the exact discovered name. Each successful call returns `text` and, when supplied by MCP, `structuredContent`. Tool errors reject the promise. Use `Promise.allSettled` when partial results are useful. Existing tool-specific text limits still apply. Tool images are forwarded automatically to image-capable models.

Use `text(value)` to emit intermediate summaries and `return` for the final value. Objects are serialized as JSON. Output text is capped at 12,000 characters.

## Execution boundaries

Scripts have no direct filesystem, network, Node or timer APIs. Available tools retain their existing authority, including shell access on writable turns. Read-only turns omit the local write, edit and shell tools. Calls can have real side effects. Await every call and sequence dependent writes. An error cannot roll back completed operations.

Each invocation allows 32 calls, a 32 MiB QuickJS heap, a one-second execution budget excluding tool waits, and a two-minute overall deadline. The interpreter runs synchronously on the server thread during JavaScript execution. A CPU-heavy script can delay other work until interrupted.

## Design references

[Armin Ronacher's explanation](https://lucumr.pocoo.org/2026/10/6/codemode/) distinguishes orchestration in the agent harness from running a program in the project shell. The harness already holds the authenticated tool connections. Scripts can compose those calls without receiving connection credentials.

[Pi's reference](https://docs.earendil.com/pi/latest/codemode) describes a broader API including ranked discovery, stored values across calls, selective image output and model helpers. Anvil's initial implementation supports per-call JavaScript, discovery, tool composition and text reduction. Other agent providers manage their own tool loops and are unchanged.
