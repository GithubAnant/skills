import fs from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { session, delay, quiet, paintTurn } from './browser.mjs'
import { saveJSON, hash } from './archive.mjs'
import { canonical, policy, sourceURL, displayURL } from './policy.mjs'
import { discover } from './discover.mjs'
import { inspectDOM } from './probe.mjs'
import { observeVideos } from './media.mjs'

const zipped = (file, data) =>
  fs.writeFile(file + '.gz', gzipSync(typeof data === 'string' ? data : JSON.stringify(data), { level: 3 }))
const nameOf = (i) => String(i).padStart(3, '0')
const errorText = (error) =>
  String(error.message)
    .split('\n')[0]
    .replace(/https?:\/\/[^\s"'<>]+/g, (u) => displayURL(u))
    .slice(0, 290)
export const profileId = (p) => `${p.width}x${p.height}${p.reduced ? '-reduce' : ''}`
const normalizeText = (str) => (str || '').trim().replace(/\s+/g, ' ')

function autoTargets({ origin, mirror, allowed }) {
  const seen = (el) => {
    const r = el.getBoundingClientRect(),
      s = getComputedStyle(el)
    return (
      r.width > 4 &&
      r.height > 4 &&
      s.visibility !== 'hidden' &&
      s.display !== 'none' &&
      !el.closest('[inert],[aria-hidden="true"]')
    )
  }
  const selector = (el) => {
    if (!el) return null
    const pieces = []
    for (let n = el; n; n = n.parentElement) {
      if (n.id && document.querySelectorAll('#' + CSS.escape(n.id)).length === 1) {
        pieces.unshift('#' + CSS.escape(n.id))
        break
      }
      let index = 1
      for (let p = n.previousElementSibling; p; p = p.previousElementSibling)
        if (p.localName === n.localName) index++
      pieces.unshift(n.localName + ':nth-of-type(' + index + ')')
    }
    return pieces.join(' > ')
  }
  const links = [...document.querySelectorAll('a[href]:not([download])')].filter(seen).filter((a) => {
    try {
      const u = new URL(a.href, location.href)
      return [origin, mirror].includes(u.origin) && !u.username && !u.password && !a.closest('form')
    } catch {
      return false
    }
  })
  const link = links.find((a) => {
    const u = new URL(a.href, location.href)
    return u.pathname !== location.pathname && allowed.includes(origin + u.pathname + u.search)
  })
  const menu = [
    ...document.querySelectorAll(
      'button:not([disabled]),summary,[role="button"],[aria-expanded="false"],[aria-haspopup="menu"],[data-framer-name*="menu" i],[data-framer-name*="hamburger" i]',
    ),
  ].find((el) => {
    if (
      !seen(el) ||
      el.closest('a,form,[contenteditable]') ||
      el.matches('[aria-expanded=true],details[open]>summary')
    )
      return false
    const name = [
      el.getAttribute('aria-label'),
      el.getAttribute('data-framer-name'),
      el.title,
      el.innerText?.slice(0, 90),
    ].join(' ')
    if (
      /buy|send|pay|submit|sign|log in|delete|subscribe|newsletter|email|download|share|copy|cookie|consent/i.test(
        name,
      )
    )
      return false
    return (
      el.matches('summary,[aria-haspopup="menu"],[aria-expanded="false"]') ||
      /^(?:\s*(?:open|mobile|main|navigation|toggle)?\s*(menu|hamburger)(?:\s*(?:button|icon|open|closed|toggle|mobile|bar))?\s*)$/i.test(
        name,
      )
    )
  })
  const hover = link || links.find((a) => a.innerText.trim()) || links[0] || menu
  return {
    hover: selector(hover),
    menu: selector(menu),
    link: selector(link),
    path: link ? new URL(link.href, location.href).pathname : undefined,
  }
}

function choosePlan(targets, settings, route, profile) {
  const plan = []
  if (settings.auto) {
    plan.push({ type: 'scroll', sweep: true })
    if (targets.hover)
      plan.push({ type: 'focus', selector: targets.hover }, { type: 'hover', selector: targets.hover })
    if (targets.menu)
      plan.push(
        { type: 'click', selector: targets.menu, menu: true },
        { type: 'dismiss', selector: targets.menu },
      )
  }
  const user = settings.actions.filter(
    (a) =>
      (!a.path || a.path === new URL(route).pathname) &&
      (!a.minWidth || profile.width >= a.minWidth) &&
      (!a.maxWidth || profile.width <= a.maxWidth) &&
      (a.reduced == null || a.reduced === profile.reduced),
  )
  for (const a of user) plan.push(...a.steps)
  if (settings.auto && !user.length && targets.link)
    plan.push({ type: 'click', selector: targets.link, expect: { path: targets.path }, navigation: true })
  return plan
}

// Use the measured positions from the natural walk on both sides. A
// responsive media load can change the document height during that walk.
// Choosing new fractions separately on the mirror would hide that drift.
export function clockPlan(prior, settings) {
  const steps = settings.actionTimes?.length ? (prior?.plan || []).filter((s) => !s.sweep) : []
  if (!settings.timedScroll) return steps
  const path = prior?.plan?.find((s) => s.sweep)?.pathSamples ?? prior?.scroll?.positions
  // A saved controlled run on a page without overflow contains no sweep.
  if (!path && prior?.fixed && !prior.plan?.some((s) => s.sweep)) return steps
  if (
    !Array.isArray(path) ||
    !path.length ||
    path.length > 200 ||
    path.some(
      (p) =>
        !Number.isFinite(p?.y) ||
        !Number.isSafeInteger(p?.max) ||
        p.y < 0 ||
        p.max < p.y ||
        p.max > 100000000,
    )
  )
    throw Error('Missing or invalid scroll positions in natural walk')
  if (path.every((p) => !p.max)) return steps
  const pathSamples = path.map(({ y, max }) => ({ y, max }))
  return [{ type: 'scroll', sweep: true, pathSamples }, ...steps]
}

async function mark(page, name, locator) {
  // performance.now() restarts on hard navigation. Use the common time origin
  // for durations that can span two different documents.
  if (locator) await locator.evaluate((el, n) => window.__framerMotion.mark(n, el), name)
  else await page.evaluate((name) => window.__framerMotion.mark(name, null), name)
  return page.evaluate(() => performance.timeOrigin + performance.now())
}

function summaryOf(motion) {
  return {
    frames: motion.frameCount,
    steps: motion.milestones.length,
    changedFrames: motion.changes.length,
    animations: motion.animations.length,
    targets: Object.keys(motion.targets).length,
    dropped: motion.dropped,
    blocked: motion.blocked,
    failures: motion.animations.filter((a) => a.seekFailed || a.unreadable).length,
  }
}

async function saveMotion(page, folder, stem) {
  const motion = await page.evaluate(() => window.__framerMotion.collect())
  await zipped(path.join(folder, stem + '.json'), motion)
  return summaryOf(motion)
}

async function scanDOM(page, archive, folder, stem, full) {
  const dom = await page.evaluate(inspectDOM, { full })
  if (archive.mode === 'source') {
    observeVideos(archive.videoIndex, dom)
    for (const link of dom.links)
      if (!link.download) archive.enqueue(link.url, 'route', 'hydrated link', dom.base)
    if (full) {
      const result = discover(Buffer.from(dom.html), 'text/html', dom.base, archive.importMap)
      for (const edge of result.edges) archive.enqueue(edge.url, edge.type, 'hydrated ' + edge.via, dom.base)
      for (const sheet of dom.css) {
        const parsed = discover(Buffer.from(sheet.text), 'text/css', sheet.url || dom.base)
        for (const edge of parsed.edges)
          archive.enqueue(edge.url, edge.type, 'computed ' + edge.via, sheet.url || dom.base)
      }
    }
  }
  const { html, computed, css, svgs, ...rest } = dom
  if (full) {
    await fs.writeFile(path.join(folder, stem + '.html.txt'), '<!doctype html>\n' + html)
    await zipped(path.join(folder, stem + '.computed.json'), computed)
    await zipped(path.join(folder, stem + '.css.json'), css)
    await zipped(path.join(folder, stem + '.svg.json'), svgs)
  }
  await zipped(path.join(folder, stem + '.json'), rest)
  return {
    generator: dom.generator,
    title: dom.title,
    dimensions: dom.dimensions,
    forms: dom.forms,
    media: dom.media.length,
    images: dom.media.filter((m) => m.tag === 'img').length,
    videos: dom.media.filter((m) => m.tag === 'video').length,
    links: dom.links.length,
    actions: dom.actions.length,
    loadedFonts: dom.fonts.filter((f) => f.status === 'loaded').length,
    failedFonts: dom.fonts.filter((f) => f.status === 'error').map((f) => f.family),
    mediaErrors: dom.media.filter((m) => m.error).map((m) => displayURL(m.currentSrc)),
    svgs: svgs?.length,
    breakpoints: dom.breakpoints,
    computed: computed?.elements.length,
    elements: computed?.total,
    unreadable: dom.unreadable,
    appears: dom.scripts?.filter((s) => s.type === 'framer/appear').length,
  }
}

// Video decoding is asynchronous even with a browser clock. Seek visible playing media
// to a known timestamp in fixed-time passes only. Live walkthroughs remain unscripted media playback.
async function pinVideosLegacy(page, ms) {
  return page.evaluate(async (ms) => {
    window.__framerResume = []
    const result = []
    for (const video of document.querySelectorAll('video')) {
      const r = video.getBoundingClientRect()
      if (
        r.width <= 0 ||
        r.height <= 0 ||
        r.top > innerHeight ||
        r.bottom < 0 ||
        video.readyState < 2 ||
        !Number.isFinite(video.duration)
      )
        continue
      if (video.paused && !video.autoplay) continue
      const previous = video.currentTime
      const playing = !video.paused
      video.pause()
      const t = (ms / 1000) % Math.max(0.001, video.duration)
      if (Math.abs(video.currentTime - t) > 0.002) {
        const wait = new Promise((resolve) => {
          video.addEventListener('seeked', resolve, { once: true })
          setTimeout(resolve, 1200)
        })
        video.currentTime = t
        await wait
      }
      window.__framerResume.push({ video, previous, playing })
      result.push({ time: video.currentTime, requested: t, ready: video.readyState, seeking: video.seeking })
    }
    return result
  }, ms)
}

// A route can finish loading before Chromium has decoded a visible clip.
// Give an existing load a bounded chance to complete. Never call load(),
// start a paused movie, or override a poster or a preload preference.
async function awaitVideoData(page) {
  const start = Date.now()
  for (;;) {
    const loading = await page.evaluate(() =>
      [...document.querySelectorAll('video')].some((v) => {
        if (
          v.error ||
          v.readyState >= 2 ||
          v.networkState === v.NETWORK_NO_SOURCE ||
          (v.paused && !v.autoplay && v.preload !== 'auto')
        )
          return false
        const r = v.getBoundingClientRect()
        return (
          !!(v.currentSrc || v.src) &&
          r.width > 0 &&
          r.height > 0 &&
          r.bottom > 0 &&
          r.top < innerHeight &&
          r.right > 0 &&
          r.left < innerWidth
        )
      }),
    )
    if (!loading) return true
    if (Date.now() - start > 1400) return false
    await delay(35)
  }
}

// A seeked event alone can leave the old video frame on the compositor.
// Move even sub-frame distances, then confirm the frame Chromium presented.
// Poll from Node because the page's timers are paused during a timed shot.
async function pinVideos(page, ms) {
  const count = await page.evaluate((ms) => {
    const pending = (window.__framerResume = [])
    for (const video of document.querySelectorAll('video')) {
      const r = video.getBoundingClientRect()
      if (
        r.width <= 0 ||
        r.height <= 0 ||
        r.top >= innerHeight ||
        r.bottom <= 0 ||
        r.left >= innerWidth ||
        r.right <= 0 ||
        video.readyState < 2 ||
        video.paused ||
        !Number.isFinite(video.duration) ||
        video.duration <= 0
      )
        continue
      const t = (ms / 1000) % video.duration
      const item = { video, previous: video.currentTime, playing: true, requested: t }
      pending.push(item)
      video.pause()
      try {
        const stamp = (_, meta) => {
          if (video.seeking) {
            item.duringSeek = meta.mediaTime
            item.callback = video.requestVideoFrameCallback(stamp)
            return
          }
          item.presented = meta.mediaTime
        }
        if (video.requestVideoFrameCallback) item.callback = video.requestVideoFrameCallback(stamp)
        video.currentTime = t
      } catch {
        item.error = 'video seek failed'
      }
    }
    return pending.length
  }, ms)
  if (!count) return []
  const start = Date.now()
  for (;;) {
    await delay(30)
    const status = await page.evaluate(() =>
      window.__framerResume.map(({ video, requested, presented, duringSeek, error }) => ({
        src: video.currentSrc || video.src,
        time: video.currentTime,
        requested,
        presented,
        duringSeek,
        ready: video.readyState,
        seeking: video.seeking,
        error: error || (video.error ? 'video decode failed' : undefined),
      })),
    )
    const elapsed = Date.now() - start
    if (
      elapsed >= 2000 ||
      status.every((m) => m.error || (!m.seeking && m.ready >= 2 && (m.presented != null || elapsed > 200)))
    )
      return status
  }
}

async function shot(page, folder, run, name, at = null) {
  const file = nameOf(run.shots.length) + '-' + name + '.png'
  const videoMs = at?.fixed
  let media = []
  if (videoMs != null) {
    try {
      if (run.paintSync && !(await awaitVideoData(page)))
        run.notes.push({ step: name, issue: 'A visible video still lacked decoded data at the sample' })
      media = run.aligned
        ? await pinVideos(page, videoMs)
        : await Promise.race([
            pinVideosLegacy(page, videoMs),
            delay(2400).then(() => {
              throw Error('video seek timed out')
            }),
          ])
      if (media.length && !run.aligned) await delay(45)
    } catch {
      media = [{ error: 'seek failed' }]
    }
  } else {
    media = await page.evaluate(() =>
      [...document.querySelectorAll('video')]
        .filter((v) => {
          const r = v.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0
        })
        .map((v) => ({ time: v.currentTime, playing: !v.paused, ready: v.readyState })),
    )
  }
  const state = await page.evaluate(() => {
    // Preserve the on-screen locations of moving surfaces for diagnosis.
    // Every pixel still participates in the unmodified image comparison.
    const surfaces = [...document.querySelectorAll('video,canvas')]
      .flatMap((el) => {
        const r = el.getBoundingClientRect()
        if (
          !r.width ||
          !r.height ||
          r.top >= innerHeight ||
          r.bottom <= 0 ||
          r.left >= innerWidth ||
          r.right <= 0
        )
          return []
        return [
          {
            tag: el.localName,
            bounds: [r.x, r.y, r.width, r.height].map((x) => Math.round(x * 100) / 100),
            size: el.localName === 'canvas' ? [el.width, el.height] : [el.videoWidth, el.videoHeight],
            ready: el.readyState,
          },
        ]
      })
      .slice(0, 100)
    const broken = [...document.images]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return (
          el.complete &&
          !el.naturalWidth &&
          (el.currentSrc || el.src) &&
          r.width > 1 &&
          r.height > 1 &&
          r.bottom > 0 &&
          r.top < innerHeight
        )
      })
      .map((el) => el.currentSrc || el.src)
    return {
      at: performance.now(),
      timeline: performance.timeOrigin + performance.now(),
      documentTime: document.timeline.currentTime,
      effects: window.__framerMotion?.checkpoint(),
      movingStyles: window.__framerMotion?.movingStyles?.(),
      epoch: Date.now(),
      path: location.pathname + location.search + location.hash,
      title: document.title,
      text: document.body?.innerText,
      scroll: [scrollX, scrollY].map(Math.round),
      dimensions: [
        innerWidth,
        innerHeight,
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
      ],
      surfaces,
      focus: document.activeElement?.localName,
      expanded: [...document.querySelectorAll('[aria-expanded=true]')].length,
      broken,
      online: navigator.onLine,
      videoErrors: [...document.querySelectorAll('video')].filter((v) => v.error).length,
    }
  })
  const { text, ...rest } = state
  try {
    await page.screenshot({
      path: path.join(folder, file),
      animations: 'allow',
      caret: 'hide',
      timeout: 12000,
    })
    // Native smooth scrolling can continue while the application clock
    // is paused. Record both sides of the screenshot without stopping it.
    rest.scrollAfter = await page.evaluate(() => [scrollX, scrollY].map(Math.round)).catch(() => null)
  } finally {
    if (videoMs != null)
      await page
        .evaluate(() => {
          for (const { video, previous, playing, callback } of window.__framerResume || []) {
            if (callback != null) video.cancelVideoFrameCallback(callback)
            if (playing && video.isConnected) {
              try {
                video.currentTime = previous
                video.play().catch(() => {})
              } catch {}
            }
          }
          window.__framerResume = []
        })
        .catch(() => {})
  }
  await zipped(path.join(folder, file.replace(/\.png$/, '.text.txt')), normalizeText(text))
  const entry = {
    file,
    name,
    ...rest,
    broken: state.broken.map(displayURL),
    textHash: hash(normalizeText(text)),
    textLength: normalizeText(text).length,
    media: media.map((m) => (m.src ? { ...m, src: displayURL(m.src) } : m)),
    fixedMs: at?.fixed,
    elapsedMs: at?.start == null ? undefined : Math.round(state.timeline - at.start),
    targetMs: at?.target,
    actionMs: at?.actionMs,
  }
  run.shots.push(entry)
  return entry
}

