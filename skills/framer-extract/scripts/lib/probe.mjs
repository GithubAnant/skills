// These functions run in an ephemeral, untrusted page. Keep them independent of Node.
export function protect({ origin, mirror, local }) {
  const stop = (event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const replace = (obj, key, value) => {
    try {
      Object.defineProperty(obj, key, { value, writable: false, configurable: false })
    } catch {}
  }
  const denied = []
  const count = (name) => {
    if (denied.length < 100) denied.push(name)
  }
  replace(window, '__framerBlocked', denied)
  addEventListener(
    'submit',
    (e) => {
      count('form')
      stop(e)
    },
    true,
  )
  for (const key of ['submit', 'requestSubmit']) replace(HTMLFormElement.prototype, key, () => count('form'))
  for (const event of ['click', 'auxclick'])
    addEventListener(
      event,
      (e) => {
        const el = e.composedPath().find((node) => node?.matches?.('a[href],area[href],button,input'))
        if (!el) return
        if (el.form && ['submit', 'image'].includes(el.type)) {
          count('form button')
          stop(e)
          return
        }
        const href = el.getAttribute('href')
        if (href == null) return
        try {
          const link = new URL(href, document.baseURI)
          if (
            ![origin, mirror].includes(link.origin) ||
            !['http:', 'https:'].includes(link.protocol) ||
            link.username ||
            link.password ||
            el.hasAttribute('download') ||
            e.type !== 'click' ||
            /(?:^|\/)(?:log[-_]?out|sign[-_]?out|delete|unsubscribe|purchase|checkout|submit|pay|admin|api)(?:[/.?_-]|$)/i.test(
              link.pathname,
            )
          ) {
            count('external link or action')
            stop(e)
            return
          }
          if (local && link.origin === origin)
            el.setAttribute('href', mirror + link.pathname + link.search + link.hash)
          if (el.getAttribute('target') && el.getAttribute('target') !== '_self')
            el.setAttribute('target', '_self')
          el.removeAttribute('ping')
        } catch {
          count('invalid link')
          stop(e)
        }
      },
      true,
    )
  replace(window, 'open', () => {
    count('popup')
    return null
  })
  replace(Navigator.prototype, 'sendBeacon', () => {
    count('beacon')
    return false
  })
  for (const key of [
    'RTCPeerConnection',
    'webkitRTCPeerConnection',
    'WebTransport',
    'PaymentRequest',
    'EventSource',
    'Worker',
    'SharedWorker',
    'WebSocket',
  ]) {
    replace(
      window,
      key,
      class Disabled {
        constructor() {
          count(key)
          throw new DOMException('Disabled during local extraction', 'NotAllowedError')
        }
      },
    )
  }
  for (const key of ['share', 'registerProtocolHandler'])
    replace(navigator, key, () => {
      count(key)
      return Promise.resolve()
    })
  if (navigator.clipboard)
    for (const key of ['write', 'writeText', 'read', 'readText'])
      replace(navigator.clipboard, key, async () => {
        count('clipboard')
        return key === 'readText' ? '' : undefined
      })
  replace(Document.prototype, 'execCommand', () => false)
  replace(Navigator.prototype, 'vibrate', () => false)
  replace(window, 'print', () => count('print'))
  if (window.Notification)
    replace(Notification, 'requestPermission', async () => {
      count('notifications')
      return 'denied'
    })
  const reject = (name) => async () => {
    count(name)
    throw new DOMException('Disabled during local extraction', 'NotAllowedError')
  }
  for (const [device, methods] of [
    [navigator.mediaDevices, ['getUserMedia', 'getDisplayMedia', 'enumerateDevices']],
    [navigator.credentials, ['get', 'create', 'store']],
    [navigator.bluetooth, ['requestDevice']],
    [navigator.usb, ['requestDevice']],
    [navigator.serial, ['requestPort']],
    [navigator.hid, ['requestDevice']],
  ])
    if (device) for (const name of methods) replace(device, name, reject(name))
  if (navigator.geolocation)
    for (const name of ['getCurrentPosition', 'watchPosition'])
      replace(navigator.geolocation, name, (_, bad) => {
        count('location')
        if (typeof bad === 'function') queueMicrotask(() => bad({ code: 1, message: 'Location unavailable' }))
        return 0
      })
  for (const item of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker'])
    replace(window, item, async () => {
      throw new DOMException('Disabled', 'AbortError')
    })
}

export function observeMotion({ fixed, aligned, watch, maxFrames, epoch }) {
  const now = () => (fixed ? Date.now() - epoch : Math.round(performance.now() * 100) / 100)
  const start = fixed ? 0 : now()
  let mark = 'entry'
  let frameCount = 0,
    dropped = 0,
    counter = 0
  const ids = new WeakMap(),
    known = new WeakMap(),
    last = new WeakMap()
  const watched = new Set()
  const changing = new WeakSet()
  const motionColumns = [0, 1, 2, 3, 10, 11, 12]
  const animations = [],
    changes = [],
    milestones = [],
    targets = {}
  const label = (node) => {
    if (!(node instanceof Element)) return null
    if (!ids.has(node)) {
      const id = ++counter
      ids.set(node, id)
      const pieces = []
      for (let n = node; n && pieces.length < 8; n = n.parentElement) {
        if (n.id) {
          pieces.unshift('#' + CSS.escape(n.id))
          break
        }
        let index = 1
        for (let p = n.previousElementSibling; p; p = p.previousElementSibling)
          if (p.localName === n.localName) index++
        pieces.unshift(n.localName + ':nth-of-type(' + index + ')')
      }
      targets[id] = {
        selector: pieces.join(' > '),
        name: node.getAttribute('data-framer-name'),
        class: node.getAttribute('class')?.slice(0, 120),
      }
    }
    return ids.get(node)
  }
  const track = (el) => {
    if (!(el instanceof Element)) return
    if (watched.size >= 60 && !watched.has(el)) watched.delete(watched.values().next().value)
    watched.add(el)
  }
  const finite = (obj) =>
    JSON.parse(
      JSON.stringify(obj, (_, value) =>
        typeof value === 'number' && !Number.isFinite(value) ? String(value) : value,
      ),
    )
  function register(a, reason) {
    if (known.has(a)) return known.get(a)
    const el = a.effect?.target
    const at = now()
    const record = {
      at,
      step: mark,
      target: label(el),
      reason,
      kind: a.constructor.name,
      name: a.animationName || a.transitionProperty || a.id || '',
      startTime: a.startTime,
      currentTime: a.currentTime,
      playbackRate: a.playbackRate,
      state: a.playState,
    }
    known.set(a, record)
    track(el)
    try {
      record.timing = finite(a.effect?.getTiming() || {})
      record.computed = finite(a.effect?.getComputedTiming() || {})
      record.keyframes = finite(a.effect?.getKeyframes() || [])
    } catch {
      record.unreadable = true
    }
    if (animations.length < 800) animations.push(record)
    else dropped++
    for (const type of ['finish', 'cancel', 'remove'])
      a.addEventListener(
        type,
        () => {
          record[type] = now()
        },
        { once: true },
      )
    if (aligned && a.timeline === document.timeline && a.playState === 'running') {
      record.seek = true
    } else if (fixed && !aligned && a.playState === 'running') {
      record.seek = true
      try {
        a.pause()
      } catch {}
    }
    return record
  }
  // Framer can set a shared startTime after an animation is constructed,
  // including a valid start at zero. Keep this distinct from the time at
  // which the browser first exposes the effect. Only controlled passes
  // freeze the compositor. Interactive and live sessions retain native time.
  const positions = new WeakMap()
  if (aligned) {
    const property = Object.getOwnPropertyDescriptor(Animation.prototype, 'startTime')
    Object.defineProperty(Animation.prototype, 'startTime', {
      ...property,
      set(value) {
        property.set.call(this, value)
        if (this.timeline !== document.timeline || !Number.isFinite(value)) return
        const r = register(this, 'startTime')
        r.requestedStart = value
        positions.set(this, { at: value, cursor: 0, rate: this.playbackRate })
      },
    })
  }
  function advanceEffect(a, r, t) {
    if (a.timeline !== document.timeline) return
    if (a.playState !== 'running' || !a.playbackRate) {
      positions.set(a, { at: t, cursor: Number(a.currentTime) || 0, rate: a.playbackRate })
      return
    }
    // A script may set playbackRate and currentTime immediately after
    // animate() returns. Read those values at the first controlled tick.
    let p = positions.get(a) || { at: r.at, cursor: Number(a.currentTime) || 0, rate: a.playbackRate }
    // Respect explicit seeks, pauses and speed changes made by the page.
    if (p.last != null && Math.abs(Number(a.currentTime) - p.last) > 0.01) {
      p = { at: t, cursor: Number(a.currentTime), rate: a.playbackRate }
    }
    if (p.rate !== a.playbackRate) {
      p = { at: p.tick ?? p.at, cursor: p.last ?? p.cursor, rate: a.playbackRate }
    }
    const value = p.cursor + (t - p.at) * p.rate
    const end = a.effect.getComputedTiming().endTime
    const done = p.rate > 0 ? value >= end : value <= 0
    a.currentTime = done ? (p.rate > 0 ? end : 0) : value
    if (done && Number.isFinite(end) && a.playState !== 'finished') a.finish()
    p.last = Number(a.currentTime)
    p.tick = t
    positions.set(a, p)
  }
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...args) {
    const a = Reflect.apply(animate, this, args)
    try {
      register(a, 'Element.animate')
    } catch {}
    return a
  }
  for (const type of [
    'animationstart',
    'transitionrun',
    'transitionstart',
    'pointerover',
    'focusin',
    'click',
  ]) {
    addEventListener(
      type,
      (event) => {
        track(event.target)
        if (milestones.length < 1200)
          milestones.push({
            at: now(),
            step: mark,
            type,
            scroll: type === 'click' ? [scrollX, scrollY] : undefined,
            target: label(event.target),
            name: event.animationName || event.propertyName,
          })
      },
      true,
    )
  }
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name]
    history[name] = function (...args) {
      const result = Reflect.apply(original, this, args)
      if (milestones.length < 1200)
        milestones.push({ at: now(), step: mark, type: name, path: location.pathname })
      return result
    }
  }
  const addTargets = () => {
    for (const s of watch)
      try {
        ;[...document.querySelectorAll(s)].slice(0, 12).forEach(track)
      } catch {}
    for (const el of [
      ...document.querySelectorAll(
        '[data-framer-appear-id],[data-framer-component-type], [style*="transform:"],h1,nav,button',
      ),
    ].slice(0, 22))
      track(el)
  }
  function syncEffects(t) {
    for (const a of document.getAnimations()) {
      const r = register(a, 'seek')
      try {
        advanceEffect(a, r, t)
      } catch {
        r.seekFailed = true
      }
    }
  }
  addEventListener('DOMContentLoaded', addTargets, { once: true })
  new MutationObserver((list) => {
    for (const m of list.slice(0, 80)) if (m.attributeName && m.target instanceof Element) track(m.target)
  }).observe(document, {
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'aria-expanded', 'data-framer-name'],
  })
  function sample(at) {
    if (frameCount >= maxFrames) {
      dropped++
      return
    }
    frameCount++
    const time = now()
    const entries = []
    if (aligned) syncEffects(time)
    else for (const a of document.getAnimations()) register(a, 'getAnimations')
    for (const node of watched) {
      if (!node.isConnected) {
        watched.delete(node)
        continue
      }
      const style = getComputedStyle(node)
      const r = node.getBoundingClientRect()
      const state = [
        style.transform,
        style.opacity,
        style.filter,
        style.clipPath,
        style.backgroundColor,
        style.color,
        +r.x.toFixed(2),
        +r.y.toFixed(2),
        +r.width.toFixed(2),
        +r.height.toFixed(2),
        style.translate,
        style.rotate,
        style.scale,
        style.borderRadius,
      ]
      const prev = last.get(node)
      if (!prev || prev.some((v, i) => v !== state[i])) {
        if (aligned && prev && motionColumns.some((i) => prev[i] !== state[i])) changing.add(node)
        entries.push([label(node), state])
        last.set(node, state)
      }
    }
    const previousScroll = changes.at(-1)?.scroll
    if (
      entries.length ||
      frameCount < 3 ||
      previousScroll?.[0] !== scrollX ||
      previousScroll?.[1] !== scrollY
    )
      changes.push({ at: time, raf: at, step: mark, scroll: [scrollX, scrollY], entries })
    requestAnimationFrame(sample)
  }
  requestAnimationFrame(sample)
  window.__framerMotion = {
    inputAt(step, type) {
      const event = { click: 'click', hover: 'pointerover', focus: 'focusin' }[type]
      const input = milestones.find((m) => m.step === step && m.type === event)
      return input ? performance.timeOrigin + input.at : null
    },
    mark(name, el) {
      mark = name
      addTargets()
      track(el)
      const at = now()
      milestones.push({ at, type: 'step', step: mark, path: location.pathname })
      return at
    },
    async seek(t) {
      if (!fixed) return
      if (aligned) return syncEffects(t)
      for (const a of document.getAnimations()) {
        const r = register(a, 'seek')
        if (!r.seek || a.playState === 'finished') continue
        try {
          a.pause()
          const age = Math.max(0, t - (r.at - start))
          const value =
            (r.reason === 'Element.animate' ? Number(r.currentTime) || 0 : 0) + age * r.playbackRate
          const end = a.effect.getComputedTiming().endTime
          a.currentTime = Math.min(value, end)
          if (value >= end && Number.isFinite(end)) a.finish()
        } catch {
          r.seekFailed = true
        }
      }
    },
    movingStyles() {
      if (!aligned) return
      const rows = []
      // A JavaScript spring can run without a native Animation object.
      // Read the actual current values at the shot, not the last RAF.
      for (const node of watched) {
        if (!changing.has(node) || !node.isConnected) continue
        const r = node.getBoundingClientRect()
        if (
          !r.width ||
          !r.height ||
          r.bottom <= 0 ||
          r.top >= innerHeight ||
          r.right <= 0 ||
          r.left >= innerWidth
        )
          continue
        const style = getComputedStyle(node)
        if (style.visibility === 'hidden') continue
        const { selector, name } = targets[label(node)]
        rows.push({
          selector,
          name,
          transform: style.transform,
          opacity: style.opacity,
          filter: style.filter,
          clipPath: style.clipPath,
          translate: style.translate,
          rotate: style.rotate,
          scale: style.scale,
        })
      }
      return rows
    },
    checkpoint() {
      if (!aligned) return
      const rows = []
      for (const a of document.getAnimations()) {
        const r = register(a, 'checkpoint')
        const target = targets[r.target]
        if (!target || !a.effect?.target || a.timeline !== document.timeline) continue
        const css = getComputedStyle(a.effect.target)
        const n = a.effect.getComputedTiming().progress
        rows.push({
          selector: target.selector,
          name: target.name,
          effect: r.name,
          kind: r.kind,
          started: r.requestedStart ?? r.at,
          state: a.playState,
          time: a.currentTime == null ? null : +a.currentTime.toFixed(3),
          progress: n == null ? null : +n.toFixed(6),
          opacity: css.opacity,
          transform: css.transform,
        })
      }
      return rows
    },
    collect() {
      return {
        fixed,
        aligned,
        start,
        end: now(),
        frameCount,
        maxFrames,
        dropped,
        targets,
        animations,
        milestones,
        columns: [
          'transform',
          'opacity',
          'filter',
          'clipPath',
          'backgroundColor',
          'color',
          'x',
          'y',
          'width',
          'height',
          'translate',
          'rotate',
          'scale',
          'borderRadius',
        ],
        changes,
        blocked: window.__framerBlocked || [],
      }
    },
  }
}

