const { spawnSync } = require('node:child_process')
const { existsSync, mkdirSync, rmSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { workspaceDatabase } = require('../packages/app-data/src/index.ts')

function dropDatabase() {
  const database = workspaceDatabase()
  for (const suffix of ['', '-wal', '-shm']) {
    const filename = database + suffix
    if (existsSync(filename)) {
      rmSync(filename)
      console.log(`Removed ${filename}`)
    }
  }
}

function migrate(arguments_) {
  mkdirSync(dirname(workspaceDatabase()), { recursive: true })
  const kit = join(dirname(require.resolve('drizzle-kit')), 'bin.cjs')
  const result = spawnSync(process.execPath, [kit, 'migrate', ...arguments_], { stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}

async function main([command, ...arguments_]) {
  if (command === 'migrate') { process.exitCode = migrate(arguments_); return }
  if (command === 'drop' && arguments_.length === 0) return dropDatabase()
  throw new Error('Usage: node scripts/maintenance.cjs <migrate|drop> [options]')
}

module.exports = { dropDatabase, migrate }
if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