async function seekReady(page) {
  await page.evaluate(async () => {
    await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 3500))])
  })
}
async function sweep(page, archive, run, folder) {
  const list = []
  const limit = archive.settings.scrolls
  for (let i = 0; i < limit; i++) {
    const pos = await page.evaluate(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - innerHeight)
      const y = Math.min(max, scrollY + Math.round(innerHeight * 0.78))
      window.scrollTo({ top: y, behavior: 'instant' })
      return { max, y, progress: max ? y / max : 1 }
    })
    await delay(archive.settings.scrollDelay)
    await quiet(archive, 120, 5000)
    list.push(pos)
    if (pos.progress >= 0.5 && pos.progress < 0.98 && !run.shots.some((s) => s.name === 'middle')) {
      await delay(300)
      await shot(page, folder, run, 'middle')
    }
    if (pos.progress >= 1) {
      await delay(280)
      // A lazy element or a mobile viewport change can add a few pixels
      // after a scroll. Record the new end even if it is within rounding
      // distance of the old one. Keep a tolerance only for clamped scrollY.
      const reached = await page.evaluate((priorMax) => {
        const max = Math.max(0, document.documentElement.scrollHeight - innerHeight)
        return max <= priorMax && scrollY >= max - 2
      }, pos.max)
      if (reached) break
    }
  }
  if (list.at(-1)?.max > 0) {
    await delay(350)
    await shot(page, folder, run, 'bottom')
  }
  run.scroll = { positions: list, truncated: list.at(-1)?.progress < 1 }
  run.lazy = await scanDOM(page, archive, folder, 'scrolled', true)
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await delay(430)
}

