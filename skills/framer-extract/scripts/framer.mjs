#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { launch, browserIdentity, session } from './lib/browser.mjs'
import { Archive, saveJSON, readJSON } from './lib/archive.mjs'
import { canonical, policy, publicHost, hasSensitiveParts, localURL } from './lib/policy.mjs'
import { journey, profileId } from './lib/walk.mjs'
import { compare } from './lib/compare.mjs'
import { auditLinks } from './lib/links.mjs'
import { motion } from './lib/motion.mjs'
import { checkPlayback } from './lib/media.mjs'

const help = `Framer Extract · private runtime mirror
  framer.mjs capture https://example.framer.website/ --out NEW_DIRECTORY [options]
  framer.mjs verify ARCHIVE [--strict]
  framer.mjs resample ARCHIVE [--route /path] [--viewport 1024x768] [--timed-scroll] [--strict]
  framer.mjs replay ARCHIVE [--route /path] [--viewport 1440x900] [--reduced] [--smoke [--check-video]] [--stabilize-anchors]
  framer.mjs links ARCHIVE [--anchors [--stabilize-anchors]] [--viewport 390x844] [--route /path] [--limit 80] [--reduced]
  framer.mjs inspect ARCHIVE
  framer.mjs motion ARCHIVE [--compare verify-ID] [--run ID] [--trace motion-before-003]
                            [--effect INDEX | --target ID]

Capture, replay and links accept --dpr 1|2|3 and --touch for mobile layout and tap events.
Resample runs the current clock at the original address and the mirror, both offline.
It preserves earlier evidence. Use capture to check the live website again.
--stabilize-anchors reserves measured lazy video space and corrects late section shifts.
--smoke --check-video scrolls to video elements and checks real frame presentation offline.
Motion lists effects and targets in one run. Select an effect for its complete
keyframes, timing and measured style changes. --compare alone checks all live walks.

Capture automatically verifies a new archive with external networking blocked.
  --route /path           Prioritize a same-site page. Repeat as needed.
  --pages 8               Maximum distinct pages, including the entry page.
  --sizes 1440x900,1024x768,390x844    Widths in CSS pixels at DPR 1.
  --scheme light|dark     Capture and replay the same color preference.
  --locale en-US --timezone UTC    Match page language, dates and local clocks.
  --times 120,500,1250    Additional fixed-clock screenshots in milliseconds.
  --timed-scroll          Repeat the measured lazy scroll path on the controlled clock.
  --actions FILE          JSON journeys with safe selectors and assertions.
  --action-times 150,700  Controlled interaction samples. Use none for entry only.
  --watch SELECTOR        Extra motion target. Repeat as needed.
  --allow-host HOST       Add one authorized HTTPS static asset host.
  --export DIRECTORY      Use a public build export as the only input. No live reads.
  --record entry|all      Save silent WebM walks for the first profile or all.
  --no-auto               Run only specified actions after initial capture.
  --all-reduced           Add reduced motion at every size (default smallest).
  --max-mb 256 --file-mb 48 --max-files 700 --max-frames 2400
  --scrolls 32 --scroll-delay 190 --settle 1700
  --strict                Exit 2 if there are gaps or visual differences to review.

Use only public pages or an authorized static export. No sign-ins, writes or publication.
The isolated replay window uses https://mirror.localhost with no live server.`

const value = { type: 'string' },
  list = { ...value, multiple: true },
  flag = { type: 'boolean' }
