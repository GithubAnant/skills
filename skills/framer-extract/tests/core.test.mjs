import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { PNG } from 'pngjs'
import { Archive, responseFor, exportGet, saveJSON } from '../scripts/lib/archive.mjs'
import { canonical, policy, displayURL, publicHost, localURL, sourceURL } from '../scripts/lib/policy.mjs'
import { discover } from '../scripts/lib/discover.mjs'
import { pixels, checkTimedState } from '../scripts/lib/compare.mjs'
import { observeVideos, videoHints, layoutHints } from '../scripts/lib/media.mjs'
import { compareBoxes } from '../scripts/lib/layout.mjs'
import { clockPlan } from '../scripts/lib/walk.mjs'
import { matchDestination } from '../scripts/lib/links.mjs'
import { clickScrolls, compareClickScrolls, compareEffects, motion } from '../scripts/lib/motion.mjs'
import { gzipSync } from 'node:zlib'
import { actionsOf, settingsFor, breakpointInfo } from '../scripts/framer.mjs'

const root = 'https://sample.example.org'

test('navigation needs the destination content even when header, title and most words are shared', () => {
  const common = 'Portfolio Design Studio Home Work Projects About Contact Links Online '
  const previous = { title: 'Portfolio', heading: 'Portfolio', text: common + 'Before' }
  const expected = { ...previous, text: common + 'Experiments' }
  const state = { ...previous, online: false, broken: 0, videoErrors: 0, ready: 'complete' }
  const early = matchDestination(state, expected, previous)
  assert.ok(early.visibleWordCoverage > 80 && early.headingMatched && early.titleMatched)
  assert.equal(early.distinctive, false)
  assert.equal(early.matches, false)
  const end = { ...state, text: expected.text }
  assert.equal(matchDestination(end, expected, previous).matches, true)
  for (const changed of [
    { online: true },
    { title: 'Old title' },
    { videoErrors: 1 },
    { broken: 1 },
    { text: '' },
    { ready: 'loading' },
  ])
    assert.equal(matchDestination({ ...end, ...changed }, expected, previous).matches, false)
})
const settings = {
  origin: root,
  hosts: [],
  routes: [root + '/'],
  maxFiles: 32,
  fileBytes: 1e6,
  maxBytes: 2e6,
}

test('responsive candidates reuse only an observed, consistent image format preference on their own origin', async () => {
  const cdn = 'https://framerusercontent.com/images/small.webp'
  const wide = 'https://framerusercontent.com/images/large.webp'
  const accept = 'image/jxl,image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
  const archive = new Archive(null, settings, 'source')
  // These entries are already loaded. No network access occurs in this test.
  archive.entries.set(cdn, { url: cdn, roles: ['image'] })
  const choice = (from) => archive.imagePreference(wide, from)
  await archive.read(cdn, 'fetch', 'browser', accept)
  await archive.read(cdn, 'image', 'browser', 'image/avif,private/data')
  assert.equal(choice('script-srcset'), undefined)
  await archive.read(cdn, 'image', 'browser', accept)
  for (const via of [
    'srcset',
    'script-srcset',
    'hydrated img',
    'computed image-set',
    'link-srcset',
    'poster',
  ])
    assert.equal(choice(via), accept)
  assert.equal(archive.imagePreference(root + '/cover.png', 'srcset'), undefined)
  assert.equal(archive.imagePreference(wide, 'img', 'image/webp'), 'image/webp')
  assert.equal(choice('social-image'), undefined)
  assert.equal(choice('manifest-icon'), undefined)
  await archive.read(cdn, 'image', 'browser', accept.replace('image/jxl,', ''))
  assert.equal(choice('script-srcset'), undefined)
})

test('new captures sample motion around input, with an explicit entry-only option', async () => {
  const baseline = await settingsFor(root, {}, 'test')
  assert.equal(baseline.clockMode, 'aligned-v2')
  assert.deepEqual(baseline.actionTimes, [150, 700])
  assert.deepEqual((await settingsFor(root, { 'action-times': 'none' }, 'test')).actionTimes, [])
  assert.deepEqual((await settingsFor(root, { 'action-times': '90,60,90' }, 'test')).actionTimes, [60, 90])
  await assert.rejects(settingsFor(root, { 'action-times': 'not-a-time' }, 'test'), /action time/)
})

