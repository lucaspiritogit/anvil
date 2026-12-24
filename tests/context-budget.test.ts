import { expect, test } from 'vitest'
import { BROWSER_TOOLS } from '../apps/desktop/src/main/browser-tools'
import { COMMIT_MESSAGE_INSTRUCTIONS } from '../apps/server/src/agents/commit-message-draft'
import { BROWSER_TOOL_INSTRUCTION, localTaskPrompt, PORT_TOOL_INSTRUCTION, PROJECT_TOOL_INSTRUCTION, SESSION_INSTRUCTION, shipPrompt, UI_SCREENSHOT_INSTRUCTION } from '../apps/server/src/agents/task-prompts'
import { patchContext } from '../apps/server/src/context/patch'
import { ISSUE_TOOLS } from '../apps/server/src/issue-tools/server'
import { CREW_TOOLS } from '../apps/server/src/orchestration/tools'
import { PORT_TOOLS } from '../apps/server/src/port-tools/server'
import { PROJECT_TOOLS, SESSION_TOOLS } from '../apps/server/src/project-tools/server'

function file(path: string, body: string): string {
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${body}\n`
}

test('keeps small diffs intact and preserves both ends of unstructured output', () => {
  const patch = file('app.ts', 'new')
  expect(patchContext(patch)).toEqual({ patch, patchTruncated: false })
  const raw = patchContext('start' + 'a'.repeat(65_000) + 'end')
  expect(raw.patch).toMatch(/^start.*end$/)
  expect(raw.patch.length).toBeLessThanOrEqual(60_000)
})

test('summarizes large generated files even when they fit the prompt', () => {
  const patch = file('web/package-lock.json', 'dependency'.repeat(500)) + file('test.ts', 'check()')
  const context = patchContext(patch)
  expect(context.patchTruncated).toBe(true)
  expect(context.patch).toContain('web/package-lock.json +1 -1')
  expect(context.patch).not.toContain('dependency')
  expect(context.patch).toContain('check()')
  expect(shipPrompt(patch)).toContain('The diff is truncated.')
})

test('shares space between oversized files and preserves small changes anywhere in the patch', () => {
  const patch = file('first.ts', 'a'.repeat(80_000)) + file('next.ts', 'b'.repeat(80_000)) + file('last.ts', 'important()')
  const context = patchContext(patch)
  expect(context.patch).toContain('a'.repeat(5_000))
  expect(context.patch).toContain('b'.repeat(5_000))
  expect(context.patch).toContain('important()')
  expect(context.patch.length).toBeLessThanOrEqual(60_000)
  expect(patchContext(file('large.ts', 'x'.repeat(250)).repeat(2000)).patch.length).toBeLessThanOrEqual(60_000)
})

test('tracks serialized tool schemas and fixed agent instructions in UTF-8 bytes', () => {
  const values = {
    browser: BROWSER_TOOLS, crew: CREW_TOOLS, issue: ISSUE_TOOLS, port: PORT_TOOLS, project: PROJECT_TOOLS, session: SESSION_TOOLS,
    sessionLead: SESSION_INSTRUCTION, local: localTaskPrompt(''), ship: shipPrompt(''), commit: COMMIT_MESSAGE_INSTRUCTIONS,
    tools: [BROWSER_TOOL_INSTRUCTION, PORT_TOOL_INSTRUCTION, PROJECT_TOOL_INSTRUCTION, UI_SCREENSHOT_INSTRUCTION].join('\n')
  }
  expect(Object.fromEntries(Object.entries(values).map(([key, value]) => [
    key, Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value))
  ]))).toMatchInlineSnapshot(`
    {
      "browser": 2499,
      "commit": 476,
      "crew": 8020,
      "issue": 5333,
      "local": 209,
      "port": 1374,
      "project": 1934,
      "session": 4239,
      "sessionLead": 2092,
      "ship": 427,
      "tools": 1151,
    }
  `)
})