function argsFor(command, args) {
  const opts = {
    capture: {
      dpr: value,
      touch: flag,
      out: value,
      route: list,
      pages: value,
      sizes: value,
      scheme: value,
      locale: value,
      timezone: value,
      times: value,
      'action-times': value,
      'timed-scroll': flag,
      actions: value,
      watch: list,
      'allow-host': list,
      export: value,
      record: value,
      'no-auto': flag,
      'all-reduced': flag,
      'max-mb': value,
      'file-mb': value,
      'max-files': value,
      'max-frames': value,
      scrolls: value,
      'scroll-delay': value,
      settle: value,
      strict: flag,
    },
    links: {
      dpr: value,
      touch: flag,
      viewport: value,
      route: value,
      limit: value,
      reduced: flag,
      strict: flag,
      anchors: flag,
      'stabilize-anchors': flag,
    },
    verify: { strict: flag },
    resample: { strict: flag, route: value, viewport: value, 'timed-scroll': flag },
    replay: {
      dpr: value,
      touch: flag,
      route: value,
      viewport: value,
      reduced: flag,
      smoke: flag,
      'check-video': flag,
      'stabilize-anchors': flag,
    },
    inspect: {},
    motion: { compare: value, run: value, trace: value, effect: value, target: value },
  }
  if (!Object.hasOwn(opts, command)) throw Error('Unknown command. See --help.')
  const { values, positionals } = parseArgs({
    args,
    options: opts[command],
    allowPositionals: true,
    strict: true,
  })
  if (positionals.length !== 1) throw Error('Expected one URL or archive path. See --help.')
  return { input: positionals[0], options: values }
}
function integer(raw, fallback, min, max, name) {
  const n = Number(raw ?? fallback)
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw Error(`${name} must be an integer from ${min} to ${max}`)
  return n
}
export function viewport(str) {
  const m = /^(\d+)x(\d+)$/i.exec(str)
  if (!m) throw Error('Use WIDTHxHEIGHT, e.g. 390x844')
  return {
    width: integer(m[1], 0, 240, 3840, 'width'),
    height: integer(m[2], 0, 240, 3000, 'height'),
    reduced: false,
  }
}
function screenProfile(size, options) {
  const profile = typeof size === 'string' ? viewport(size) : { ...size }
  if (options.dpr != null) profile.dpr = integer(options.dpr, 1, 1, 3, 'dpr')
  if (options.touch) profile.touch = true
  if (options.reduced) profile.reduced = true
  return profile
}

