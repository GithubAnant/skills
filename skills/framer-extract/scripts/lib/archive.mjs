import fs from 'node:fs/promises'
import path from 'node:path'
import https from 'node:https'
import { createHash } from 'node:crypto'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { discover } from './discover.mjs'
import { videoHints } from './media.mjs'
import {
  checkedLookup,
  contentType,
  canonical,
  displayURL,
  policy,
  expectedBlock,
  hasSensitiveParts,
} from './policy.mjs'

export const hash = (data) => createHash('sha256').update(data).digest('hex')
export const saveJSON = async (file, value) =>
  fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
export const readJSON = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
// A generic */* can select a different CDN encoding for the widths Chromium
// did not visit. Reuse only a native image preference seen on this origin.
// Exclude metadata images and never learn from script-created fetch headers.
const imageFormats = /^(?:image\/(?:jxl|avif|webp|apng|svg\+xml|png|jpeg),){1,8}image\/\*,\*\/\*;q=0\.8$/
const imageCandidate =
  /^(?:(?:computed|hydrated) )?(?:(?:script-|link-|data-)?srcset|img|data-src|css-url|image-set|poster|preload)$/
const retained = [
  'content-type',
  'access-control-allow-origin',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'cross-origin-resource-policy',
  'timing-allow-origin',
  'content-language',
  'content-security-policy',
  'referrer-policy',
  'x-content-type-options',
  'cross-origin-embedder-policy',
  'cross-origin-opener-policy',
]
const errors = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ECONNREFUSED',
  'EPROTO',
  'EPIPE',
])
function errorReason(error) {
  if (errors.has(error.code)) return error.code
  if (
    /^(HTTP \d+|non-public address|timeout|short response|incomplete range|invalid redirect|redirect limit|missing export file|file too large|archive budget|unexpected content|blocked by export policy|unsupported encoding)/.test(
      error.message,
    )
  )
    return error.message.slice(0, 90)
  return error.code || 'resource read failed'
}

async function publicGet(url, headers, maxBytes, type) {
  const req = https.get(url, {
    agent: false,
    lookup: checkedLookup,
    headers,
    timeout: 18000,
    signal: AbortSignal.timeout(36000),
  })
  req.on('timeout', () => req.destroy(Error('timeout')))
  const res = await new Promise((resolve, reject) => {
    req.on('error', reject)
    req.on('response', resolve)
  })
  const status = res.statusCode
  const h = res.headers
  if (status >= 300 && status < 400 && h.location) {
    res.destroy()
    const target = canonical(h.location, url)
    if (!target || hasSensitiveParts(new URL(target))) throw Error('invalid redirect')
    return { target, status }
  }
  if (
    status !== 200 &&
    status !== 206 &&
    !(status === 404 && type === 'document' && /\/404\/?$/.test(new URL(url).pathname))
  ) {
    res.destroy()
    throw Error('HTTP ' + status)
  }
  if (/^audio\//i.test(h['content-type'] || '')) {
    res.destroy()
    throw Error('unexpected content (public audio)')
  }
  if (Number(h['content-length']) > maxBytes) {
    res.destroy()
    throw Error('file too large')
  }
  if (status === 206 && !/^bytes 0-\d+\/\d+$/.test(h['content-range'])) {
    res.destroy()
    throw Error('incomplete range')
  }
  const decoder = { gzip: createGunzip, br: createBrotliDecompress, deflate: createInflate }[
    h['content-encoding']
  ]
  if (!decoder && h['content-encoding'] && h['content-encoding'] !== 'identity') {
    res.destroy()
    throw Error('unsupported encoding')
  }
  const stream = decoder ? res.pipe(decoder()) : res
  if (decoder) res.on('error', (error) => stream.destroy(error))
  let count = 0
  const chunks = []
  try {
    for await (const chunk of stream) {
      count += chunk.length
      if (count > maxBytes) throw Error('file too large')
      chunks.push(chunk)
    }
  } finally {
    res.destroy()
  }
  if (!res.complete || (!decoder && h['content-length'] && count !== Number(h['content-length'])))
    throw Error('short response')
  if (status === 206 && count !== Number(h['content-range'].split('/')[1])) throw Error('incomplete range')
  return {
    status: status === 206 ? 200 : status,
    headers: Object.fromEntries(retained.filter((k) => h[k]).map((k) => [k, String(h[k])])),
    body: Buffer.concat(chunks),
  }
}

