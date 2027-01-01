# Capture and evidence reference

Use the script relative to the installed skill. `node "$tool" --help` lists all options. Keep source material, output, evidence and any separate rebuild in distinct directories.

## Scope a capture

```sh
node "$tool" capture "$URL" --out "$NEW_DIR" \
  --pages 12 --route /work --route /work/first-project \
  --sizes 1440x900,1280x820,1279x820,810x900,809x900,390x844 \
  --times 0,120,320,650,1250,2200 --action-times 150,700 --timed-scroll --all-reduced \
  --actions "$JOURNEYS" --watch '[data-framer-name="Hero"]' --record entry
```

Use actual paths, sizes and selectors. `inspect` prints matched media queries and the adjacent pixel widths for each discovered min/max breakpoint. Entry URL and explicit routes take priority over discovered same-origin anchors and routes listed in a published Framer search index. The index may list a real `/404` page. Its HTTP status is preserved. Set `--pages 1` to inspect one page. Different query strings retain distinct identities. Query routes require explicit selection. Plain section anchors are preserved on entry and in replay. They share the same document bytes. Test in-page navigation by clicking its link and asserting `hash`. No path guessing or private integrations.

`--sizes` sets CSS viewport pixels at DPR 1 by default. Capture, links and replay also support `--dpr 2` or `--dpr 3` for high-density assets and `--touch` for Chromium mobile layout and taps. Use a separate capture for a different device scale or input mode. The flags apply to every selected width. Use `--sizes 390x844 --dpr 3 --touch` for a phone experiment. Higher density increases image storage and comparison memory approximately with the square of DPR. Hover and keyboard focus remain explicit probes. Emulation cannot establish physical device or Safari fidelity. The narrowest viewport repeats with reduced motion. `--all-reduced` repeats each. Timed samples use a separate session, a controlled JavaScript clock, observed native animation timing and synchronized visible video. Use the natural walkthrough for real playback, easing and input behavior. An instrumented timeline can differ from a native compositor, especially for scripts, spring physics and canvas.

For a site with dark mode, localized text or time-dependent pages, match the intended environment. For example, `--scheme dark --locale en-IN --timezone Asia/Kolkata` sets the browser preference, the request language and the time zone for all sessions in that archive. Defaults are `light`, `en-US` and `UTC`. Use a separate output folder for each language or theme because a URL can return different bytes.

The controlled clock repeats focus, hover, menu, click, keyboard, back and explicit scroll steps after the entry sequence. The default is `--action-times 150,700`. Use `--action-times none` to skip the timed controls. Each value is measured from that action. When the final requested time precedes the step's settling delay, the tool also saves a frame at that delay (by default 1,350 ms for clicks and 600 ms for other actions). Earlier focus and menu differences remain visible as transition notes. A mismatch at the last frame is a verification failure. The natural walk still performs automatic lazy scrolling. The timed pass skips automatic scrolling unless you choose `--timed-scroll`. Use explicit scroll steps to inspect a particular scroll effect. Timing reports retain both the absolute virtual clock and the per-action offset.

The default maximums are 700 response URLs, 256 MiB of decoded bodies, 48 MiB per resource and 32 scroll advances per walk. Evidence is additional. Adjust `--max-files`, `--max-mb`, `--file-mb`, `--scrolls`, `--scroll-delay`, `--settle` and `--max-frames` to the site and free space. Counts include distinct responsive URLs. Each additional profile and route creates evidence. `--record entry` saves the first natural source and local walk as silent WebM, `--record all` saves every natural walk. If the recorder is missing, use `pnpm exec playwright-core install ffmpeg` from the skill directory.

### Distinguish timed and live evidence

