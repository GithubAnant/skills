# Number findings worst-first, cut a red-boxed crop per screenshot finding, and
# draw numbered boxes on each whole screen.
# Usage: python3 crops.py <workdir>
#   in:  <workdir>/findings.json, <workdir>/shots/<screen>__full.png
#   out: <workdir>/site/img/i-<id>.jpg, <workdir>/site/img/s-<screen>.jpg,
#        <workdir>/findings.final.json
import json, os, sys
from PIL import Image, ImageDraw, ImageFont

W_DIR = sys.argv[1]
os.makedirs(f"{W_DIR}/site/img", exist_ok=True)
issues = json.load(open(f"{W_DIR}/findings.json"))
RED = (255, 59, 92)
FONT_PATH = "/System/Library/Fonts/SFNS.ttf"
font = ImageFont.truetype(FONT_PATH, 30) if os.path.exists(FONT_PATH) else ImageFont.load_default()

SEV = {"high": 0, "med": 1, "low": 2}
issues.sort(key=lambda i: (SEV.get(i["severity"], 3), i.get("source") != "visual"))

boxes_by_screen = {}
for n, it in enumerate(issues, 1):
    it["id"] = n
    it["has_crop"] = False
    shot = f"{W_DIR}/shots/{it.get('image')}__full.png"
    if it.get("source") != "visual" or len(it.get("box", [])) != 4 or not os.path.exists(shot):
        continue
    im = Image.open(shot).convert("RGB")
    W, H = im.size
    # box is [x, y, w, h] in percent of the full-page screenshot
    x, y, w, h = (v / 100 for v in it["box"])
    x, y, w, h = x * W, y * H, w * W, h * H
    pad = max(60, 0.35 * max(w, h))
    cx0, cy0 = max(0, x - pad), max(0, y - pad)
    cx1, cy1 = min(W, x + w + pad), min(H, y + h + pad)
    if cx1 - cx0 < 800:  # keep enough context around tiny boxes
        d = (800 - (cx1 - cx0)) / 2
        cx0, cx1 = max(0, cx0 - d), min(W, cx1 + d)
    crop = im.crop((int(cx0), int(cy0), int(cx1), int(cy1)))
    ImageDraw.Draw(crop).rounded_rectangle(
        (x - cx0 - 6, y - cy0 - 6, x - cx0 + w + 6, y - cy0 + h + 6), radius=10, outline=RED, width=4)
    crop.thumbnail((900, 900))
    crop.save(f"{W_DIR}/site/img/i-{n}.jpg", quality=70)
    it["has_crop"] = True
    boxes_by_screen.setdefault(it["image"], []).append((n, x, y, w, h))

for name, boxes in boxes_by_screen.items():
    im = Image.open(f"{W_DIR}/shots/{name}__full.png").convert("RGB")
    dr = ImageDraw.Draw(im)
    for n, x, y, w, h in boxes:
        dr.rounded_rectangle((x - 6, y - 6, x + w + 6, y + h + 6), radius=10, outline=RED, width=4)
        dr.ellipse((x - 26, y - 26, x + 22, y + 22), fill=RED)
        dr.text((x - 2, y - 2), str(n), fill="white", font=font, anchor="mm")
    im.thumbnail((1400, 99999))
    im.save(f"{W_DIR}/site/img/s-{name}.jpg", quality=66)

json.dump(issues, open(f"{W_DIR}/findings.final.json", "w"), indent=1)
print(len(issues), "findings,", sum(i["has_crop"] for i in issues), "crops,", len(boxes_by_screen), "screens")
