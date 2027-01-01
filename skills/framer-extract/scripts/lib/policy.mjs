import ipaddr from 'ipaddr.js'
import { lookup } from 'node:dns/promises'

export const MIRROR = 'https://mirror.localhost'
const assetHosts = [
  'framerusercontent.com',
  'framerstatic.com',
  'framer.website',
  'fonts.gstatic.com',
  'fonts.googleapis.com',
  'fonts.bunny.net',
  'api.fontshare.com',
  'cdn.fontshare.com',
  'images.unsplash.com',
]
const blockedHosts =
  /(^|\.)(events\.framer\.com|analytics\.framer\.com|googletagmanager\.com|google-analytics\.com|googleadservices\.com|doubleclick\.net|connect\.facebook\.net|facebook\.com|sentry\.io|segment\.io|segment\.com|mixpanel\.com|amplitude\.com|clarity\.ms|hotjar\.com|plausible\.io|posthog\.com|cloudflareinsights\.com|analytics\.google\.com|bat\.bing\.com|static\.ads-twitter\.com|snap\.licdn\.com|analytics\.tiktok\.com|fullstory\.com|vercel-insights\.com|stats\.g\.doubleclick\.net)$/i
const sensitive =
  /(?:^|[-_.])(api[-_]?key|oauth|auth|authorization|bearer|password|passwd|secret|signature|sig|session(?:id)?|jwt|token|credential|key|policy|code|accesskeyid|email|csrf|nonce)(?:$|[-_.])/i
const actionPath =
  /(^|\/)(?:sign[-_]?out|log[-_]?out|logout|log[-_]?in|sign[-_]?in|admin|delete|remove|unsubscribe|subscribe|activate|authenticate|purchase|pay|checkout|api|cart|oauth|confirm|verify|callback|submit|password|reset|invite|webhook)(?:[/.?_-]|$)/i
const trackingPath =
  /(^|\/)(?:analytics|telemetry|tracking|track|beacon|collect|gtag|pixel|stats|insights|pageview|gtm|matomo|metrics|plausible|umami)(?:[/?._-]|$)/i
const publicData =
  /\.(?:json|lottie|wasm|webmanifest|bin|csv|xml|txt|fram(?:er(?:cms)?)?|vtt|m?js|css|svg|mp[34]|webm|png|jpe?g|gif|webp|avif|woff2?|ttf|otf|hdr|exr|gltf|glb|riv|splinecode|webmanifest|pdf|ico|m4[av]|mov|ogg|wav)$/i

export function canonical(raw, base) {
  try {
    const u = new URL(raw, base)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.href.length > 5000) return null
    u.hash = ''
    return u.href
  } catch {
    return null
  }
}

export function hasSensitiveParts(u) {
  if (u.username || u.password) return true
  for (const [key, value] of u.searchParams) {
    if (
      sensitive.test(key) ||
      /^(?:accessToken|apiKey|authToken|sessionToken|refreshToken|securityToken|x-amz-.*|x-goog-.*|cf_access.*)$/i.test(
        key,
      ) ||
      /^(?:Bearer\s+|eyJ[\w-]+\.[\w-]+\.)/i.test(value)
    )
      return true
  }
  return /(?:^|\/)(?:token|password|reset-password|secret|auth|magic-link|invite)\/[^/]+/i.test(u.pathname)
}

export function publicHost(host) {
  const h = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (ipaddr.isValid(h)) return ipaddr.process(h).range() === 'unicast'
  return (
    h.includes('.') &&
    !/(^|\.)(localhost|internal|local|home|lan|localdomain|test|invalid|onion|arpa)$/.test(h)
  )
}

// Pin each request to an address from the checked DNS response. No second lookup on connect.
export async function checkedLookup(host, options, done) {
  try {
    const addresses = await lookup(host, { all: true, verbatim: false })
    if (!addresses.length || !addresses.every((a) => publicHost(a.address))) throw Error('non-public address')
    if (options.all) done(null, addresses)
    else done(null, addresses[0].address, addresses[0].family)
  } catch (err) {
    done(err)
  }
}

