import { existsSync, readFileSync, renameSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const header = "// LOCAL MOCK PREVIEW ONLY: remove this import before any release build.\nrequire('./preview.local')(wx)\n"
const mode = process.argv[2]
if (!['preview', 'release', 'check-release'].includes(mode)) throw new Error('Use: preview | release | check-release')

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })
}

for (const name of ['admin', 'guest']) {
  const app = join(root, 'apps', name)
  const mini = join(app, 'miniprogram')
  const entry = join(mini, 'app.js')
  const guard = join(mini, 'preview.local.js')
  const parked = join(app, '.preview.local.js')
  const source = readFileSync(entry, 'utf8')
  if (mode === 'preview') {
    if (source.startsWith(header) && existsSync(guard) && !existsSync(parked)) continue
    if (!source.startsWith(header) && existsSync(parked) && !existsSync(guard)) {
      renameSync(parked, guard)
      writeFileSync(entry, header + source)
      continue
    }
    throw new Error(name + ': incomplete/ambiguous Preview guard; refusing to run')
  }
  if (mode === 'release') {
    if (source.startsWith(header) && existsSync(guard) && !existsSync(parked)) {
      renameSync(guard, parked)
      writeFileSync(entry, source.slice(header.length))
    } else if (source.startsWith(header) || existsSync(guard) || !existsSync(parked)) {
      throw new Error(name + ': incomplete/ambiguous Release switch')
    }
  }
  if (mode === 'check-release' || mode === 'release') {
    if (existsSync(guard)) throw new Error(name + ': mock guard in Mini Program root')
    for (const path of files(mini)) {
      if (!/\.(js|json|wxml|wxss|wxs)$/.test(path)) continue
      if (/preview\.local|LOCAL MOCK PREVIEW/.test(readFileSync(path, 'utf8'))) throw new Error(name + ': mock reference in release source: ' + path)
    }
  }
  console.log(name + ': ' + (mode === 'preview' ? 'LOCAL MOCK PREVIEW enabled' : 'release source has no local mock code'))
}
