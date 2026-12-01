import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const UI_DIR = resolve(ROOT, 'ui')
export const SOURCE_DIR = resolve(UI_DIR, 'src/designs')
export const PACK_DIR = resolve(ROOT, 'designs')

/** List of default design packs included in public distribution. */
export const FREE_DESIGNS = ['radial']

/** Discover available design source directories containing component and descriptor files. */
export function sourceDesignIds() {
  if (!existsSync(SOURCE_DIR)) return []

  return readdirSync(SOURCE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'shared')
    .filter((entry) => existsSync(resolve(SOURCE_DIR, entry.name, 'index.tsx')))
    .filter((entry) => existsSync(resolve(SOURCE_DIR, entry.name, 'design.lua')))
    .map((entry) => entry.name)
    .sort()
}

/** Discover installed and compiled design pack directories. */
export function builtDesignIds() {
  if (!existsSync(PACK_DIR)) return []

  return readdirSync(PACK_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => existsSync(resolve(PACK_DIR, entry.name, 'design.js')))
    .filter((entry) => existsSync(resolve(PACK_DIR, entry.name, 'design.lua')))
    .map((entry) => entry.name)
    .sort()
}

/** Parse metadata fields from Lua design descriptor. */
export function readDescriptor(file) {
  const text = readFileSync(file, 'utf8')
  const field = (name) => text.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`))?.[1]

  return {
    id: field('id'),
    label: field('label'),
    version: field('version'),
    sdk: Number(text.match(/\bsdk\s*=\s*(\d+)/)?.[1]),
  }
}

/** Recursively gather all source files for a given design id. */
export function collectSourceFiles(id) {
  const dir = resolve(SOURCE_DIR, id)
  if (!existsSync(dir)) return []

  const results = []
  function scan(currentDir, relativePrefix = '') {
    const entries = readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.tsbuildinfo')) continue
      const fullPath = resolve(currentDir, entry.name)
      const relPath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        scan(fullPath, relPath)
      } else if (entry.isFile()) {
        results.push({ relPath, fullPath })
      }
    }
  }

  scan(dir)
  return results
}

/** Resolve location of public osm-target distribution directory. */
export function resolveBasePublicDir() {
  const candidates = [
    process.env.OSM_TARGET_PUBLIC_DIR,
    resolve(ROOT, '../osm-target-public'),
    resolve(ROOT, 'osm-target-public'),
    resolve(ROOT, 'dist/public/osm-target'),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate) && existsSync(resolve(candidate, 'fxmanifest.lua'))) {
      return candidate
    }
  }

  return null
}

/** Recursively gather base resource files for distribution packaging. */
export function collectBaseReleaseFiles(baseDir, { includeUi = false } = {}) {
  const skip = new Set(['.git', '.github', 'node_modules', 'dist'])
  const files = []

  function scan(dir, baseRel = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name) || entry.name.endsWith('.tsbuildinfo') || entry.name.startsWith('.')) continue
      // Skip dev tooling in built packs: top level only, so runtime folders such as client/ui still ship
      if (!includeUi && !baseRel && (entry.name === 'ui' || entry.name === 'scripts')) continue

      const full = resolve(dir, entry.name)
      const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name

      if (entry.isDirectory()) {
        scan(full, rel)
      } else if (entry.isFile()) {
        files.push({ relPath: rel, fullPath: full })
      }
    }
  }

  scan(baseDir)
  return files
}

/** List the paths and globs fxmanifest.lua loads from the resource's own folder. */
export function manifestPaths(manifestText) {
  const text = manifestText.replace(/--.*$/gm, '')
  const blocks = text.matchAll(/\b(?:shared_scripts|client_scripts|server_scripts|files)\s*\{([^}]*)\}/g)
  const listed = [...blocks].flatMap((block) => [...block[1].matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]))
  const page = text.match(/\bui_page\s+['"]([^'"]+)['"]/)?.[1]

  // Ignore cross-resource imports: '@resource/file' is not shipped with this resource
  return [...new Set(page ? [...listed, page] : listed)].filter((path) => !path.startsWith('@'))
}

function globToRegExp(pattern) {
  const body = pattern
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?'
      if (part === '**') return '.*'
      if (part === '*') return '[^/]*'
      return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')

  return new RegExp(`^${body}$`)
}

/** Files a source pack needs so the documented rebuild steps work. */
const DEV_FILES = ['ui/package.json', 'ui/package-lock.json', 'scripts/build-design.mjs', 'scripts/verify-packs.mjs']

/** Throw before writing a pack whose osm-target folder lacks files it needs. */
export function assertPackComplete(entries, { includeUi = false } = {}) {
  const prefix = 'osm-target/'
  const manifest = entries.get(`${prefix}fxmanifest.lua`)
  if (!manifest) throw new Error('pack is missing osm-target/fxmanifest.lua')

  const patterns = manifestPaths(manifest.toString('utf8'))
  if (patterns.length === 0) throw new Error('could not read any file entries from fxmanifest.lua')

  const packed = [...entries.keys()]
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length))

  const missing = patterns.filter((pattern) => {
    const matcher = globToRegExp(pattern)
    return !packed.some((path) => matcher.test(path))
  })

  if (includeUi) missing.push(...DEV_FILES.filter((path) => !packed.includes(path)))

  if (missing.length > 0) throw new Error(`pack is missing files: ${missing.join(', ')}`)
}