export function policy(url, type, settings) {
  let u
  try {
    u = new URL(url)
  } catch {
    return 'invalid URL'
  }
  if (hasSensitiveParts(u)) return 'sensitive URL'
  if (u.protocol !== 'https:' || u.port || !publicHost(u.hostname)) return 'non-public or insecure'
  let path
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    return 'invalid path'
  }
  if (blockedHosts.test(u.hostname) || trackingPath.test(path)) return 'analytics'
  if (/(^|\.)framer\.com$/i.test(u.hostname) && /^\/(edit|forms?|api)(?:[/.]|$)/i.test(path))
    return 'editor or submission'
  if (
    actionPath.test(path) ||
    [...u.searchParams.keys()].some((k) =>
      /^(?:action|command|mutation|delete|logout|submit|subscribe)$/i.test(k),
    )
  )
    return 'possible side effect'
  if (type === 'document' || type === 'route') {
    if (u.origin !== settings.origin) return 'external route'
    if (publicData.test(path) || /\.(zip|exe|msi|dmg|pkg|tar|docx?|xlsx?|ics|vcf|rar|gz)$/i.test(path))
      return 'download'
    if (u.search && !settings.routes?.includes(u.href)) return 'unselected query route'
    return null
  }
  if (
    [
      'ping',
      'beacon',
      'eventsource',
      'websocket',
      'cspreport',
      'texttrack-live',
      'iframe',
      'worker',
    ].includes(type)
  )
    return 'active endpoint'
  if (
    u.origin !== settings.origin &&
    !settings.hosts.includes(u.hostname) &&
    !assetHosts.some(
      (h) => u.hostname === h || (h === 'framerusercontent.com' && u.hostname.endsWith('.' + h)),
    )
  )
    return 'host outside scope'
  if (
    ['xhr', 'fetch', 'other'].includes(type) &&
    !publicData.test(path) &&
    !/^\/(?:cms|images|assets|modules)\//.test(path)
  )
    return 'unrecognized data request'
  return null
}

export const expectedBlock = (reason) =>
  [
    'analytics',
    'editor or submission',
    'active endpoint',
    'external route',
    'download',
    'unsafe method',
    'possible side effect',
    'sensitive URL',
    'unselected query route',
  ].includes(reason)
export function displayURL(raw) {
  try {
    const u = new URL(raw)
    return !/^https?:$/.test(u.protocol)
      ? u.protocol
      : hasSensitiveParts(u)
        ? '[sensitive URL withheld]'
        : u.origin + u.pathname + u.search
  } catch {
    return '[invalid URL]'
  }
}
export function localURL(raw, origin) {
  const u = new URL(raw, origin)
  return u.origin === origin ? MIRROR + u.pathname + u.search + u.hash : raw
}
export function sourceURL(raw, origin) {
  const u = new URL(raw, origin)
  return u.origin === MIRROR ? origin + u.pathname + u.search + u.hash : raw
}
export function contentType(path) {
  const ext = path.split('.').pop().toLowerCase()
  return (
    {
      html: 'text/html',
      htm: 'text/html',
      js: 'text/javascript',
      mjs: 'text/javascript',
      css: 'text/css',
      json: 'application/json',
      webmanifest: 'application/manifest+json',
      woff: 'font/woff',
      woff2: 'font/woff2',
      ttf: 'font/ttf',
      otf: 'font/otf',
      svg: 'image/svg+xml',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      avif: 'image/avif',
      ico: 'image/x-icon',
      mp4: 'video/mp4',
      webm: 'video/webm',
      mov: 'video/quicktime',
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      vtt: 'text/vtt',
      wasm: 'application/wasm',
      pdf: 'application/pdf',
    }[ext] || 'application/octet-stream'
  )
}