async function assertStep(page, expected) {
  if (!expected) return
  if (expected.path || expected.hash)
    await page.waitForURL(
      (u) => (!expected.path || u.pathname === expected.path) && (!expected.hash || u.hash === expected.hash),
      {
        timeout: 4500,
        waitUntil: 'domcontentloaded',
      },
    )
  if (expected.visible)
    await page.locator(expected.visible).first().waitFor({ state: 'visible', timeout: 3600 })
  if (expected.inViewport) {
    const target = page.locator(expected.inViewport).first()
    await target.waitFor({ state: 'visible', timeout: 3600 })
    const start = Date.now()
    while (
      !(await target.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return (
          r.top < innerHeight &&
          r.bottom > 0 &&
          r.right > 0 &&
          r.left < innerWidth &&
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        )
      }))
    ) {
      if (Date.now() - start > 3200)
        throw Error('Expected target remained outside the viewport or transparent')
      await delay(80)
    }
  }
  if (expected.hidden) await page.locator(expected.hidden).first().waitFor({ state: 'hidden', timeout: 3600 })
  if (expected.text)
    await page.getByText(expected.text, { exact: false }).first().waitFor({ state: 'visible', timeout: 3600 })
}

// The controlled pass is separate from the unmodified real-time walk. Run JS
// timers and RAF, seek observed native effects, then check the clock on the frame.
async function advance(page, archive, ms, paintUntil = 0) {
  const now = (await page.evaluate(() => Date.now())) - archive.settings.epoch
  if (ms < now) throw Error('Cannot rewind the interaction clock')
  const aligned = archive.settings.clockMode === 'aligned-v2'
  if (aligned) await page.evaluate((t) => window.__framerMotion.seek(t), now)
  // Yield between clock ticks so async route chunks, fonts and native effects
  // can progress alongside RAF. Old captures retain their original clock schedule.
  const slice = archive.settings.clockStepMs
  if (slice && ms > now) {
    const stride = Math.max(slice, Math.ceil((ms - now) / (aligned ? 120 : 60)))
    for (let t = now; t < ms; ) {
      const delta = Math.min(stride, ms - t)
      await page.clock.runFor(delta)
      t += delta
      if (t === ms) break
      if (archive.inflight) await quiet(archive, 30, 5000)
      await page.evaluate((at) => window.__framerMotion.seek(at), t)
      if (t < paintUntil) await paintTurn(page)
      else await delay(aligned && t - now < 160 ? 18 : 8)
    }
  } else if (ms > now) await page.clock.runFor(ms - now)
  await quiet(archive, 130, 9000)
  await page.evaluate((t) => window.__framerMotion.seek(t), ms)
}