- Use `--timed-scroll` on capture or resample to replay the positions the browser actually visited. Each side receives the same sequence, even if delayed video or CMS content changes the page height. The sweep follows the entry samples and precedes the controls. It records the middle where available, the bottom or last measured position, and the return to the top. A page that fits in its viewport needs no extra sweep. The command requires an automatic walk. With `--action-times none`, an explicit `--timed-scroll` still runs. Each step lists the requested and achieved coordinates in `run.json`. Check for a truncated path, a moved target, a different document height and failed controls after scrolling.
- In new captures, `clockMode` is `aligned-v2`. The sampler starts a paused JavaScript clock and holds the Chromium animation timeline at zero while it advances observed effects. It honors explicit start times, including zero. A separate real-time walkthrough and interactive replay use the native clock. Repeating `verify` on an older archive uses the original timing strategy so the source and local evidence stay comparable.
- With `paintSync`, the first 160 ms after a timed click wait for native rendering opportunities between simulated clock ticks. The browser’s isolated frame observer has no access to application variables. Check `paintTurns` for the number observed. These waits leave the sampled timestamp unchanged. A route may still take a different amount of time to commit. With `scrollSync`, the browser also gets a render opportunity right after each controlled scroll. This lets intersection observers react at the scroll time before the first simulated frame.
- Inspect a timed shot’s `effects` in `run.json` for actual progress, current time, opacity, transform and the declared or observed starting time. The report counts checkpoints where these values agree for all observed native effects. No active effects at either checkpoint gives no proof of motion. Compare the sparse frame samples too. The `movingStyles` field separately checks observed on-screen elements whose opacity, transform, translate, rotate, scale, filter or clipping changed between sampled frames. This covers some JavaScript-driven springs that expose no native animation. It is limited to tracked elements and can overlap the native-effect checks.
- For a playing video, the fixed pass seeks to the shared clock time modulo clip duration. It gives a visible, loading clip up to 1.4 seconds of real decoding time and records the requested time, media clock and actual presentation timestamp when available. A callback that arrived only during the seek stays unconfirmed. The `duringSeek` field preserves it for inspection. The live walk never repositions clips. Inspect `surfaces` for visible canvas and video bounds. The difference report counts overlap with those rectangles once per pixel, even when boxes overlap. This diagnostic does not attribute the change to a particular layer or exclude it from the score.
- New natural input measurements use dispatch time when the original document is still present. A hard navigation can destroy that document, leaving the pre-action marker as the available reference. Review the actual elapsed times, especially under high load.
- Native smooth scrolling can continue while the JavaScript and animation clocks are paused. Each new shot records `scroll` just before capture and `scrollAfter` just afterward. A change flags the pair without removing it from the totals. Inspect the real-time `clickScrolls` paths in `motion --compare` and check the settled target. Each path reports sampled positions, the first and last changes relative to dispatch and the interval between those observations. A gap between frames can hide movement. Older traces use the last recorded position before the click when available. A reloaded page may have no remaining trace of its earlier click.
- A player at the edge of the screen may appear on only one side during a scroll. The comparison pairs known video URLs in occurrence order, notes reordered players, and counts unmatched clips separately within `differentVideoFrames` as `unpairedVideos`. A missing counterpart does not establish a timestamp difference for another clip.

### Recheck an existing copy

Run `node "$tool" resample "$ARCHIVE"` to compare the exact same saved resources with the current clock, without downloading the site again. Narrow the check with `--route /work --viewport 1024x768` to select recorded runs at one size. Matching reduced-motion profiles are included. The default repeats the saved timed plan and offsets. Use `node "$tool" resample "$ARCHIVE" --timed-scroll` for a separate test that includes the natural walk’s saved scroll path. This can change later interaction times and names. Compare that pass separately.

Both sides use an offline, isolated browser with service workers, writes and outbound networking blocked. The first renders archived resources at their original address. The second uses the mirror hostname. Read `resample-*/report.html`, `origin/runs.json`, `runs.json` and `network.json` inside the new result folder. The original manifest, source evidence and verification stay unchanged. This isolates replay differences from a changed CDN response or a new site version. Only a fresh public capture can check the current website.

## Safe journeys

Use a JSON array. Optional fields on a journey are `path`, `minWidth`, `maxWidth` and `reduced`. Paths are matched exactly, without query or fragment. Supply CSS selectors from the hydrated DOM. The first matching element is used. Playwright `:visible` can disambiguate breakpoint duplicates.

