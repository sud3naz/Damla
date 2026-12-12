#!/usr/bin/env node
// Construct a release from an explicit allowlist. This script never deploys.
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
const apiFiles = [
  'package.json', 'package-lock.json',
  'src/assets.js', 'src/portfolio.js', 'src/telegram.js', 'src/basket.js', 'src/config.js', 'src/db.js', 'src/feebump.js', 'src/horizon.js',
  'src/main.js', 'src/plan.js', 'src/server.js', 'src/single.js', 'src/trigger.js',
  'deployment/Caddyfile.snippet', 'deployment/damla.service', 'deployment/damla-alert.service', 'deployment/damla-alert.sh',
  'deployment/damla-backup.service', 'deployment/damla-backup.sh', 'deployment/damla-backup.timer',
  'deployment/damla-watch.service', 'deployment/damla-watch.sh', 'deployment/damla-watch.timer',
]
const siteFiles = [
  'api/locale.js', 'app.html', 'app.js', 'config.js', 'docs.html', 'faq.html', 'favicon.svg',
  'i18n-data.js', 'i18n.js', 'index.html', 'plan-view.js', 'plan.html', 'plans-view.js',
  'plans.html', 'portfolio.js', 'telegram.js', 'review.js', 'script.js', 'style.css', 'vendor/freighter-api.min.js',
  'vendor/stellar-sdk.LICENSE', 'vendor/stellar-sdk.min.js',
]
const evidenceFiles = [
  'README.md', 'SECURITY.md', 'docs/MONTH-THREE.md', 'docs/PROOF-basket-testnet.md', 'docs/TELEGRAM.md', 'deployment/RELEASE-month-two.md',
  'docs/MONTH-TWO-IMPLEMENTATION.md', 'docs/PROOF-asset-testnet.md',
  'docs/PROOF-api-asset-testnet.md', 'docs/proof-api-asset-testnet.json',
  'docs/proof-asset-testnet.json', 'docs/month-two-asset-preview.jpg',
  'docs/month-two-asset-mobile.jpg', 'docs/month-two-plans-screen.jpg',
  'docs/month-two-plans-mobile.jpg', 'docs/month-two-live-plan.jpg',
]
const sha = (data) => createHash('sha256').update(data).digest('hex')

async function safeRead(path) {
  // Disallow symlinks in every component, even if they resolve back into the checkout.
  let current = root
  for (const part of path.split('/')) {
    current = join(current, part)
    if ((await lstat(current)).isSymbolicLink()) throw new Error(`symlink forbidden: ${path}`)
  }
  if (!(await lstat(current)).isFile()) throw new Error(`not a regular file: ${path}`)
  return readFile(current)
}

// USTAR headers with fixed owners, modes and timestamps make the tar reproducible.
function tarFile(name, data) {
  if (Buffer.byteLength(name) > 100) throw new Error(`tar path too long: ${name}`)
  const h = Buffer.alloc(512)
  const field = (value, offset, length) => h.write(value, offset, length, 'ascii')
  const octal = (value, offset, length) => field(value.toString(8).padStart(length - 1, '0') + '\0', offset, length)
  field(name, 0, 100); octal(name.endsWith('.sh') ? 0o755 : 0o644, 100, 8)
  octal(0, 108, 8); octal(0, 116, 8); octal(data.length, 124, 12); octal(0, 136, 12)
  h.fill(0x20, 148, 156); field('0', 156, 1); field('ustar\0', 257, 6); field('00', 263, 2)
  octal(h.reduce((sum, byte) => sum + byte, 0), 148, 8)
  return Buffer.concat([h, data, Buffer.alloc((512 - data.length % 512) % 512)])
}

async function main() {
  if (process.argv.length !== 3) throw new Error('usage: node scripts/prepare-release.mjs /absolute/path/to/new-output-directory')
  const requested = process.argv[2]
  if (!isAbsolute(requested)) throw new Error('output directory must be an absolute path')
  const parent = await realpath(dirname(resolve(requested)))
  const out = join(parent, resolve(requested).split(sep).at(-1))
  const rel = relative(root, out)
  if (!rel || (!rel.startsWith(`..${sep}`) && rel !== '..')) throw new Error('output must be outside the checkout')
  // mkdir without recursive deliberately refuses an existing directory.
  await mkdir(out, { mode: 0o700 })
  const files = {}
  const api = []
  for (const path of [...apiFiles].sort()) {
    const data = await safeRead(path)
    api.push(tarFile(path, data)); files[`api/${path}`] = sha(data)
  }
  const archive = gzipSync(Buffer.concat([...api, Buffer.alloc(1024)]), { level: 9, mtime: 0 })
  await writeFile(join(out, 'api.tar.gz'), archive, { flag: 'wx' })
  files['api.tar.gz'] = sha(archive)
  const site = join(out, 'site')
  await mkdir(site)
  async function siteWrite(path, data) {
    const target = join(site, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data, { flag: 'wx' })
    files[`site/${path}`] = sha(data)
  }
  for (const path of [...siteFiles].sort()) await siteWrite(path, await safeRead(path))
  // The function uses ESM; avoid installing the backend's dependencies on Vercel.
  await siteWrite('package.json', Buffer.from('{"private":true,"type":"module"}\n'))
  const binding = JSON.parse(await safeRead('.vercel/project.json'))
  if (binding.projectId !== 'prj_9O1ZSeemolouR8PpmNtbvvNpAZjW' || binding.orgId !== 'team_QCX7xna8fM3AJS1hYJfSvBzE' || binding.projectName !== 'damla') throw new Error('unexpected Vercel project binding')
  // Copy only public project identifiers; never copy Vercel credentials or config.
  await siteWrite('.vercel/project.json', Buffer.from(JSON.stringify({ projectId: binding.projectId, orgId: binding.orgId, projectName: binding.projectName }) + '\n'))
  // Evidence is a separate review bundle, never part of either deployable payload.
  await mkdir(join(out, 'evidence'))
  for (const path of evidenceFiles) {
    const data = await safeRead(path)
    const name = `evidence/${path}`
    await mkdir(dirname(join(out, name)), { recursive: true })
    await writeFile(join(out, name), data, { flag: 'wx' }); files[name] = sha(data)
  }
  const runbook = Buffer.from('# Damla release package\n\nDeployment instructions and verified status: [release procedure](evidence/deployment/RELEASE-month-two.md).\n\n- `api.tar.gz`: allowlisted API source, package lock and service files.\n- `site/`: public frontend for the existing Vercel project.\n- `evidence/`: source-relative documentation, testnet transaction evidence and screenshots.\n- `SHA256-MANIFEST.json`: hashes for every included payload and evidence file.\n\nThe replacement server currently runs testnet only. This package contains no production database, environment secret or mainnet treasury. Real Freighter acceptance remains outstanding.\n')
  await writeFile(join(out, 'RELEASE.md'), runbook, { flag: 'wx' }); files['RELEASE.md'] = sha(runbook)
  const manifest = { format: 'damla-release-sha256-v1', files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b, 'en'))) }
  await writeFile(join(out, 'SHA256-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  console.log(`Prepared ${out}; review SHA256-MANIFEST.json before any deployment.`)
}
main().catch((error) => { console.error(`Release preparation failed: ${error.message}`); process.exitCode = 1 })
