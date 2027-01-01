import fs from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { readJSON, hash } from './archive.mjs'

// Target numbers are local to each document. Compare recorded element selectors,
// phases and properties, never the capture order of unrelated animations.
function identity(node) {
  return [node?.selector ?? null, node?.name ?? null]
}

// Native smooth scrolling uses the compositor's own clock. Keep raw
// observations relative to input dispatch. Never fit or invent samples.
export function clickScrolls(trace) {
  if (trace.fixed) return []
  const events = trace.milestones || []
  const steps = []
  const round = (ms) => Math.round(ms * 100) / 100
  const valid = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)
  for (const [i, click] of events.entries()) {
    if (click.type !== 'click') continue
    const end = events.slice(i + 1).find((m) => m.type === 'step' || m.type === 'click')?.at ?? trace.end
    const from = click.scroll ?? trace.changes.findLast((f) => f.at <= click.at && valid(f.scroll))?.scroll
    if (!valid(from) || !Number.isFinite(end)) continue
    const path = []
    let last = from
    for (const frame of trace.changes) {
      if (frame.at < click.at || frame.at > end || frame.step !== click.step || !valid(frame.scroll)) continue
      if (frame.scroll[0] === last[0] && frame.scroll[1] === last[1]) continue
      last = frame.scroll
      path.push({ ms: round(frame.at - click.at), position: last })
    }
    if (!path.length) continue
    const first = path[0].ms,
      final = path.at(-1).ms
    steps.push({
      step: click.step,
      from,
      to: last,
      startObservedAtClick: valid(click.scroll),
      firstChangeMs: first,
      lastChangeMs: final,
      observedSpanMs: round(final - first),
      observedAfterMs: trace.dropped ? null : round(end - click.at - final),
      samples: path,
    })
  }
  return steps
}
// Compare only positions actually observed once in each recording. A
// reverse scroll can cross the same point twice at unrelated timestamps.
export function compareClickScrolls(source, local) {
  const unique = (items, key) => {
    const map = new Map()
    for (const item of items) {
      const id = JSON.stringify(item[key])
      map.set(id, map.has(id) ? null : item)
    }
    return map
  }
  const matches = []
  const a = unique(source, 'step'),
    b = unique(local, 'step')
  for (const [key, s] of a) {
    const t = b.get(key)
    if (!s || !t) continue
    const startingTogether = s.from.every((n, i) => n === t.from[i])
    const sameDestination = s.to.every((n, i) => n === t.to[i])
    const points = unique(s.samples, 'position')
    const other = unique(t.samples, 'position')
    const offsets = []
    if (startingTogether)
      for (const [point, left] of points) {
        const right = other.get(point)
        if (left && right) offsets.push(Math.round((right.ms - left.ms) * 100) / 100)
      }
    matches.push({
      step: s.step,
      sameStart: startingTogether,
      sameDestination,
      commonPositions: offsets.length,
      largestOffsetMs: offsets.length ? Math.max(...offsets.map(Math.abs)) : null,
    })
  }
  return matches
}
function properties(a) {
  const meta = new Set(['offset', 'computedOffset', 'easing', 'composite'])
  return [...new Set((a.keyframes || []).flatMap((k) => Object.keys(k).filter((v) => !meta.has(v))))].sort()
}
function row(trace, effect) {
  const a = trace.animations[effect]
  const target = trace.targets[a.target]
  const props = properties(a)
  const subject = JSON.stringify([identity(target), a.kind, a.name, props])
  const key = JSON.stringify([subject, a.step])
  const timing = { timing: a.timing, playbackRate: a.playbackRate }
  const readable = !a.unreadable && a.timing && a.keyframes?.length && target
  return {
    key,
    subject: target?.selector ? subject : null,
    timing: hash(JSON.stringify(timing)),
    signature: readable ? hash(JSON.stringify([timing, a.keyframes])) : null,
    effect,
    target: a.target,
    step: a.step,
    kind: a.kind,
    name: a.name,
    properties: props,
    atMs: a.at,
    duration: a.timing?.duration,
    delay: a.timing?.delay,
    easing: a.timing?.easing,
    frames: a.keyframes?.length ?? 0,
  }
}

