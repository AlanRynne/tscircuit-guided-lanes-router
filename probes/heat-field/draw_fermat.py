import json
exec(open('draw_plan.py').read().split("R=P['rounds']")[0])
Q=json.load(open('out/fermat-p7.json')); G=Q['guide']
im,d=base()
for t in G['taps']:
    if len(t)>1: d.line([tp(q['x'],q['y']) for q in t],fill=(255,120,220),width=3)
live=[c for c in G['chains'] if not c.get('trimmed')]
for ch in sorted(live,key=lambda c:c['lanes']):
    w=max(3,int(ch['lanes']*0.4*S*0.6)); d.line([tp(q['x'],q['y']) for q in ch['pts']],fill=(255,220,0),width=w,joint='curve')
for gr in Q['groups']:
    if gr['collects']:
        x,y=tp(gr['at']['x'],gr['at']['y']); d.ellipse([x-14,y-14,x+14,y+14],outline=(0,255,120),width=5)
g8=[x for x in Q['groups'] if x['collects']][0]
C,top=card(im,'Step 18: keys collected in the centre, one band left',[f'Green ring: where the 8 keys\' total field cost is least',f'(8 queries + row field, Σd + 0.5·8·φ). {g8["cost"]:.0f} vs {g8["alone"]:.0f} each on its own.',f'Strips: each on its own (collecting did not pay). {Q["ms"]} ms in all.'],'step18-collected.png')
Y=Image.new('RGB',(W*2+20,H+60),'white'); Y.paste(C.crop((0,top,W,C.height)),(0,60)); Y.paste(Image.open('out/p7-hand.png').convert('RGB').resize((W,H)),(W+20,60))
dd=ImageDraw.Draw(Y); dd.text((14,12),'Field tree, keys collected',fill='black',font=F); dd.text((W+34,12),'Your drawn tree, routed',fill='black',font=F)
Y.save(D+'step19-vs-hand.png')
