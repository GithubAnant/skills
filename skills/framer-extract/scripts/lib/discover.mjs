import { parse as html } from 'parse5'
import postcss from 'postcss'
import values from 'postcss-value-parser'
import parseSrcset from 'parse-srcset'
import { init, parse as imports } from 'es-module-lexer'
import { parse as parseJS } from 'acorn'
import { simple as walk } from 'acorn-walk'
import { canonical, displayURL, hasSensitiveParts } from './policy.mjs'

await init
const literalAsset =
  /\.(?:avif|png|gif|jpe?g|svg|webp|ico|mp[34]|mov|m4v|webm|opus|ogg|wav|woff2?|otf|ttf|json|vtt|wasm|glb|gltf|riv|splinecode|lottie|css)(?:[?#][^"'\s]*)?$/i
export function roleFor(path) {
  if (/\.(?:m?js|cjs)(\?|$)/i.test(path)) return 'script'
  if (/\.(?:woff2?|ttf|otf|eot)(\?|$)/i.test(path)) return 'font'
  if (/\.(?:mp[34]|mov|m4[av]|webm|ogg|opus|wav|vtt)(\?|$)/i.test(path)) return 'media'
  if (/\.(?:css)(\?|$)/i.test(path)) return 'stylesheet'
  if (/\.(?:json|wasm|fram(?:er(?:cms)?)?|glb|gltf|riv|splinecode|lottie)(\?|$)/i.test(path)) return 'fetch'
  return 'image'
}

// Static references supplement real requests (e.g. a phone-only image or a lazy route chunk).
// Only enqueue actual URLs, never inferred source maps or calls to hidden APIs.
export function discover(body, mime, url, importMap = {}, siteOrigin) {
  const edges = new Map()
  const facts = {
    media: [],
    keyframes: [],
    fonts: [],
    dynamicImports: 0,
    unresolved: [],
    warnings: [],
    importMap: {},
  }
  let base = url
  const add = (raw, via, type, from = base) => {
    if (
      typeof raw !== 'string' ||
      !raw.trim() ||
      /^\s*(#|data:|blob:|about:|javascript:|mailto:|sms:|tel:)/i.test(raw)
    )
      return
    const resolved = canonical(raw.trim(), from)
    if (!resolved || hasSensitiveParts(new URL(resolved))) return
    type ||= roleFor(resolved)
    const key = [via, type, resolved].join(' ')
    if (!edges.has(key)) edges.set(key, { url: resolved, via, type })
  }
  const srcset = (s, via = 'srcset') => {
    if (!s) return
    try {
      for (const candidate of parseSrcset(s)) add(candidate.url, via, 'image')
    } catch {
      facts.warnings.push('unparsed srcset')
    }
  }
  function css(source, inline = false) {
    if (!source) return
    try {
      const sheet = postcss.parse(inline ? 'x{' + source + '}' : source, { from: undefined })
      sheet.walkAtRules((rule) => {
        if (rule.name === 'import') {
          const first = values(rule.params).nodes[0]
          add(first?.type === 'function' ? first.nodes[0]?.value : first?.value, 'css-import', 'stylesheet')
        }
        if (rule.name === 'media' || rule.name === 'container') facts.media.push(rule.params)
        if (/keyframes$/i.test(rule.name)) facts.keyframes.push(rule.toString())
        if (rule.name === 'font-face') facts.fonts.push(rule.toString())
      })
      sheet.walkDecls((decl) => {
        if (!/url\(|image-set\(/i.test(decl.value)) return
        values(decl.value).walk((node) => {
          if (node.type !== 'function') return
          if (node.value.toLowerCase() === 'url')
            add(node.nodes[0]?.value, 'css-url', decl.prop === 'src' ? 'font' : undefined)
          if (/image-set$/i.test(node.value)) {
            for (const token of node.nodes)
              if (token.type === 'string') add(token.value, 'image-set', 'image')
          }
        })
      })
    } catch {
      facts.warnings.push('unparsed CSS')
    }
  }
  function js(source, module) {
    if (!source) return
    try {
      for (const item of imports(source)[0]) {
        if (item.type === 'import-meta' || item.typeOnly) continue
        if (item.type === 'dynamic') facts.dynamicImports++
        const name = item.specifier
        if (!name) {
          facts.unresolved.push({ kind: 'computed import', offset: item.start })
          continue
        }
        const mapping = { ...importMap, ...facts.importMap }
        const prefix = Object.keys(mapping)
          .filter((k) => k === name || (k.endsWith('/') && name.startsWith(k)))
          .sort((a, b) => b.length - a.length)[0]
        const spec = prefix ? mapping[prefix] + name.slice(prefix.length) : name
        if (!/^(?:https?:|\/|\.\.?\/)/.test(spec)) {
          if (!/^(?:data:|blob:)/.test(spec))
            facts.unresolved.push({ kind: 'bare import', name: spec.slice(0, 160) })
        } else
          add(
            spec,
            item.type === 'dynamic' ? 'dynamic-import' : 'module-import',
            /\.css(\?|$)/.test(spec) ? 'stylesheet' : 'script',
          )
      }
    } catch {
      facts.warnings.push('unparsed module imports')
    }
    try {
      const ast = parseJS(source, {
        ecmaVersion: 'latest',
        sourceType: module ? 'module' : 'script',
        allowHashBang: true,
        allowReturnOutsideFunction: true,
      })
      function literal(str) {
        if (typeof str !== 'string' || str.length > 16000) return
        if (/^https?:\/\/[^\s,]+/i.test(str) && /\s\d+(?:w|x)(?:,|$)/.test(str)) srcset(str, 'script-srcset')
        else if (/^https?:\/\/[^\s"'<>]+$/i.test(str) && literalAsset.test(str)) add(str, 'script-asset')
        else if (
          /^\s*(@font-face|@keyframes|@media|[.#][\w-]+[{ ])/i.test(str) &&
          /url\(|@keyframes/i.test(str)
        )
          css(str)
      }
      walk(ast, {
        Literal(node) {
          literal(node.value)
        },
        TemplateLiteral(node) {
          if (!node.expressions.length) literal(node.quasis[0]?.value?.cooked)
        },
        NewExpression(node) {
          const [first, second] = node.arguments
          if (
            node.callee.name === 'URL' &&
            typeof first?.value === 'string' &&
            second &&
            source.slice(second.start, second.end) === 'import.meta.url'
          ) {
            add(first.value, 'import-meta-url')
          }
        },
      })
    } catch {
      facts.warnings.push('unparsed script literals')
    }
  }
  function markup(source) {
    const nodes = []
    function visit(node) {
      if (node.tagName) nodes.push([node, Object.fromEntries(node.attrs.map((a) => [a.name, a.value]))])
      for (const child of node.childNodes || []) visit(child)
      if (node.content) visit(node.content)
    }
    visit(html(source))
    const baseTag = nodes.find(([n, a]) => n.tagName === 'base' && a.href)
    if (baseTag) base = canonical(baseTag[1].href, url) || url
    for (const [n, a] of nodes) {
      const tag = n.tagName
      const text = () => n.childNodes.map((c) => c.value || '').join('')
      if (a.style?.includes('url(')) css(a.style, true)
      if (a.media) facts.media.push(a.media)
      if (tag === 'style') css(text())
      if (tag === 'script') {
        if (a.src) add(a.src, 'script', 'script')
        else if (a.type === 'importmap') {
          try {
            for (const [k, v] of Object.entries(JSON.parse(text()).imports || {})) {
              const value = typeof v === 'string' && canonical(v, base)
              if (value && !hasSensitiveParts(new URL(value))) facts.importMap[k] = value
            }
          } catch {
            facts.warnings.push('unparsed import map')
          }
        } else if (!a.type || /^(module|(application|text)\/javascript)$/i.test(a.type))
          js(text(), a.type === 'module')
      }
      if (tag === 'link') {
        const rel = (a.rel || '').toLowerCase().split(/\s+/)
        const role = {
          style: 'stylesheet',
          script: 'script',
          image: 'image',
          font: 'font',
          video: 'media',
          audio: 'media',
          fetch: 'fetch',
        }[a.as]
        if (rel.includes('stylesheet')) add(a.href, 'stylesheet', 'stylesheet')
        else if (rel.includes('modulepreload')) add(a.href, 'modulepreload', 'script')
        else if (rel.includes('manifest')) add(a.href, 'manifest', 'manifest')
        else if (rel.some((r) => r.includes('icon'))) add(a.href, 'icon', 'image')
        else if (rel.includes('preload') || rel.includes('prefetch'))
          add(a.href, 'preload', role || (a.as === 'document' ? 'route' : undefined))
        else if (rel.includes('alternate') && a.hreflang) add(a.href, 'alternate', 'route')
        srcset(a.imagesrcset, 'link-srcset')
      }
      if (tag === 'meta') {
        const key = a.property || a.name || ''
        if (/^(og:image(:url|:secure_url)?|twitter:image(:src)?|msapplication-TileImage)$/i.test(key))
          add(a.content, 'social-image', 'image')
        if (/^framer-search-index/i.test(key)) add(a.content, 'search-index', 'fetch')
        if (key === 'generator') facts.generator = a.content
      }
      if (tag === 'a' && !Object.hasOwn(a, 'download')) add(a.href, 'link', 'route')
      if (['img', 'source', 'picture', 'video', 'audio', 'track', 'embed', 'input'].includes(tag)) {
        if (tag !== 'input' || a.type === 'image') {
          add(a.src, tag, ['video', 'audio', 'track'].includes(tag) ? 'media' : undefined)
          add(a['data-src'], 'data-src')
          add(a.poster, 'poster', 'image')
          srcset(a.srcset)
          srcset(a['data-srcset'], 'data-srcset')
        }
      }
      if (['image', 'use', 'feImage'].includes(tag)) add(a.href, 'svg-reference', 'image')
      if (tag === 'iframe' && a.src) add(a.src, 'embedded-frame', 'iframe')
    }
  }
  const type = mime.split(';')[0].toLowerCase()
  const path = new URL(url).pathname
  // Framer serves binary CMS ranges with a JavaScript content type on some hosts.
  // The browser uses them as byte buffers. Preserve the response verbatim.
  if (siteOrigin && /\/searchIndex(?:[-.][^/]*)?\.json$/i.test(path)) {
    try {
      const entries = JSON.parse(body)
      facts.searchRoutes = []
      for (const [key, metadata] of Object.entries(entries)) {
        if (!/^\/(?!\/)/.test(key) || !metadata || typeof metadata !== 'object') continue
        const page = canonical(key, siteOrigin)
        if (!page || new URL(page).origin !== siteOrigin || hasSensitiveParts(new URL(page))) continue
        facts.searchRoutes.push({
          url: page,
          title: typeof metadata.title === 'string' ? metadata.title : undefined,
        })
        add(page, 'search-index-route', 'route', siteOrigin)
      }
    } catch {
      facts.warnings.push('unparsed search index')
    }
  } else if (/\.framercms$/i.test(path)) {
    facts.cms = { range: new URL(url).searchParams.get('range'), bytes: body.length }
  } else if (type.includes('text/html') || type === 'image/svg+xml' || type === 'application/xhtml+xml')
    markup(body.toString())
  else if (type.includes('javascript') || /\.m?js$/i.test(path)) js(body.toString(), true)
  else if (type === 'text/css' || path.endsWith('.css')) css(body.toString())
  else if (type.includes('manifest') || /(\.webmanifest|manifest\.json)$/i.test(path)) {
    try {
      const manifest = JSON.parse(body)
      for (const entry of [...(manifest.icons || []), ...(manifest.screenshots || [])])
        add(entry.src, 'manifest-image', 'image')
      add(manifest.start_url, 'manifest-start', 'route')
      for (const shortcut of manifest.shortcuts || []) {
        add(shortcut.url, 'manifest-shortcut', 'route')
        for (const icon of shortcut.icons || []) add(icon.src, 'manifest-icon', 'image')
      }
    } catch {
      facts.warnings.push('unparsed manifest')
    }
  }
  for (const key of ['media', 'keyframes', 'fonts', 'warnings']) facts[key] = [...new Set(facts[key])]
  return { url: displayURL(url), edges: [...edges.values()], ...facts }
}