test('controlled scrolling follows measured positions even when lazy content changes height', async () => {
  const act = { type: 'hover', selector: '#top' }
  const walk = {
    plan: [{ type: 'scroll', sweep: true }, act],
    scroll: {
      positions: [
        { y: 600, max: 900, progress: 2 / 3 },
        { y: 1200, max: 1520 },
        { y: 1520, max: 1520 },
      ],
    },
  }
  const config = await settingsFor(root, { 'timed-scroll': true }, 'test')
  const plan = clockPlan(walk, config)
  assert.deepEqual(plan[0].pathSamples, [
    { y: 600, max: 900 },
    { y: 1200, max: 1520 },
    { y: 1520, max: 1520 },
  ])
  assert.deepEqual(plan[1], act)
  assert.deepEqual(clockPlan({ plan, scroll: { positions: [{ y: 1, max: 2 }] } }, config), plan)
  assert.deepEqual(clockPlan(walk, { ...config, timedScroll: false }), [act])
  assert.deepEqual(clockPlan(walk, { ...config, actionTimes: [] }), [plan[0]])
  assert.deepEqual(clockPlan({ scroll: { positions: [{ y: 0, max: 0 }] } }, config), [])
  for (const positions of [
    [],
    [{ y: -1, max: 0 }],
    [{ y: 3, max: 1 }],
    [{ y: 1, max: Infinity }],
    Array(201).fill({ y: 4, max: 4 }),
  ])
    assert.throws(() => clockPlan({ scroll: { positions } }, config), /scroll positions/)
  await assert.rejects(
    settingsFor(root, { 'timed-scroll': true, 'no-auto': true }, 'test'),
    /automatic scroll/,
  )
})

test('capture keeps a reproducible theme, language and timezone', async () => {
  const env = await settingsFor(root, { scheme: 'dark', locale: 'de-de', timezone: 'Europe/Berlin' }, 'ua')
  assert.deepEqual([env.scheme, env.locale, env.timezone], ['dark', 'de-DE', 'Europe/Berlin'])
  const normal = await settingsFor(root, {}, 'ua')
  assert.deepEqual([normal.scheme, normal.locale, normal.timezone], ['light', 'en-US', 'UTC'])
  await assert.rejects(settingsFor(root, { scheme: 'blue' }, 'ua'), /scheme/)
  await assert.rejects(settingsFor(root, { locale: 'not a locale' }, 'ua'), /locale/)
  await assert.rejects(settingsFor(root, { timezone: 'Island/Floating' }, 'ua'), /time zone/)
  assert.doesNotThrow(() =>
    actionsOf([{ steps: [{ type: 'scroll', y: 560, expect: { inViewport: 'footer' } }] }]),
  )
})

test('space is reserved only for an archived video with an observed, unambiguous natural ratio', async (t) => {
  const { dir } = await fixture(t)
  const index = new Map()
  const sample = (src, intrinsic, poster = '') => ({
    tag: 'video',
    src,
    currentSrc: src,
    intrinsic,
    ready: intrinsic[0] ? 4 : 0,
    poster,
  })
  const clip = root + '/clip.mp4'
  const entries = new Map([[clip, { url: clip }]])
  const info = { url: clip, src: clip, width: 1280, height: 720 }
  const loaded = sample(clip, [1280, 720]),
    unloaded = sample(clip, [0, 0])
  observeVideos(index, { media: [loaded] })
  assert.deepEqual(videoHints(index, entries), [])
  observeVideos(index, { media: [unloaded, sample(clip + '?token=no', [1280, 720])] })
  assert.equal(index.size, 1)
  assert.deepEqual(videoHints(index, entries), [info])
  assert.deepEqual(videoHints(index, new Map()), [])
  observeVideos(index, { media: [sample(clip, [320, 240])] })
  assert.deepEqual(videoHints(index, entries), [])
  const poster = new Map()
  observeVideos(poster, { media: [loaded, sample(clip, [0, 0], 'thumb.png')] })
  assert.deepEqual(videoHints(poster, entries), [])
  const folder = path.join(dir, 'source', '000-390x844-walk')
  await fs.mkdir(folder)
  for (const [stem, video] of [
    ['hydrated', unloaded],
    ['scrolled', loaded],
  ])
    await fs.writeFile(path.join(folder, stem + '.json.gz'), gzipSync(JSON.stringify({ media: [video] })))
  const archive = new Archive(dir, settings, 'offline')
  archive.entries = entries
  assert.deepEqual(await layoutHints(archive), [info])
  assert.equal(archive.publicReads, 0)
  archive.videoHints = [
    { ...info, width: -1 },
    { ...info, src: 'other.mp4' },
  ]
  assert.deepEqual(await layoutHints(archive), [])
})

