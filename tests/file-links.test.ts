import { describe, expect, test } from 'vitest'
import { parseFileLink } from '../apps/web/src/components/file-links'

describe('parseFileLink', () => {
  test('parses markdown file links and relativizes paths under cwd', () => {
    const cwd = '/home/lpirito/.anvil-composer/workspaces/Default/worktrees/1d8e4546-5ce6-4723-9b59-79d908e28886'
    const url = `file://${cwd}/apps/server/src/design/inspect-headless.ts`
    expect(parseFileLink(url, 'inspect-headless.ts', cwd)).toEqual({
      name: 'inspect-headless.ts',
      lines: null,
      path: 'apps/server/src/design/inspect-headless.ts',
      isDirectory: false,
      icon: 'file-code'
    })
  })

  test('keeps full decoded path when outside cwd and unwraps backtick labels', () => {
    expect(parseFileLink('file:///remote/repo/docs/my%20notes.md#L12-L24', '`my notes.md`', '/tmp/other')).toEqual({
      name: 'my notes.md',
      lines: ':12-24',
      path: '/remote/repo/docs/my notes.md:12-24',
      isDirectory: false,
      icon: 'file-text'
    })
  })

  test('does not duplicate line numbers already present in the label', () => {
    expect(parseFileLink('file:///tmp/anvil/src/app.ts#L42', 'app.ts:42', '/tmp/anvil')).toEqual({
      name: 'app.ts:42',
      lines: null,
      path: 'src/app.ts:42',
      isDirectory: false,
      icon: 'file-code'
    })
    expect(parseFileLink('file:///tmp/anvil/src/app.ts:42:5', 'app.ts', '/tmp/anvil')).toEqual({
      name: 'app.ts',
      lines: ':42:5',
      path: 'src/app.ts:42:5',
      isDirectory: false,
      icon: 'file-code'
    })
  })

  test('falls back to basename for bare urls, absolute path labels, windows paths, and directories', () => {
    expect(parseFileLink('file:///home/dev/project/Makefile')).toEqual({
      name: 'Makefile',
      lines: null,
      path: '/home/dev/project/Makefile',
      isDirectory: false,
      icon: 'file-code'
    })
    expect(parseFileLink('file:///home/dev/project/archive.bin', '/home/dev/project/archive.bin')).toEqual({
      name: 'archive.bin',
      lines: null,
      path: '/home/dev/project/archive.bin',
      isDirectory: false,
      icon: 'file'
    })
    expect(parseFileLink('file:///C:/Users/dev/project/README.md#L5', 'file:///C:/Users/dev/project/README.md')).toEqual({
      name: 'README.md',
      lines: ':5',
      path: 'C:/Users/dev/project/README.md:5',
      isDirectory: false,
      icon: 'file-text'
    })
    expect(parseFileLink('file://localhost/tmp/anvil/apps/server/src/design/', undefined, '/tmp/anvil')).toEqual({
      name: 'design/',
      lines: null,
      path: 'apps/server/src/design/',
      isDirectory: true,
      icon: 'folder'
    })
  })

  test('rejects non-file schemes and empty file urls', () => {
    expect(parseFileLink('https://example.com/file.ts', 'file.ts')).toBeNull()
    expect(parseFileLink('javascript:alert(1)', 'click')).toBeNull()
    expect(parseFileLink('file://')).toBeNull()
    expect(parseFileLink('file:///')).toBeNull()
  })
})