export function inspectDOM({ full }) {
  const query = (selector) => [...document.querySelectorAll(selector)]
  const round = (number) => Math.round(number * 100) / 100
  const bounds = (el) => {
    const rect = el.getBoundingClientRect()
    return [rect.x, rect.y, rect.width, rect.height].map(round)
  }
  const text = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 300)
  const clean = (html) => html.replace(/(<input\b[^>]*?)\svalue=(["'])(.*?)\2/gi, '$1')
  const media = query('video,audio,img,source,picture,track').map((el) => ({
    tag: el.localName,
    src: el.getAttribute('src'),
    srcset: el.getAttribute('srcset'),
    sizes: el.getAttribute('sizes'),
    type: el.getAttribute('type'),
    media: el.getAttribute('media'),
    currentSrc: el.currentSrc,
    poster: el.poster,
    alt: el.alt,
    loading: el.loading,
    intrinsic:
      el.localName === 'img'
        ? [el.naturalWidth, el.naturalHeight]
        : el.localName === 'video'
          ? [el.videoWidth, el.videoHeight]
          : undefined,
    ready: el.readyState,
    error: el.error?.code,
    playing: el.paused == null ? undefined : !el.paused,
    time: el.currentTime,
    bounds: bounds(el),
  }))
  const links = query('a[href]').map((a) => ({
    href: a.getAttribute('href'),
    url: typeof a.href === 'string' ? a.href : a.href.baseVal,
    label: text(a),
    bounds: bounds(a),
    download: a.hasAttribute('download'),
  }))
  const actions = query(
    'button,summary,[role=button],[aria-expanded],[aria-haspopup],[data-framer-name*="menu" i]',
  ).map((el) => ({
    tag: el.localName,
    name: el.getAttribute('data-framer-name'),
    label: el.getAttribute('aria-label') || text(el),
    expanded: el.getAttribute('aria-expanded'),
    bounds: bounds(el),
  }))
  const base = {
    url: location.href,
    base: document.baseURI,
    title: document.title,
    generator: document.querySelector('meta[name=generator]')?.content,
    dimensions: [
      innerWidth,
      innerHeight,
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ],
    scroll: [scrollX, scrollY],
    bodyText: document.body?.innerText,
    headings: query('h1,h2,h3,h4,h5,h6').map(text),
    links,
    media,
    actions,
    forms: document.forms.length,
    active: document.activeElement?.getAttribute('aria-label') || document.activeElement?.localName,
    fonts: [...document.fonts].map((f) => ({
      family: f.family,
      weight: f.weight,
      style: f.style,
      status: f.status,
    })),
    state: document.readyState,
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    resources: performance.getEntriesByType('resource').map((r) => ({
      url: r.name,
      type: r.initiatorType,
      time: round(r.startTime),
      duration: round(r.duration),
      decoded: r.decodedBodySize,
    })),
  }
  if (!full) return base
  const css = [],
    mediaQueries = new Set(),
    unreadable = []
  const flatten = (rules) => {
    for (const rule of rules) {
      if (rule.media?.mediaText) mediaQueries.add(rule.media.mediaText)
      if (rule.cssRules) flatten(rule.cssRules)
    }
  }
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    try {
      css.push({ url: sheet.href, text: [...sheet.cssRules].map((r) => r.cssText).join('\n') })
      flatten(sheet.cssRules)
    } catch {
      unreadable.push(sheet.href || 'inline')
    }
  }
  const scripts = query('script').map((el) => ({
    src: el.src,
    type: el.type,
    id: el.id,
    bytes: new TextEncoder().encode(el.text).length,
    data: /^(?:framer\/|application\/(?:ld\+)?json|importmap)/.test(el.type) ? el.text : undefined,
  }))
  const hydration = query(
    '[data-framer-hydrate-v2],[data-framer-hydrate],[data-framer-page-optimized-at]',
  ).map((el) =>
    Object.fromEntries(
      [...el.attributes].filter((a) => a.name.startsWith('data-framer')).map((a) => [a.name, a.value]),
    ),
  )
  const breakpoints = new Set(mediaQueries)
  for (const item of hydration) {
    try {
      for (const bp of JSON.parse(item['data-framer-hydrate-v2']).breakpoints || [])
        breakpoints.add(bp.mediaQuery)
    } catch {}
  }
  for (const script of scripts)
    if (script.type === 'framer/appear') {
      try {
        const data = JSON.parse(script.data)
        if (Array.isArray(data)) for (const b of data) if (b.mediaQuery) breakpoints.add(b.mediaQuery)
      } catch {}
    }
  const computed = []
  const elements = query('body,body *').filter(
    (el) => !['script', 'style', 'noscript'].includes(el.localName),
  )
  const ids = new Map(elements.map((el, i) => [el, i]))
  const styles = [],
    styleKeys = new Map()
  function styleId(style) {
    const pairs = Array.from(style, (k) => [k, style.getPropertyValue(k)])
    const key = JSON.stringify(pairs)
    if (!styleKeys.has(key)) {
      styleKeys.set(key, styles.length)
      styles.push(Object.fromEntries(pairs))
    }
    return styleKeys.get(key)
  }
  for (const el of elements.slice(0, 7500)) {
    const before = getComputedStyle(el, '::before'),
      after = getComputedStyle(el, '::after')
    const pseudo = (style) => (['none', 'normal'].includes(style.content) ? undefined : styleId(style))
    computed.push({
      index: ids.get(el),
      parent: ids.get(el.parentElement),
      tag: el.localName,
      id: el.id || undefined,
      class: el.getAttribute('class') || undefined,
      name: el.getAttribute('data-framer-name') || undefined,
      style: styleId(getComputedStyle(el)),
      before: pseudo(before),
      after: pseudo(after),
      bounds: bounds(el),
    })
  }
  return {
    ...base,
    html: clean(document.documentElement.outerHTML),
    computed: { elements: computed, styles, total: elements.length },
    css,
    unreadable,
    scripts,
    hydration,
    breakpoints: [...breakpoints].filter(Boolean).map((q) => ({ query: q, matches: matchMedia(q).matches })),
    svgs: query('svg').map((el) => el.outerHTML),
    icons: query('link[rel*="icon"],link[rel=manifest]').map((el) => el.outerHTML),
  }
}

// Optional replay-only assistance. A lazy video can enlarge the document
// after the site's smooth scroll has taken its measurement. Move by the
// observed displacement only if the browser actually reached the old target.
export function stabilizeAnchors({ origin }) {
  const moves = []
  Object.defineProperty(window, '__framerAnchorMoves', { value: moves })
  let version = 0
  const cancel = () => {
    version++
  }
  // A video's non-bubbling resize event is the layout shift we need to observe.
  // Only a resize of the browser window cancels an in-progress correction.
  addEventListener('resize', cancel)
  for (const kind of ['pointerdown', 'wheel', 'touchstart', 'keydown'])
    addEventListener(kind, cancel, { capture: true, passive: true })
  addEventListener(
    'click',
    (event) => {
      const token = ++version
      const link = event.composedPath().find((el) => el?.matches?.('a[href]'))
      if (!link || event.button || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return
      let url, id
      try {
        url = new URL(link.getAttribute('href'), document.baseURI)
        id = decodeURIComponent(url.hash.slice(1))
      } catch {
        return
      }
      if (
        ![origin, location.origin].includes(url.origin) ||
        url.pathname !== location.pathname ||
        url.search !== location.search ||
        !id ||
        id.length > 500 ||
        /[?=&]|:~:text/.test(id)
      )
        return
      const target = document.getElementById(id)
      if (!target || !target.getClientRects().length) return
      const root = document.scrollingElement || document.documentElement
      const initial = {
        y: scrollY,
        top: target.getBoundingClientRect().top + scrollY,
        height: root.scrollHeight,
      }
      const goal = Math.min(initial.top, initial.height - innerHeight)
      let previous = initial.y
      const start = performance.now()
      let lastMove = start
      function measure(now) {
        if (
          version !== token ||
          now - start > 4500 ||
          !target.isConnected ||
          location.pathname !== url.pathname ||
          location.search !== url.search
        )
          return
        if (scrollY !== previous) {
          previous = scrollY
          lastMove = now
        }
        if (
          now - start >= 250 &&
          now - lastMove >= 120 &&
          location.hash === url.hash &&
          Math.abs(scrollY - goal) < 36 &&
          Math.abs(scrollY - initial.y) > 1
        ) {
          const r = target.getBoundingClientRect()
          const shift = r.top + scrollY - initial.top
          const growth = root.scrollHeight - initial.height
          if (
            r.top >= innerHeight &&
            growth > 0 &&
            shift > 0 &&
            Math.abs(shift - growth) <= Math.max(5, growth * 0.1)
          ) {
            const before = scrollY
            scrollBy({ top: shift, behavior: 'instant' })
            if (moves.length < 100) moves.push({ hash: url.hash, shift, before, after: scrollY })
            return
          }
        }
        requestAnimationFrame(measure)
      }
      requestAnimationFrame(measure)
    },
    true,
  )
}