test('compare rendered progress and presented video frames independently of request timestamps', () => {
  const x = { name: 'hero', progress: 0.4, transform: 'none', opacity: '0.5' }
  const y = { name: 'nav', progress: 0.2, transform: 'translateY(8px)' }
  const clip = { src: root + '/movie.mp4', requested: 0.12, presented: 0.1 }
  const local = { ...clip, src: localURL(clip.src, root) }
  const before = { effects: [x, y], media: [clip] }
  const matching = checkTimedState(before, { effects: [y, x], media: [local] }, root)
  const css = (opacity) => ({ movingStyles: [{ selector: '#card', opacity, transform: 'none' }] })
  assert.equal(checkTimedState(css('0.95'), css('0.95'), root).movingStyles.match, true)
  assert.equal(checkTimedState(css('0.95'), css('0.96'), root).movingStyles.match, false)
  assert.deepEqual(checkTimedState(css('0.95'), {}, root), {})
  assert.equal(matching.effects.match, true)
  assert.equal(matching.video.confirmed, 1)
  const changed = checkTimedState(
    before,
    {
      effects: [x, { ...y, progress: 0.3 }],
      media: [{ ...local, presented: 0.133 }],
    },
    root,
  )
  assert.equal(changed.effects.match, false)
  assert.equal(changed.video.different, 1)
  assert.equal(checkTimedState(before, { effects: [], media: [{}] }, root).video.unconfirmed, 1)
  for (const state of [{ src: '' }, { seeking: true }, { error: 'seek failed' }, { requested: undefined }]) {
    const incomplete = { effects: [], media: [{ ...local, ...state }] }
    assert.equal(checkTimedState(before, incomplete, root).video.unconfirmed, 1)
  }
  const stale = { effects: [], media: [{ ...local, requested: 0.75 }] }
  assert.equal(checkTimedState(before, stale, root).video.different, 1)
  assert.equal(checkTimedState(before, { effects: [], media: [] }, root).video.different, 1)
  const other = { ...clip, src: root + '/earlier.mp4' }
  const pair = { ...before, media: [other, clip] }
  const edge = checkTimedState(pair, { effects: [], media: [local] }, root).video
  assert.equal(edge.confirmed, 1)
  assert.equal(edge.unpaired, 1)
  assert.equal(edge.different, 1)
  const moved = checkTimedState(pair, { effects: [], media: [local, other] }, root).video
  assert.equal(moved.confirmed, 2)
  assert.equal(moved.orderChanged, true)
  const sameSource = checkTimedState({ ...before, media: [clip, clip] }, before, root).video
  assert.equal(sameSource.confirmed, 1)
  assert.equal(sameSource.unpaired, 1)
  assert.equal(
    checkTimedState(
      { ...before, media: [{ ...clip, src: 'blob:' }] },
      { effects: [], media: [{ ...local, src: 'blob:' }] },
      root,
    ).video.unconfirmed,
    1,
  )
  assert.deepEqual(checkTimedState({ media: [] }, { media: [] }, root), {})
})

