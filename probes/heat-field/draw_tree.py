import json
exec(open('draw_plan.py').read().split("R=P['rounds']")[0])
Q=json.load(open('out/fermat-tree-p7.json'))
im,d=base()
for e in Q['edges']:
    if e['tap']: d.line([tp(q['x'],q['y']) for q in e['pts']],fill=(255,120,220),width=3)
for e in sorted([e for e in Q['edges'] if not e['tap']],key=lambda e:e['lanes']):
    d.line([tp(q['x'],q['y']) for q in e['pts']],fill=(255,220,0),width=max(3,int(e['lanes']*0.4*S*0.6)),joint='curve')
for p in Q['points']:
    x,y=tp(p['x'],p['y']); r=6+p['lanes']; d.ellipse([x-r,y-r,x+r,y+r],outline=(0,255,120),width=4)
C,top=card(im,'Step 24: + taps 1.5x per mm, points 1.5 mm off pads',[f'Every pad starts alone; two groups merge where one point saves cost',f'(w·dA + w·dB + w·φ_row, band = 1 + 0.5/extra lane). {len(Q["merges"])} merges, no distance knob.',f'Bands to the row: {", ".join(str(r["lanes"]) for r in Q["roots"])} lanes. {Q["ms"]} ms, {Q["queries"]} field queries.'],'step24-costs.png')
Y=Image.new('RGB',(W*2+20,H+60),'white'); Y.paste(C.crop((0,top,W,C.height)),(0,60)); Y.paste(Image.open('out/p7-hand.png').convert('RGB').resize((W,H)),(W+20,60))
dd=ImageDraw.Draw(Y); dd.text((14,12),'Field tree, + tap and pad costs',fill='black',font=F); dd.text((W+34,12),'Your drawn tree, routed',fill='black',font=F)
Y.save(D+'step25-vs-hand.png')
