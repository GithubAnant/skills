import path from 'node:path'
import fs from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { Archive, readJSON, saveJSON } from './archive.mjs'
import { session, quiet, delay } from './browser.mjs'
import { canonical, displayURL, policy, sourceURL } from './policy.mjs'
import { profileId } from './walk.mjs'

const normalize = (value) => (value || '').replace(/\s+/g, ' ').trim()
async function visibleLinks(page, archive, fragments = false) {
  const links = await page.locator('a[href]').evaluateAll((elements) =>
    elements
      .map((a, index) => {
        const r = a.getBoundingClientRect()
        const style = getComputedStyle(a)
        if (
          a.closest('form,[inert],[aria-hidden="true"]') ||
          a.hasAttribute('download') ||
          !r.width ||
          !r.height ||
          style.visibility === 'hidden' ||
          style.pointerEvents === 'none' ||
          typeof a.href !== 'string'
        )
          return null
        return { index, url: a.href, label: (a.innerText || a.getAttribute('aria-label') || '').slice(0, 80) }
      })
      .filter(Boolean),
  )
  const byTarget = new Map()
  for (const link of links) {
    const url = canonical(sourceURL(link.url, archive.settings.origin))
    if (!url || policy(url, 'document', archive.settings)) continue
    let key = url
    if (fragments) {
      const hash = new URL(link.url).hash
      if (!hash || hash.length > 501) continue
      try {
        if (/[?=&]|:~:text/.test(decodeURIComponent(hash))) continue
      } catch {
        continue
      }
      key += hash
    }
    if (!byTarget.has(key)) byTarget.set(key, [])
    byTarget.get(key).push(link)
  }
  return byTarget
}

async function reference(dir, run) {
  if (!/^\d{3}-\d+x\d+(?:-reduce)?-walk$/.test(run.id)) throw Error('Invalid source profile')
  const file = path.join(dir, 'source', run.id, 'hydrated.json.gz')
  const dom = JSON.parse(gunzipSync(await fs.readFile(file)))
  const text = normalize(dom.bodyText)
  const heading = dom.headings.map(normalize).find((t) => t.length >= 4 && text.includes(t))
  return { title: dom.title, heading, text }
}

// Several Framer routes can share their first heading. History updates
// can precede the actual swap, so look for the destination content twice.
export function matchDestination(state, reference, previous) {
  const expectedWords = new Set((reference?.text || '').split(' ').filter((w) => w.length > 2))
  const departedWords = new Set((previous?.text || '').split(' '))
  const actualWords = new Set(state.text.split(' '))
  const covered = [...expectedWords].filter((w) => actualWords.has(w)).length
  const coverage = expectedWords.size ? Math.round((1000 * covered) / expectedWords.size) / 10 : null
  const unique = [...expectedWords].filter((w) => !departedWords.has(w))
  const distinctive = previous && unique.length ? unique.some((w) => actualWords.has(w)) : null
  const titleMatched = !reference?.title || normalize(state.title) === normalize(reference.title)
  const headingMatched = !reference?.heading || state.text.includes(reference.heading)
  return {
    titleMatched,
    headingMatched,
    distinctive,
    visibleWordCoverage: coverage,
    matches:
      !state.online &&
      !state.broken &&
      !state.videoErrors &&
      state.ready !== 'loading' &&
      (state.text.length > 0 || !reference?.text) &&
      titleMatched &&
      headingMatched &&
      distinctive !== false &&
      (coverage === null || coverage >= 80),
  }
}

