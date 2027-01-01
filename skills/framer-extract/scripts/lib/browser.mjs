import fs from 'node:fs'
import { chromium } from 'playwright-core'
import { MIRROR, canonical, sourceURL, localURL, displayURL, policy } from './policy.mjs'
import { responseFor } from './archive.mjs'
import { protect, observeMotion, stabilizeAnchors } from './probe.mjs'
import { layoutHints, reserveVideoSpace } from './media.mjs'

const renderers = new WeakMap()
// Playwright controls the application's requestAnimationFrame callbacks.
// A separate, empty world can observe real rendering opportunities without
// advancing the app clock, reading its variables or granting extra access.
export async function paintTurn(page) {
  const state = renderers.get(page)
  if (!state) throw Error('Paint observation requires a controlled browser session')
  const { cdp } = state
  if (!state.world) {
    const { frameTree } = await cdp.send('Page.getFrameTree')
    const world = await cdp.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'framer-paint-observation',
    })
    state.world = world.executionContextId
  }
  let timeout
  try {
    const observation = cdp.send('Runtime.evaluate', {
      expression:
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
      contextId: state.world,
      awaitPromise: true,
      returnByValue: true,
    })
    const reply = await Promise.race([
      observation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('Native frame observation timed out')), 2600)
      }),
    ])
    if (reply.result?.value !== true) throw Error('No native frame signal')
    state.turns++
  } finally {
    clearTimeout(timeout)
  }
}

async function ready(operation, label) {
  let timer
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Timed out starting isolated browser ' + label)), 30000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function launch(headless = true) {
  const options = {
    headless,
    timeout: 35000,
    chromiumSandbox: true,
    args: [
      '--mute-audio',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-quic',
      '--disable-component-update',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-domain-reliability',
      '--disable-features=MediaRouter,OptimizationHints,AutofillServerCommunication',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-bypass-list=<-loopback>',
      '--proxy-server=http://127.0.0.1:9',
    ],
  }
  if (process.env.FRAMER_CHROMIUM) options.executablePath = process.env.FRAMER_CHROMIUM
  else if (fs.existsSync('/Applications/Google Chrome.app') || fs.existsSync('/opt/google/chrome/chrome'))
    options.channel = 'chrome'
  try {
    return await chromium.launch(options)
  } catch (e) {
    throw Error(
      'Cannot open sandboxed Chromium. Set FRAMER_CHROMIUM to a Chrome executable or run pnpm exec playwright-core install chromium. ' +
        e.message.slice(0, 280),
    )
  }
}

export async function browserIdentity(browser) {
  const cdp = await ready(browser.newBrowserCDPSession(), 'connection')
  try {
    return (await ready(cdp.send('Browser.getVersion'), 'identity')).userAgent
  } finally {
    await cdp.detach().catch(() => {})
  }
}

function safeMessage(text) {
  return String(text)
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => displayURL(url))
    .replace(/\b(?:bearer|token|key|secret|password)\s*[:= ]\s*[^\s,]+/gi, '[withheld]')
    .slice(0, 320)
}

