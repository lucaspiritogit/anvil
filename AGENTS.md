# Commands

- Install with `npm ci`. It needs Node 24.15 or later and fails on older versions. In Claude Code cloud sessions the default `node` is 22, so run `export PATH=/opt/node24/bin:$PATH` first.
- Typecheck with `npm run typecheck`. It does not cover `tests/`; after changing tests, also run `npm run typecheck:tests`.
- Run one test file with `npx vitest run tests/<name>.test.ts`, and one UI spec with `npx playwright test tests/e2e/<name>.spec.ts`.
- `npm run dev` starts Electron. Unset `ELECTRON_RUN_AS_NODE` first, or Electron starts as plain Node.
- The terminal app in `apps/tui` is Rust. Run `cargo test` and `cargo clippy` there, then `cargo build --release && node tests/e2e.mjs`, which needs tmux and `out/server`, and `cargo build && node tests/standalone.mjs` for installing, starting and stopping its server.
- After changing `apps/server/src/db/schema.ts`, run `npm run db:generate` and commit the generated SQL, snapshot and journal together. Do not hand-edit generated migrations.

# Checking your work

- Run the typecheck and the tests that cover your change, once. Re-run only what failed. Leave the full suite to the release workflow unless you are asked to run it.
- For a change the user can see or call, run the app as the `verify` skill in `.agents/skills/verify/` describes.
- For a migration or a bug that is hard to reproduce, check as much as you need to.

# Conventions

- Do not add comments to the code unless asked. Leave existing comments in place while they are still true.
- Do what was asked. List other work worth doing at the end instead of doing it.
- Prefix commit subjects with `feat:`, `fix:`, `chore:` or `docs:`.
- In pull requests, explain the behavior, link relevant issues, report the checks you ran, and include screenshots for visible UI changes.
- Push a `v*` tag or run `npm run release` only when asked, because the tag publishes a public release.

# Product decisions

- The issue tracker is for agents only. The user reviews one final diff per task, not individual issues.
- Issue plans have no limit on the number of issues.

# Gotchas

- App data lives in `~/.anvil-composer-dev/` for source runs and `~/.anvil-composer/` for packaged apps. Set `ANVIL_DATA_DIR` to an absolute temporary directory when you run the app, so you do not touch the user's projects. `npm run db:drop` and `npm run db:reset` delete that data.
- In Vitest, relative imports of `agents/process-manager` and `agents/models` that start with `./agents/` or `../agents/` resolve to `tests/issue-tracker-doubles.ts`, so a test through those imports does not run the real module. See `vitest.config.mts`.
- New test files run in the slower serial `integration` project unless you add them to `unitSuites` in `vitest.config.mts`.
- Never commit `.env` or credentials. The repository is public.
