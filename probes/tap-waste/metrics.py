# Footprint, stand-off and length metrics for the tap-waste probes.
import json, sys, math
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
RES = 0.05  # mm per pixel
X0, X1, Y0, Y1 = -45, 45, -35, 35
CLR = 0.15
def px(x, y): return ((x - X0) / RES, (Y1 - y) / RES)
def octi(a, b):
    dx, dy = abs(a[0]-b[0]), abs(a[1]-b[1])
    return max(dx, dy) + (math.sqrt(2)-1)*min(dx, dy)
def metrics(path, zone_x=-15):
    cj = json.load(open(path))
    traces = [e for e in cj if e["type"] == "pcb_trace"]
    pads = {e["pcb_port_id"]: e for e in cj if e["type"] == "pcb_smtpad"}
    W, H = int((X1-X0)/RES), int((Y1-Y0)/RES)
    cu = Image.new("1", (W, H), 0); d = ImageDraw.Draw(cu)
    padimg = Image.new("1", (W, H), 0); dp = ImageDraw.Draw(padimg)
    total = 0; lens = {}; mins = {}
    for t in traces:
        r = t["route"]; L = 0
        r = [q for q in r if q.get("route_type", "wire") == "wire"]
        for a, b in zip(r, r[1:]):
            L += math.hypot(b["x"]-a["x"], b["y"]-a["y"])
            d.line([px(a["x"], a["y"]), px(b["x"], b["y"])], fill=1, width=max(1, round((a.get("width", 0.2)+2*CLR)/RES)))
        name = t.get("connection_name") or t["source_trace_id"]
        lens[name] = lens.get(name, 0) + L; total += L
        s = r[0]; e = r[-1]
        mins[name] = octi((s["x"], s["y"]), (e["x"], e["y"]))
    for p in pads.values():
        g = 0.45
        dp.rectangle([px(p["x"]-p["width"]/2-g, p["y"]+p["height"]/2+g), px(p["x"]+p["width"]/2+g, p["y"]-p["height"]/2-g)], fill=1)
    a = np.array(cu, dtype=bool); b = np.array(padimg, dtype=bool)
    filled = ndimage.binary_fill_holes(a | b) & ~b
    xs = X0 + (np.arange(W) + 0.5) * RES
    zone = xs < zone_x
    blocked = filled.sum() * RES * RES
    blocked_zone = filled[:, zone].sum() * RES * RES
    # stand-off: farthest copper right of J1's pad edge, within the pin rows' height
    J1 = [p for p in pads.values() if abs(p["x"] + 30) < 1e-6]
    ylo = min(p["y"] for p in J1); yhi = max(p["y"] for p in J1)
    edge = -30 + J1[0]["width"]/2
    # band depth beside each pin: farthest copper right of the pad edge on that pin's row (before x = zone_x)
    depths = []
    for p in J1:
        row = a[int((Y1 - p["y"]) / RES), :] & zone & (xs > edge)
        idx = np.nonzero(row)[0]
        depths.append(xs[idx[-1]] - edge - (0.1 + CLR) if len(idx) else 0)
    far = float(np.mean(depths))
    mn = sum(mins.values())
    worst = max(lens[k]/mins[k] for k in lens)
    bends = sum(len(t["route"]) - 2 for t in traces)
    return dict(length=total, min=mn, excess=100*(total/mn-1), worst=worst, blocked=blocked, blocked_zone=blocked_zone, standoff=far, vias=sum(1 for e in cj if e["type"]=="pcb_via"), bends=bends)
if __name__ == "__main__":
    import os
    mp = f"{sys.path[0]}/out/metrics.json"
    rows = json.load(open(mp)) if os.path.exists(mp) else {}
    for id in sys.argv[1:]:
        m = metrics(f"{sys.path[0]}/out/{id}.json"); rows[id] = m
        print(f"{id:14s} copper {m['length']:7.1f} mm (min {m['min']:.1f}, +{m['excess']:.1f}%, worst line {m['worst']:.2f}x)  blocked {m['blocked']:6.1f} mm²  J1 zone {m['blocked_zone']:6.1f} mm²  stand-off {m['standoff']:5.2f} mm  vias {m['vias']}  vertices {m['bends']}")
    json.dump(rows, open(mp, "w"), indent=1)