test('native scroll timing follows actual position changes after dispatch until the next step', () => {
  const trace = {
    fixed: false,
    end: 2200,
    milestones: [
      { step: 'jump', type: 'click', at: 100, scroll: [0, 2] },
      { step: 'back', type: 'step', at: 1800 },
    ],
    changes: [
      [0, 2],
      [101, 2],
      [151, 62],
      [163, 62],
      [1100, 200],
      [1120, 200],
      [1880, 300],
    ].map(([at, y]) => ({ step: 'jump', at, scroll: [0, y] })),
  }
  const [path] = clickScrolls(trace)
  assert.equal(path.firstChangeMs, 51)
  assert.equal(path.lastChangeMs, 1000)
  assert.equal(path.observedSpanMs, 949)
  assert.equal(path.observedAfterMs, 700)
  assert.equal(path.samples.length, 2)
  assert.ok(path.startObservedAtClick)
  assert.deepEqual(path.to, [0, 200])
  const other = {
    ...path,
    samples: [
      { ms: 50, position: [0, 62] },
      { ms: 110, position: [0, 110] },
      { ms: 1011.6, position: [0, 200] },
    ],
  }
  const [pair] = compareClickScrolls([path], [other])
  assert.equal(pair.commonPositions, 2)
  assert.equal(pair.largestOffsetMs, 11.6)
  assert.equal(pair.sameDestination, true)
  assert.equal(compareClickScrolls([path], [{ ...other, from: [0, 1] }])[0].largestOffsetMs, null)
  assert.deepEqual(compareClickScrolls([path], [other, other]), [])
  other.samples.push({ ms: 1300, position: [0, 200] })
  assert.equal(compareClickScrolls([path], [other])[0].commonPositions, 1)
  assert.deepEqual(clickScrolls({ ...trace, fixed: true }), [])
  assert.equal(clickScrolls({ ...trace, dropped: 1 })[0].observedAfterMs, null)
  delete trace.milestones[0].scroll
  const older = clickScrolls(trace)[0]
  assert.equal(older.startObservedAtClick, false)
  assert.equal(older.observedSpanMs, 949)
})

test('box comparisons separate layout, typography, paint and unmatched elements', () => {
  const box = (index, tag, parent, style = 0, width = 80) => ({
    index,
    parent,
    tag,
    style,
    bounds: [0, 0, width, 30],
  })
  const source = {
    elements: [box(0, 'main'), box(1, 'section', 0), box(2, 'p', 1), box(3, 'section', 0)],
    styles: [{ 'font-size': '18px', color: 'black' }],
  }
  const local = {
    elements: [
      box(0, 'main'),
      box(1, 'section', 0),
      box(2, 'strong', 1),
      box(3, 'p', 1, 1),
      box(4, 'section', 0, 2, 90),
      box(5, 'div', 0, 0, 0),
    ],
    styles: [
      ...source.styles,
      { 'font-size': '20px', color: 'black' },
      { 'font-size': '18px', color: 'red' },
    ],
  }
  assert.deepEqual(compareBoxes(source, source).examples, [])
  const result = compareBoxes(source, local)
  assert.deepEqual([result.source, result.local, result.paired, result.localOnly], [4, 5, 4, 1])
  assert.deepEqual([result.geometry, result.typography, result.paint], [3, 3, 3])
  assert.equal(result.examples.length, 3)
})
async function fixture(t) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'framer-extract-')))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const source = path.join(temp, 'build'),
    dir = path.join(temp, 'mirror')
  await fs.mkdir(source)
  await fs.mkdir(path.join(dir, 'originals'), { recursive: true })
  await fs.mkdir(path.join(dir, 'source'))
  return { temp, source, dir }
}

