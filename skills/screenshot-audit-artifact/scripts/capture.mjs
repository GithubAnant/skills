// Screenshot every screen at 2x: a viewport shot and a full-page shot with inner
// scrollers unrolled, plus a DOM lint pass the auditors can use as hints.
// Usage: node capture.mjs <workdir> <screens.json> [light|dark]
//   screens.json: [{"name": "settings-General", "url": "http://localhost:5173/settings",
//                   "click": ["text=General"], "wait": 700}]
//   out: <workdir>/shots/<name>.png, <workdir>/shots/<name>__full.png, <workdir>/lint.json
// Needs playwright (or playwright-core with channel:'chrome'): npm i -D playwright
import { chromium } from "playwright";
import fs from "node:fs";

const [OUT, LIST, SCHEME = "dark"] = process.argv.slice(2);
const screens = JSON.parse(fs.readFileSync(LIST, "utf8"));
fs.mkdirSync(`${OUT}/shots`, { recursive: true });

// Let inner overflow containers grow so the full-page shot shows everything.
const unscroll = () => {
  for (const el of document.querySelectorAll("*")) {
    const cs = getComputedStyle(el);
    if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) {
      for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
        e.style.setProperty("height", "auto", "important");
        e.style.setProperty("max-height", "none", "important");
        e.style.setProperty("overflow", "visible", "important");
      }
    }
  }
};

// Cheap mechanical hints: truncation, overflow, tiny targets, raw native controls.
const lint = () => {
  const out = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const add = (kind, extra) => out.push({ kind, extra, text: (el.innerText || "").trim().slice(0, 60),
      rect: [r.x + scrollX, r.y + scrollY, r.width, r.height].map(Math.round) });
    if (own && cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) add("truncated", `${el.scrollWidth}>${el.clientWidth}`);
    if (own && el.scrollWidth > el.clientWidth + 2 && cs.overflowX === "visible" && cs.whiteSpace !== "normal") add("overflow-x", `${el.scrollWidth}>${el.clientWidth}`);
    if (/^(BUTTON|A)$/.test(el.tagName) && own && r.height < 22) add("tiny-target", `${Math.round(r.height)}px tall`);
    if (el.tagName === "SELECT" || (el.tagName === "INPUT" && /time|date|number|range|color|checkbox|radio|file/.test(el.type))) add("native-control", el.type || "select");
  }
  return out;
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, colorScheme: SCHEME });
const page = await ctx.newPage();
const report = [];
for (const s of screens) {
  await page.goto(s.url);
  for (const sel of s.click ?? []) await page.locator(sel).first().click();
  await page.waitForTimeout(s.wait ?? 700);
  await page.screenshot({ path: `${OUT}/shots/${s.name}.png` });
  await page.evaluate(unscroll);
  await page.waitForTimeout(250);
  report.push({ name: s.name, items: await page.evaluate(lint) });
  await page.screenshot({ path: `${OUT}/shots/${s.name}__full.png`, fullPage: true });
  console.log(s.name);
}
fs.writeFileSync(`${OUT}/lint.json`, JSON.stringify(report, null, 1));
await browser.close();