```json
[
  {
    "path": "/",
    "maxWidth": 809,
    "steps": [
      {"type":"click","selector":"button[aria-label='Menu']:visible","expect":{"visible":"nav a[href='/work']"}},
      {"type":"click","selector":"nav a[href='/work']:visible","expect":{"path":"/work","text":"Selected work"},"after":1400}
    ]
  },
  {
    "path": "/work",
    "steps": [
      {"type":"focus","selector":"article a:visible"},
      {"type":"hover","selector":"article a:visible","after":400},
      {"type":"scroll","y":900},
      {"type":"wait","ms":350},
      {"type":"click","selector":"button[aria-label='Open gallery']","expect":{"visible":"[role=dialog]"}},
      {"type":"escape","expect":{"hidden":"[role=dialog]"}}
    ]
  }
]
```

Steps also support `back`. `after` is a target delay before the settled sample in milliseconds. Expected outcomes may use `path`, `hash` (including the leading `#`), `visible`, `hidden`, `inViewport` and `text`. A visible DOM node can sit below the fold. For a section jump, use `"expect":{"hash":"#6","inViewport":"[id=\"6\"]"}` to require an intersecting, nontransparent target. This does not rule out another element covering it. Several journeys matching one starting page run sequentially in a single tab. Add the destination with `--route` when necessary. Use `--no-auto` to replace the automatic scroll, focus, hover, menu and navigation sequence. A matching custom sequence replaces the automatic final link click. No arbitrary JavaScript, form filling or submission is accepted.

## Check linked pages

Run `node "$tool" links "$ARCHIVE" --viewport 1440x900` and repeat at the most important narrow width. This separate offline audit clicks one visible link for each distinct same-site document destination on each source page, then exercises Back. The address can change before the old content disappears. On both the forward and return trips, it waits for the title and available heading, checks visible media, and requires at least 80% coverage of distinct visible source words longer than two characters. If the destination contains words absent from the page being left, it requires at least one of those words. It checks again after 180 ms or more and allows up to 4.2 seconds for content to settle after the URL and network checks. Inspect the first observation alongside the final one and the separate `returnCheck`. A rotating title can warrant manual review. Read `links-*/links.json` for per-route evidence. It prefers the corresponding captured viewport, otherwise it uses the first captured layout. Always review layout-specific text when comparing different widths.

For an additional offline check, run `node "$tool" links "$ARCHIVE" --viewport 390x844 --dpr 3 --touch`. The recorded reference remains the captured layout, so this check cannot establish matching high-density pixels without a corresponding source pass.

Use `--route /work` to select a starting page, `--limit 120` to adjust the default 80-click cap or `--reduced` to emulate reduced motion. Navigation hidden behind a menu and alternate controls for the same link need targeted steps. An uncaptured destination is reported and skipped. There is no online fallback.

Run `node "$tool" links "$ARCHIVE" --anchors --viewport 390x844` for a separate offline check of same-page links. This follows each distinct plain fragment, checks the HTML ID or named anchor (including numeric IDs), waits for scrolling to settle and records the target bounds, viewport visibility, motion and URL hash. A visible settled target plus movement or a matching fragment passes. A missing hash is flagged for review even if the site scrolled correctly. Check `anchors-*/anchors.json`. Custom script-only actions, links into another document's fragment, text fragments and query-bearing fragments need explicit journeys. A visible target alone cannot rule out a sticky overlay.

If lazy content above a section pushes it below the viewport after an otherwise successful scroll, repeat the anchor test with `--stabilize-anchors`. This optional aid first reserves space for lazy videos with a known decoded aspect ratio. It uses an unobtrusive fallback only for exact archived sources without explicit size attributes or posters. Author CSS and decoded video dimensions take precedence. The manifest stores `videoHints`. Older archives use the saved DOM measurements. If a target still moves, the aid applies a measured scroll adjustment when the old destination was reached, the hash matches, the target is offscreen and the page and target grew by the same amount. User input or a window resize cancels the adjustment. Check `videoSizeHints`, `adjustments`, `displacedTargets` and `largestShift` in CSS pixels. Keep both reports. Enable the aid in interactive playback with `replay "$ARCHIVE" --stabilize-anchors`. Capture, ordinary replay and `verify` retain the original behavior. This option never changes the archived files.