export function actionsOf(actions) {
  if (!Array.isArray(actions) || actions.length > 60)
    throw Error('Expected an array of journeys (maximum 60)')
  for (const item of actions) {
    if (!item || typeof item !== 'object' || !Array.isArray(item.steps) || item.steps.length > 60)
      throw Error('Each journey needs a steps array')
    if (Object.keys(item).some((k) => !['path', 'minWidth', 'maxWidth', 'reduced', 'steps'].includes(k)))
      throw Error('Unknown journey property')
    if (
      item.path != null &&
      (typeof item.path !== 'string' || !/^\/(?!\/)/.test(item.path) || /[?#\\]/.test(item.path))
    )
      throw Error('Journey path must be a plain local path')
    for (const key of ['minWidth', 'maxWidth']) {
      if (item[key] != null && (!Number.isSafeInteger(item[key]) || item[key] < 0))
        throw Error('Use nonnegative integer widths for journeys')
    }
    if (item.minWidth > item.maxWidth || (item.reduced != null && typeof item.reduced !== 'boolean'))
      throw Error('Invalid journey filters')
    for (const s of item.steps) {
      if (!s || !['focus', 'hover', 'click', 'scroll', 'wait', 'escape', 'back'].includes(s.type))
        throw Error('Unsupported action type')
      if (Object.keys(s).some((k) => !['type', 'selector', 'expect', 'after', 'y', 'ms'].includes(k)))
        throw Error('Unknown action property')
      if (
        ['focus', 'hover', 'click'].includes(s.type) &&
        (typeof s.selector !== 'string' || !s.selector.trim() || s.selector.length > 1200)
      )
        throw Error('Supply a CSS selector')
      for (const key of ['ms', 'after', 'y'])
        if (s[key] != null && !Number.isSafeInteger(s[key])) throw Error('Use integer step values')
      if (s.type === 'scroll') integer(s.y, NaN, 0, 1e6, 'scroll y')
      if (s.type === 'wait') integer(s.ms, NaN, 1, 15000, 'wait ms')
      if (s.after != null) integer(s.after, 0, 0, 15000, 'after')
      if (
        s.expect != null &&
        (typeof s.expect !== 'object' ||
          Array.isArray(s.expect) ||
          !Object.keys(s.expect).length ||
          Object.entries(s.expect).some(
            ([k, v]) =>
              !['visible', 'hidden', 'text', 'path', 'hash', 'inViewport'].includes(k) ||
              typeof v !== 'string' ||
              !v,
          ))
      )
        throw Error('Invalid expectation')
    }
  }
  return actions
}
function anchorOf(raw, base) {
  const anchor = new URL(raw, base).hash
  if (anchor.length > 500 || /[=&?]/.test(decodeURIComponent(anchor)))
    throw Error('Use a plain section anchor without credentials or parameters')
  return anchor
}

export function breakpointInfo(runs) {
  const queries = new Map(),
    widths = new Set()
  for (const run of runs) {
    for (const { query, matches } of run.dom?.breakpoints || []) {
      if (!queries.has(query)) queries.set(query, new Set())
      if (matches) queries.get(query).add(run.profile.width)
      for (const [, side, pixels] of query.matchAll(/(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px/gi)) {
        const boundary =
          side.toLowerCase() === 'min' ? Math.ceil(Number(pixels)) : Math.floor(Number(pixels)) + 1
        for (const w of [boundary - 1, boundary]) if (w >= 240 && w <= 3840) widths.add(w)
      }
    }
  }
  const sort = (a, b) => a - b
  return {
    queries: [...queries].map(([query, matched]) => ({ query, matchedWidths: [...matched].sort(sort) })),
    suggestedBoundaryWidths: [...widths].sort(sort),
  }
}

export async function settingsFor(input, o, ua) {
  const url = canonical(input)
  if (!url || !url.startsWith('https:') || hasSensitiveParts(new URL(url)))
    throw Error('Supply a public HTTPS page without credentials or signed parameters')
  const origin = new URL(url).origin
  const scheme = o.scheme ?? 'light'
  if (!['light', 'dark'].includes(scheme)) throw Error('Choose --scheme light or dark')
  let locale, timezone
  try {
    const locales = Intl.getCanonicalLocales(o.locale ?? 'en-US')
    if (locales.length !== 1 || !Intl.DateTimeFormat.supportedLocalesOf(locales).length) throw Error()
    locale = locales[0]
    timezone = new Intl.DateTimeFormat(locale, { timeZone: o.timezone ?? 'UTC' }).resolvedOptions().timeZone
  } catch {
    throw Error('Use a supported locale and time zone, e.g. --locale en-GB --timezone Europe/London')
  }
  const anchor = anchorOf(input, origin)
  const hosts = [...new Set((o['allow-host'] || []).map((h) => h.toLowerCase()))]
  if (hosts.some((h) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) || !publicHost(h)))
    throw Error('Use public hostnames only, without ports, schemes or wildcards')
  const actions = actionsOf(o.actions ? await readJSON(o.actions) : [])
  const routes = [
    ...new Set([
      url,
      ...(o.route || []).map((s) => canonical(s, url)),
      ...actions.filter((a) => a.path).map((a) => canonical(a.path, url)),
    ]),
  ]
  if (routes.some((s) => !s || policy(s, 'route', { origin, hosts, routes })))
    throw Error('Invalid, unsafe or cross-origin route')
  const pages = integer(o.pages, Math.max(8, routes.length), 1, 120, 'pages')
  if (routes.length > pages) throw Error('Raise --pages to include all explicitly selected routes')
  const profiles = [...new Set((o.sizes || '1440x900,1024x768,390x844').split(','))].map((s) =>
    screenProfile(s, o),
  )
  if (new Set(profiles.map(profileId)).size !== profiles.length) throw Error('Choose distinct viewport sizes')
  if (profiles.length > 14) throw Error('Choose up to 14 sizes')
  const smallest = profiles.reduce((a, b) => (a.width < b.width ? a : b))
  profiles.push(...(o['all-reduced'] ? profiles : [smallest]).map((p) => ({ ...p, reduced: true })))
  const times = [
    ...new Set((o.times || '120,500,1250').split(',').map((t) => integer(t, 0, 0, 30000, 'timestamp'))),
  ].sort((a, b) => a - b)
  if (!times.length || times.length > 20) throw Error('Choose 1–20 timestamps')
  const offsets = o['action-times'] ?? '150,700'
  const actionTimes =
    offsets !== 'none'
      ? [...new Set(offsets.split(',').map((t) => integer(t, 0, 0, 10000, 'action time')))].sort(
          (a, b) => a - b,
        )
      : []
  if (actionTimes.length > 10) throw Error('Choose at most 10 action timestamps')
  if (o.record && !['entry', 'all'].includes(o.record)) throw Error('Use --record entry or --record all')
  if (o['timed-scroll'] && o['no-auto']) throw Error('--timed-scroll needs the automatic scroll walk')
  return {
    origin,
    scheme,
    timezone,
    locale,
    anchor,
    routes,
    hosts,
    ua,
    profiles,
    actions,
    watch: o.watch || [],
    auto: !o['no-auto'],
    pages,
    times,
    actionTimes,
    timedScroll: !!o['timed-scroll'],
    clockMode: 'aligned-v2',
    clockStepMs: 16,
    paintSync: true,
    scrollSync: true,
    record: o.record || null,
    epoch: Math.floor(Date.now() / 1000) * 1000,
    settle: integer(o.settle, 1700, 100, 20000, 'settle'),
    scrolls: integer(o.scrolls, 32, 1, 200, 'scrolls'),
    scrollDelay: integer(o['scroll-delay'], 190, 50, 5000, 'scroll-delay'),
    maxFrames: integer(o['max-frames'], 2400, 120, 24000, 'max-frames'),
    maxFiles: integer(o['max-files'], 700, 1, 10000, 'max-files'),
    maxBytes: integer(o['max-mb'], 256, 1, 4096, 'max-mb') * 1048576,
    fileBytes: integer(o['file-mb'], 48, 1, 512, 'file-mb') * 1048576,
  }
}

const log = (message) => process.stderr.write(message + '\n')
function specs(url, index, settings) {
  return settings.profiles.flatMap((profile) =>
    [false, true].map((fixed) => ({
      url,
      profile,
      fixed,
      id: String(index).padStart(3, '0') + '-' + profileId(profile) + (fixed ? '-timed' : '-walk'),
    })),
  )
}
async function freeSpace(folder) {
  const disk = await fs.statfs(folder)
  if (disk.bavail * disk.bsize < 500 * 1024 * 1024)
    throw Error('Less than 500 MiB free. Partial files preserved.')
}

export async function capture(browser, input, o) {
  if (!o.out) throw Error('--out is required. Choose a new directory.')
  const exported = o.export ? await fs.realpath(o.export) : null
  if (exported && !(await fs.stat(exported)).isDirectory()) throw Error('Select a static export directory')
  const settings = await settingsFor(input, o, await browserIdentity(browser))
  const dest = path.resolve(o.out)
  if (exported && (dest === exported || dest.startsWith(exported + path.sep)))
    throw Error('Keep the archive outside the source export')
  await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 })
  await fs.mkdir(dest, { mode: 0o700 })
  const dir = await fs.realpath(dest)
  await fs.mkdir(path.join(dir, 'originals'))
  await fs.mkdir(path.join(dir, 'source'))
  const archive = new Archive(dir, settings, 'source', exported)
  for (const route of settings.routes) archive.candidates.add(route)
  let index = 0
  const runs = []
  for (const url of archive.candidates) {
    if (index >= settings.pages) break
    await freeSpace(dir)
    archive.stage = 'document'
    archive.visited.add(url)
    const entry = await archive.resolve(
      url,
      'document',
      'route',
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    )
    if (!entry) {
      await archive.save()
      if (url === settings.routes[0])
        throw Error(
          'Entry page unavailable (' + (archive.failed.get(url)?.reason || 'denied') + '). See manifest.json',
        )
      continue
    }
    await archive.readIndexes()
    log(`Reading ${new URL(url).pathname}`)
    const plan = specs(url, index, settings)
    for (const spec of plan) {
      log('  source ' + spec.id)
      const run = await journey(
        browser,
        archive,
        spec,
        path.join(dir, 'source'),
        spec.fixed ? runs.at(-1) : undefined,
      )
      runs.push(run)
      if (run.failures.length) log('  ' + JSON.stringify(run.failures))
      if (!run.shots.length && index === 0 && spec === plan[0]) {
        await archive.save()
        throw Error('First browser walk produced no evidence. Inspect source/' + spec.id + '/run.json')
      }
    }
    await archive.save()
    index++
  }
  archive.stage = 'static references'
  await archive.drain()
  await archive.save()
  await saveJSON(path.join(dir, 'source', 'runs.json'), runs)
  log(`Saved ${archive.entries.size} URLs. Starting offline verification.`)
  return verify(browser, dir)
}