async function timedShot(page, archive, folder, run, label, ms, actionMs, paintUntil) {
  await advance(page, archive, ms, paintUntil)
  const frame = await shot(page, folder, run, label, { fixed: ms, actionMs })
  frame.clockMs = frame.epoch - archive.settings.epoch
  if (run.aligned && (Math.abs(frame.timeline - frame.epoch) > 0.1 || Math.abs(frame.documentTime) > 0.1))
    run.failures.push({ step: 'clock', message: 'JavaScript or animation clock not aligned at ' + label })
  if (frame.clockMs !== ms)
    run.failures.push({ step: 'clock', message: 'Timestamp drift ' + (frame.clockMs - ms) + ' ms' })
}

async function scrollToPosition(page, archive, run, top) {
  await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), top)
  if (run.fixed && archive.settings.scrollSync) {
    // IntersectionObserver runs on the rendering timeline. Give it a
    // chance to start the site's entrance effects at the scroll instant,
    // before the next simulated animation frame.
    await paintTurn(page)
    if (archive.inflight) await quiet(archive, 30, 5000)
  }
}

async function timedSweep(page, archive, run, folder, label, samples) {
  const start = (await page.evaluate(() => Date.now())) - archive.settings.epoch
  let time = start
  const positions = []
  let middle = false
  const captureAt = async (name) => {
    await timedShot(page, archive, folder, run, label + '-' + name, time, time - start)
    run.shots.at(-1).scrollSample = name
  }
  for (const [i, { y, max }] of samples.entries()) {
    await scrollToPosition(page, archive, run, y)
    const progress = max ? y / max : 1
    time += archive.settings.scrollDelay
    const last = i === samples.length - 1
    const halfway = !middle && progress >= 0.5 && progress < 0.98 && !last
    if (progress >= 1) time += 280
    if (halfway || last) {
      time += last ? 350 : 300
      await captureAt(last ? (y === max ? 'bottom' : 'last') : 'middle')
      if (halfway) middle = true
    } else await advance(page, archive, time)
    const point = await page.evaluate(() => ({
      y: Math.round(scrollY),
      max: Math.max(0, document.documentElement.scrollHeight - innerHeight),
    }))
    positions.push({ ...point, requestedY: y, referenceMax: max, elapsed: time - start })
  }
  const end = positions.at(-1)
  run.scroll = { positions, truncated: end.y + 2 < end.max }
  const shifted = positions.filter((p) => Math.abs(p.y - p.requestedY) > 2).length
  if (shifted)
    run.notes.push({ step: label, issue: shifted + ' measured scroll positions moved by over 2 CSS px' })
  await scrollToPosition(page, archive, run, 0)
  time += 430
  await captureAt('return')
}

