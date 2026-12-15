import json, sys
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
f, out = sys.argv[1], sys.argv[2]
s = json.load(open(f))
fig, ax = plt.subplots(figsize=(9, 10))
for o in s['obstacles']:
    c = o['center']; ax.add_patch(Rectangle((c['x']-o['width']/2, c['y']-o['height']/2), o['width'], o['height'], color='salmon', alpha=0.7))
for c in s['connections']:
    p, q = c['pointsToConnect'][:2]
    ax.plot([p['x'], q['x']], [p['y'], q['y']], color='gray', lw=0.3)
    ax.plot([p['x']], [p['y']], 'b.', ms=3); ax.plot([q['x']], [q['y']], 'g.', ms=3)
b = s['bounds']; ax.set_xlim(b['minX'], b['maxX']); ax.set_ylim(b['minY'], b['maxY']); ax.set_aspect('equal')
import numpy as np
ax.set_xticks(np.arange(round(b['minX']), b['maxX']+1, 2)); ax.set_yticks(np.arange(round(b['minY']), b['maxY']+1, 2)); ax.grid(lw=0.3); ax.tick_params(labelsize=6)
plt.savefig(out, dpi=110, bbox_inches='tight')
