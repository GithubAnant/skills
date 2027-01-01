import fs from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { sourceURL } from './policy.mjs'

// Match the same structural address, not sequential positions in a
// flattened list. Adding children to one card must not shift the next card.
function boxes(snapshot) {
  const paths = new Map(),
    ordinal = new Map(),
    rows = new Map()
  for (const node of snapshot.elements) {
    const parent = paths.get(node.parent) ?? ''
    const stem = parent + '/' + node.tag
    const i = (ordinal.get(stem) || 0) + 1
    ordinal.set(stem, i)
    const address = stem + '[' + i + ']'
    paths.set(node.index, address)
    const style = snapshot.styles[node.style]
    if (!style || node.bounds[2] <= 0 || node.bounds[3] <= 0 || style.visibility === 'hidden') continue
    rows.set(address, { node, style })
  }
  return rows
}

const type = [
  'font-family',
  'font-style',
  'font-size',
  'font-weight',
  'font-stretch',
  'font-variation-settings',
  'letter-spacing',
  'word-spacing',
  'line-height',
  'text-align',
  'text-transform',
  'white-space',
]
const paint = [
  'color',
  'background-color',
  'fill',
  'stroke',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'border-radius',
  'box-shadow',
  'text-shadow',
]
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function compareBoxes(source, local) {
  const left = boxes(source),
    right = boxes(local)
  const result = {
    source: left.size,
    local: right.size,
    paired: 0,
    geometry: 0,
    typography: 0,
    paint: 0,
    sourceOnly: 0,
    localOnly: 0,
    examples: [],
  }
  const example = (row) => {
    if (result.examples.length < 12) result.examples.push(row)
  }
  for (const [address, a] of left) {
    const b = right.get(address)
    if (!b || a.node.name !== b.node.name) {
      example({ address, name: a.node.name, mismatch: 'unpaired source' })
      continue
    }
    right.delete(address)
    result.paired++
    const changes = {}
    if (same(a.node.bounds, b.node.bounds)) result.geometry++
    else changes.bounds = [a.node.bounds, b.node.bounds]
    for (const [group, props] of [
      ['typography', type],
      ['paint', paint],
    ]) {
      const differences = props.filter((prop) => a.style[prop] !== b.style[prop])
      if (!differences.length) result[group]++
      else changes[group] = differences
    }
    if (Object.keys(changes).length) example({ address, name: a.node.name, changes })
  }
  for (const [address, row] of right) example({ address, name: row.node.name, mismatch: 'unpaired local' })
  result.sourceOnly = left.size - result.paired
  result.localOnly = right.size
  return result
}

function selectedMedia(rows, origin) {
  return rows
    .filter((r) => ['video', 'img'].includes(r.tag) && r.currentSrc)
    .map((r) => [r.tag, sourceURL(r.currentSrc, origin), r.intrinsic])
}

async function unpack(dir, id, file) {
  const target = path.join(dir, id, file + '.json.gz')
  if ((await fs.realpath(target)) !== target) throw Error('Invalid layout snapshot path')
  return JSON.parse(gunzipSync(await fs.readFile(target), { maxOutputLength: 192 * 1024 * 1024 }))
}

export async function compareLayout(dir, out, pairs, origin) {
  const snapshots = []
  const source = path.join(dir, 'source')
  for (const { id, fixed, sourceDOM, localDOM } of pairs) {
    if (fixed || !sourceDOM || !localDOM) continue
    if (!/^\d{3}-\d+x\d+(?:-reduce)?-walk$/.test(id)) throw Error('Unexpected layout ID')
    const pair = async (file) => Promise.all([unpack(source, id, file), unpack(out, id, file)])
    const [a, b] = await pair('hydrated.computed')
    const counts = compareBoxes(a, b)
    const [x, y] = (await pair('hydrated')).map((r) => selectedMedia(r.media, origin))
    snapshots.push({ id, ...counts, sameMedia: same(x, y), sourceMedia: x.length, localMedia: y.length })
  }
  const fields = ['source', 'local', 'paired', 'geometry', 'typography', 'paint', 'sourceOnly', 'localOnly']
  return {
    scope:
      'Hydrated natural walks. Compare nonzero boxes at the same tag path and Framer name. Bounds are measured in CSS pixels to two decimals. Fonts and paint compare selected computed properties. Media compares selected image and video URLs and intrinsic sizes in DOM order. Live animations and decoding can change these observations.',
    properties: { typography: type, paint },
    summary: {
      snapshots: snapshots.length,
      sameMedia: snapshots.filter((s) => s.sameMedia).length,
      ...Object.fromEntries(fields.map((k) => [k, snapshots.reduce((n, r) => n + r[k], 0)])),
    },
    snapshots,
  }
}