async function menuState(target) {
  return target
    .evaluate((el) => {
      if (el.matches('details > summary')) return el.parentElement.open
      const expanded = el.getAttribute('aria-expanded')
      return expanded === 'true' ? true : expanded === 'false' ? false : null
    })
    .catch(() => null)
}

async function checkMenu(target, run, label, expected) {
  const state = await menuState(target)
  if (state == null) {
    run.notes.push({
      step: label,
      issue: 'No readable menu state. Inspect the frames or specify a visible or hidden assertion.',
    })
  } else if (state !== expected) {
    throw Error(expected ? 'Menu did not report an open state' : 'Menu remained open after dismissal')
  }
}

async function act(page, archive, run, folder, step, i) {
  const label = nameOf(i) + '-' + (step.navigation ? 'navigate' : step.menu ? 'menu' : step.type)
  if (step.sweep) {
    await mark(page, label)
    if (run.fixed) await timedSweep(page, archive, run, folder, label, step.pathSamples)
    else await sweep(page, archive, run, folder)
    return
  }
  const target = step.selector ? page.locator(step.selector).first() : null
  if (step.type === 'dismiss') {
    await mark(page, label)
    const at = (await page.evaluate(() => Date.now())) - archive.settings.epoch
    await page.keyboard.press('Escape')
    if (run.fixed) await advance(page, archive, at + 240)
    else await delay(240)
    if (
      target &&
      (await target.isVisible()) &&
      (await target.evaluate((el) => el.matches('[aria-expanded=true],details[open]>summary')))
    )
      await (run.profile.touch ? target.tap() : target.click())
    if (run.fixed) await timedShot(page, archive, folder, run, label, at + 540, 540)
    else {
      await delay(300)
      await shot(page, folder, run, label)
    }
    await checkMenu(target, run, label, false)
    return
  }
  if (target) {
    await target.waitFor({ state: 'visible', timeout: 3000 })
    await target.scrollIntoViewIfNeeded()
  }
  let destination = step.expect?.path
  if (step.type === 'click') {
    const info = await target.evaluate((el) => ({
      dangerous: !!el.closest('form,[download],input,textarea,select,[contenteditable=true]'),
      href: el.closest('a[href]')?.href,
      label: [el.getAttribute('aria-label'), el.innerText?.slice(0, 130), el.title].join(' '),
    }))
    if (
      info.dangerous ||
      /(^|\b)(sign in|log in|log out|delete|remove|buy now|pay now|subscribe|submit|checkout|purchase|donate|confirm|authorize|send message|book now|download)(\b|$)/i.test(
        info.label,
      )
    )
      throw Error('Skipped sensitive click')
    if (info.href) {
      const link = canonical(sourceURL(info.href, archive.settings.origin))
      if (!link || policy(link, 'document', archive.settings)) throw Error('Skipped external or active link')
      if (
        !archive.visited.has(link) &&
        !archive.candidates.has(link) &&
        !archive.settings.routes.includes(link)
      )
        throw Error('Skipped unselected destination')
      destination ||= new URL(link).pathname
    }
    run.beforeClick = await saveMotion(page, folder, 'motion-before-' + nameOf(i))
  }
  let start = await mark(page, label, target)
  const virtualStart = run.fixed ? (await page.evaluate(() => Date.now())) - archive.settings.epoch : null
  switch (step.type) {
    case 'hover':
      await target.hover()
      break
    case 'focus':
      await target.focus()
      if (
        !(await target.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)))
      )
        throw Error('Target did not receive focus')
      break
    case 'click':
      if (run.profile.touch) {
        await target.tap({ timeout: 3400 })
        // A tap may resolve before the corresponding click commits a new
        // document. Give immediate links a chance to commit before sampling
        // the clock. Timer-driven SPA routes still run on the controlled clock.
        if (destination) {
          await page
            .waitForURL((u) => u.pathname === destination, { waitUntil: 'domcontentloaded', timeout: 650 })
            .catch((error) => {
              if (error.name !== 'TimeoutError') throw error
            })
        }
      } else await target.click({ timeout: 3400 })
      break
    case 'scroll':
      await scrollToPosition(page, archive, run, step.y)
      break
    case 'escape':
      await page.keyboard.press('Escape')
      break
    case 'wait':
      if (!run.fixed) await delay(step.ms)
      break
    case 'back':
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 12000 })
      break
    default:
      throw Error('Unsupported action')
  }
  if (run.fixed) {
    const times = step.type === 'wait' ? [step.ms] : archive.settings.actionTimes
    await quiet(archive, 140, 9000)
    // Let route changes, observer callbacks and asynchronous imports run
    // between the first ticks after input, even on a busy renderer.
    const paintUntil = step.type === 'click' && archive.settings.paintSync ? virtualStart + 160 : 0
    for (const t of times) {
      await timedShot(page, archive, folder, run, label + '-at-' + t, virtualStart + t, t, paintUntil)
    }
    const after = step.after ?? (step.type === 'click' ? 1350 : 600)
    if (step.type !== 'wait' && after > times.at(-1)) {
      if (archive.settings.clockStepMs)
        await timedShot(
          page,
          archive,
          folder,
          run,
          label + '-at-' + after,
          virtualStart + after,
          after,
          paintUntil,
        )
      else await advance(page, archive, virtualStart + after)
    }
    await assertStep(page, step.expect)
    if (step.menu) await checkMenu(target, run, label, true)
    return
  }
  if (['click', 'hover', 'focus'].includes(step.type)) {
    // Locator actionability checks can take several frames. Start the live
    // measurement at dispatch when the same document witnessed the event.
    const timing = await page
      .evaluate(
        ({ label, type }) => ({
          at: window.__framerMotion?.inputAt(label, type),
          now: performance.timeOrigin + performance.now(),
        }),
        { label, type: step.type },
      )
      .catch((error) => {
        if (!/context was destroyed|because of a navigation/i.test(error.message)) throw error
        // A hard navigation replaced the event's document. Use the original
        // monotonic marker and let the destination assertion confirm the load.
        return { at: null, now: start }
      })
    if (timing.at >= start && timing.at <= timing.now) start = timing.at
    if (step.type !== 'focus') {
      await delay(Math.max(0, Math.min(110, 110 - (timing.now - start))))
      try {
        await shot(page, folder, run, label + '-moving', { start, target: 110 })
      } catch (error) {
        run.notes.push({ step: label, issue: errorText(error) })
      }
    }
  }
  await assertStep(page, step.expect)
  await quiet(archive, 150, 10000)
  const targetMs = step.after ?? (step.type === 'click' ? 1350 : 600)
  const elapsed = await page.evaluate((s) => performance.timeOrigin + performance.now() - s, start)
  if (elapsed < targetMs) await delay(Math.min(targetMs, Math.max(0, targetMs - elapsed)))
  await quiet(archive, 150, 10000)
  await shot(page, folder, run, label, { start, target: targetMs })
  if (step.menu) await checkMenu(target, run, label, true)
  if (step.type === 'click' || step.type === 'back') await scanDOM(page, archive, folder, label, true)
}

