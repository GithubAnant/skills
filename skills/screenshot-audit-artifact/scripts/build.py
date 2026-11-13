# Fill assets/template.html with the findings and page config.
# Usage: python3 build.py <workdir>
#   in:  <workdir>/findings.final.json, <workdir>/config.json, optional <workdir>/status.json
#   out: <workdir>/site/index.html
#
# config.json: {"title": "...", "kicker": "branch · sha · date", "intro": "...",
#               "surfaces": ["Settings", ...], "categories": {"copy": "Over-explaining copy", ...},
#               "inspo_html": ""}
# status.json: {"<id>": {"status": "done"|"in-progress"|"saved", "note": "Fixed in PR #12"}}
import html, json, os, sys
from pathlib import Path

W_DIR = Path(sys.argv[1])
here = Path(__file__).resolve().parent
tpl = (here.parent / "assets" / "template.html").read_text()
cfg = json.loads((W_DIR / "config.json").read_text())
issues = json.loads((W_DIR / "findings.final.json").read_text())

status_file = W_DIR / "status.json"
status = json.loads(status_file.read_text()) if status_file.exists() else {}
for it in issues:
    if str(it["id"]) in status:
        it["completion"] = status[str(it["id"])]

screens = sorted({i["image"] for i in issues if i.get("has_crop")})
data = {"issues": issues, "screens": screens}
js = lambda v: json.dumps(v, ensure_ascii=False).replace("<", "\\u003c")

page = (tpl.replace("__TITLE__", html.escape(cfg["title"]))
           .replace("__KICKER__", html.escape(cfg.get("kicker", "")))
           .replace("__INTRO__", html.escape(cfg.get("intro", "")))
           .replace("__INSPO__", cfg.get("inspo_html", ""))
           .replace("__CATS__", js(cfg["categories"]))
           .replace("__SURFACES__", js(cfg["surfaces"]))
           .replace("__DATA__", js(data)))
os.makedirs(W_DIR / "site", exist_ok=True)
(W_DIR / "site" / "index.html").write_text(page)
done = sum(1 for i in issues if i.get("completion", {}).get("status") == "done")
print(f"site/index.html: {len(issues)} findings ({done} done), {len(screens)} screens")
