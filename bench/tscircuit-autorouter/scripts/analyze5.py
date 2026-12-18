import json, os, glob, collections
R={}
for f in glob.glob('/tmp/res5/*.json'):
    r=json.load(open(f)); R[r['id']]=r
rows=[]
for id,r in R.items():
    d={}
    p=f'/tmp/res4/{id}.def.json'
    if os.path.exists(p): d=json.load(open(p))
    o4=json.load(open(f'/tmp/res4/{id}.ours.json')) if os.path.exists(f'/tmp/res4/{id}.ours.json') else {}
    rows.append(dict(id=id,ok=bool(r.get('ok')),mode=r.get('mode'),code=r.get('code'),vias=r.get('vias'),len=r.get('len'),ms=r.get('ms'),
      dok=bool(d.get('ok')),dvias=d.get('vias'),dlen=d.get('len'),dms=d.get('ms'),o4=bool(o4.get('ok')),lines=r.get('lines')))
n=len(rows); ours=sum(r['ok'] for r in rows); dflt=sum(r['dok'] for r in rows); prev=sum(r['o4'] for r in rows)
both=[r for r in rows if r['ok'] and r['dok']]
win=[r for r in rows if r['ok'] and not r['dok']]
lost=[r for r in rows if r['o4'] and not r['ok']]
modes=collections.Counter(r['mode'] for r in rows if r['ok'])
codes=collections.Counter(r['code'] for r in rows if not r['ok'])
ds=lambda k:sum(r[k] or 0 for r in both)
summ=dict(n=n,ours=ours,default=dflt,prev_overnight=prev,both=len(both),wins=len(win),lost_vs_prev=len(lost),modes=modes,codes=codes.most_common(12),
  len_ours=ds('len'),len_def=ds('dlen'),vias_ours=ds('vias'),vias_def=ds('dvias'),
  ms_ours=sorted(r['ms'] or 0 for r in both)[len(both)//2] if both else 0, ms_def=sorted(r['dms'] or 0 for r in both)[len(both)//2] if both else 0,
  fewer_vias=sum((r['vias'] or 0)<(r['dvias'] or 0) for r in both), more_vias=sum((r['vias'] or 0)>(r['dvias'] or 0) for r in both),
  shorter=sum((r['len'] or 0)<(r['dlen'] or 0) for r in both))
json.dump(rows,open('/tmp/scan/rows5.json','w'))
print(json.dumps(summ,indent=1,default=str))
print('WINS',[r['id'][:70] for r in win])
print('LOST',[r['id'][:70] for r in lost][:20])