## Check natural video playback

On a route with video, run `node "$tool" replay "$ARCHIVE" --route /work --smoke --check-video`. Add the same viewport, touch, reduced-motion and optional anchor settings as the launcher. This separate offline test scrolls each of the first 40 video elements present after settling into view. For each player it waits up to 1.8 seconds for distinct media timestamps and an increasing presented-frame count over at least 240 ms while visible and playing. It never seeks, starts a player or changes the audio settings.

Inspect `playback.results`, the first and last presentation samples, player errors, the cap and the final element count. An intentionally paused, hidden or ended video may be correct. Very slow frame rates, swapped nodes, carousels and newly inserted players may require a targeted interaction. An advancing player confirms presentation on the replay. It does not establish simultaneous timing with the original, or rule out overlays. Compare against the natural source walk and timed samples separately.

## Inputs and boundaries

Use `--export /absolute/path/to/static-build` with its public HTTPS origin as the positional URL for a wholly local source. Export files must be publishable website files only. A route maps to its path, its `index.html` or the corresponding `.html` file. Store third-party files beneath `_hosts/<hostname>/<path>`. Export paths cannot distinguish different bytes behind the same filename with different queries. Symlinks and hidden paths are blocked. Never point at a home directory, repository root, credential store, browser profile or Framer editor project.

The browser has an isolated profile and a disabled direct network path. During public capture the reader makes allowlisted HTTPS reads, validates resolved public addresses and supplies decoded response bodies to the browser. It sends no session cookies, credentials, request bodies or private headers. Later profiles reuse captured representations of the same URL. Dynamic content, content negotiation and identity-dependent responses may therefore differ from a personal browser. The browser automation never imports a personal session.

For responsive sizes found only in markup, CSS or script image sets, a generic request can return another encoding. When Chromium used a consistent, recognized image Accept header on the same origin, the reader uses those format preferences for additional image candidates. Inspect each resource’s `via`, `imageAccept` and `mime` fields in the manifest. Metadata images keep their own request behavior. This leaves existing captures and authorized exports untouched.

Exclude material with protected music, including soundtracks in video. Public standalone audio files are excluded. Use authorized, user-supplied media in a static export when appropriate.

Only the site and approved asset hosts are eligible. Additional `--allow-host static.example.org` flags permit exact public static hosts after checking their purpose and permissions. Include approved redirect destinations as well. Do not allowlist a gateway or tracker to clear a warning. If the entry redirects across domains, use the final verified public URL directly. Isolated replay answers from the archive even when the runtime constructs an absolute CDN URL. External links, form submissions, analytics, editor tools, popups, live connections and uncaptured requests remain unavailable. Some embeds, streaming media, workers, geolocation and clipboard behavior will be missing. Outbound denial is enforced by the runner, so keep raw responses inert.

## Inspect real animation data

Use `inspect` to list run IDs and verification folders. The folder name for `--compare` is the `verify-…` directory beside `source`. This read-only command uses archived data and prints JSON, so no browser or website is required.

```sh
node "$tool" motion "$ARCHIVE" --compare "$VERIFY_FOLDER_NAME"
node "$tool" motion "$ARCHIVE" --run 000-1440x900-walk
node "$tool" motion "$ARCHIVE" --run 000-1440x900-walk --effect 2 --compare "$VERIFY_FOLDER_NAME"
node "$tool" motion "$ARCHIVE" --run 000-1440x900-walk --target 3
```

With `--compare` alone, inspect totals and unmatched effects across natural walks. An equal pair has an identical recorded selector, Framer name, step, kind, name, property list, timing, playback rate and keyframes. A timing match cannot establish that the effects began simultaneously. Repeated components can share a selector. Matching prefers identical definitions and reports leftovers. Review the actual frames too.

For clicks that scroll the viewport, `clickScrolls.matchedPositions` compares elapsed times at exact shared coordinates. It requires the same starting point and skips repeated positions or ambiguous clicks. Inspect the number of common observations, destination and full paths. The largest measured offset applies only to the common samples. It gives no bound on the unsampled intervals.