export async function verify(browser, dir, resample = null) {
  const archive = await Archive.open(dir)
  const saved = await readJSON(path.join(dir, 'source', 'runs.json'))
  let plan = saved
  if (resample) {
    const route = resample.route ? canonical(resample.route, archive.settings.origin) : null
    if (resample.route && (!route || !archive.visited.has(route))) throw Error('Select a captured route')
    const size = resample.viewport ? viewport(resample.viewport) : null
    plan = saved.filter(
      (r) =>
        r.fixed &&
        (!route || r.url === route) &&
        (!size || (r.profile.width === size.width && r.profile.height === size.height)),
    )
    if (!plan.length) throw Error('No saved timed runs match this selection')
    if (resample['timed-scroll']) {
      const walks = new Map(saved.filter((r) => !r.fixed).map((r) => [r.id, r]))
      plan = plan.map((r) => {
        const walk = walks.get(r.id.replace(/-timed$/, '-walk'))
        if (walk?.url !== r.url || !walk.scroll?.positions?.length)
          throw Error('No measured automatic scroll walk for ' + r.id)
        return { ...r, scroll: walk.scroll }
      })
      archive.settings.timedScroll = true
    }
    archive.settings.clockMode = 'aligned-v2'
    archive.settings.clockStepMs = 16
    archive.settings.paintSync = true
    archive.settings.scrollSync = true
  }
  const out = await fs.mkdtemp(path.join(dir, resample ? 'resample-' : 'verify-'))
  const src = []
  const results = []
  for (const entry of archive.entries.values()) if (!entry.redirect) await archive.body(entry)
  for (const run of plan) {
    if (!/^\d{3}-\d+x\d+(?:-reduce)?-(?:walk|timed)$/.test(run.id) || !archive.visited.has(run.url))
      throw Error('Unexpected source evidence id or URL')
    if (run.shots.some((s) => !/^[\w-]+\.png$/.test(s.file))) throw Error('Unexpected screenshot path')
    await freeSpace(dir)
    const spec = { url: run.url, id: run.id, fixed: run.fixed, profile: run.profile }
    if (resample) {
      log('  original address (offline) ' + run.id)
      const baseline = await journey(
        browser,
        archive,
        { ...spec, originalAddress: true },
        path.join(out, 'origin'),
        run,
      )
      src.push(baseline)
      if (baseline.failures.length) log('  ' + JSON.stringify(baseline.failures))
    } else src.push(run)
    log('  offline ' + run.id)
    const current = await journey(browser, archive, spec, out, run)
    results.push(current)
    if (current.failures.length) log('  ' + JSON.stringify(current.failures))
  }
  if (resample) await saveJSON(path.join(out, 'origin', 'runs.json'), src)
  await saveJSON(path.join(out, 'network.json'), [...archive.events.values()])
  await saveJSON(path.join(out, 'runs.json'), results)
  const report = await compare(dir, out, archive, src, results, !!resample)
  return { archive: dir, report: path.join(out, 'report.html'), ...report.summary }
}