test('canonical paths retain query identities, discard fragments and map only the site origin', () => {
  const url = canonical('./icon.png?w=320#piece', root + '/articles/')
  assert.equal(url, root + '/articles/icon.png?w=320')
  assert.notEqual(url, canonical('./icon.png?w=640', root + '/articles/'))
  assert.equal(sourceURL(localURL(url, root), root), url)
  assert.equal(
    localURL('https://framerusercontent.com/images/pic.png', root),
    'https://framerusercontent.com/images/pic.png',
  )
  assert.equal(canonical('data:text/plain,sample'), null)
  assert.equal(canonical('https://user:secret@example.org/path'), null)
})
test('non-public addresses, tracker calls, account links and sensitive URLs are denied', () => {
  for (const h of [
    'localhost',
    '192.168.0.1',
    '127.0.0.1',
    '::1',
    '169.254.169.254',
    '::ffff:10.0.0.2',
    'fd00::1',
    'system.local',
    'intranet.internal',
  ])
    assert.equal(publicHost(h), false, h)
  for (const u of [
    'http://sample.example.org/',
    'https://127.1/',
    'https://0x7f000001/',
    'https://[::1]/',
    'https://[::ffff:7f00:1]/',
    'https://sample.example.org:8080/',
    root + '/%6cogout',
    root + '/subscribe',
    root + '/auth/key',
    root + '/api/export',
    root + '/?action=delete',
  ])
    assert.ok(policy(u, 'route', settings), u)
  for (const u of [
    root + '/?access_token=private',
    root + '/a?X-Amz-Signature=private',
    root + '/file?apiKey=private',
    root + '/file?session=private',
  ]) {
    assert.equal(policy(u, 'image', settings), 'sensitive URL')
    assert.ok(!displayURL(u).includes('private'))
  }
  assert.equal(policy('https://events.framer.com/script?v=2', 'script', settings), 'analytics')
  assert.equal(policy('https://evilframerusercontent.com/a.js', 'script', settings), 'host outside scope')
  assert.equal(policy(root + '/live-status', 'fetch', settings), 'unrecognized data request')
  assert.equal(policy(root + '/dashboard', 'document', settings), null)
  assert.equal(policy('https://framerusercontent.com/cms/a/b/data.framer', 'fetch', settings), null)
})
test('static discovery covers responsive imagery, media, metadata, import maps, relative imports and CSS', () => {
  const markup = `<html><head><base href="/work/"><meta name="generator" content="Framer demo">
  <link rel="apple-touch-icon" href="/apple.png"><link rel="manifest" href="/app.webmanifest">
  <link rel="preload" as="image" imagesrcset="a.webp 1x, b.webp 2x">
  <style>@import "./base.css";@font-face{font-family:Demo;src:url('fonts/demo.woff2')}@media(max-width: 720px){h1{background:url(x.svg#symbol)}}@keyframes reveal{from{opacity:0}to{opacity:1}}</style>
  <script type="importmap">{"imports":{"widget":"./pkg/widget.mjs"}}</script>
  <script type="module">import "widget";export * from "../helpers.mjs"; import("./lazy.mjs");import(variable);new URL("./wall.png",import.meta.url)</script>
  </head><body><a href="/cms/entry#content">Read</a>
  <img srcset="card.png?w=320 320w, card.png?w=640 640w"><video src="movie.mp4" poster="poster.png"></video>
  <svg><use xlink:href="../sprite.svg#icon"/></svg></body></html>`
  const g = discover(Buffer.from(markup), 'text/html', root + '/')
  const edges = g.edges.map((e) => e.url)
  for (const p of [
    '/apple.png',
    '/app.webmanifest',
    '/work/a.webp',
    '/work/b.webp',
    '/work/base.css',
    '/work/fonts/demo.woff2',
    '/work/x.svg',
    '/work/pkg/widget.mjs',
    '/helpers.mjs',
    '/work/lazy.mjs',
    '/work/wall.png',
    '/cms/entry',
    '/work/card.png?w=320',
    '/work/card.png?w=640',
    '/work/movie.mp4',
    '/work/poster.png',
    '/sprite.svg',
  ])
    assert.ok(edges.includes(root + p), p)
  assert.equal(g.dynamicImports, 2)
  assert.equal(g.unresolved.length, 1)
  assert.equal(g.keyframes.length, 1)
  assert.equal(g.fonts.length, 1)
  assert.equal(g.media.length, 1)
  assert.equal(g.warnings.length, 0)
})
test('manifest parsing retains start URL, shortcut and image paths', () => {
  const g = discover(
    Buffer.from(
      JSON.stringify({
        icons: [{ src: 'icon.png' }],
        start_url: '/',
        shortcuts: [{ url: '/work', icons: [{ src: 's.png' }] }],
      }),
    ),
    'application/manifest+json',
    root + '/app/site.webmanifest',
  )
  assert.deepEqual(
    g.edges.map((e) => e.url),
    ['/app/icon.png', '/', '/work', '/app/s.png'].map((p) => root + p),
  )
})
test('206 responses support suffix, open and bounded ranges, reject invalid ranges', () => {
  const data = Buffer.from('0123456789')
  for (const [range, result] of [
    ['bytes=3-6', '3456'],
    ['bytes=8-', '89'],
    ['bytes=-2', '89'],
    ['bytes=7-20', '789'],
  ]) {
    const response = responseFor({ headers: {} }, data, range)
    assert.equal(response.status, 206)
    assert.equal(response.body.toString(), result)
    assert.equal(response.headers['content-length'], String(result.length))
  }
  for (const bad of ['bytes=10-15', 'bytes=6-4', 'bytes=-0', 'bytes=1-4,8-10'])
    assert.equal(responseFor({ headers: {} }, data, bad).status, 416)
})
test('export archive resolves nested pages and transitive modules while denying symlinks and network misses', async (t) => {
  const { temp, source, dir } = await fixture(t)
  await fs.writeFile(
    path.join(source, 'index.html'),
    '<script type="module" src="/start.js"></script><a href="/about">More</a>',
  )
  await fs.writeFile(path.join(source, 'start.js'), 'import "./child.js"')
  await fs.writeFile(path.join(source, 'child.js'), 'export const result = 7')
  await fs.writeFile(path.join(temp, 'outside.png'), 'outside')
  await fs.symlink(path.join(temp, 'outside.png'), path.join(source, 'asset.png'))
  await assert.rejects(exportGet(source, root + '/asset.png', root, 5000), /blocked/)
  await assert.rejects(exportGet(source, root + '/.env', root, 5000), /blocked/)
  await assert.rejects(exportGet(source, root + '/%2e%2e%2foutside.png', root, 5000), /blocked/)
  const a = new Archive(dir, settings, 'source', source)
  const [home, other] = await Promise.all([
    a.read(root + '/', 'document', 'test'),
    a.read(root + '/', 'document', 'duplicate'),
  ])
  assert.equal(home.sha256, other.sha256)
  await a.drain()
  await a.save()
  assert.equal(a.entries.size, 3)
  assert.equal(a.publicReads, 0)
  assert.ok(a.candidates.has(root + '/about'))
  const local = await Archive.open(dir)
  assert.equal(await local.read(root + '/missing.png', 'image', 'browser'), null)
  assert.equal(local.failed.size, 1)
  assert.equal(local.publicReads, 0)
  assert.equal((await local.body(home)).toString().startsWith('<script'), true)
  await fs.writeFile(path.join(dir, home.path), 'altered')
  await assert.rejects(local.body(home), /integrity/)
  await assert.rejects(local.body({ ...home, path: '../outside.png' }), /Invalid archive/)
})
test('size caps and unsupported operations fail explicitly', async (t) => {
  const { source, dir } = await fixture(t)
  await fs.writeFile(path.join(source, 'index.html'), 'oversize')
  const a = new Archive(dir, { ...settings, fileBytes: 3 }, 'source', source)
  assert.equal(await a.read(root + '/', 'document', 'test'), null)
  assert.equal(a.failed.get(root + '/').reason, 'file too large')
  assert.throws(() => actionsOf([{ steps: [{ type: 'eval', script: 'x' }] }]), /Unsupported/)
  assert.throws(() => actionsOf([{ steps: [{ type: 'click', selector: 'a', value: 'x' }] }]), /Unknown/)
  await assert.rejects(
    settingsFor(root + '/', { route: ['https://elsewhere.example.org/'] }, 'ua'),
    /cross-origin/,
  )
  await assert.rejects(settingsFor(root + '/', { pages: '0' }, 'ua'), /pages/)
  await assert.rejects(settingsFor(root + '/', { dpr: '0' }, 'ua'), /dpr/)
  const touch = await settingsFor(root + '/', { sizes: '390x844', dpr: '3', touch: true }, 'ua')
  assert.deepEqual(
    touch.profiles.map((p) => [p.dpr, p.touch, p.reduced]),
    [
      [3, true, false],
      [3, true, true],
    ],
  )
  const file = path.join(source, 'actions.json')
  await saveJSON(file, [{ path: '/stories', steps: [{ type: 'hover', selector: 'h1' }] }])
  const options = await settingsFor(root, { actions: file }, 'ua')
  assert.ok(options.routes.includes(root + '/stories'))
  assert.equal(options.profiles.filter((p) => p.reduced).length, 1)
})
test('image differences report changed pixels without masking or resizing', () => {
  const a = new PNG({ width: 2, height: 1 }),
    b = new PNG({ width: 2, height: 1 })
  for (const image of [a, b]) image.data.fill(255)
  b.data[1] -= 17
  b.data[4] -= 16
  const diff = pixels(PNG.sync.write(a), PNG.sync.write(b))
  assert.equal(diff.counts.changed, 1)
  assert.equal(diff.counts.nonIdentical, 2)
  assert.equal(diff.counts.percent, 50)
  assert.ok(diff.diff)
  const shot = { dimensions: [1, 0.5], surfaces: [{ tag: 'canvas', bounds: [0, 0, 0.5, 0.5] }] }
  const overlap = pixels(PNG.sync.write(a), PNG.sync.write(b), [shot, shot])
  assert.equal(overlap.counts.insideVideoOrCanvas, 1)
  assert.equal(overlap.counts.changed, diff.counts.changed)
  assert.deepEqual(overlap.diff, diff.diff)
  shot.surfaces[0].bounds[0] = 0.5
  assert.equal(pixels(PNG.sync.write(a), PNG.sync.write(b), [shot]).counts.insideVideoOrCanvas, 0)
  assert.equal(pixels(PNG.sync.write(a), PNG.sync.write(a)).diff, null)
})
test('binary Framer CMS ranges survive misleading content types', () => {
  const g = discover(
    Buffer.from([0, 35, 65, 66, 67]),
    'application/javascript',
    root + '/cms/list.framercms?range=0-4',
  )
  assert.deepEqual(g.cms, { range: '0-4', bytes: 5 })
  assert.deepEqual(g.warnings, [])
  assert.equal(g.edges.length, 0)
})
test('document aliases and nested redirects are resolved locally and cycles are reported', async (t) => {
  const { dir } = await fixture(t)
  const archive = new Archive(dir, settings, 'offline')
  const a = root + '/a',
    b = root + '/b',
    c = root + '/c'
  archive.entries.set(a, { url: a, roles: ['document'], redirect: b })
  archive.entries.set(b, { url: b, roles: ['document'], redirect: c })
  archive.entries.set(c, { url: c, roles: ['document'] })
  assert.equal((await archive.resolve(a, 'document', 'test')).url, c)
  archive.entries.get(c).redirect = a
  assert.equal(await archive.resolve(a, 'document', 'test'), null)
  assert.equal(archive.failed.get(a).reason, 'redirect limit or loop')
  assert.equal(archive.publicReads, 0)
})
test('published search indexes resolve CMS routes on the site, not the asset CDN', () => {
  const data = {
    '/': { title: 'Home' },
    '/cases/demo': { title: 'Case' },
    '/404': { title: 'Not found' },
    '//other.example/x': {},
    '/signed?token=secret': {},
  }
  const result = discover(
    Buffer.from(JSON.stringify(data)),
    'application/json',
    'https://framerusercontent.com/sites/abc/searchIndex-xyz.json',
    {},
    root,
  )
  assert.deepEqual(
    result.edges.map((e) => e.url),
    [root + '/', root + '/cases/demo', root + '/404'],
  )
  assert.ok(result.edges.every((e) => e.type === 'route' && e.via === 'search-index-route'))
  assert.equal(result.searchRoutes.length, 3)
})
test('plain section anchors survive without duplicating requests or admitting signed fragments', async () => {
  const s = await settingsFor(root + '/projects#one', {}, 'ua')
  assert.equal(s.anchor, '#one')
  assert.deepEqual(s.routes, [root + '/projects'])
  await assert.rejects(settingsFor(root + '/#access_token=value', {}, 'ua'), /anchor/)
  await assert.rejects(settingsFor(root + '/#token%3Dvalue', {}, 'ua'), /anchor/)
})
test('Framer fractional breakpoints produce both adjacent integer widths', () => {
  const q = '(min-width: 810px) and (max-width: 1279.98px)'
  const rows = [390, 1024, 1440].map((width) => ({
    profile: { width },
    dom: { breakpoints: [{ query: q, matches: width === 1024 }] },
  }))
  const info = breakpointInfo(rows)
  assert.deepEqual(info.suggestedBoundaryWidths, [809, 810, 1279, 1280])
  assert.deepEqual(info.queries, [{ query: q, matchedWidths: [1024] }])
})