For an independent timer such as an autoplaying carousel, the same effect can begin during scrolling on one side and during hover on the other. Check `differentSteps` for unique pairs among unmatched effects with identical targets and definitions in different steps. Their observation times are measured from each document’s own time origin. They remain in the strict unmatched totals. Duplicated or unreadable leftovers are never paired this way.

With a run ID, list observed effects and targets, then choose a zero-based effect index or a document-local target ID from that list. An effect includes the browser’s keyframes, computed timing and easing, together with its element’s sparse computed-style samples. A target includes changes even when no native effect was observed. Read the named `columns` alongside each sample’s `values`. When comparing targets, the replay trace is included only for an unambiguous match. Default traces describe the final document. Add `--trace motion-before-003` for a saved pre-click trace when a full navigation replaced it. Use the actual stem written in that run.

## Inspect the evidence

- `manifest.json` maps canonical URLs to original decoded bodies, SHA-256, MIME type, byte count, roles and redirects. It also records scope, source type, unvisited routes, missing requests and blocks. `originals/` is content-addressed. Do not execute or publish it.
- `graph.json` identifies static and dynamic module edges, import maps, CSS rules, media queries, keyframes, font faces, manifests, responsive sources and unresolved expressions. Browser-only requests are in `source/network.json` and each `verify-*/network.json`. Script literals are leads, not evidence of use.
- `source/<run>/` and `verify-*/<run>/` contain corresponding evidence. `run.json` lists actions, outcomes, warnings and timestamps. Each screenshot has a corresponding `.text.txt.gz` recording of normalized visible text. `hydrated.html.txt` and `scrolled.html.txt` hold inert DOM snapshots. The corresponding compressed JSON records include visible text, hydration data, scripts, links, CMS-rendered content, resources, media, posters, fonts, breakpoints, icons and forms. Read with `gzip -dc FILE.json.gz`. CSSOM, SVG and indexed computed styles are separate gzip files. Each element’s `style`, `before` and `after` index into `styles`. Computed-style capture is capped at 7,500 body elements per snapshot.
- `motion.json.gz` stores the live animation objects, effect keyframes, easing, times, cancellation and per-frame computed changes. Each change references a target ID and the named columns. Look at `motion-before-*.json.gz` when navigation replaced the document. Framer's appear data and breakpoint tables are in the hydrated scripts. Sampling uses a bounded target set, so add `--watch` for a critical moving element. Canvas and WebGL pixels can be compared but their internal scene graph is not reconstructed.
- `verify-*/layout-comparison.json` compares nonzero element boxes at the same structural location and Framer name in the hydrated natural walks. Check the unmatched counts and examples of geometry, typography and paint changes. Media results compare the selected image and video URLs and intrinsic dimensions in DOM order. Different load phases may temporarily change these measurements.
- `verify-*/motion-comparison.json` records equality counts and unmatched native effects by natural walk. Use the `motion` command above to inspect an individual difference.
- `verify-*/comparison.json` and `report.html` show paired images, raw pixel counts, changed-pixel overlays, timestamps, visible text matches, errors, unresolved imports, skips, differences and offline misses. Keep these files beside the evidence. A pixel is flagged if any RGB channel changes by more than 16 of 255. The 0.5% review threshold is a triage setting. See the exact-match counts as well. No resizing, alignment correction or masking is applied.
- Exit 1 indicates a command or capture failure. Exit 2 indicates incomplete verification, or review items under `--strict`. A successful default exit may include visual differences. Review the report before claiming success.

Use `node "$tool" verify "$ARCHIVE"` for a new offline comparison. To regain omitted content or change capture settings, recapture with a new destination. Preserve the original report as a baseline. A local preview should use `node "$tool" replay "$ARCHIVE"`. The default desktop layout follows the interactive window. A fixed viewport, explicit density or touch profile uses emulation. Use `--viewport 390x844` for a fixed CSS viewport at DPR 1. Headless `--smoke` defaults to the first captured viewport. The virtual `https://mirror.localhost` URL has meaning only inside that isolated window.