async function replay(browser, dir, opts) {
  const archive = await Archive.open(dir)
  const url = canonical(opts.route || archive.settings.routes[0], archive.settings.origin)
  if (
    !url ||
    policy(url, 'document', archive.settings) ||
    !archive.entries.get(url)?.roles.includes('document')
  )
    throw Error('That page was not archived. See inspect for captured routes.')
  const profile = screenProfile(opts.viewport || archive.settings.profiles[0], opts)
  const view = await session(browser, archive, profile, {
    interactive: true,
    fitWindow: !opts.viewport && !opts.smoke && !profile.dpr && !profile.touch,
    stabilizeAnchors: !!opts['stabilize-anchors'],
  })
  try {
    const anchor = opts.route ? anchorOf(opts.route, archive.settings.origin) : archive.settings.anchor || ''
    await view.goto(url + anchor)
    await view.page.waitForTimeout(archive.settings.settle)
    const state = await view.page.evaluate(() => ({
      title: document.title,
      online: navigator.onLine,
      viewport: [innerWidth, innerHeight],
      dpr: devicePixelRatio,
      touchPoints: navigator.maxTouchPoints,
      scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      locale: navigator.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      text: document.body.innerText.trim().length,
      location: location.pathname + location.search + location.hash,
      visuals: document.querySelectorAll('img,svg,canvas,video').length,
      videoErrors: [...document.querySelectorAll('video')].filter((v) => v.error).length,
    }))
    if (!opts.smoke && !view.page.isClosed()) {
      log(
        'Private replay at ' +
          localURL(url + anchor, archive.settings.origin) +
          '. Close this isolated window to stop.',
      )
      await new Promise((resolve) => {
        view.page.once('close', resolve)
        browser.once('disconnected', resolve)
        process.once('SIGINT', resolve)
      })
    }
    const playback = opts['check-video'] ? await checkPlayback(view.page) : undefined
    const status = {
      ...state,
      playback,
      anchorAssistance: !!opts['stabilize-anchors'],
      videoSizeHints: view.videoHints,
      publicReads: archive.publicReads,
      missing: [...archive.failed.values()],
      blocked: [...archive.denials.values()],
      errors: view.errors,
    }
    if (
      state.online ||
      archive.publicReads ||
      archive.failed.size ||
      (!state.text && !state.visuals) ||
      state.videoErrors ||
      playback?.errors ||
      view.errors.some((e) => ['page', 'interception'].includes(e.type))
    )
      process.exitCode = 2
    return status
  } finally {
    await view.close().catch(() => {})
  }
}