export async function journey(browser, archive, spec, root, prior) {
  const { profile, url, id, fixed } = spec
  archive.stage = spec.originalAddress ? 'origin/' + id : id
  const folder = path.join(root, id)
  await fs.mkdir(folder, { recursive: true, mode: 0o700 })
  const record =
    archive.settings.record &&
    !fixed &&
    (archive.settings.record === 'all' ||
      (url === archive.settings.routes[0] && profileId(profile) === profileId(archive.settings.profiles[0])))
  const run = { id, url, profile, fixed, shots: [], notes: [], actions: [], failures: [], recorded: !!record }
  run.aligned = fixed && archive.settings.clockMode === 'aligned-v2'
  run.paintSync = run.aligned && !!archive.settings.paintSync
  let b
  try {
    b = await session(browser, archive, profile, {
      fixed,
      originalAddress: !!spec.originalAddress,
      videoDir: record ? folder : undefined,
    })
    const { page } = b
    await b.goto(url + (url === archive.settings.routes[0] ? archive.settings.anchor || '' : ''))
    if (fixed) {
      for (const ms of archive.settings.times) await timedShot(page, archive, folder, run, 'time-' + ms, ms)
      run.plan = clockPlan(prior, archive.settings)
    } else {
      await seekReady(page)
      await delay(archive.settings.settle)
      await quiet(archive, 250)
      await mark(page, 'ready')
      run.dom = await scanDOM(page, archive, folder, 'hydrated', true)
      await shot(page, folder, run, 'ready')
      const targets = await page.evaluate(autoTargets, {
        origin: archive.settings.origin,
        mirror: 'https://mirror.localhost',
        allowed: [...new Set([...archive.settings.routes, ...archive.visited, ...archive.candidates])].slice(
          0,
          archive.settings.pages,
        ),
      })
      run.discovered = targets
      run.plan = prior?.plan || choosePlan(targets, archive.settings, url, profile)
    }
    for (let i = 0; i < run.plan.length; i++) {
      const step = run.plan[i]
      try {
        await act(page, archive, run, folder, step, i)
        run.actions.push({ index: i, type: step.type, ok: true, path: displayURL(page.url()) })
      } catch (e) {
        const fail = { index: i, type: step.type, ok: false, message: errorText(e) }
        run.actions.push(fail)
        run.failures.push(fail)
        if (step.type === 'click' && !step.menu) break
      }
    }
    run.motion = await saveMotion(page, folder, 'motion')
  } catch (error) {
    run.failures.push({ step: 'journey', message: errorText(error) })
  } finally {
    if (b) {
      run.errors = b.errors
      run.paintTurns = b.paintTurns()
      run.navigations = b.navigations
      const video = b.page.video()
      await b.close()
      if (video) {
        try {
          await fs.rename(await video.path(), path.join(folder, 'walk.webm'))
        } catch (e) {
          run.failures.push({ step: 'video', message: errorText(e) })
        }
      }
    }
    await saveJSON(path.join(folder, 'run.json'), run)
  }
  return run
}
