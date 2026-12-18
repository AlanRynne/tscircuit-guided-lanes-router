import json, os, collections
R = {}
for f in os.listdir('/tmp/res'):
    r = json.load(open('/tmp/res/'+f)); R.setdefault(r['id'], {})[r['which']] = r
ds = collections.defaultdict(lambda: collections.Counter())
codes = collections.defaultdict(collections.Counter)
both = []
for id_, v in R.items():
    if 'ours' not in v or 'def' not in v: continue
    d = id_.split('__')[0]; o, f = v['ours'], v['def']
    c = ds[d]; c['n'] += 1; c['ours'] += o['ok']; c['def'] += f['ok']
    c['both'] += o['ok'] and f['ok']; c['onlyours'] += o['ok'] and not f['ok']; c['onlydef'] += f['ok'] and not o['ok']; c['neither'] += (not o['ok']) and (not f['ok'])
    if not o['ok']: codes[d][o.get('code') or ('DRC' if o.get('drc',0)>0 else 'PARTIAL')] += 1
    if not f['ok']: codes[d+' def'][f.get('code') or ('DRC' if f.get('drc',0)>0 else 'PARTIAL')] += 1
    if o['ok'] and f['ok']:
        both.append((d, o['vias'], f['vias'], o['len'], f['len'], o['ms'], f['ms']))
tot = collections.Counter()
for d in sorted(ds):
    c = ds[d]; tot.update(c)
    print(f"{d:45s} buses {c['n']:4d}  ours {c['ours']:4d}  default {c['def']:4d}  both {c['both']:4d} onlyOurs {c['onlyours']:3d} onlyDef {c['onlydef']:4d} neither {c['neither']:3d}")
print('TOTAL', dict(tot))
for k in sorted(codes): print(k, dict(codes[k]))
if both:
    import statistics as st
    print('both-pass n', len(both), 'vias ours/def', sum(b[1] for b in both), sum(b[2] for b in both), 'len ratio median', round(st.median(b[3]/b[4] for b in both if b[4]),3), 'ms median', st.median(b[5] for b in both), st.median(b[6] for b in both))