export async function checkDestination(page, archive, expected, reference, previous) {
  const entry = await archive.resolve(expected, 'document', 'link audit')
  if (!entry) throw Error('Destination missing')
  const origin = archive.settings.origin
  await page.waitForURL((url) => canonical(sourceURL(url.href, origin)) === entry.url, {
    timeout: 5500,
    waitUntil: 'domcontentloaded',
  })
  await quiet(archive, 180, 8000)
  const start = Date.now()
  const read = () =>
    page.evaluate(() => ({
      url: location.href,
      title: document.title,
      online: navigator.onLine,
      text: document.body.innerText.replace(/\s+/g, ' ').trim(),
      ready: document.readyState,
      videoErrors: [...document.querySelectorAll('video')].filter((v) => v.error).length,
      broken: [...document.images].filter((el) => {
        const r = el.getBoundingClientRect()
        return (
          el.complete &&
          !el.naturalWidth &&
          (el.src || el.currentSrc) &&
          r.width > 1 &&
          r.height > 1 &&
          r.top < innerHeight &&
          r.bottom > 0
        )
      }).length,
    }))
  let first,
    confirmed = false,
    firstMatch,
    state,
    result,
    samples = 0
  do {
    state = await read()
    if (state.online || canonical(sourceURL(state.url, origin)) !== entry.url)
      throw Error('Destination changed while checking content')
    result = matchDestination(state, reference, previous)
    samples++
    if (!first) first = { title: state.title, ...result }
    if (result.matches) {
      if (firstMatch == null) firstMatch = Date.now()
      else if (Date.now() - firstMatch >= 180) {
        confirmed = true
        break
      }
    } else firstMatch = null
    await delay(result.matches ? 190 : 85)
  } while (Date.now() - start < 4200)
  return {
    destination: displayURL(state.url),
    title: state.title,
    sourceTitle: reference?.title,
    heading: reference?.heading,
    ...result,
    confirmed,
    samples,
    first,
    observedMs: Date.now() - start,
    brokenImages: state.broken,
    videoErrors: state.videoErrors,
    online: state.online,
  }
}