async function main() {
  process.umask(0o077)
  const [command, ...args] = process.argv.slice(2)
  if (!command || ['--help', '-h', 'help'].includes(command) || args.includes('--help')) {
    console.log(help)
    return
  }
  const { input, options } = argsFor(command, args)
  if (options['check-video'] && !options.smoke) throw Error('Use --check-video with --smoke')
  const dir = command === 'capture' ? null : await fs.realpath(input)
  if (command === 'motion') {
    console.log(JSON.stringify(await motion(dir, options), null, 2))
    return
  }
  if (command === 'inspect') {
    const m = await readJSON(path.join(dir, 'manifest.json'))
    const runs = await readJSON(path.join(dir, 'source', 'runs.json')).catch((error) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    console.log(
      JSON.stringify(
        {
          source: m.source,
          entry: m.settings.routes[0] + (m.settings.anchor || ''),
          breakpoints: breakpointInfo(runs),
          pages: m.visited,
          unvisited: m.unvisited,
          resources: m.resources.length,
          bytes: m.bytes,
          missing: m.missing,
          blocked: m.blocked,
          profiles: m.settings.profiles,
          scheme: m.settings.scheme ?? 'light',
          locale: m.settings.locale ?? 'en-US',
          timezone: m.settings.timezone ?? 'UTC',
          runIDs: runs.map((r) => r.id),
          resampleFolders: (await fs.readdir(dir, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() && /^resample-[a-zA-Z0-9_-]+$/.test(entry.name))
            .map((entry) => entry.name),
          verificationFolders: (await fs.readdir(dir, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() && /^verify-[a-zA-Z0-9_-]+$/.test(entry.name))
            .map((entry) => entry.name),
        },
        null,
        2,
      ),
    )
    return
  }
  const browser = await launch(command !== 'replay' || !!options.smoke)
  try {
    let result
    if (command === 'capture') result = await capture(browser, input, options)
    else if (command === 'verify') result = await verify(browser, dir)
    else if (command === 'resample') result = await verify(browser, dir, options)
    else if (command === 'links') {
      if (options['stabilize-anchors'] && !options.anchors)
        throw Error('Use --stabilize-anchors with --anchors')
      const settings = (await readJSON(path.join(dir, 'manifest.json'))).settings
      const profile = screenProfile(options.viewport || settings.profiles[0], options)
      result = await auditLinks(browser, dir, {
        profile,
        route: options.route,
        anchors: !!options.anchors,
        stabilizeAnchors: !!options['stabilize-anchors'],
        limit: integer(options.limit, 80, 1, 500, 'limit'),
      })
    } else result = await replay(browser, dir, options)
    console.log(JSON.stringify(result, null, 2))
    if (result.status === 'incomplete' || (options.strict && result.status === 'review')) process.exitCode = 2
  } finally {
    await browser.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(await fs.realpath(process.argv[1])).href)
  main().catch((error) => {
    console.error('framer-extract: ' + error.message)
    process.exitCode = 1
  })
