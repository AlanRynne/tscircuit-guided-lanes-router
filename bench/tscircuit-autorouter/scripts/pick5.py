import json, random, collections
rows=json.load(open('/tmp/scan/rows5.json'))
both=[r for r in rows if r['ok'] and r['dok']]
win=[r for r in rows if r['ok'] and not r['dok']]
fewer=sorted([r for r in both if r['vias']<r['dvias']], key=lambda r:r['vias']-r['dvias'])[:8]
worse=sorted(both, key=lambda r:-(r['len']/max(r['dlen'],1)))[:6]
typical=sorted(both, key=lambda r:abs(r['len']/max(r['dlen'],1)-1.08))[:6]
t45=[r for r in rows if r['ok'] and r['mode']=='tree45'][:4]
fails=[]
for code,_ in collections.Counter(r['code'] for r in rows if not r['ok']).most_common(4):
    fails+= [r for r in rows if not r['ok'] and r['code']==code and r['dok']][:2]
pick=[('win',r) for r in win]+[('fewer',r) for r in fewer]+[('typical',r) for r in typical if r not in fewer]+[('worse',r) for r in worse]+[('tree45',r) for r in t45]+[('fail',r) for r in fails]
out=[]; seen=set()
for i,(k,r) in enumerate(pick):
    if r['id'] in seen: continue
    seen.add(r['id']); out.append(dict(k=k,n=len(out)+1,**r))
json.dump(out,open('/tmp/scan/pick5.json','w'))
print(len(out), collections.Counter(o['k'] for o in out))
