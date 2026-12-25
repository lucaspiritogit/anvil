import { chmod, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const project = join(root, 'apps', 'tui')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const machine = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
const [system, target] = {
  darwin: [`Darwin-${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`, `${machine}-apple-darwin`],
  linux: [`Linux-${machine}`, `${machine}-unknown-linux-musl`],
  win32: [`Windows-${machine}`, `${machine}-pc-windows-msvc`]
}[process.platform] ?? []
if (!target) throw new Error(`The terminal app has no build for ${process.platform}.`)

const windows = process.platform === 'win32'
const program = windows ? 'anvil-tui.exe' : 'anvil-tui'
const cargo = (args, options) => execFileSync('cargo', args, {
  cwd: project, stdio: 'inherit', env: { ...process.env, ANVIL_TUI_VERSION: version, ...(windows && { RUSTFLAGS: '-C target-feature=+crt-static' }) }, ...options
})
cargo(['build', '--release', '--locked', '--target', target])
const { packages, target_directory: output } = JSON.parse(cargo(
  ['metadata', '--format-version', '1', '--locked', '--filter-platform', target],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 }
))

const staging = join(root, 'release', 'tui')
await rm(staging, { recursive: true, force: true })
await mkdir(staging, { recursive: true })
await copyFile(join(output, target, 'release', program), join(staging, program))
await chmod(join(staging, program), 0o755)
await copyFile(join(root, 'LICENSE'), join(staging, 'LICENSE'))

const notices = [await readFile(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'),
  await readFile(join(project, 'vendor', 'README.md'), 'utf8')]
for (const dependency of packages.filter(({ source }) => source)) {
  const folder = dirname(dependency.manifest_path)
  const files = (await readdir(folder)).filter((name) => /^(licen[cs]e|notice|copying|copyright|unlicense)([.-]|$)/i.test(name)).sort()
  const texts = await Promise.all(files.map((name) => readFile(join(folder, name), 'utf8').catch(() => '')))
  notices.push([`## ${dependency.name} ${dependency.version}`, dependency.license, dependency.repository, ...texts]
    .filter(Boolean).join('\n\n'))
}
await writeFile(join(staging, 'THIRD_PARTY_NOTICES.md'), notices.join('\n\n'))

const archive = join(root, 'release', `Anvil-tui-${system}.${windows ? 'zip' : 'tar.gz'}`)
await rm(archive, { force: true })
execFileSync(windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', [windows ? '-acf' : '-czf', archive, '-C', staging, program, 'LICENSE', 'THIRD_PARTY_NOTICES.md'], {
  stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' }
})
await rm(staging, { recursive: true, force: true })
console.log(`Packaged ${archive}`)
