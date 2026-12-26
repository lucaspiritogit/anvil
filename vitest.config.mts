import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { DefaultReporter, type TestModule } from 'vitest/node'

class AnvilReporter extends DefaultReporter {
  protected override printTestModule(file: TestModule): void {
    const state = file.state()
    if (state === 'pending' || state === 'queued') return
    const counts = { passed: 0, failed: 0, skipped: 0, todo: 0 }
    for (const test of file.children.allTests()) {
      const result = test.result().state
      if (test.options.mode === 'todo') counts.todo++
      else if (result !== 'pending') counts[result]++
    }
    const summary = Object.entries(counts)
      .filter(([, count]) => count)
      .map(([label, count]) => `${count} ${label}`)
      .join(' | ')
    const status = { passed: 'PASS', failed: 'FAIL', skipped: 'SKIP' }[state]
    this.log(`Vitest ${status} [${file.project.name}] ${file.relativeModuleId}  ${summary || '0 tests'}  ${Math.round(file.diagnostic().duration)}ms`)
  }
}

// Keep new suites in integration until their dependencies are reviewed.
const unitSuites = [
  'tests/workflows.test.ts',
  'tests/agent-failure.test.ts',
  'tests/agent-models.test.ts',
  'tests/agent-updates.test.ts',
  'tests/app-shutdown.test.ts',
  'tests/changes-review-state.test.ts',
  'tests/desktop-updates.test.ts',
  'tests/feature-icons.test.ts',
  'tests/github-pull-requests.test.ts',
  'tests/image-headers.test.ts',
  'tests/message-images.test.ts',
  'tests/model-options.test.ts',
  'tests/notification-delivery.test.ts',
  'tests/server-connection-settings.test.ts',
  'tests/server-connection-manager.test.ts',
  'tests/server-process.test.ts',
  'tests/server-update.test.ts',
  'tests/http-client.test.ts',
  'tests/sidebar-grouping.test.ts',
  'tests/output-steps.test.ts',
  'tests/output-follow.test.ts',
  'tests/transcript-stream.test.ts',
  'tests/tailscale-discovery.test.ts',
  'tests/task-details.test.ts',
  'tests/task-duration.test.ts',
  'tests/task-header.test.ts',
  'tests/update-check.test.ts',
  'tests/wallpapers.test.ts'
]

export default defineConfig({
  plugins: [{
    name: 'anvil-orchestration-doubles',
    enforce: 'pre',
    resolveId(source, importer) {
      // Only orchestration imports used these doubles in the legacy runner.
      // Direct tests of apps/server/src/agents/{process-manager,models} stay real.
      if (importer && !importer.endsWith('/agents/workspace-accounts.ts') && /^\.{1,2}\/agents\/(process-manager|models)$/.test(source)) {
        return resolve('tests/issue-tracker-doubles.ts')
      }
    }
  }],
  test: {
    reporters: [new AnvilReporter({ summary: false }), ...(process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : [])],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: unitSuites,
          setupFiles: ['tests/vitest.unit.setup.ts'],
          fileParallelism: true,
          maxWorkers: 4
        }
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/*.test.ts'],
          exclude: [...unitSuites, 'tests/e2e/**', 'tests/fixtures/**'],
          setupFiles: ['tests/vitest.setup.ts'],
          fileParallelism: false
        }
      }
    ],
    pool: 'forks',
    isolate: true,
    testTimeout: 60_000,
    hookTimeout: 30_000,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true
  }
})
