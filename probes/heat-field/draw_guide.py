import json,sys
exec(open('draw_plan.py').read().split("R=P['rounds']")[0])
G=json.load(open('out/field-guide-p7.json'))
name=sys.argv[1]; title=sys.argv[2]; lines=sys.argv[3:]
im,d=base()
for b in G['branches']: d.line([tp(q['x'],q['y']) for q in b],fill=(0,200,255),width=5,joint='curve')
d.line([tp(q['x'],q['y']) for q in G['path']],fill=(255,220,0),width=9,joint='curve')
for b in G['branches']:
    x,y=tp(b[-1]['x'],b[-1]['y']); d.ellipse([x-6,y-6,x+6,y+6],fill=(255,80,80))
C,top=card(im,title,lines,name)