export async function auditLinks(browser, dir, options) {
  const archive = await Archive.open(dir)
  const { settings } = archive
  const profile = options.profile || settings.profiles[0]
  const sources = (await readJSON(path.join(dir, 'source', 'runs.json'))).filter((s) => !s.fixed && s.dom)
  const references = new Map()
  for (const r of sources) {
    if (!archive.visited.has(r.url)) throw Error('Unexpected source URL')
    if (!references.has(r.url) || profileId(r.profile) === profileId(profile)) references.set(r.url, r)
  }
  const start = options.route ? canonical(options.route, settings.origin) : null
  if (options.route && !references.has(start)) throw Error('Select a captured page')
  if (options.anchors) {
    return auditAnchors(
      browser,
      dir,
      archive,
      profile,
      start ? [start] : [...references.keys()],
      options.limit,
      !!options.stabilizeAnchors,
    )
  }
  const out = await fs.mkdtemp(path.join(dir, 'links-'))
  const results = [],
    skipped = [],
    errors = [],
    unvisited = []
  const expected = new Map()
  for (const [url, run] of references) expected.set(url, await reference(dir, run))
  for (const from of references.keys()) {
    if (start && start !== from) continue
    archive.stage = from
    const b = await session(browser, archive, profile, { interactive: true })
    const { page } = b
    try {
      await b.goto(from)
      await delay(Math.max(500, settings.settle))
      const links = await visibleLinks(page, archive)
      for (const [to, list] of links) {
        if (to === from) continue
        if (!archive.entries.get(to)?.roles.includes('document')) {
          skipped.push({ from, to, reason: 'destination outside capture' })
          continue
        }
        if (results.length >= options.limit) {
          unvisited.push({ from, to })
          continue
        }
        const row = { from, to, label: normalize(list[0].label), ok: false, back: false }
        results.push(row)
        try {
          // Re-select after every SPA transition and check the exact target before clicking.
          if (canonical(sourceURL(page.url(), settings.origin)) !== from) {
            await b.goto(from)
            await delay(550)
          }
          const live = (await visibleLinks(page, archive)).get(to)
          if (!live?.length) throw Error('Link no longer visible on return')
          const link = page.locator('a[href]').nth(live[0].index)
          const href = await link.evaluate((el) => el.href)
          if (canonical(sourceURL(href, settings.origin)) !== to) throw Error('Link target changed')
          if (profile.touch) await link.tap({ timeout: 3800 })
          else await link.click({ timeout: 3800 })
          Object.assign(row, await checkDestination(page, archive, to, expected.get(to), expected.get(from)))
          row.ok = row.confirmed
          await page.goBack({ waitUntil: 'domcontentloaded', timeout: 7000 })
          row.returnCheck = await checkDestination(page, archive, from, expected.get(from), expected.get(to))
          row.back = row.returnCheck.confirmed
        } catch (error) {
          row.error = String(error.message)
            .split('\n')[0]
            .replace(/https?:\/\/[^\s"'<>]+/g, (u) => displayURL(u))
            .slice(0, 200)
          await b.goto(from)
          await delay(650)
        }
      }
    } catch (e) {
      errors.push({
        from,
        reason: String(e.message)
          .split('\n')[0]
          .replace(/https?:\/\/[^\s"'<>]+/g, (u) => displayURL(u))
          .slice(0, 200),
      })
    } finally {
      await b.close()
    }
  }
  const summary = {
    profile,
    attempted: results.length,
    passed: results.filter((e) => e.ok).length,
    returned: results.filter((e) => e.back).length,
    skipped: skipped.length,
    capped: unvisited.length,
    errors: errors.length,
    offlinePublicReads: archive.publicReads,
    offlineMisses: archive.failed.size,
    unexpectedBlocks: [...archive.denials.values()].filter((e) => !e.expected).length,
  }
  summary.status =
    summary.errors ||
    summary.offlinePublicReads ||
    summary.offlineMisses ||
    summary.passed < summary.attempted ||
    summary.returned < summary.attempted
      ? 'incomplete'
      : summary.unexpectedBlocks || summary.skipped || summary.capped || !summary.attempted
        ? 'review'
        : 'sampled'
  const report = path.join(out, 'links.json')
  await saveJSON(report, {
    summary,
    results,
    skipped,
    unvisited,
    errors,
    missing: [...archive.failed.values()],
    blocked: [...archive.denials.values()],
  })
  await saveJSON(path.join(out, 'network.json'), [...archive.events.values()])
  return { report, ...summary }
}

// Fragment targets can be numeric. Resolve literal HTML IDs without treating
// them as CSS selectors. Preserve the difference between a hash and actual motion.
async function anchorState(page, hash) {
  return page.evaluate((fragment) => {
    const id = decodeURIComponent(fragment.slice(1))
    const el =
      document.getElementById(id) || [...document.getElementsByName(id)].find((a) => a.localName === 'a')
    const r = el?.getBoundingClientRect()
    return {
      found: !!el,
      top: r ? Math.round(r.top) : null,
      documentTop: r ? Math.round(r.top + scrollY) : null,
      bottom: r ? Math.round(r.bottom) : null,
      visible:
        !!r &&
        !!el.getClientRects().length &&
        getComputedStyle(el).visibility !== 'hidden' &&
        r.top < innerHeight &&
        r.bottom >= 0 &&
        r.left < innerWidth &&
        r.right >= 0,
      x: Math.round(scrollX),
      y: Math.round(scrollY),
      hashMatched: location.hash === fragment,
      corrections: window.__framerAnchorMoves?.length ?? 0,
      online: navigator.onLine,
    }
  }, hash)
}

async function auditAnchors(browser, dir, archive, profile, pages, limit, stabilizeAnchors) {
  const out = await fs.mkdtemp(path.join(dir, 'anchors-'))
  const results = [],
    errors = [],
    unvisited = []
  const origin = archive.settings.origin
  let videoSizeHints = 0
  for (const from of pages) {
    archive.stage = from
    const b = await session(browser, archive, profile, { interactive: true, stabilizeAnchors })
    videoSizeHints = b.videoHints
    const { page } = b
    try {
      await b.goto(from)
      await delay(Math.max(500, archive.settings.settle))
      const links = await visibleLinks(page, archive, true)
      for (const [target, initial] of links) {
        if (canonical(target) !== from) continue
        const hash = new URL(target).hash
        if (results.length >= limit) {
          unvisited.push({ from, hash })
          continue
        }
        const row = { from, hash, label: normalize(initial[0].label), ok: false }
        results.push(row)
        try {
          if (canonical(sourceURL(page.url(), origin)) !== from) {
            await b.goto(from)
            await delay(550)
          }
          const candidates = (await visibleLinks(page, archive, true)).get(target)
          if (!candidates?.length) throw Error('Fragment link disappeared')
          const link = page.locator('a[href]').nth(candidates[0].index)
          await link.scrollIntoViewIfNeeded()
          if (sourceURL(await link.evaluate((el) => el.href), origin) !== target)
            throw Error('Fragment target changed')
          row.before = await anchorState(page, hash)
          if (profile.touch) await link.tap({ timeout: 3800 })
          else await link.click({ timeout: 3800 })
          // Sample until the scroll settles, including custom smooth scrolling.
          await delay(320)
          let last = await anchorState(page, hash)
          let stable = 0
          for (let tick = 0; tick < 24; tick++) {
            await delay(100)
            const state = await anchorState(page, hash)
            stable = state.y === last.y && state.x === last.x && state.top === last.top ? stable + 1 : 0
            last = state
            if (
              stable >= 3 &&
              !archive.inflight &&
              Date.now() - archive.since >= 180 &&
              (state.hashMatched || state.y !== row.before.y || state.x !== row.before.x)
            )
              break
          }
          row.after = last
          if (row.before.found && last.found) row.layoutShift = last.documentTop - row.before.documentTop
          row.stable = stable >= 3
          row.moved = last.x !== row.before.x || last.y !== row.before.y || last.top !== row.before.top
          row.sameDocument = canonical(sourceURL(page.url(), origin)) === from
          row.ok =
            !last.online && row.sameDocument && last.visible && row.stable && (row.moved || last.hashMatched)
          if (!row.ok)
            row.reason = !row.sameDocument
              ? 'Left the expected page'
              : !last.found
                ? 'Target ID missing'
                : !last.visible
                  ? 'Target outside viewport'
                  : !row.stable
                    ? 'Scroll did not settle'
                    : 'No observable change'
        } catch (e) {
          row.reason = String(e.message)
            .split('\n')[0]
            .replace(/https?:\/\/[^\s"'<>]+/g, (u) => displayURL(u))
            .slice(0, 200)
        }
      }
      for (const e of b.errors.filter((e) => e.type === 'page' || e.type === 'interception'))
        errors.push({ from, reason: e.message })
    } catch (e) {
      errors.push({
        from,
        reason: String(e.message)
          .split('\n')[0]
          .replace(/https?:\/\/[^\s"'<>]+/g, (u) => displayURL(u))
          .slice(0, 200),
      })
    } finally {
      await b.close()
    }
  }
  const summary = {
    profile,
    pages: pages.length,
    anchorAssistance: stabilizeAnchors,
    videoSizeHints,
    displacedTargets: results.filter((r) => Math.abs(r.layoutShift) > 1).length,
    largestShift: Math.max(0, ...results.map((r) => Math.abs(r.layoutShift || 0))),
    adjustments: results.filter((r) => r.after?.corrections > r.before?.corrections).length,
    attempted: results.length,
    passed: results.filter((r) => r.ok).length,
    hashMatched: results.filter((r) => r.after?.hashMatched).length,
    moved: results.filter((r) => r.moved).length,
    capped: unvisited.length,
    errors: errors.length,
    offlinePublicReads: archive.publicReads,
    offlineMisses: archive.failed.size,
    unexpectedBlocks: [...archive.denials.values()].filter((e) => !e.expected).length,
  }
  summary.status =
    summary.errors ||
    summary.offlinePublicReads ||
    summary.offlineMisses ||
    summary.passed < summary.attempted
      ? 'incomplete'
      : !summary.attempted ||
          summary.capped ||
          summary.unexpectedBlocks ||
          summary.hashMatched < summary.attempted
        ? 'review'
        : 'sampled'
  const report = path.join(out, 'anchors.json')
  await saveJSON(report, {
    summary,
    results,
    unvisited,
    errors,
    missing: [...archive.failed.values()],
    blocked: [...archive.denials.values()],
  })
  await saveJSON(path.join(out, 'network.json'), [...archive.events.values()])
  return { report, ...summary }
}