export async function session(browser, archive, profile, options = {}) {
  const { settings } = archive
  if (options.originalAddress && (archive.mode !== 'offline' || !options.fixed || options.interactive))
    throw Error('Original-address resampling requires a controlled offline session')
  const offline = archive.mode === 'offline' || !!archive.exportRoot
  const local = archive.mode === 'offline' && !options.originalAddress
  const context = await ready(
    browser.newContext({
      ...(options.fitWindow
        ? { viewport: null }
        : {
            viewport: { width: profile.width, height: profile.height },
            deviceScaleFactor: profile.dpr || 1,
            isMobile: !!profile.touch,
            hasTouch: !!profile.touch,
          }),
      reducedMotion: profile.reduced ? 'reduce' : 'no-preference',
      locale: settings.locale ?? 'en-US',
      timezoneId: settings.timezone ?? 'UTC',
      colorScheme: settings.scheme ?? 'light',
      offline,
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      bypassCSP: false,
      ignoreHTTPSErrors: false,
      javaScriptEnabled: true,
      userAgent: settings.ua,
      ...(options.videoDir
        ? { recordVideo: { dir: options.videoDir, size: { width: profile.width, height: profile.height } } }
        : {}),
    }),
    'context',
  )
  const errors = [],
    navigations = []
  const redirectDocument = (route, to) => {
    const safe = JSON.stringify(to).replaceAll('<', '\\u003c')
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      body:
        '<!doctype html><meta name="referrer" content="no-referrer"><script>location.replace(' +
        safe +
        '+location.hash)</script>',
    })
  }
  let primary
  await context.addInitScript(protect, { origin: settings.origin, mirror: MIRROR, local })
  let videoHints = []
  if (local && options.interactive && options.stabilizeAnchors) {
    videoHints = await layoutHints(archive)
    if (videoHints.length) await context.addInitScript(reserveVideoSpace, videoHints)
    await context.addInitScript(stabilizeAnchors, { origin: settings.origin })
  }
  await context.routeWebSocket('**/*', async (ws) => {
    archive.deny(ws.url(), 'websocket', 'browser', 'active endpoint')
    await ws.close()
  })
  context.on('page', (page) => {
    if (primary && page !== primary) page.close().catch(() => {})
    page.on('dialog', (d) => d.dismiss().catch(() => {}))
    page.on('download', (d) => d.cancel().catch(() => {}))
  })
  // Nothing calls route.continue or route.fallback. Only the source reader can make
  // HTTPS requests, with its own allowlist and no browser credentials or POST bodies.
  await context.route('**/*', async (route) => {
    const req = route.request()
    const type = req.resourceType()
    let raw = req.url()
    try {
      if (local) raw = sourceURL(raw, settings.origin)
    } catch {}
    const url = canonical(raw)
    const abort = async (reason) => {
      if (reason) archive.deny(raw, type, 'browser', reason)
      await route.abort('blockedbyclient').catch(() => {})
    }
    archive.inflight++
    archive.since = Date.now()
    try {
      if (!url || !['GET', 'HEAD'].includes(req.method())) return await abort('unsafe method')
      if (type === 'document') {
        let frame
        try {
          frame = req.frame()
        } catch {}
        if (frame && (frame.parentFrame() || (primary && frame.page() !== primary)))
          return await abort('embedded document')
        if (
          archive.mode === 'source' &&
          !archive.visited.has(url) &&
          !archive.candidates.has(url) &&
          !settings.routes.includes(url) &&
          !req.redirectedFrom()
        )
          return await abort('unselected navigation')
      }
      if (
        ['serviceworker', 'sharedworker', 'worker', 'iframe', 'object', 'embed'].includes(
          req.headers()['sec-fetch-dest'],
        )
      )
        return await abort('active endpoint')
      if (
        type === 'document' &&
        local &&
        new URL(raw).origin === settings.origin &&
        new URL(req.url()).origin === settings.origin
      ) {
        const issue = policy(url, type, settings)
        if (issue) return await abort(issue)
        return await redirectDocument(route, localURL(raw, settings.origin))
      }
      const entry = await archive.resolve(url, type, 'browser', req.headers().accept)
      if (!entry) return await abort()
      // Chromium may follow a synthetic 30x outside Playwright's route handler.
      // Follow gated asset redirects ourselves and navigate document aliases explicitly.
      if (entry.url !== url && type === 'document') {
        archive.candidates.add(entry.url)
        return await redirectDocument(route, local ? localURL(entry.url, settings.origin) : entry.url)
      }
      const body = await archive.body(entry)
      const response = responseFor(entry, body, req.headers().range)
      if (req.method() === 'HEAD') response.body = Buffer.alloc(0)
      if (local && response.headers['access-control-allow-origin'] === settings.origin)
        response.headers['access-control-allow-origin'] = MIRROR
      // An absolute fetch to the page's own origin was same-origin on the
      // source. The virtual hostname adds a CORS boundary on replay. Only
      // adapt already archived first-party bytes for this isolated window.
      if (
        local &&
        req.headers().origin === MIRROR &&
        new URL(req.url()).origin === settings.origin &&
        new URL(entry.url).origin === settings.origin &&
        !response.headers['access-control-allow-origin']
      ) {
        response.headers['access-control-allow-origin'] = MIRROR
      }
      if (response.status === 416) archive.log(url, type, 'browser', 'invalid range', 416)
      await route.fulfill(response)
    } catch (error) {
      if (!/closed|aborted|Target page|has been handled|canceled/i.test(error.message))
        errors.push({ type: 'interception', url: displayURL(raw), message: safeMessage(error.message) })
      await abort()
    } finally {
      archive.inflight--
      archive.since = Date.now()
    }
  })
  const page = (primary = await ready(context.newPage(), 'page').catch((error) => {
    context.close().catch(() => {})
    throw error
  }))
  page.setDefaultTimeout(3500)
  page.on('requestfailed', (req) => {
    const reason = req.failure()?.errorText || ''
    if (/BLOCKED_BY_CLIENT|ERR_ABORTED/.test(reason)) return
    if (errors.length < 80)
      errors.push({ type: 'request', url: displayURL(req.url()), message: safeMessage(reason) })
  })
  page.on('pageerror', (error) => {
    if (errors.length < 80) errors.push({ type: 'page', message: safeMessage(error.message) })
  })
  page.on('console', (msg) => {
    if (
      msg.type() === 'error' &&
      !/net::ERR_BLOCKED_BY_CLIENT|net::ERR_ABORTED|Failed to load resource: net::ERR_FAILED/.test(
        msg.text(),
      ) &&
      errors.length < 80
    )
      errors.push({ type: 'console', message: safeMessage(msg.text()) })
  })
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations.push(displayURL(frame.url()))
  })
  const aligned = !!options.fixed && settings.clockMode === 'aligned-v2'
  if (options.fixed) {
    if (aligned) {
      // pauseAt installs the clock in a single operation. Installing, then
      // pausing, gives every new document a different RAF phase. Chromium's
      // document timeline also advances separately while resources load.
      const cdp = await context.newCDPSession(page)
      if (settings.paintSync) {
        const state = { cdp, turns: 0, world: null }
        renderers.set(page, state)
        page.on('framenavigated', (frame) => {
          if (frame === page.mainFrame()) state.world = null
        })
      }
      await cdp.send('Animation.enable')
      await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 })
      // Attaching another Chromium session can replace the main session's
      // network emulation on navigation. Apply the same offline policy on
      // both sessions. The deny-by-default route stays in place throughout.
      if (offline)
        await cdp.send('Network.emulateNetworkConditions', {
          offline: true,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        })
    } else await page.clock.install({ time: new Date(settings.epoch - 10000) })
    await page.clock.pauseAt(new Date(settings.epoch))
  }
  if (!options.interactive)
    await page.addInitScript(observeMotion, {
      fixed: !!options.fixed,
      aligned,
      watch: settings.watch,
      maxFrames: settings.maxFrames,
      epoch: settings.epoch,
    })
  const goto = async (url) => {
    const destination = await archive.resolve(
      canonical(url),
      'document',
      'navigation',
      'text/html,application/xhtml+xml,*/*;q=0.8',
    )
    if (!destination) throw Error('No captured document for ' + displayURL(url))
    archive.candidates.add(destination.url)
    const address = local ? localURL(destination.url, settings.origin) : destination.url
    await page.goto(address + new URL(url).hash, { waitUntil: 'domcontentloaded', timeout: 50000 })
    await quiet(archive, options.fixed ? 130 : 300, 30000)
  }
  return {
    context,
    page,
    errors,
    navigations,
    goto,
    videoHints: videoHints.length,
    paintTurns: () => renderers.get(page)?.turns,
    close: () => context.close(),
  }
}

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export async function quiet(archive, gap = 180, limit = 10000) {
  const begin = Date.now()
  while (Date.now() - begin < limit && (archive.inflight || Date.now() - archive.since < gap)) await delay(45)
  return archive.inflight === 0
}
