import json,sys
exec(open('draw_plan.py').read().split('R=P[\'rounds\']')[0])
Q=json.load(open('out/plan-p7-v2.json')); G=Q['guide']
best=min(Q['rounds'],key=lambda r:(r['overlapMm2'],r.get('longTaps',99)))
im,d=base()
for t in G['taps']:
    if len(t)>1: d.line([tp(q['x'],q['y']) for q in t],fill=(255,120,220),width=3)
for ch in G['chains']:
    if ch.get('trimmed'): d.line([tp(q['x'],q['y']) for q in ch['pts']],fill=(120,120,120),width=3)
for ch in sorted([c for c in G['chains'] if not c.get('trimmed')],key=lambda c:c['lanes']):
    w=max(3,int(ch['lanes']*0.4*S*0.6)); d.line([tp(q['x'],q['y']) for q in ch['pts']],fill=(255,220,0),width=w,joint='curve')
live=[c for c in G['chains'] if not c.get('trimmed')]
gl=sum(c['lengthMm'] for c in live); tr=sum(c['lengthMm'] for c in G['chains'] if c.get('trimmed'))
C,top=card(im,'Step 9: lane-priced bends, pads kept clear, taps capped',[f'Bends cost x(1 + lanes there); cells on the bus pads +2/mm,',f'within 1-3 mm of them -0.3/mm. Taps over 14 mm lead the next round.',f'Best round {best["round"]}: {best.get("longTaps")} taps over 14 mm. Guide {gl:.0f} mm, {tr:.0f} mm trimmed (grey).'],'step9-tree-v2.png')
Z=Image.new('RGB',(W*2+20,H+60),'white'); Z.paste(C.crop((0,top,W,C.height)),(0,60)); Z.paste(Image.open('/mnt/project-files/heat-field/plan-p7/step7-guide-tree.png').crop((0,Image.open('/mnt/project-files/heat-field/plan-p7/step7-guide-tree.png').height-H,W,Image.open('/mnt/project-files/heat-field/plan-p7/step7-guide-tree.png').height)),(W+20,60))
dd=ImageDraw.Draw(Z); dd.text((14,12),'After: changes 1-3',fill='black',font=F); dd.text((W+34,12),'Before: step 7',fill='black',font=F)
Z.save(D+'step10-before-after.png')
Y=Image.new('RGB',(W*2+20,H+60),'white'); Y.paste(C.crop((0,top,W,C.height)),(0,60)); Y.paste(Image.open('out/p7-hand.png').convert('RGB').resize((W,H)),(W+20,60))
dd=ImageDraw.Draw(Y); dd.text((14,12),'Field tree, changes 1-3',fill='black',font=F); dd.text((W+34,12),'Your drawn tree, routed',fill='black',font=F)
Y.save(D+'step11-vs-hand.png')
print(best, len(live), len(G['chains']))
