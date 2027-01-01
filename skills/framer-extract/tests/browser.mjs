// Generated fixture verifies code paths a particular public demo might not use.
// All data comes from a temporary, authorized static export. No live requests.
import { strict as assert } from 'node:assert'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { capture, verify } from '../scripts/framer.mjs'
import { Archive, readJSON, saveJSON } from '../scripts/lib/archive.mjs'
import { auditLinks, checkDestination } from '../scripts/lib/links.mjs'
import { launch, session } from '../scripts/lib/browser.mjs'
import { checkPlayback, reserveVideoSpace } from '../scripts/lib/media.mjs'

const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'framer-check-')))
const base = 'https://fixture.example.org'
const dir = path.join(tmp, 'archive'),
  source = path.join(tmp, 'export')
await fs.mkdir(source, { mode: 0o700 })
const files = {
  'index.html': `<!doctype html><html lang="en"><head><meta name="generator" content="Framer test fixture">
    <title>Fixture</title><link rel="stylesheet" href="style.css"><link rel="manifest" href="app.webmanifest">
    <link rel="icon" href="icon.svg"><script type="module" src="boot.mjs"></script>
    <script type="framer/appear">[{"mediaQuery":"(max-width: 600px)"}]</script></head>
    <body><main id="main" data-framer-hydrate-v2='{"breakpoints":[{"mediaQuery":"(min-width: 601px)"}]}'>
    <h1>Fixture</h1><button aria-expanded="false" id="toggle" aria-label="Open menu">Menu</button>
    <nav hidden><a href="./detail">Menu detail</a></nav><a id="next" href="detail">Continue</a><a href="#1">Last section</a>
    <div id="mark">Slide</div><div id="counter"></div><span id="rate">Motion</span><svg width="24" height="24"><circle r="9" cx="12" cy="12"/></svg>
    <form action="https://example.org/sent"><button type="submit" id="submit">Submit</button></form>
    <a id="outside" href="https://example.org/">Outside</a><div style="height:1450px"></div>
    <img width="40" height="40" loading="lazy" src="small.svg" srcset="small.svg?w=1 1x, small.svg?w=2 2x">
    <h2 id="1">Last section</h2><p id="lazy"></p></main></body></html>`,
  'detail.html': `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="generator" content="Framer test fixture"><title>Details</title><link rel="icon" href="icon.svg"></head>
    <body><h1>Sample CMS entry</h1><a href="/">Return home</a></body></html>`,
  'style.css': `@import "./fonts.css";@media(max-width:600px){h1{font-size:20px}}
  @keyframes slide {from{transform:translateX(0)}to{transform:translateX(30px)}}
  #mark{animation:slide .5s ease-in-out forwards}
  #next{transition:background-color .2s linear}
  #next:hover{background-color:rgb(20, 160, 150)}
  @media(prefers-reduced-motion:reduce){#mark{animation:none}}`,
  'fonts.css': 'body{font:16px system-ui} nav{padding:8px}',
  'boot.mjs': `import {title} from './name.mjs'
    document.querySelector('h1').textContent=title
    const menu=document.querySelector('nav'), button=document.querySelector('#toggle')
    function open(value){button.setAttribute('aria-expanded',String(value));menu.hidden=!value}
    button.onclick=()=>open(menu.hidden)
    window.onkeydown=e=>{if(e.key==='Escape')open(false)}
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.querySelector('h1').animate([{opacity:.2},{opacity:1}],{duration:360,easing:'ease-out',fill:'both'})
      const accelerated=document.getElementById('rate').animate([{opacity:0},{opacity:1}],{duration:1000,fill:'both'})
      accelerated.currentTime=80
      accelerated.playbackRate=2
      const begin=performance.now()
      requestAnimationFrame(()=>{
        const effect=document.getElementById('counter').animate([{opacity:0},{opacity:1}],{duration:640,fill:'both'})
        effect.startTime=begin
      })
      let n=0; function frame(){document.querySelector('#counter').style.transform='translateX('+(++n)+'px)';if(n<16)requestAnimationFrame(frame)}requestAnimationFrame(frame)
    }
    new IntersectionObserver(entries=>{if(entries[0].isIntersecting)import('./lazy.mjs').then(m=>document.querySelector('#lazy').textContent=m.message)}).observe(document.querySelector('#lazy'))
    navigator.sendBeacon('https://events.framer.com/anonymous','test')
    fetch('/post',{method:'POST',body:'not sent'}).catch(()=>{})
    fetch('/data.json').then(r=>r.json()).then(data=>document.querySelector('#counter').textContent=data.label)
    document.querySelector('form').addEventListener('submit',()=>document.body.dataset.submitted='yes')
    `,
  'name.mjs': "export const title='Hydrated fixture'",
  'lazy.mjs': "export const message='Lazy content reached'",
  'data.json': '{"label":"CMS record"}',
  'app.webmanifest': '{"icons":[{"src":"icon.svg","sizes":"40x40","type":"image/svg+xml"}]}',
  'small.svg':
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle r="12" cy="18" cx="18"/></svg>',
  'icon.svg':
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>',
}
for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(source, file), text)
const actions = path.join(tmp, 'actions.json')
await saveJSON(actions, [
  {
    path: '/detail',
    steps: [{ type: 'click', selector: 'a[href="/"]', expect: { path: '/', inViewport: 'h1' } }],
  },
])
const browser = await launch()
let success = false
try {
  const result = await capture(browser, base + '/', {
    out: dir,
    export: source,
    actions,
    sizes: '420x610',
    scheme: 'dark',
    locale: 'en-GB',
    timezone: 'Europe/London',
    dpr: '2',
    touch: true,
    pages: '2',
    times: '120,620',
    'action-times': '150,550',
    'timed-scroll': true,
    settle: '700',
    'scroll-delay': '90',
    watch: ['#counter'],
  })
  const m = await readJSON(path.join(dir, 'manifest.json'))
  const report = await readJSON(path.join(path.dirname(result.report), 'comparison.json'))
  assert.equal(result.errors, 0, JSON.stringify(report.failures))
  assert.equal(result.offlineMisses, 0)
  assert.equal(result.offlinePublicReads, 0)
  assert.ok(result.effectCheckpoints > 0)
  assert.ok(result.movingStyleCheckpoints > 0)
  assert.ok(result.matchedMovingStyles > 0)
  assert.ok(result.matchedEffects > 0)
  assert.ok(result.timedScrollSamples >= 4)
  assert.equal(result.alignedScrollPositions, result.timedScrollSamples)
  const layout = await readJSON(path.join(path.dirname(result.report), 'layout-comparison.json'))
  assert.equal(layout.summary.snapshots, 4)
  assert.ok(layout.summary.paired > 12)
  assert.equal(layout.summary.paired, layout.summary.typography)
  const pairedRun = '000-420x610-timed'
  for (const folder of [path.join(dir, 'source'), path.dirname(result.report)]) {
    const timed = await readJSON(path.join(folder, pairedRun, 'run.json'))
    assert.ok(timed.paintSync && timed.paintTurns > 0)
    assert.ok(timed.shots.every((s) => Array.isArray(s.scrollAfter) && s.scrollAfter.length === 2))
    assert.ok(
      timed.aligned &&
        timed.shots.every((s) => s.clockMs === s.fixedMs && s.epoch === s.timeline && s.documentTime === 0),
    )
    for (const ms of [120, 620]) {
      const frame = timed.shots.find((s) => s.name === 'time-' + ms)
      const effect = frame.effects.find((e) => e.selector === '#counter')
      assert.equal(effect.started, 0)
      assert.equal(effect.time, ms)
      assert.ok(Math.abs(effect.progress - ms / 640) < 0.0001)
      assert.ok(Math.abs(Number(effect.opacity) - ms / 640) < 0.0001)
    }
    const slide = timed.shots[0].effects.find((e) => e.selector === '#mark')
    const counterStyle = timed.shots[0].movingStyles.find((e) => e.selector === '#counter')
    assert.ok(counterStyle.transform.startsWith('matrix('))
    const bottom = timed.shots.find((s) => s.scrollSample === 'bottom')
    assert.ok(bottom.scroll[1] > 0)
    assert.equal(bottom.scroll[1], timed.plan[0].pathSamples.at(-1).y)
    assert.ok(Math.abs(bottom.scroll[1] + bottom.dimensions[1] - bottom.dimensions[3]) <= 1)
    assert.equal(timed.shots.find((s) => s.scrollSample === 'return').scroll[1], 0)
    const sped = timed.shots[0].effects.find((e) => e.selector === '#rate')
    assert.equal(sped.time, 320)
    assert.equal(sped.progress, 0.32)
    assert.equal(slide.time, 120)
    assert.ok(slide.progress > 0 && slide.progress < 1)
  }
  const defs = await readJSON(path.join(path.dirname(result.report), 'motion-comparison.json'))
  assert.equal(defs.summary.source, result.sourceAnimations)
  assert.deepEqual(result.motionDefinitions, defs.summary)
  assert.equal(defs.results.length, 4)
  assert.equal(report.frames.filter((f) => f.matchedClock && f.name.startsWith('time-')).length, 8)
  assert.ok(report.summary.timedActions >= 8)
  assert.ok(
    report.frames
      .filter((f) => f.name.endsWith('-navigate'))
      .every((f) => f.elapsed.every((t) => t > 0 && t < 5000)),
  )
  assert.ok(
    report.frames.some(
      (f) =>
        f.name.endsWith('-navigate-at-550') && f.actionMs === 550 && f.path === '/detail' && f.matchedClock,
    ),
  )
  assert.ok(
    report.frames.some(
      (f) =>
        f.name.endsWith('-navigate-at-1350') && f.actionMs === 1350 && f.path === '/detail' && f.matchedClock,
    ),
  )
  assert.equal(result.pages, 2)
  assert.ok(report.frames.every((f) => f.profile.dpr === 2 && f.profile.touch && f.pixels === 420 * 610 * 4))
  assert.equal(m.publicReads, 0)
  assert.ok(m.blocked.some((e) => e.reason === 'unsafe method'))
  assert.ok(m.resources.every((r) => r.url.startsWith(base)))
  assert.ok(m.resources.some((r) => r.url.endsWith('small.svg?w=2')))
  assert.ok(m.resources.some((r) => r.url.endsWith('lazy.mjs')))
  assert.ok(m.resources.some((r) => r.url.endsWith('app.webmanifest')))
  const walk = report.pairs.find((p) => p.id === '000-420x610-walk')
  assert.ok(walk.localActions.every((a) => a.ok))
  assert.equal(walk.localActions.filter((a) => a.type === 'click').length, 2)
  const normal = path.join(dir, 'source', walk.id)
  const loadGz = async (file) => JSON.parse(gunzipSync(await fs.readFile(file)))
  const motion = await loadGz(path.join(normal, 'motion-before-003.json.gz'))
  assert.ok(motion.animations.some((a) => a.keyframes?.length >= 2 && a.timing?.easing === 'ease-out'))
  assert.ok(motion.animations.some((a) => a.kind === 'CSSAnimation'))
  assert.ok(motion.changes.some((f) => f.entries.some((e) => e[1][0].includes('matrix'))))
  const reduced = await loadGz(
    path.join(dir, 'source', '000-420x610-reduce-walk', 'motion-before-003.json.gz'),
  )
  assert.ok(!reduced.animations.some((a) => a.kind === 'CSSAnimation'))
  const dom = await loadGz(path.join(normal, 'scrolled.json.gz'))
  assert.ok(dom.bodyText.includes('Lazy content reached'))
  assert.ok(dom.bodyText.includes('CMS record'))
  assert.ok(
    (await fs.readFile(path.join(normal, '003-menu.html.txt'), 'utf8')).includes('aria-expanded="true"'),
  )
  assert.ok(report.frames.some((f) => f.name.endsWith('-navigate') && f.path === '/detail'))
  const links = await auditLinks(browser, dir, { limit: 8 })
  assert.equal(links.status, 'sampled')
  assert.equal(links.attempted, 2)
  assert.equal(links.returned, 2)
  assert.equal(links.passed, 2)
  const anchors = await auditLinks(browser, dir, { limit: 8, anchors: true })
  assert.equal(anchors.attempted, 1)
  assert.equal(anchors.passed, 1)
  assert.equal(anchors.hashMatched, 1)
  assert.equal(anchors.moved, 1)
  assert.equal(anchors.offlinePublicReads, 0)
  assert.equal(anchors.offlineMisses, 0)
  // Use the very same bytes at both addresses with all outbound requests denied.
  // Only selected timed runs are repeated. Source evidence must be immutable.
  const before = await fs.readFile(path.join(dir, 'source', 'runs.json'))
  const replay = await verify(browser, dir, { route: '/', viewport: '420x610', 'timed-scroll': true })
  assert.ok(replay.timedScrollSamples >= 4)
  assert.equal(replay.timedScrollSamples, replay.alignedScrollPositions)
  assert.equal(replay.scope, 'offline resample')
  assert.equal(replay.testedPages, 1)
  assert.equal(replay.testedProfiles, 2)
  assert.equal(replay.errors, 0)
  assert.equal(replay.offlinePublicReads, 0)
  assert.equal(replay.offlineMisses, 0)
  assert.equal(replay.timed, replay.shots)
  assert.ok(replay.timed > 5)
  const check = path.dirname(replay.report)
  const left = await readJSON(path.join(check, 'origin', 'runs.json'))
  const right = await readJSON(path.join(check, 'runs.json'))
  for (const side of [left, right])
    assert.ok(side.every((r) => r.fixed && r.shots.every((s) => s.online === false)))
  assert.equal(new URL(left[0].navigations[0]).origin, base)
  assert.equal(new URL(right[0].navigations[0]).origin, 'https://mirror.localhost')
  assert.deepEqual(before, await fs.readFile(path.join(dir, 'source', 'runs.json')))
  assert.deepEqual(m, await readJSON(path.join(dir, 'manifest.json')))
  await assert.rejects(verify(browser, dir, { viewport: '933x700' }), /No saved timed runs/)
  await assert.rejects(verify(browser, dir, { route: 'https://example.net/' }), /captured route/)
  const local = await Archive.open(dir)
  await assert.rejects(
    session(browser, local, m.settings.profiles[0], { interactive: true, originalAddress: true }),
    /controlled offline session/,
  )
  local.entries.set(base + '/jump', {
    url: base + '/jump',
    roles: ['document'],
    status: 302,
    redirect: base + '/detail',
  })
  local.entries.set(base + '/logo', {
    url: base + '/logo',
    roles: ['image'],
    status: 302,
    redirect: base + '/icon.svg',
  })
  const b = await session(browser, local, { width: 420, height: 610, reduced: false }, { interactive: true })
  try {
    await b.goto(base + '/')
    assert.deepEqual(
      await b.page.evaluate(() => [
        matchMedia('(prefers-color-scheme: dark)').matches,
        navigator.language,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      ]),
      [true, 'en-GB', 'Europe/London'],
    )
    await b.page.locator('#submit').click()
    await b.page.locator('#outside').click()
    await b.page.evaluate(() => {
      HTMLFormElement.prototype.submit.call(document.forms[0])
      document.forms[0].requestSubmit()
      window.open('https://example.org/')
      window.print()
      navigator.geolocation.getCurrentPosition(() => {})
      navigator.sendBeacon('https://example.org/', 'x')
    })
    const state = await b.page.evaluate(() => ({
      submits: document.body.dataset.submitted,
      blocks: window.__framerBlocked,
      online: navigator.onLine,
      url: location.href,
    }))
    assert.equal(state.online, false)
    assert.equal(state.url, 'https://mirror.localhost/')
    assert.equal(state.submits, undefined)
    const absolute = await b.page.evaluate(async (url) => {
      const result = await fetch(url)
      return (await result.json()).label
    }, base + '/data.json')
    assert.equal(absolute, 'CMS record')
    for (const reason of [
      'form',
      'form button',
      'external link or action',
      'popup',
      'beacon',
      'print',
      'location',
    ])
      assert.ok(state.blocks.includes(reason), reason)
    await b.page.evaluate(() => fetch('/unknown.json').catch(() => {}))
    assert.equal(local.failed.get(base + '/unknown.json').reason, 'absent from archive')
    assert.equal(local.publicReads, 0)
    assert.equal(
      await b.page.evaluate(async () => {
        const img = new Image()
        img.src = '/logo'
        await img.decode()
        return img.naturalWidth
      }),
      40,
    )
    await b.page.locator('#next').click()
    await b.page.waitForURL('https://mirror.localhost/detail')
    assert.equal(await b.page.locator('h1').textContent(), 'Sample CMS entry')
    await b.goto(base + '/#main')
    assert.equal(b.page.url(), 'https://mirror.localhost/#main')
    await b.goto(base + '/jump')
    assert.equal(b.page.url(), 'https://mirror.localhost/detail')
    // The URL and common header can settle while the previous page is still visible.
    await b.page.evaluate(() => {
      history.pushState({}, '', '/')
      document.body.innerText = 'Shared heading Previous'
      setTimeout(() => {
        document.title = 'Fixture'
        document.body.innerText = 'Shared heading New destination'
      }, 720)
    })
    const change = await checkDestination(
      b.page,
      local,
      base + '/',
      { title: 'Fixture', heading: 'Shared heading', text: 'Shared heading New destination' },
      { text: 'Shared heading Previous' },
    )
    assert.equal(change.first.matches, false)
    assert.equal(change.confirmed, true)
    assert.ok(change.samples > 2)
    assert.equal(change.visibleWordCoverage, 100)
  } finally {
    await b.close()
  }
  const assisted = await session(
    browser,
    local,
    { width: 420, height: 610, reduced: false },
    { interactive: true, stabilizeAnchors: true },
  )
  try {
    await assisted.goto(base + '/')
    await assisted.page.evaluate(reserveVideoSpace, [{ src: '/clip.mp4', width: 1280, height: 720 }])
    const heights = await assisted.page.evaluate(() => {
      const clip = document.createElement('video')
      clip.preload = 'none'
      clip.src = '/clip.mp4'
      clip.style.width = '320px'
      document.body.append(clip)
      const initial = clip.offsetHeight
      clip.style.width = '160px'
      const narrow = clip.offsetHeight
      clip.style.aspectRatio = '1 / 1'
      const authored = clip.offsetHeight
      clip.remove()
      return [initial, narrow, authored]
    })
    assert.deepEqual(heights, [180, 90, 160])
    // Real browser video frames from a silent, generated canvas stream.
    // A second clip stays deliberately paused throughout the observation.
    await assisted.page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const ctx = canvas.getContext('2d')
      let n = 0
      const timer = setInterval(() => {
        ctx.fillStyle = ++n % 2 ? '#467' : '#dec'
        ctx.fillRect(0, 0, 64, 64)
      }, 40)
      const stream = canvas.captureStream(20)
      document.body.innerHTML =
        '<video muted playsinline></video><video muted playsinline></video><video hidden></video>'
      const [active, paused] = document.querySelectorAll('video')
      active.srcObject = paused.srcObject = stream
      window.endStream = () => {
        clearInterval(timer)
        for (const track of stream.getTracks()) track.stop()
      }
      await active.play()
    })
    const videoTest = await checkPlayback(assisted.page)
    assert.equal(videoTest.advancing, 1)
    assert.deepEqual(
      videoTest.results.map((v) => v.state),
      ['advancing', 'paused', 'hidden'],
    )
    assert.ok(videoTest.results[0].last.mediaTime > videoTest.results[0].first.mediaTime)
    assert.deepEqual(
      await assisted.page.evaluate(() => {
        window.endStream()
        return [...document.querySelectorAll('video')].slice(0, 2).map((v) => v.muted)
      }),
      [true, true],
    )
    await assisted.page.evaluate(() => {
      document.documentElement.style.overflowAnchor = 'none'
      document.body.innerHTML =
        '<a id="section" href="#2">Section</a><div id="before" style="height:1100px"></div><div id="2" style="height:850px">Target</div>'
      document.getElementById('section').onclick = () => {
        setTimeout(() => {
          const previous = document.getElementById('before')
          previous.style.height = '1900px'
          previous.dispatchEvent(new Event('resize'))
        }, 90)
      }
    })
    await assisted.page.locator('#section').click()
    await assisted.page.waitForFunction(() => window.__framerAnchorMoves.length === 1, undefined, {
      timeout: 2200,
    })
    const shift = await assisted.page.evaluate(() => ({
      move: window.__framerAnchorMoves[0],
      top: document.getElementById('2').getBoundingClientRect().top,
    }))
    assert.equal(shift.move.shift, 800)
    assert.ok(Math.abs(shift.top) <= 1)
    await assisted.page.evaluate(() => {
      window.scrollTo(0, 0)
      document.getElementById('before').style.height = '1100px'
      document.getElementById('section').click()
      window.dispatchEvent(new Event('wheel'))
    })
    await assisted.page.waitForTimeout(550)
    assert.equal(await assisted.page.evaluate(() => window.__framerAnchorMoves.length), 1)
  } finally {
    await assisted.close()
  }
  const flexible = await session(
    browser,
    local,
    { width: 420, height: 610, reduced: false },
    { interactive: true, fitWindow: true },
  )
  try {
    await flexible.goto(base + '/')
    assert.equal(flexible.page.viewportSize(), null)
    await flexible.page.setViewportSize({ width: 550, height: 690 })
    assert.equal(await flexible.page.locator('h1').evaluate((el) => getComputedStyle(el).fontSize), '20px')
    await flexible.page.setViewportSize({ width: 760, height: 690 })
    assert.notEqual(await flexible.page.locator('h1').evaluate((el) => getComputedStyle(el).fontSize), '20px')
    assert.equal(await flexible.page.evaluate(() => navigator.onLine), false)
  } finally {
    await flexible.close()
  }
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 },
  })
  try {
    const page = await context.newPage()
    await page.goto((await import('node:url')).pathToFileURL(result.report).href)
    await page.waitForSelector('#choose option', { state: 'attached', timeout: 2500 })
    await page.click('#next')
    const state = await page.evaluate(() => ({
      index: document.querySelector('#choose').selectedIndex,
      overflow: document.documentElement.scrollWidth > innerWidth,
      loaded: document.querySelector('#left').complete,
    }))
    assert.equal(state.index, 1)
    assert.equal(state.overflow, false)
    await page.waitForFunction(() => document.querySelector('#left').naturalWidth > 0)
    await page.click('#timed')
    assert.equal(await page.locator('#choose option').count(), result.timed)
    await page.click('#worst')
    const worst = report.frames
      .filter((f) => f.matchedClock)
      .sort(
        (a, b) =>
          b.changed / b.pixels - a.changed / a.pixels ||
          b.nonIdentical / b.pixels - a.nonIdentical / a.pixels,
      )[0]
    assert.ok(
      (await page.locator('#choose option').first().textContent()).endsWith(worst.id + ' / ' + worst.name),
    )
    assert.ok((await page.locator('#measure').textContent()).includes('channel threshold'))
    await page.click('#worst')
    await page.click('#timed')
    assert.equal(await page.locator('#choose option').count(), result.shots)
  } finally {
    await context.close()
  }
  console.log(
    'Browser fixture passed. Local export, CMS, imports, menu, touch, DPR 2, links, anchors, layout correction, reduced motion, actions, guards, offline miss, resize and report verified.',
  )
  success = true
} finally {
  await browser.close()
  if (success && !process.env.KEEP_FRAMER_FIXTURE) await fs.rm(tmp, { recursive: true, force: true })
  else console.log('Fixture evidence', tmp)
}