export async function exportGet(root, url, origin, maxBytes) {
  const u = new URL(url)
  const decoded = decodeURIComponent(u.pathname)
  if (decoded.includes('\\') || decoded.includes('\0') || decoded.split('/').some((p) => p.startsWith('.')))
    throw Error('blocked by export policy')
  const folder = u.origin === origin ? root : path.join(root, '_hosts', u.hostname)
  const base = path.join(folder, decoded)
  const candidates = [base, path.join(base, 'index.html'), base + '.html']
  for (const candidate of candidates) {
    try {
      const file = await fs.realpath(candidate)
      if (file === root) continue
      if (!file.startsWith(root + path.sep) || file !== candidate.replace(/\/$/, ''))
        throw Error('blocked by export policy')
      const info = await fs.stat(file)
      if (!info.isFile()) continue
      if (info.size > maxBytes) throw Error('file too large')
      return { status: 200, headers: { 'content-type': contentType(file) }, body: await fs.readFile(file) }
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes(err.code)) throw err
    }
  }
  throw Error('missing export file')
}

function extension(mime, url) {
  if (/\.framercms$/i.test(new URL(url).pathname)) return 'framercms'
  const byMime = {
    'text/html': 'html_source',
    'text/css': 'css',
    'text/javascript': 'mjs',
    'application/javascript': 'mjs',
    'application/json': 'json',
    'application/manifest+json': 'webmanifest',
    'image/svg+xml': 'svg',
    'image/webp': 'webp',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/avif': 'avif',
    'font/woff2': 'woff2',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'audio/mpeg': 'mp3',
  }
  return (
    byMime[mime.split(';')[0].toLowerCase()] ||
    new URL(url).pathname.match(/\.([a-zA-Z0-9]{1,12})$/)?.[1] ||
    'bin'
  )
}