test('journey filters and timestamps reject coerced values and empty assertions', () => {
  assert.throws(() => actionsOf([{ minWidth: '700', steps: [] }]), /width/)
  assert.throws(() => actionsOf([{ minWidth: 800, maxWidth: 799, steps: [] }]), /filters/)
  assert.throws(() => actionsOf([{ reduced: 'false', steps: [] }]), /filters/)
  for (const step of [
    { type: 'wait', ms: '400' },
    { type: 'scroll', y: 1.5 },
    { type: 'hover', selector: 'button', after: '350' },
    { type: 'click', selector: 'button', expect: {} },
  ])
    assert.throws(() => actionsOf([{ steps: [step] }]), /integer|expectation/)
})

test('public audio is excluded before an outbound read', async (t) => {
  const { dir } = await fixture(t)
  const a = new Archive(dir, settings, 'source')
  for (const ext of ['mp3', 'wav', 'm4a', 'ogg', 'mid']) {
    assert.equal(await a.read(root + '/track.' + ext + '?v=2', 'media', 'browser'), null)
  }
  assert.equal(a.publicReads, 0)
  assert.equal(a.denials.size, 5)
})

test('motion joins by element and exact effect, handles reordered and unmatched events', async (t) => {
  const { dir } = await fixture(t)
  const effect = {
    target: 3,
    at: 12,
    playbackRate: 1,
    name: '',
    kind: 'Animation',
    step: 'entry',
    timing: { duration: 1100, easing: 'linear' },
    keyframes: [
      { offset: 0, transform: 'translateY(-86px)' },
      { offset: 1, transform: 'none' },
    ],
  }
  const other = { ...effect, timing: { duration: 700, easing: 'ease-out' } }
  const changed = { ...effect, keyframes: [{ transform: 'none' }] }
  const target = { selector: '#hero', name: 'Banner' }
  const left = {
    targets: { 3: target, 12: { selector: '#js' } },
    animations: [effect, other],
    frameCount: 4,
    dropped: 0,
    columns: ['transform'],
    changes: [
      {
        step: 'entry',
        at: 20,
        raf: 20,
        scroll: [0, 0],
        entries: [
          [3, ['matrix(1,0,0,1,0,-82)']],
          [12, ['scale(2)']],
        ],
      },
    ],
  }
  const right = {
    ...left,
    targets: { 4: target },
    animations: [
      { ...other, target: 4 },
      { ...effect, target: 4, at: 19 },
    ],
  }
  const paired = compareEffects(left, right)
  assert.equal(paired.equal, 2)
  assert.deepEqual(
    paired.pairs.map((x) => x.localIndex),
    [1, 0],
  )
  const delta = compareEffects(left, { ...left, animations: [changed, { ...other, step: 'hover' }] })
  assert.equal(delta.changed, 1)
  assert.equal(delta.localOnly, 1)
  assert.equal(delta.sourceOnly, 1)
  assert.equal(delta.sameDefinitionOtherStep, 1)
  assert.deepEqual(delta.differentSteps[0], {
    sourceIndex: 1,
    localIndex: 1,
    sourceStep: 'entry',
    localStep: 'hover',
    sourceAtMs: 12,
    localAtMs: 12,
    duration: 700,
  })
  const shifted = { ...effect, step: 'hover', at: 312 }
  const differentStep = (before, after) =>
    compareEffects({ ...left, animations: before }, { ...left, animations: after }).sameDefinitionOtherStep
  assert.equal(differentStep([effect], [shifted]), 1)
  assert.equal(differentStep([effect], [shifted, shifted]), 0)
  assert.equal(differentStep([effect, effect], [shifted]), 0)
  assert.equal(differentStep([effect], [{ ...shifted, target: 12 }]), 0)
  assert.equal(differentStep([effect], [{ ...shifted, playbackRate: 2 }]), 0)
  assert.equal(differentStep([effect], [{ ...shifted, unreadable: true }]), 0)
  assert.equal(delta.pairs[0].state, 'keyframes changed')
  assert.equal(
    compareEffects(left, { ...left, animations: [{ ...effect, playbackRate: 2 }, other] }).changed,
    1,
  )
  const id = '000-390x844-walk'
  await saveJSON(path.join(dir, 'source', 'runs.json'), [{ id, url: root, fixed: false }])
  for (const [folder, data] of [
    ['source', left],
    ['verify-abc123', right],
  ]) {
    const f = path.join(dir, folder, id)
    await fs.mkdir(f, { recursive: true })
    await fs.writeFile(path.join(f, 'motion.json.gz'), gzipSync(JSON.stringify(data)))
  }
  const options = { compare: 'verify-abc123' }
  assert.equal((await motion(dir, options)).summary.equal, 2)
  const out = await motion(dir, { ...options, effect: '0' })
  assert.equal(out.local.index, 1)
  assert.equal(out.source.effect.keyframes.length, 2)
  assert.equal(out.source.target.samples[0].values[0], 'matrix(1,0,0,1,0,-82)')
  assert.equal((await motion(dir, { target: '12' })).source.samples[0].values[0], 'scale(2)')
  await assert.rejects(motion(dir, { trace: '../outside' }), /trace/)
  await assert.rejects(motion(dir, { compare: 'verify-abc123/../' }), /folder/)
  await assert.rejects(motion(dir, { effect: '4' }), /Unknown effect/)
  await assert.rejects(motion(dir, { run: '../untrusted' }), /Unknown motion/)
})
