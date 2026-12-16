# Side-by-side before/after sheets with the metrics under each panel.
import json, sys
from PIL import Image, ImageDraw, ImageFont
D = sys.path[0] + "/out"
M = json.load(open(f"{D}/metrics.json"))
F = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"; FB = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
title_f, head_f, body_f = ImageFont.truetype(FB, 40), ImageFont.truetype(FB, 30), ImageFont.truetype(F, 26)
def crop(id, box):
    im = Image.open(f"{D}/hi/{id}.png").convert("RGB")
    w, h = im.size; s = (w - 2*62) / 90  # px per mm (board 90 mm wide, ~62 px margin at 2000 wide)
    cx, cy = w/2, h/2
    x0, y0, x1, y1 = box
    return im.crop((int(cx + x0*s), int(cy - y1*s), int(cx + x1*s), int(cy - y0*s)))
def sheet(name, title, panels, box):
    ims = [crop(i, box) for i, _ in panels]
    pw, ph = ims[0].size
    pad = 24; th = 80; foot = 190
    out = Image.new("RGB", (len(ims)*(pw+pad)+pad, th+ph+foot+pad), "white")
    d = ImageDraw.Draw(out)
    d.text((pad, 20), title, font=title_f, fill="black")
    for i, (im, (id, label)) in enumerate(zip(ims, panels)):
        x = pad + i*(pw+pad)
        out.paste(im, (x, th))
        m = M[id]
        d.text((x, th+ph+12), label, font=head_f, fill="black")
        lines = [f"Blocked beside J1: {m['blocked_zone']:.0f} mm²  (whole bus {m['blocked']:.0f})",
                 f"Mean band depth beside the pins: {m['standoff']:.1f} mm",
                 f"Copper {m['length']:.0f} mm, {abs(m['excess']) if abs(m['excess'])<0.05 else m['excess']:+.1f}% over shortest",
                 f"Worst line {m['worst']:.2f}x, vias {m['vias']}, DRC 0"]
        for j, t in enumerate(lines): d.text((x, th+ph+56+j*32), t, font=body_f, fill="#333")
    out.save(f"{D}/{name}.png")
    print(name, out.size)
if len(sys.argv) == 1: sheet("sheet-side", "Bus leaves along the pin column (your L case): 16 pins, 2.54 mm, lanes 0.6 mm",
      [("SIDE-GUIDE-6", "Router today (each lane keeps its slot)"), ("SIDE-TAPER", "A. Tapered taps (prototype)"), ("SIDE-STEP3", "A'. Tapered in steps of 3 (prototype)")],
      (-32, -22, 8, 34))
if len(sys.argv) == 1: sheet("sheet-mid", "Bus leaves from the middle of the column (your V case)",
      [("MID-AUTO45", "Router today: T guide refused, auto finds this"), ("MID-V-FAN", "V fan (shape in your screenshot)"), ("MID-T-TAPER", "B. T end with tapered arms (prototype)")],
      (-33, -27, 8, 27))
if len(sys.argv) > 1 and sys.argv[1] == "taper":
    sheet("taper-before-after", "Tapered taps in the router: 16-pin 2.54 mm header, 0.6 mm lanes",
          [("TAPER-OFF", "Before: taper: false"), ("TAPER-3", "After: the default, taper: 3"), ("TAPER-1", "taper: 1")], (-32, -22, 8, 34))
if len(sys.argv) > 1 and sys.argv[1] == "tee":
    sheet("tee-before-after", "T ends: a bus leaving a 16-pin header from its middle",
          [("TEE-OFF", "Before: usual stubs (V fan)"), ("TEE", 'After: tee: "start"')], (-32, -22, 0, 22))
