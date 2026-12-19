import json
exec(open('draw_plan.py').read().split("R=P['rounds']")[0])
G=json.load(open('out/field-guide-p7.json'))
im,d=base()
for b in G['branches']: d.line([tp(q['x'],q['y']) for q in b],fill=(0,200,255),width=5,joint='curve')
d.line([tp(q['x'],q['y']) for q in G['path']],fill=(255,220,0),width=9,joint='curve')
for b in G['branches']:
    x,y=tp(b[-1]['x'],b[-1]['y']); d.ellipse([x-6,y-6,x+6,y+6],fill=(255,80,80))
C,top=card(im,'Step 27: the tree as a guide, fixed',[f'Trunk (yellow) straight into the row; {len(G["branches"])} lines (cyan) follow the',f'tree\'s heaviest paths, 45° runs, join at 45-90° (red). Was 32 lines.','Still refused: the 29-lane band squeezes past a pad (source_trace_61).'],'step27-new-guide.png')
Y=Image.new('RGB',(W*2+20,H+60),'white'); Y.paste(C.crop((0,top,W,C.height)),(0,60)); Y.paste(Image.open('out/p7-hand.png').convert('RGB').resize((W,H)),(W+20,60))
dd=ImageDraw.Draw(Y); dd.text((14,12),'Field guide, new conversion',fill='black',font=F); dd.text((W+34,12),'Your drawn tree, routed',fill='black',font=F)
Y.save(D+'step28-vs-hand.png')
