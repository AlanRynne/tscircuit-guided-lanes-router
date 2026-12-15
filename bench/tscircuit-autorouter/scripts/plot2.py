import json, sys
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
import numpy as np
f, out = sys.argv[1], sys.argv[2]
s = json.load(open(f))
P = [p for c in s['connections'] for p in c['pointsToConnect'][:2]]
x0,x1 = min(p['x'] for p in P)-6, max(p['x'] for p in P)+6
y0,y1 = min(p['y'] for p in P)-6, max(p['y'] for p in P)+6
fig, ax = plt.subplots(figsize=(10, 10))
for o in s['obstacles']:
    c = o['center']
    if c['x']<x0-3 or c['x']>x1+3 or c['y']<y0-3 or c['y']>y1+3: continue
    L = o.get('layers') or [o.get('layer','top')]
    col = 'salmon' if L==['top'] else ('skyblue' if L==['bottom'] else 'purple')
    ax.add_patch(Rectangle((c['x']-o['width']/2, c['y']-o['height']/2), o['width'], o['height'], color=col, alpha=0.6))
for c in s['connections']:
    p, q = c['pointsToConnect'][:2]
    ax.plot([p['x'], q['x']], [p['y'], q['y']], color='gray', lw=0.4)
    ax.plot([p['x']], [p['y']], 'g.', ms=5); ax.plot([q['x']], [q['y']], 'b.', ms=5)
ax.set_xlim(x0,x1); ax.set_ylim(y0,y1); ax.set_aspect('equal')
step = 2 if max(x1-x0,y1-y0) < 60 else 5
ax.set_xticks(np.arange(np.floor(x0), x1, step)); ax.set_yticks(np.arange(np.floor(y0), y1, step)); ax.grid(lw=0.3); ax.tick_params(labelsize=6)
ax.set_title(f"{s['layerCount']} layers; salmon=top only, purple=all layers; green=end A, blue=end B", fontsize=8)
plt.savefig(out, dpi=100, bbox_inches='tight')