// Serve byte ranges from a complete representation. Never concatenate unrelated partial responses.
export function responseFor(entry, body, range) {
  const headers = {
    ...entry.headers,
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
    'content-length': String(body.length),
  }
  if (!range) return { status: entry.status || 200, headers, body }
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  const start = m?.[1] ? Number(m[1]) : Math.max(0, body.length - Number(m?.[2]))
  const end = m?.[1] && m?.[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1
  if (!m || (!m[1] && !m[2]) || start > end || start >= body.length) {
    return { status: 416, headers: { 'content-range': 'bytes */' + body.length }, body: Buffer.alloc(0) }
  }
  headers['content-range'] = `bytes ${start}-${end}/${body.length}`
  headers['content-length'] = String(end - start + 1)
  return { status: 206, headers, body: body.subarray(start, end + 1) }
}

export class Archive {
  constructor(dir, settings, mode, exportRoot) {
    Object.assign(this, { dir, settings, mode, exportRoot })
    this.entries = new Map()
    this.videoIndex = new Map()
    this.imagePreferences = new Map()
    this.pending = new Map()
    this.failed = new Map()
    this.denials = new Map()
    this.events = new Map()
    this.graph = []
    this.importMap = Object.create(null)
    this.todo = new Map()
    this.candidates = new Set()
    this.total = 0
    this.publicReads = 0
    this.queue = []
    this.active = 0
    this.visited = new Set()
    this.since = Date.now()
    this.inflight = 0
    this.stage = ''
  }
  static async open(dir) {
    const manifest = await readJSON(path.join(dir, 'manifest.json'))
    if (manifest.format !== 'framer-extract/1') throw Error('Unknown archive format')
    const archive = new Archive(dir, manifest.settings, 'offline')
    for (const entry of manifest.resources) archive.entries.set(entry.url, entry)
    archive.visited = new Set(manifest.visited)
    archive.total = manifest.bytes
    archive.videoHints = manifest.videoHints
    return archive
  }
  async body(entry) {
    if (
      !entry ||
      !/^originals\/[a-f0-9]{64}\.[a-zA-Z0-9_]{1,12}$/.test(entry.path) ||
      entry.path.split('/')[1].split('.')[0] !== entry.sha256
    )
      throw Error('Invalid archive path')
    const file = path.resolve(this.dir, entry.path)
    if ((await fs.realpath(file)) !== file) throw Error('Archive contains a symlink')
    const data = await fs.readFile(file)
    if (data.length !== entry.bytes || hash(data) !== entry.sha256) throw Error('Archive integrity mismatch')
    return data
  }
  log(url, type, via, result, detail) {
    url = displayURL(url)
    const key = JSON.stringify([this.stage, url, type, via, result, detail])
    const value = this.events.get(key) || { stage: this.stage, url, type, via, result, detail, count: 0 }
    value.count++
    this.events.set(key, value)
  }
  deny(url, type, via, reason) {
    const safe = displayURL(url)
    const key = [safe, type, reason].join(' ')
    this.denials.set(key, { url: safe, type, reason, expected: expectedBlock(reason), via })
    this.log(url, type, via, 'blocked', reason)
  }
  enqueue(raw, type, via, from) {
    const url = canonical(raw, from)
    if (!url) return
    const issue = policy(url, type, this.settings)
    if (issue) {
      this.deny(url, type, via, issue)
      return
    }
    if (type === 'route') this.candidates.add(url)
    else if (!this.entries.has(url) && !this.failed.has(url) && !this.todo.has(url))
      this.todo.set(url, { url, type, via })
  }
  imagePreference(url, via, accept) {
    const { origin } = new URL(url)
    if (via === 'browser' && imageFormats.test(accept)) {
      const known = this.imagePreferences
      if (!known.has(origin)) known.set(origin, accept)
      else if (known.get(origin) !== accept) known.set(origin, null)
    }
    if (!accept && imageCandidate.test(via)) return this.imagePreferences.get(origin) || undefined
    return accept
  }
  async read(url, type, via, accept) {
    const reason = policy(url, type, this.settings)
    if (reason) {
      this.deny(url, type, via, reason)
      return null
    }
    if (
      this.mode === 'source' &&
      !this.exportRoot &&
      /\.(mp3|m4a|aac|flac|oga|ogg|opus|wav|aiff?|mid|midi)$/i.test(new URL(url).pathname)
    ) {
      this.deny(url, type, via, 'public audio excluded')
      return null
    }
    if (this.mode === 'source' && type === 'image') accept = this.imagePreference(url, via, accept)
    if (this.entries.has(url)) {
      const entry = this.entries.get(url)
      if (!entry.roles.includes(type)) entry.roles.push(type)
      this.log(url, type, via, this.mode === 'offline' ? 'local' : 'cached')
      return entry
    }
    if (this.mode === 'offline') {
      this.failed.set(url, { url, type, via, reason: 'absent from archive' })
      this.log(url, type, via, 'missing', 'absent from archive')
      return null
    }
    if (this.pending.has(url)) {
      const result = await this.pending.get(url)
      if (result && !result.roles.includes(type)) result.roles.push(type)
      this.log(url, type, via, result ? 'shared' : 'failed')
      return result
    }
    if (this.failed.has(url)) return null
    if (this.entries.size + this.pending.size + this.failed.size >= this.settings.maxFiles) {
      this.failed.set(url, { url, type, via, reason: 'file count budget' })
      return null
    }
    const fetch = async () => {
      if (this.active >= 5) await new Promise((resolve) => this.queue.push(resolve))
      this.active++
      try {
        const remaining = this.settings.maxBytes - this.total
        if (remaining <= 0) throw Error('archive budget')
        const limit = Math.min(this.settings.fileBytes, remaining)
        const locale = this.settings.locale || 'en-US'
        const language = locale.split('-')[0]
        const headers = {
          'user-agent': this.settings.ua,
          accept: accept || '*/*',
          'accept-language': locale === language ? locale : locale + ',' + language + ';q=0.9',
          'accept-encoding': 'gzip, deflate, br',
        }
        if (new URL(url).origin !== this.settings.origin && ['font', 'script', 'fetch', 'xhr'].includes(type))
          headers.origin = this.settings.origin
        let result
        if (this.exportRoot) result = await exportGet(this.exportRoot, url, this.settings.origin, limit)
        else {
          for (let attempt = 0; attempt < 2; attempt++) {
            this.publicReads++
            try {
              result = await publicGet(url, headers, limit, type)
              break
            } catch (error) {
              if (attempt || !(errors.has(error.code) || /^HTTP 50[234]$/.test(error.message))) throw error
            }
          }
        }
        let entry
        if (result.target) {
          const denied = policy(result.target, type, this.settings)
          if (denied) {
            this.deny(result.target, type, via, denied)
            throw Error('invalid redirect')
          }
          entry = { url, status: result.status, redirect: result.target, roles: [type], bytes: 0, via }
          if (type !== 'document') this.enqueue(result.target, type, 'redirect', url)
        } else {
          const { body, headers } = result
          const mime = (headers['content-type'] ||= contentType(new URL(url).pathname))
          if (type !== 'document' && /^text\/html\b/.test(mime)) throw Error('unexpected content (HTML)')
          if (type === 'document' && !/(?:text\/html|application\/xhtml\+xml)/i.test(mime))
            throw Error('unexpected content (not HTML)')
          if (this.total + body.length > this.settings.maxBytes) throw Error('archive budget')
          this.total += body.length
          const sha256 = hash(body)
          const file = 'originals/' + sha256 + '.' + extension(mime, url)
          await fs.writeFile(path.join(this.dir, file), body, { mode: 0o600, flag: 'wx' }).catch((e) => {
            if (e.code !== 'EEXIST') throw e
          })
          entry = {
            url,
            path: file,
            sha256,
            bytes: body.length,
            mime,
            status: result.status,
            roles: [type],
            via,
            headers,
          }
          if (type === 'image' && !this.exportRoot && imageFormats.test(accept)) entry.imageAccept = accept
          if (file.endsWith('.framercms')) entry.roles.push('cms')
          const parsed = discover(body, mime, url, this.importMap, this.settings.origin)
          Object.assign(this.importMap, parsed.importMap)
          this.graph.push(parsed)
          for (const edge of parsed.edges) this.enqueue(edge.url, edge.type, edge.via, url)
        }
        this.entries.set(url, entry)
        this.failed.delete(url)
        this.log(url, type, via, this.exportRoot ? 'export' : 'public', entry.status)
        return entry
      } catch (error) {
        const reason = errorReason(error)
        this.failed.set(url, { url, type, via, reason })
        this.log(url, type, via, 'failed', reason)
        return null
      } finally {
        this.active--
        this.queue.shift()?.()
      }
    }
    const promise = fetch()
    this.pending.set(url, promise)
    try {
      return await promise
    } finally {
      this.pending.delete(url)
    }
  }
  async resolve(url, type, via, accept) {
    const seen = new Set()
    let next = url
    while (!seen.has(next) && seen.size < 9) {
      seen.add(next)
      const entry = await this.read(next, type, seen.size > 1 ? 'redirect' : via, accept)
      if (!entry?.redirect) return entry
      next = entry.redirect
    }
    this.failed.set(url, { url, type, via, reason: 'redirect limit or loop' })
    this.log(url, type, via, 'failed', 'redirect limit or loop')
    return null
  }
  async readIndexes() {
    // Only use indexes published in the document. Resolve page keys against
    // the site, never against the CDN that serves the index.
    for (const item of [...this.todo.values()].filter((t) => t.via === 'search-index')) {
      this.todo.delete(item.url)
      await this.resolve(item.url, item.type, item.via)
    }
  }
  async drain() {
    await Promise.all([...this.pending.values()])
    while (this.todo.size) {
      const batch = [...this.todo.values()].slice(0, 5)
      for (const item of batch) this.todo.delete(item.url)
      await Promise.all(
        batch.filter((t) => !this.entries.has(t.url)).map((t) => this.resolve(t.url, t.type, t.via)),
      )
    }
  }
  async save() {
    const sorted = [...this.entries.values()].sort((a, b) => a.url.localeCompare(b.url))
    await saveJSON(path.join(this.dir, 'manifest.json'), {
      format: 'framer-extract/1',
      capturedAt: new Date().toISOString(),
      settings: this.settings,
      source: this.exportRoot ? 'owner export' : 'public HTTPS',
      visited: [...this.visited],
      unvisited: [...this.candidates].filter((u) => !this.visited.has(u)),
      bytes: this.total,
      publicReads: this.publicReads,
      resources: sorted,
      videoHints: videoHints(this.videoIndex, this.entries),
      missing: [...this.failed.values()],
      blocked: [...this.denials.values()],
    })
    await saveJSON(path.join(this.dir, 'graph.json'), this.graph)
    await saveJSON(path.join(this.dir, 'source', 'network.json'), [...this.events.values()])
  }
}
