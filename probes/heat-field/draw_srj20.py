# srj13-20: field plan corridors (one per bus) next to bus-lanes' routed copper
import json, colorsys
from PIL import Image, ImageDraw, ImageFont
P=json.load(open('out/plan-srj20.json')); srj=json.load(open('/mnt/project-files/buslanes-match/input.json'))
BL=json.load(open('/mnt/project-files/buslanes-match/buslanes-out.json'))['traces']
b=srj['bounds']; S=10; W=int((b['maxX']-b['minX'])*S); H=int((b['maxY']-b['minY'])*S)
F=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',30); f2=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',24)
tp=lambda x,y:((x-b['minX'])*S,(b['maxY']-y)*S)
def base():
    im=Image.new('RGB',(W,H),(20,20,24)); d=ImageDraw.Draw(im)
    for o in srj['obstacles']:
        if 'top' not in o['layers']: continue
        a=tp(o['center']['x']-o['width']/2,o['center']['y']+o['height']/2); c=tp(o['center']['x']+o['width']/2,o['center']['y']-o['height']/2)
        if o.get('ccwRotationDegrees',0) in (90,270): cx,cy=tp(o['center']['x'],o['center']['y']); hw,hh=o['height']*S/2,o['width']*S/2; a=(cx-hw,cy-hh); c=(cx+hw,cy+hh)
        d.rectangle([a,c],fill=(110,110,120))
    return im,d
n=len(P['corridors']); col=lambda i:tuple(int(255*v) for v in colorsys.hsv_to_rgb(i/n,0.8,1))
im,d=base()
for i,c in enumerate(P['corridors']):
    pts=c['path']
    for a,q in zip(pts,pts[1:]):
        w=max(3,int(c['width']*S)); fill=col(i) if a['layer']==0 else tuple(v//2 for v in col(i))
        d.line([tp(a['x'],a['y']),tp(q['x'],q['y'])],fill=fill,width=w)
im2,d2=base()
names={}
for i,bb in enumerate(srj['buses']):
    for cn in bb['connectionNames']: names[cn]=i
for t in BL:
    i=names.get(t['connection_name'],0); r=t['route']
    for a,q in zip(r,r[1:]):
        if a.get('route_type')=='wire' and q.get('route_type')=='wire':
            fill=col(i) if a['layer']=='top' else tuple(v//2 for v in col(i))
            d2.line([tp(a['x'],a['y']),tp(q['x'],q['y'])],fill=fill,width=2)
R=P['rounds']
top=50+3*32+10
Z=Image.new('RGB',(W*2+20,H+top),'white'); Z.paste(im,(0,top)); Z.paste(im2,(W+20,top)); dd=ImageDraw.Draw(Z)
dd.text((14,10),'Field plan: one corridor per bus (no routing)',fill='black',font=F)
dd.text((W+34,10),'bus-lanes 0.0.92: routed copper (121/121, 242 vias)',fill='black',font=F)
for k,l in enumerate([f'14 buses, 2 layers, 1 mm grid. Width = lines x 0.25 mm. Bright = top, dark = bottom.',f'Factor {R[0]["factorMs"]} ms, 14 queries {R[0]["queryMs"]} ms, search {R[0]["searchMs"]} ms: {R[0]["ms"]} ms per round.',f'Buses never share a cell (crossings must dip): no overlap left, 22 vias. Same colours both sides.']):
    dd.text((14,54+32*k),l,fill=(40,40,40),font=f2)
Z.save('/mnt/project-files/heat-field/plan-srj20/srj20-plan-vs-buslanes.png')
