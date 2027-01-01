import fs from 'node:fs/promises'
import path from 'node:path'

const escape = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
function rows(title, items) {
  if (!items.length) return ''
  return `<details><summary>${escape(title)} <small>${items.length}</small></summary><ul>${items.map((t) => '<li>' + escape(t) + '</li>').join('')}</ul></details>`
}
export async function buildReport(r, out) {
  const s = r.summary
  const resampled = s.scope === 'offline resample'
  const reference = resampled ? 'Original address (offline)' : 'Source'
  const layout = s.layout
  const motion = s.motionDefinitions
  const details = motion
    ? `<p><a href="motion-comparison.json">Animation comparison</a> · ${motion.equal} of ${motion.source} source effects matched by target, phase, timing, playback rate and keyframes. ${motion.localOnly} local effects had no counterpart in the same step. ${motion.sameDefinitionOtherStep ? `Of the unmatched effects, ${motion.sameDefinitionOtherStep} pairs shared a definition across different steps. ` : ''}Identical definitions can start at different times.</p>`
    : ''
  const data = JSON.stringify(r.frames).replaceAll('<', '\\u003c')
  const issue = (t) => [t.id, t.kind, t.detail].join(' · ')
  const block = (t) => [t.reason, t.type, t.url].join(' · ')
  const record = r.pairs
    .filter((p) => p.recorded)
    .map(
      (p) =>
        `<p>${escape(p.id)} · <a href="../source/${p.id}/walk.webm">Source recording</a> · <a href="${p.id}/walk.webm">Local recording</a></p>`,
    )
    .join('')
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' file: data:; base-uri 'none'; form-action 'none'; connect-src 'none'">
<title>Framer Extract · Offline evidence</title><style>
:root{color-scheme:light dark;--bg:#f7f7f3;--ink:#242925;--muted:#566159;--line:#ced3cb;--accent:#11694d;--alert:#95510e;--box:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#151917;--ink:#eef2eb;--muted:#a4b1a6;--line:#414a43;--accent:#86dac3;--alert:#ffc678;--box:#222825}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.52 system-ui,sans-serif}main{margin:auto;max-width:1120px;padding:38px 24px 80px}
header{display:flex;justify-content:space-between;color:var(--muted);font-size:13px}h1{font-size:clamp(26px,4.2vw,44px);line-height:1.1;letter-spacing:-.045em;margin:12px 0;overflow-wrap:anywhere}h2{letter-spacing:-.03em;font-size:23px;margin:30px 0 10px}p{margin:8px 0;color:var(--muted)}a{color:var(--accent);text-underline-offset:3px}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:24px 0;border-block:1px solid var(--line);gap:16px;padding:18px 0}.stats b{display:block;font-size:28px;letter-spacing:-.035em;font-variant-numeric:tabular-nums}.stats span,small{font-size:13px;color:var(--muted)}
nav{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0}select,button{font:inherit;color:inherit;background:var(--box);padding:8px 12px;border-radius:8px;border:1px solid var(--line);cursor:pointer}select{flex:1;min-width:140px;max-width:100%}
figure{position:relative;overflow:hidden;border:1px solid var(--line);background:var(--box);margin:10px auto 0;max-width:100%}img{width:100%;display:block}#right{position:absolute;inset:0;clip-path:inset(0 0 0 50%)}#line{height:100%;position:absolute;top:0;left:50%;width:2px;background:#ec7526}
.compare{display:grid;grid-template-columns:auto 1fr auto;gap:14px;align-items:center;margin:12px 0}input{accent-color:var(--accent);min-width:0;width:100%}
details{border-top:1px solid var(--line);padding:11px 0}summary{cursor:pointer;font-weight:600}li{overflow-wrap:anywhere;margin:8px 0}#measure{font-variant-numeric:tabular-nums}.warning{color:var(--alert)}#path{overflow-wrap:anywhere}code{font-size:13px}footer{margin-top:20px;border-top:1px solid var(--line);padding:20px 0}
@media(max-width:650px){main{padding:22px 16px}.stats{grid-template-columns:1fr 1fr}header{display:block}select{flex-basis:100%}nav{gap:6px}button{font-size:14px}}
</style></head>
<body><main>
<header><span>Framer Extract &nbsp;/&nbsp; Private runtime mirror</span><span>${escape(r.generated.slice(0, 19).replace('T', ' '))} UTC</span></header>
<h1>${escape(new URL(r.entry).hostname)}</h1>
${resampled ? '<p><strong>Offline resample</strong> · Both windows use the archived bytes. The first keeps the original address and the second uses the private hostname. These checks do not contact the current site.</p>' : ''}
<p class="warning">${s.status === 'incomplete' ? 'Coverage gaps found' : s.status === 'review' ? 'Inspect flagged differences' : 'Sampled checks passed'} · ${s.errors} errors · ${s.flaggedFrames} flagged frames · ${s.unvisited} unvisited routes</p>
<div class="stats"><div><b>${s.testedPages ?? s.pages} × ${s.testedProfiles ?? s.profiles}</b><span>Tested pages × profiles</span></div><div><b>${s.urlCount}</b><span>Archived URLs · ${(s.bytes / 1048576).toFixed(1)} MiB</span></div><div><b>${s.actionsPassed}/${s.actionsAttempted}</b><span>Local actions completed</span></div><div><b>${s.offlineMisses}</b><span>Offline misses · ${s.offlinePublicReads} public reads</span></div></div>
<h2>Frame comparison</h2>
<p>${s.withinTolerance} of ${s.shots} pairs stayed within ${r.reviewPercent}% changed pixels. ${s.exact} were identical. Each changed pixel differs by more than ${r.threshold} out of 255 in at least one RGB channel. No masks or resizing.</p>
<p>${s.timedWithinTolerance} of ${s.timed} matched-clock pairs stayed within that threshold. ${s.timedExact} matched every pixel. Other pairs use live browser timing and normal video playback.</p>
${s.scrollDuringScreenshot ? `<p class="warning">The viewport moved during ${s.scrollDuringScreenshot} screenshot pairs, including ${s.timedScrollDuringScreenshot} timed pairs. Native smooth scrolling can continue while the JavaScript clock is paused. Check the before and after positions. The pixel counts include these frames.</p>` : ''}
${s.timedScrollSamples ? `<p>The controlled scroll walk followed the measured path. ${s.alignedScrollPositions} of ${s.timedScrollSamples} checkpoints landed at the same coordinates. ${s.timedScrollExact} matched every pixel and ${s.timedScrollWithinTolerance} stayed within the limit.</p>` : ''}
${s.effectCheckpoints ? `<p>At ${s.matchedEffects} of ${s.effectCheckpoints} timed checkpoints with native effects, both pages had the same active animation state, progress, transform and opacity. Timed runs control the JavaScript and browser animation clocks. Interactive replay uses natural time.</p>` : ''}
${s.movingStyleCheckpoints ? `<p>At ${s.matchedMovingStyles} of ${s.movingStyleCheckpoints} checkpoints, the tracked on-screen elements with changing motion styles matched exactly. This includes JavaScript-driven changes that do not appear in the browser’s animation list. Compare the saved movingStyles and per-frame traces for details.</p>` : ''}
${s.videoCheckpoints ? `<p>Visible playing clips were sampled at a shared timestamp. ${s.matchedVideoFrames} of ${s.videoCheckpoints} video samples presented the same clip and frame timestamp. ${s.unconfirmedVideoFrames} were unconfirmed on at least one side. ${s.unpairedVideos || 0} lacked a matching player. ${s.differentVideoFrames - (s.unpairedVideos || 0)} shared clips differed in requested or presented time.</p>` : ''}
<section id="viewer">
<nav><select id="choose" aria-label="Select a frame"></select><button id="prev">Previous</button><button id="next">Next</button><button id="flagged">Flagged only</button><button id="timed">Timed only</button><button id="worst">Largest changes first</button></nav>
<p id="path"></p><p id="measure" aria-live="polite"></p>
<figure id="frame"><img id="left" alt="${reference}"><img id="right" alt="Local replay"><div id="line"></div></figure>
<div class="compare"><a id="src">${reference}</a><input id="split" type="range" aria-label="Comparison divider" min="0" max="100" value="50"><a id="dst">Local</a></div>
<a id="diff">Open difference image</a></section>
<h2>Coverage</h2>${resampled ? `<p>${s.timed} timed comparisons using archived resources. ${s.textMatches} matching text samples. The original capture and verification are unchanged.</p>` : `<p>${s.sourceWalks} source walks, ${s.offlineWalks} offline walks. ${s.sampledFrames.toLocaleString('en-US')} natural frame samples and ${s.sourceAnimations} animation objects observed across source walks. ${s.importEdges} resolved module edges. ${s.textMatches} matching text samples.</p>`}${details}
${layout?.snapshots ? `<p><a href="layout-comparison.json">Layout comparison</a> · Of ${layout.paired} paired boxes, ${layout.geometry} had matching position and size, ${layout.typography} matched the selected typography properties and ${layout.paint} matched the selected paint properties. ${layout.sourceOnly} source and ${layout.localOnly} local boxes had no counterpart. ${layout.sameMedia} of ${layout.snapshots} live snapshots selected the same media URLs and dimensions.</p>` : ''}
<p>${escape(
    Object.entries(s.roles)
      .map(([k, v]) => k + ' ' + v)
      .join(' · '),
  )}</p>${record}
<h2>Limits and exceptions</h2>
<p>Only captured routes, states and assets have evidence. Form submission, trackers, editor tools, external navigation and active endpoints are disabled. This archive contains the published runtime. Framer editor data, private CMS access and ownership rights are outside its scope.</p>
${rows('Errors', r.failures.map(issue))}${rows('Review notes', r.notes.map(issue))}
${rows('Unvisited routes', r.unvisited)}${rows('Source blocks', r.blockedSource.map(block))}${rows('Local blocks', r.blockedLocal.map(block))}
${rows(
  'Unresolved imports',
  r.unresolvedImports.map((t) => t.kind + ' · ' + t.module + ' · ' + (t.offset ?? t.name)),
)}
${rows(
  'Parsing limitations',
  r.warnings.map((t) => t.url + ' · ' + t.warnings.join(', ')),
)}
<footer><a href="comparison.json">Comparison data</a> · <a href="../manifest.json">URL manifest</a> · <a href="../graph.json">Dependency graph</a> · <a href="network.json">Offline request log</a>
<p>This report uses local images beside it. Keep the archive folder together. Open the site only with the replay command.</p></footer></main>
<script>
const all=${data},by=id=>document.getElementById(id),select=by('choose');
let filtered=false,timed=false,items=all;
function display(){
  const f=items[Number(select.value)];if(!f)return;
  by('path').textContent=f.path+' · '+f.profile.width+' × '+f.profile.height+' · '+(f.profile.dpr||1)+'× DPR'+(f.profile.touch?' · touch':'')+(f.profile.reduced?' · reduced motion':'')+' · '+(f.matchedClock?f.ms+' ms fixed clock'+(f.actionMs!=null?' · '+f.actionMs+' ms after action':''):f.elapsed[0]!==null?'source '+f.elapsed[0]+' ms, local '+f.elapsed[1]+' ms':'live state');
  const status=[f.nonIdentical ? f.nonIdentical.toLocaleString()+' pixels differ at any level' : 'Every RGB value matches', f.percent+'% over the channel threshold'];
  if(f.effects) status.push(f.effects.match ? f.effects.source+' matching animation states' : 'Animation states differ ('+f.effects.source+' / '+f.effects.local+')');
  if(f.movingStyles) status.push(f.movingStyles.match ? f.movingStyles.source+' matching style samples' : 'Tracked motion styles differ');
  if(f.video) status.push(f.video.confirmed+'/'+f.video.count+' confirmed video matches');
  if(f.flags.includes('scroll during screenshot'))status.push('Scroll from '+f.scroll.map((xy,i)=>xy.join(',')+' to '+(f.scrollAfter[i]?.join(',')||'unknown')).join(' / ')+' px');
  if(f.changed && f.insideVideoOrCanvas != null) status.push(f.insideVideoOrCanvas.toLocaleString()+' of '+f.changed.toLocaleString()+' above-threshold pixels overlap a video or canvas rectangle');
  if(f.flags.length) status.push(f.flags.join(', '));
  by('measure').textContent=status.join(' · ');
  by('measure').className=f.flags.length?'warning':'';
  by('left').src=by('src').href=f.src;by('right').src=by('dst').href=f.dst;
  by('frame').style.width=Math.min(f.profile.width,Math.round(760*f.profile.width/f.profile.height))+'px';
  by('diff').hidden=!f.diff;by('diff').href=f.diff||'';
}
function populate(){
  const subset=timed?all.filter(f=>f.matchedClock):Array.from(all);
  if(worst)subset.sort((a,b)=>(b.changed/b.pixels-a.changed/a.pixels)||(b.nonIdentical/b.pixels-a.nonIdentical/a.pixels));
  by('flagged').disabled=!subset.some(f=>f.flags.length);
  if(by('flagged').disabled)filtered=false;
  items=filtered?subset.filter(f=>f.flags.length):subset;
  by('timed').textContent=timed?'Include live':'Timed only';
  by('flagged').textContent=filtered?'Include unflagged':'Flagged only';
  by('worst').textContent=worst?'Original order':'Largest changes first';
  select.replaceChildren(...items.map((f,i)=>new Option((f.flags.length?'• ':'')+f.id+' / '+f.name,i)));display()
}
let worst=false;
by('timed').disabled=!all.some(f=>f.matchedClock)||all.every(f=>f.matchedClock);
by('worst').onclick=()=>{worst=!worst;populate()};
by('timed').onclick=()=>{timed=!timed;populate()};
by('flagged').onclick=()=>{filtered=!filtered;populate()};
by('prev').onclick=()=>{select.selectedIndex=(select.selectedIndex+items.length-1)%items.length;display()};
by('next').onclick=()=>{select.selectedIndex=(select.selectedIndex+1)%items.length;display()};
by('split').oninput=e=>{by('right').style.clipPath='inset(0 0 0 '+e.target.value+'%)';by('line').style.left=e.target.value+'%'};
select.onchange=display;if(all.length)populate();else by('viewer').hidden=true;
</script></body></html>`
  await fs.writeFile(path.join(out, 'report.html'), page)
}
