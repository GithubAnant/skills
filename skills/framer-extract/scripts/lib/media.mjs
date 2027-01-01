import fs from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { canonical, displayURL, hasSensitiveParts } from './policy.mjs'

// Observe the original player's behavior under normal time. A decoded poster,
// a successful range request or a ticking currentTime is insufficient evidence.
// Never call play(), change the mute state or seek in this walk.
async function watchClip(video) {
  if (video.getClientRects().length) video.scrollIntoView({ block: 'center', behavior: 'instant' })
  await new Promise((resolve) => setTimeout(resolve, 220))
  const visible = () => {
    const r = video.getBoundingClientRect()
    return (
      video.isConnected &&
      r.height > 0 &&
      r.width > 0 &&
      r.top < innerHeight &&
      r.bottom > 0 &&
      r.left < innerWidth &&
      r.right > 0 &&
      video.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
  }
  let first,
    last,
    src,
    count = 0
  const resource = () => video.currentSrc || video.srcObject
  const progressed = () =>
    first &&
    last &&
    last.at - first.at >= 240 &&
    first.mediaTime !== last.mediaTime &&
    last.presentedFrames > first.presentedFrames
  if (video.isConnected && video.getClientRects().length && video.requestVideoFrameCallback) {
    await new Promise((resolve) => {
      let handle
      const finish = () => {
        clearTimeout(timer)
        video.cancelVideoFrameCallback(handle)
        resolve()
      }
      const timer = setTimeout(finish, 1800)
      const onFrame = (now, meta) => {
        const address = resource()
        const playing = address && !video.paused && !video.seeking && visible()
        if (address !== src || !playing) {
          first = last = undefined
          count = 0
        }
        src = address
        if (playing) {
          last = { at: now, mediaTime: meta.mediaTime, presentedFrames: meta.presentedFrames }
          first ??= last
          count++
          if (progressed()) return finish()
        }
        handle = video.requestVideoFrameCallback(onFrame)
      }
      handle = video.requestVideoFrameCallback(onFrame)
    })
  }
  const displayed = visible()
  const moving = src === resource() && !video.paused && !video.seeking && progressed()
  return {
    src: video.currentSrc || video.src,
    state: video.error
      ? 'error'
      : !video.isConnected
        ? 'removed'
        : !displayed
          ? 'hidden'
          : moving
            ? 'advancing'
            : video.ended
              ? 'ended'
              : video.paused
                ? 'paused'
                : 'unconfirmed',
    intrinsic: [video.videoWidth, video.videoHeight],
    ready: video.readyState,
    autoplay: video.autoplay,
    loop: video.loop,
    playbackRate: video.playbackRate,
    callbacks: count,
    first,
    last,
  }
}

export async function checkPlayback(page) {
  if (await page.evaluate(() => navigator.onLine)) throw Error('Playback checks require an offline session')
  const clips = await page.locator('video').elementHandles()
  const results = []
  try {
    for (const clip of clips.slice(0, 40)) {
      let timer
      const result = await Promise.race([
        clip.evaluate(watchClip),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Video observation timed out')), 5500)
        }),
      ]).finally(() => clearTimeout(timer))
      results.push({ ...result, src: result.src ? displayURL(result.src) : null })
    }
  } finally {
    await Promise.all(clips.map((item) => item.dispose()))
  }
  if (await page.evaluate(() => navigator.onLine)) throw Error('Offline emulation changed during playback')
  const advancing = results.filter((v) => v.state === 'advancing').length
  const errors = results.filter((v) => v.state === 'error').length
  const finalCount = await page.locator('video').count()
  return {
    found: clips.length,
    finalCount,
    checked: results.length,
    capped: clips.length - results.length,
    advancing,
    errors,
    status: errors
      ? 'incomplete'
      : advancing && advancing === clips.length && finalCount === clips.length
        ? 'sampled'
        : 'review',
    results,
  }
}

// A video with preload=none can initially occupy 150 CSS px, regardless
// of its actual aspect ratio. Learn the ratio only from decoded frames of
// that exact resource. Ignore posters, unknown sizes and changing dimensions.
export function observeVideos(index, { media, base }) {
  for (const item of media || []) {
    if (item.tag !== 'video' || item.poster || !item.src || !item.intrinsic) continue
    if (!/^(https:\/\/|\/(?!\/))/i.test(item.src)) continue
    const url = canonical(item.src, base)
    if (!url || hasSensitiveParts(new URL(url)) || item.src.length > 2048) continue
    if (item.currentSrc && canonical(item.currentSrc, base) !== url) continue
    const info = index.get(url) || { pending: false, sources: [] }
    index.set(url, info)
    if (!info.sources.includes(item.src)) info.sources.push(item.src)
    const [w, h] = item.intrinsic
    if (w === 0 && h === 0 && item.ready === 0) info.pending = true
    if (![w, h].every((v) => Number.isSafeInteger(v) && v > 0 && v <= 32768)) continue
    if (info.width && info.width * h !== info.height * w) info.conflict = true
    info.width = w
    info.height = h
  }
}

export function videoHints(index, entries) {
  const hints = []
  for (const [url, item] of index) {
    if (!item.pending || !item.width || item.conflict || !entries.has(url)) continue
    for (const src of item.sources) hints.push({ url, src, width: item.width, height: item.height })
  }
  return hints
}

// Older captures kept the same measurements inside the DOM snapshots.
// Read these once per archive, without changing any existing evidence.
async function fromSnapshots(archive) {
  const index = new Map()
  const root = path.join(archive.dir, 'source')
  const dirs = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  for (const dir of dirs) {
    if (!dir.isDirectory() || !/^\d{3}-\d+x\d+(?:-reduce)?-walk$/.test(dir.name)) continue
    for (const stem of ['hydrated', 'scrolled']) {
      const file = path.join(root, dir.name, stem + '.json.gz')
      if ((await fs.realpath(file).catch(() => null)) !== file) continue
      const data = gunzipSync(await fs.readFile(file), { maxOutputLength: 32 * 1024 * 1024 })
      observeVideos(index, JSON.parse(data))
    }
  }
  return videoHints(index, archive.entries)
}

export async function layoutHints(archive) {
  archive.videoHints ??= await fromSnapshots(archive)
  return archive.videoHints.filter(
    ({ url, src, width, height }) =>
      typeof src === 'string' &&
      src.length <= 2048 &&
      archive.entries.has(url) &&
      canonical(src, archive.settings.origin) === url &&
      [width, height].every((v) => Number.isSafeInteger(v) && v > 0 && v <= 32768),
  )
}

// Only installed for explicitly assisted interactive replay. CSS "auto"
// hands sizing back to the video once metadata arrives. Zero specificity,
// in the earliest layer, keeps the site's own dimensions in control.
export function reserveVideoSpace(hints) {
  if (!hints.length) return
  const sheet = new CSSStyleSheet()
  const rules = hints.map(
    ({ src, width, height }) =>
      ':where(video[src="' +
      CSS.escape(src) +
      '"]:not([width],[height],[poster]))' +
      '{aspect-ratio:auto ' +
      width +
      '/' +
      height +
      '}',
  )
  sheet.replaceSync('@layer {' + rules.join('\n') + '}')
  document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets]
}