// A timer-driven effect may fire while different inputs are being sampled.
// Keep the strict counts intact and link only unique leftover definitions.
function otherSteps(left, right) {
  const index = (items) => {
    const unique = new Map()
    for (const r of items) {
      if (!r.subject || !r.signature) continue
      const key = r.subject + r.signature
      unique.set(key, unique.has(key) ? null : r)
    }
    return unique
  }
  const a = index(left),
    b = index(right)
  const results = []
  for (const [key, s] of a) {
    const t = b.get(key)
    if (!s || !t || s.step === t.step) continue
    results.push({
      sourceIndex: s.effect,
      localIndex: t.effect,
      sourceStep: s.step,
      localStep: t.step,
      sourceAtMs: s.atMs,
      localAtMs: t.atMs,
      duration: s.duration,
    })
  }
  return results
}

export function compareEffects(source, local) {
  const a = source.animations.map((_, i) => row(source, i))
  const b = local.animations.map((_, i) => row(local, i))
  // Match equal definitions first. An extra enter or cancel in either trace
  // must never shift every following pair by one index.
  const unused = new Set(b)
  const matches = new Map()
  for (const exact of [true, false]) {
    for (const item of a) {
      if (matches.has(item)) continue
      const match = b.find(
        (x) =>
          unused.has(x) &&
          x.key === item.key &&
          (!exact || (item.signature && x.signature === item.signature)),
      )
      if (match) {
        unused.delete(match)
        matches.set(item, match)
      }
    }
  }
  const pairs = a.map((item) => {
    const match = matches.get(item)
    const state = !match
      ? 'source only'
      : !item.signature || !match.signature
        ? 'unreadable'
        : item.signature === match.signature
          ? 'equal'
          : item.timing !== match.timing
            ? 'timing or playback changed'
            : 'keyframes changed'
    return { sourceIndex: item.effect, localIndex: match?.effect, state }
  })
  for (const item of unused) pairs.push({ localIndex: item.effect, state: 'local only' })
  const differentSteps = otherSteps(
    a.filter((x) => !matches.has(x)),
    unused,
  )
  return {
    source: a.length,
    local: b.length,
    equal: pairs.filter((x) => x.state === 'equal').length,
    unreadable: pairs.filter((x) => x.state === 'unreadable').length,
    changed: pairs.filter((x) => x.state.endsWith('changed')).length,
    sourceOnly: a.length - matches.size,
    localOnly: unused.size,
    sameDefinitionOtherStep: differentSteps.length,
    differentSteps,
    pairs,
  }
}

