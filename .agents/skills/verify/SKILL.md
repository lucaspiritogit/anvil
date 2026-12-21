---
name: verify
description: Check a change by running Anvil's web UI or server for real, without a screen, agents or user data. Use after changing anything the user can see or call, or when asked to verify, run or screenshot the app.
---

# Verify a change in the running app

Use Node 24.15 or later (`export PATH=/opt/node24/bin:$PATH` in Claude Code cloud sessions) and run `npm ci` once.

Go through the part you changed, then try one input or state that should fail. Report what you saw, with the output or a screenshot. Save screenshots and scripts outside the repository.

## Web UI

The replay server renders the real UI with a simulated agent and an in-memory workspace:

```sh
BROWSER=none npm run dev:replay -- approval
```

It prints its URL, on port 4175 or the next free one. The other scenarios are `long-task`, `tool-failure`, `factory-revision` and `context-compaction`. Append `&paused` to the URL to start paused; the replay controls have Step, Play and Speed.

Drive the page with Playwright. This opens a scenario, plays it to the end and takes a screenshot:

```js
const { chromium } = require('playwright')

;(async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', (error) => console.error('Page error:', error.message))
  await page.goto(process.argv[2] + '&paused')
  const controls = page.getByRole('banner', { name: 'Replay controls' })
  await controls.getByLabel('Speed').selectOption('16')
  await controls.getByRole('button', { name: 'Play' }).click()
  await controls.getByText('Complete').waitFor()
  await page.screenshot({ path: process.argv[3] })
  await browser.close()
})()
```

Outside a cloud session, `playwright` may not resolve from a script in another folder. Set `NODE_PATH` to the repository's `node_modules`, and run `npx playwright install chromium` if the browser is missing.

If a spec in `tests/e2e/` covers the area, run that spec too.

## Server

Build it and start it on a spare port with a temporary data directory:

```sh
npm run build:server
ANVIL_DATA_DIR="$(mktemp -d)" ANVIL_SERVER_PORT=4791 node out/server/index.js --headless
```

It is ready when it prints `Anvil server listening at http://127.0.0.1:4791`. That address serves the UI and the API. Stop only the server you started.

## Desktop

Electron needs a display, so this skill does not cover `apps/desktop/`. Say that the desktop part was not run.
