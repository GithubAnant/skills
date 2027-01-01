import path from 'node:path'
import fs from 'node:fs/promises'
import { PNG } from 'pngjs'
import { readJSON, saveJSON } from './archive.mjs'
import { buildReport } from './report.mjs'
import { motion } from './motion.mjs'
import { sourceURL } from './policy.mjs'
import { compareLayout } from './layout.mjs'

export const threshold = 16
const reviewPercent = 0.5
const round = (n) => Math.round(n * 10000) / 10000
const sum = (items, f) => items.reduce((acc, item) => acc + (f(item) || 0), 0)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function checkTimedState(source, local, origin) {
  const ordered = (list) => list.map((effect) => JSON.stringify(effect)).sort()
  const result = {}
  if (source.effects && local.effects && (source.effects.length || local.effects.length)) {
    result.effects = {
      source: source.effects.length,
      local: local.effects.length,
      match: same(ordered(source.effects), ordered(local.effects)),
    }
  }
  if (
    source.movingStyles &&
    local.movingStyles &&
    (source.movingStyles.length || local.movingStyles.length)
  ) {
    result.movingStyles = {
      source: source.movingStyles.length,
      local: local.movingStyles.length,
      match: same(ordered(source.movingStyles), ordered(local.movingStyles)),
    }
  }
  if (source.effects && local.effects && (source.media.length || local.media.length)) {
    const count = Math.max(source.media.length, local.media.length)
    let confirmed = 0,
      different = 0,
      unpaired = 0
    // At a viewport edge one player can disappear, changing the index
    // of all subsequent clips. Match known resources first in DOM order.
    const address = (clip) => (/^https?:\/\//.test(clip?.src) ? sourceURL(clip.src, origin) : null)
    const remaining = new Set(local.media.keys())
    const indices = source.media.map((clip) => {
      const key = address(clip)
      if (!key) return
      const index = [...remaining].find((i) => address(local.media[i]) === key)
      if (index != null) remaining.delete(index)
      return index
    })
    const orderChanged =
      source.media.length === local.media.length && indices.some((index, i) => index != null && index !== i)
    const rest = remaining.values()
    for (let i = 0; i < count; i++) {
      const s = source.media[i],
        t = local.media[indices[i] ?? rest.next().value]
      if (!s || !t || (address(s) && address(t) && address(s) !== address(t))) {
        different++
        unpaired++
      } else if (
        [s, t].every(
          (clip) =>
            address(clip) &&
            !clip.error &&
            !clip.seeking &&
            Number.isFinite(clip.presented) &&
            Number.isFinite(clip.requested),
        )
      ) {
        // Two callbacks for different seek targets, or for a clip with
        // no known identity, cannot prove a matched presentation.
        if (Math.abs(s.requested - t.requested) > 0.00001) {
          different++
          continue
        }
        if (Math.abs(s.presented - t.presented) > 0.00001) different++
        else confirmed++
      }
    }
    result.video = {
      count,
      confirmed,
      different,
      unpaired,
      orderChanged,
      unconfirmed: count - confirmed - different,
    }
  }
  return result
}

export function pixels(left, right, shots = []) {
  const a = PNG.sync.read(left),
    b = PNG.sync.read(right)
  if (a.width !== b.width || a.height !== b.height) throw Error('Mismatched screenshot dimensions')
  const diff = new PNG({ width: a.width, height: a.height })
  const total = a.width * a.height
  // Count overlap with visible video and canvas bounds as a diagnostic.
  // Include every changed pixel in the score, including overlapping boxes.
  const areas = shots.flatMap((shot) =>
    (shot.surfaces || []).slice(0, 100).map((surface) => {
      const sx = a.width / shot.dimensions[0],
        sy = a.height / shot.dimensions[1]
      const [x, y, w, h] = surface.bounds
      return [x * sx, y * sy, (x + w) * sx, (y + h) * sy]
    }),
  )
  let inside = 0
  let changed = 0,
    absolute = 0,
    exact = 0
  for (let i = 0; i < a.data.length; i += 4) {
    const r = Math.abs(a.data[i] - b.data[i]),
      g = Math.abs(a.data[i + 1] - b.data[i + 1]),
      bl = Math.abs(a.data[i + 2] - b.data[i + 2])
    const delta = Math.max(r, g, bl)
    absolute += r + g + bl
    if (delta) exact++
    const differs = delta > threshold
    if (differs) {
      changed++
      if (areas.length) {
        const x = ((i / 4) % a.width) + 0.5,
          y = Math.floor(i / 4 / a.width) + 0.5
        for (const area of areas) {
          if (x >= area[0] && y >= area[1] && x < area[2] && y < area[3]) {
            inside++
            break
          }
        }
      }
    }
    const mono = 36 + Math.round((a.data[i] + a.data[i + 1] + a.data[i + 2]) / 16)
    diff.data[i] = differs ? 255 : mono
    diff.data[i + 1] = differs ? 115 : mono
    diff.data[i + 2] = differs ? 56 : mono
    diff.data[i + 3] = 255
  }
  return {
    counts: {
      pixels: total,
      changed,
      insideVideoOrCanvas: areas.length ? inside : undefined,
      nonIdentical: exact,
      percent: round((100 * changed) / total),
      meanError: round(absolute / (3 * total)),
    },
    diff: changed ? PNG.sync.write(diff) : null,
  }
}

export async function compare(dir, out, archive, source, local, resampled = false) {
  const manifest = await readJSON(path.join(dir, 'manifest.json'))
  const graph = await readJSON(path.join(dir, 'graph.json'))
  const failures = [],
    notes = [],
    frames = [],
    pairs = []
  const messages = new Map()
  const add = (list, id, kind, detail) => list.push({ id, kind, detail })
  if (source.length === 0 || source.length !== local.length)
    add(failures, 'archive', 'coverage', 'Missing browser runs')
  if (archive.publicReads || archive.mode !== 'offline')
    add(failures, 'archive', 'network', 'Non-local read during replay')
  for (let i = 0; i < source.length; i++) {
    const a = source[i],
      b = local[i],
      id = a.id
    if (!b || a.id !== b.id || !same(a.profile, b.profile)) {
      add(failures, id, 'profile', 'Missing matched viewport')
      continue
    }
    const detail = {
      id,
      url: a.url,
      profile: a.profile,
      fixed: a.fixed,
      sourceMotion: a.motion,
      localMotion: b.motion,
      sourceDOM: a.dom,
      localDOM: b.dom,
      sourceActions: a.actions,
      localActions: b.actions,
      recorded: a.recorded && b.recorded,
    }
    pairs.push(detail)
    if (!a.shots.length || !b.shots.length) add(failures, id, 'coverage', 'No screenshots')
    if (a.shots.length !== b.shots.length) add(failures, id, 'coverage', 'Different number of screenshots')
    if (a.dom && b.dom) {
      for (const k of [
        'title',
        'links',
        'loadedFonts',
        'images',
        'videos',
        'svgs',
        'dimensions',
        'forms',
        'breakpoints',
      ]) {
        if (!same(a.dom[k], b.dom[k])) add(notes, id, 'DOM', k + ' differs')
      }
      if (!/framer/i.test(a.dom.generator || '') && !a.dom.appears)
        add(notes, id, 'generator', 'No Framer marker found')
      if (a.dom.computed < a.dom.elements) add(notes, id, 'computed styles', 'Element limit reached')
    }
    for (const [side, r] of [
      ['source', a],
      ['local', b],
    ]) {
      for (const f of r.failures) add(failures, id, side + ' ' + (f.step || f.type), f.message)
      for (const n of r.notes) add(notes, id, side + ' ' + n.step, n.issue)
      for (const e of r.errors || []) {
        if (/https:\/\/(?:www\.)?framer\.com\/edit(?:\/|\?)/.test(e.message)) continue
        if (e.type === 'console') {
          const detail = e.message
            .split('\n')[0]
            .replaceAll('https://mirror.localhost', manifest.settings.origin)
          const stat = messages.get(detail) || { message: detail, source: 0, local: 0, examples: [] }
          stat[side]++
          if (!stat.examples.includes(id) && stat.examples.length < 3) stat.examples.push(id)
          messages.set(detail, stat)
        } else
          add(
            e.type === 'interception' || e.type === 'page' ? failures : notes,
            id,
            side + ' ' + e.type,
            (e.url ? e.url + ' · ' : '') + e.message,
          )
      }
      if (r.scroll?.truncated) add(notes, id, side + ' scroll', 'Reached step budget before page end')
      if (r.motion?.dropped || r.motion?.failures)
        add(notes, id, side + ' motion', 'Sampling limit reached or unreadable effect')
      if (r.dom?.failedFonts.length || r.lazy?.failedFonts.length)
        add(failures, id, side + ' font', 'Font failed to load')
      if (r.dom?.mediaErrors.length || r.lazy?.mediaErrors.length)
        add(failures, id, side + ' media', 'Media decode failed')
    }
    if (a.motion && b.motion && Math.abs(a.motion.animations - b.motion.animations) > 2)
      add(
        notes,
        id,
        'motion',
        'Observed ' + a.motion.animations + ' source animation objects and ' + b.motion.animations + ' local',
      )
    if (
      !same(
        a.actions.map((t) => [t.type, t.ok]),
        b.actions.map((t) => [t.type, t.ok]),
      )
    )
      add(failures, id, 'actions', 'Different action outcomes')
    for (const s of a.shots) {
      const t = b.shots.find((t) => t.name === s.name)
      if (!t) {
        add(failures, id, 'missing frame', s.name)
        continue
      }
      if (!/^[\w-]+\.png$/.test(t.file)) throw Error('Invalid evidence file')
      const src = (resampled ? 'origin/' : '../source/') + id + '/' + s.file,
        dst = id + '/' + t.file
      try {
        const { counts, diff } = pixels(
          await fs.readFile(path.join(out, src)),
          await fs.readFile(path.join(out, dst)),
          [s, t],
        )
        const file = diff ? id + '/diff-' + t.file : null
        if (file) await fs.writeFile(path.join(out, file), diff)
        const flags = []
        const matchText = s.textHash === t.textHash
        const states = a.fixed ? checkTimedState(s, t, manifest.settings.origin) : {}
        if (states.effects && !states.effects.match) flags.push('animation state')
        if (states.movingStyles && !states.movingStyles.match) flags.push('tracked motion styles')
        if (states.video?.unpaired) flags.push('unpaired video')
        if (states.video?.orderChanged) flags.push('video order')
        if (states.video?.different > states.video?.unpaired) flags.push('video frame')
        if (states.video?.unconfirmed) flags.push('unconfirmed video frame')
        const aligned = (shot) => Math.abs(shot.timeline - shot.epoch) <= 0.1 && shot.documentTime === 0
        const timing =
          a.fixed &&
          s.fixedMs === t.fixedMs &&
          s.clockMs === s.fixedMs &&
          t.clockMs === s.fixedMs &&
          (!a.aligned || (b.aligned && aligned(s) && aligned(t)))
        if (s.path !== t.path) {
          flags.push('route')
          add(failures, id, 'navigation', s.path + ' vs ' + t.path)
        }
        if (!matchText) {
          flags.push('text')
          add(notes, id, 'visible text', s.name)
        }
        if (!same(s.scroll, t.scroll)) flags.push('scroll')
        const moved = (shot) => Array.isArray(shot.scrollAfter) && !same(shot.scroll, shot.scrollAfter)
        if (moved(s) || moved(t)) flags.push('scroll during screenshot')
        if (!same(s.dimensions, t.dimensions)) flags.push('geometry')
        if (s.focus !== t.focus || s.expanded !== t.expanded) {
          // Loading and outgoing screens can coexist during a transition. Keep
          // the mismatch visible, and fail if the final interaction state differs.
          const transient =
            s.name.endsWith('-moving') ||
            (s.actionMs != null &&
              a.shots.some(
                (next) =>
                  next.name.split('-at-')[0] === s.name.split('-at-')[0] && next.actionMs > s.actionMs,
              ))
          flags.push('interaction')
          add(
            transient ? notes : failures,
            id,
            transient ? 'in-transition interaction' : 'interaction',
            s.name +
              ' · focus ' +
              s.focus +
              ' / ' +
              t.focus +
              ' · expanded ' +
              s.expanded +
              ' / ' +
              t.expanded,
          )
        }
        if (s.broken.length || t.broken.length || s.videoErrors || t.videoErrors) {
          flags.push('media')
          add(failures, id, 'visible media', s.name)
        }
        if (
          s.media.some((m) => m.error || m.seeking || Math.abs(m.time - m.requested) > 0.04) ||
          t.media.some((m) => m.error || m.seeking || Math.abs(m.time - m.requested) > 0.04) ||
          t.media.length !== s.media.length
        )
          flags.push('media timing')
        if (!a.fixed && s.media.some((m, i) => m.playing !== t.media[i]?.playing))
          flags.push('playback state')
        if (s.elapsedMs < 0 || t.elapsedMs < 0) {
          flags.push('invalid timestamp')
          add(failures, id, 'negative elapsed time', s.name)
        }
        if (t.online !== false || (resampled && s.online !== false)) {
          flags.push('online')
          add(failures, id, 'network', 'Offline flag missing')
        }
        if (a.fixed && !timing) {
          flags.push('clock')
          add(failures, id, 'clock', s.name)
        }
        if (counts.percent > reviewPercent) flags.push('pixels')
        if (Math.abs(s.elapsedMs - t.elapsedMs) > 65) flags.push('wall-clock skew')
        frames.push({
          id,
          name: s.name,
          path: s.path,
          profile: a.profile,
          src,
          dst,
          diff: file,
          matchedClock: timing,
          ms: s.fixedMs,
          actionMs: s.actionMs,
          scrollSample: s.scrollSample,
          elapsed: [s.elapsedMs, t.elapsedMs],
          scroll: [s.scroll, t.scroll],
          scrollAfter: s.scrollAfter || t.scrollAfter ? [s.scrollAfter, t.scrollAfter] : undefined,
          textMatches: matchText,
          ...states,
          flags,
          ...counts,
        })
      } catch (e) {
        add(failures, id, 'image comparison', e.message)
      }
    }
  }
  const consoleMessages = [...messages.values()]
  for (const msg of consoleMessages) {
    const location = msg.source && msg.local ? 'source and local' : msg.source ? 'source only' : 'local only'
    add(
      notes,
      msg.examples.join(', '),
      location + ' console',
      msg.message + ' (source ' + msg.source + ', local ' + msg.local + ')',
    )
  }
  for (const entry of archive.failed.values()) add(failures, 'archive', 'offline miss', entry.url)
  for (const entry of manifest.missing)
    add(failures, 'archive', 'source miss', entry.url + ' (' + entry.reason + ')')
  const denied = [...archive.denials.values()]
  const unresolved = [
    ...new Set([...manifest.blocked, ...denied].filter((t) => !t.expected).map((t) => t.url)),
  ]
  const unresolvedImports = graph.flatMap((g) => g.unresolved.map((u) => ({ module: g.url, ...u })))
  const warnings = graph.filter((g) => g.warnings.length).map((g) => ({ url: g.url, warnings: g.warnings }))
  const edges = graph.flatMap((g) => g.edges)
  const content = manifest.resources
  const roles = Object.fromEntries(
    [...new Set(content.flatMap((r) => r.roles))]
      .sort()
      .map((role) => [role, content.filter((r) => r.roles.includes(role)).length]),
  )
  const field = (list, key) => new Set(list.flatMap((a) => a[key] || [])).size
  const natural = source.filter((r) => !r.fixed),
    timed = frames.filter((f) => f.matchedClock)
  const scrolled = timed.filter((f) => f.scrollSample)
  let layoutSummary, motionSummary
  if (natural.length) {
    try {
      const layout = await compareLayout(dir, out, pairs, manifest.settings.origin)
      await saveJSON(path.join(out, 'layout-comparison.json'), layout)
      layoutSummary = layout.summary
      for (const row of layout.snapshots) {
        if (
          row.paired !== row.geometry ||
          row.paired !== row.typography ||
          row.paired !== row.paint ||
          row.sourceOnly ||
          row.localOnly ||
          !row.sameMedia
        )
          add(
            notes,
            row.id,
            'live layout',
            row.paired -
              row.geometry +
              ' different bounds, ' +
              (row.paired - row.typography) +
              ' different type styles, ' +
              (row.paired - row.paint) +
              ' different paint styles, ' +
              (row.sourceOnly + row.localOnly) +
              ' unpaired boxes' +
              (row.sameMedia ? '' : ', media differs'),
          )
      }
    } catch {
      add(
        notes,
        'archive',
        'layout comparison',
        'Incomplete computed layout evidence. Inspect the saved DOM snapshots.',
      )
    }
    try {
      const definitions = await motion(dir, { compare: path.basename(out) })
      await saveJSON(path.join(out, 'motion-comparison.json'), definitions)
      motionSummary = definitions.summary
      for (const item of definitions.results)
        if (item.differences.length)
          add(
            notes,
            item.id,
            'motion definitions',
            item.changed +
              ' changed, ' +
              item.unreadable +
              ' unreadable, ' +
              item.sourceOnly +
              ' only on source and ' +
              item.localOnly +
              ' only on replay',
          )
    } catch (e) {
      add(notes, 'archive', 'motion comparison', 'Incomplete motion evidence. Check the per-run traces.')
    }
  }
  const affected = frames.filter((f) => f.flags.length)
  const allActions = local.flatMap((r) => r.actions)
  const summary = {
    scope: resampled ? 'offline resample' : 'saved source and offline replay',
    testedPages: new Set(source.map((s) => s.url)).size,
    testedProfiles: new Set(source.map((s) => JSON.stringify(s.profile))).size,
    status: failures.length
      ? 'incomplete'
      : notes.length ||
          affected.length ||
          unresolved.length ||
          manifest.unvisited.length ||
          warnings.length ||
          unresolvedImports.length
        ? 'review'
        : 'sampled',
    pages: content.filter((r) => r.roles.includes('document') && !r.redirect).length,
    profiles: manifest.settings.profiles.length,
    urlCount: content.length,
    bytes: manifest.bytes,
    roles,
    modules: graph.filter((g) => g.edges.some((e) => e.via.endsWith('import'))).length,
    importEdges: edges.filter((e) => e.via === 'module-import' || e.via === 'dynamic-import').length,
    dynamicImports: sum(graph, (g) => g.dynamicImports),
    unresolvedImports: unresolvedImports.length,
    distinctKeyframes: field(graph, 'keyframes'),
    mediaRules: field(graph, 'media'),
    fontRules: field(graph, 'fonts'),
    sourceWalks: natural.length,
    offlineWalks: local.filter((r) => !r.fixed).length,
    sourceAnimations: sum(natural, (r) => r.motion?.animations),
    motionDefinitions: motionSummary,
    layout: layoutSummary,
    sampledFrames: sum(natural, (r) => r.motion?.frames),
    actionsPassed: allActions.filter((a) => a.ok).length,
    actionsAttempted: allActions.length,
    shots: frames.length,
    timed: timed.length,
    timedActions: timed.filter((f) => f.actionMs != null).length,
    timedScrollSamples: scrolled.length,
    alignedScrollPositions: scrolled.filter((f) => same(f.scroll[0], f.scroll[1])).length,
    timedScrollExact: scrolled.filter((f) => !f.nonIdentical).length,
    timedScrollWithinTolerance: scrolled.filter((f) => f.percent <= reviewPercent).length,
    scrollDuringScreenshot: frames.filter((f) => f.flags.includes('scroll during screenshot')).length,
    timedScrollDuringScreenshot: timed.filter((f) => f.flags.includes('scroll during screenshot')).length,
    exact: frames.filter((f) => !f.nonIdentical).length,
    withinTolerance: frames.filter((f) => f.percent <= reviewPercent).length,
    timedExact: timed.filter((f) => !f.nonIdentical).length,
    timedWithinTolerance: timed.filter((f) => f.percent <= reviewPercent).length,
    effectCheckpoints: timed.filter((f) => f.effects).length,
    matchedEffects: timed.filter((f) => f.effects?.match).length,
    movingStyleCheckpoints: timed.filter((f) => f.movingStyles).length,
    matchedMovingStyles: timed.filter((f) => f.movingStyles?.match).length,
    videoCheckpoints: sum(timed, (f) => f.video?.count),
    matchedVideoFrames: sum(timed, (f) => f.video?.confirmed),
    differentVideoFrames: sum(timed, (f) => f.video?.different),
    unpairedVideos: sum(timed, (f) => f.video?.unpaired),
    unconfirmedVideoFrames: sum(timed, (f) => f.video?.unconfirmed),
    textMatches: frames.filter((f) => f.textMatches).length,
    flaggedFrames: affected.length,
    errors: failures.length,
    notes: notes.length,
    offlinePublicReads: archive.publicReads,
    offlineMisses: archive.failed.size,
    sourceMisses: manifest.missing.length,
    unvisited: manifest.unvisited.length,
    blockedOutsidePolicy: unresolved.length,
  }
  const report = {
    summary,
    threshold,
    reviewPercent,
    source: resampled ? 'archived bytes at the original address, offline' : manifest.source,
    entry: manifest.settings.routes[0],
    generated: new Date().toISOString(),
    pairs,
    frames,
    failures,
    notes,
    sourceMissing: manifest.missing,
    offlineMissing: [...archive.failed.values()],
    unvisited: manifest.unvisited,
    blockedSource: manifest.blocked,
    blockedLocal: denied,
    unresolvedImports,
    warnings,
    consoleMessages,
  }
  await saveJSON(path.join(out, 'comparison.json'), report)
  await buildReport(report, out)
  return report
}