function targetTrace(trace, id) {
  const target = trace.targets[id]
  if (!target) throw Error('Unknown motion target')
  const samples = []
  for (const f of trace.changes) {
    for (const [key, values] of f.entries) {
      if (key === id) samples.push({ atMs: f.at, raf: f.raf, step: f.step, scroll: f.scroll, values })
    }
  }
  return { id, ...target, columns: trace.columns, samples }
}
function detail(trace, index) {
  const effect = trace.animations[index]
  if (!effect) throw Error('Unknown effect index')
  return { index, effect, target: trace.targets[effect.target] ? targetTrace(trace, effect.target) : null }
}
function describe(trace, scrolls) {
  const changed = new Map()
  for (const frame of trace.changes)
    for (const [key] of frame.entries) changed.set(key, (changed.get(key) ?? 0) + 1)
  return {
    fixed: trace.fixed,
    frameCount: trace.frameCount,
    dropped: trace.dropped,
    clickScrolls: scrolls,
    effects: trace.animations.map((_, i) => {
      const { key, subject, signature, timing, ...info } = row(trace, i)
      return info
    }),
    targets: Object.entries(trace.targets).map(([id, el]) => ({
      target: +id,
      ...el,
      changeSamples: changed.get(+id) || 0,
    })),
  }
}
function indexOf(raw, min) {
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min)
    throw Error('Invalid motion index')
  return Number(raw)
}
async function loadTrace(dir, folder, id, stem) {
  const file = path.join(dir, folder, id, stem + '.json.gz')
  if ((await fs.realpath(file)) !== file) throw Error('Motion evidence cannot be a symlink')
  return JSON.parse(gunzipSync(await fs.readFile(file), { maxOutputLength: 256 * 1024 * 1024 }))
}
export async function motion(dir, opts = {}) {
  if (opts.effect != null && opts.target != null) throw Error('Choose either --effect or --target')
  if (opts.compare != null && !/^verify-[a-zA-Z0-9_-]+$/.test(opts.compare))
    throw Error('Use the verification folder name')
  const stem = opts.trace ?? 'motion'
  if (!/^motion(?:-before-\d{3,4})?$/.test(stem)) throw Error('Invalid motion trace name')
  const runs = await readJSON(path.join(dir, 'source', 'runs.json'))
  const live = runs.filter((r) => !r.fixed)
  const aggregate =
    opts.compare != null && !opts.run && !opts.trace && opts.effect == null && opts.target == null
  const selection = aggregate ? live : [opts.run ? runs.find((r) => r.id === opts.run) : live[0]]
  const results = []
  for (const run of selection) {
    if (!run || !/^\d{3}-\d+x\d+(?:-reduce)?-(walk|timed)$/.test(run.id)) throw Error('Unknown motion run')
    const meta = { id: run.id, url: run.url, trace: stem, profile: run.profile }
    const source = await loadTrace(dir, 'source', run.id, stem)
    const local = opts.compare ? await loadTrace(dir, opts.compare, run.id, stem) : null
    if (opts.target != null) {
      const id = indexOf(opts.target, 1)
      const target = targetTrace(source, id)
      const candidates = local
        ? Object.entries(local.targets).filter(
            ([, x]) => JSON.stringify(identity(target)) === JSON.stringify(identity(x)),
          )
        : []
      return {
        ...meta,
        source: target,
        localCandidates: local ? candidates.map(([i]) => +i) : undefined,
        local: candidates.length === 1 ? targetTrace(local, +candidates[0][0]) : undefined,
      }
    }
    const comparison = local ? compareEffects(source, local) : null
    if (opts.effect != null) {
      const id = indexOf(opts.effect, 0)
      const paired = comparison?.pairs.find((p) => p.sourceIndex === id)
      return {
        ...meta,
        source: detail(source, id),
        comparison: paired,
        otherStep: comparison?.differentSteps.find((p) => p.sourceIndex === id),
        local: paired?.localIndex != null ? detail(local, paired.localIndex) : undefined,
      }
    }
    const observed = clickScrolls(source)
    const replay = local ? clickScrolls(local) : []
    const matchedPositions = local ? compareClickScrolls(observed, replay) : undefined
    if (!aggregate)
      return {
        ...meta,
        source: describe(source, observed),
        local: local ? describe(local, replay) : undefined,
        comparison: comparison || undefined,
        matchedPositions,
      }
    const { pairs, ...counts } = comparison
    results.push({
      ...meta,
      ...counts,
      clickScrolls: { source: observed, local: replay, matchedPositions },
      sourceDropped: source.dropped,
      localDropped: local.dropped,
      differences: pairs.filter((p) => p.state !== 'equal'),
    })
  }
  if (!results.length) throw Error('No natural motion runs')
  const counts = [
    'source',
    'local',
    'equal',
    'unreadable',
    'changed',
    'sourceOnly',
    'localOnly',
    'sameDefinitionOtherStep',
    'sourceDropped',
    'localDropped',
  ]
  return {
    verify: opts.compare,
    scope:
      'Natural final-document traces. Counts include repeated effects. Exact comparisons cover timing, playback rate and keyframes for the same element selector, phase, kind, name and properties. Start times and rendered pixels can still differ. Unique matching definitions observed in different steps stay in the unmatched counts.',
    summary: Object.fromEntries(counts.map((k) => [k, results.reduce((n, r) => n + r[k], 0)])),
    results,
  }
}
