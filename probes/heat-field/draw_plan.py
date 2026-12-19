# step pictures for the whole-board plan on p7 (out/plan-p7.json) -> /mnt/project-files/heat-field/plan-p7/
import json, numpy as np, colorsys, sys
from PIL import Image, ImageDraw, ImageFont
D='/mnt/project-files/heat-field/plan-p7/'
P=json.load(open('out/plan-p7.json')); srj=json.load(open('out/p7.srj.json'))['srj']
g=P['g']; nx,ny,h,x0,y0=g['nx'],g['ny'],g['h'],g['x0'],g['y0']
V=(-76,-54,63.5,66); S=8
W=int((V[2]-V[0])*S); H=int((V[3]-V[1])*S)
F=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',30)
f2=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',24)
def tp(x,y): return ((x-V[0])*S,(V[3]-y)*S)
stops=np.array([[48,18,59],[40,120,230],[30,200,160],[160,230,50],[250,180,40],[200,40,20]],float)
def cmap(t):
    t=np.clip(t,0,1)*(len(stops)-1); i=np.minimum(t.astype(int),len(stops)-2); f=(t-i)[...,None]
    return (stops[i]*(1-f)+stops[i+1]*f)
def grid_img(rgb):
    im=Image.fromarray(rgb[::-1].astype(np.uint8)).resize((int(nx*S*h),int(ny*S*h)),Image.NEAREST)
    ox=(V[0]-x0)*S; oy=((y0+ny*h)-V[3])*S
    return im.crop((int(ox),int(oy),int(ox)+W,int(oy)+H))
free=np.array(P['free']).reshape(ny,nx)
def base(rgb=None):
    if rgb is None: rgb=np.full((ny,nx,3),22.0)
    rgb=rgb.copy(); rgb[free==0]=[62,62,68]
    im=grid_img(rgb).convert('RGB'); d=ImageDraw.Draw(im)
    for o in srj['obstacles']:
        if 'top' not in o['layers']: continue
        a=tp(o['center']['x']-o['width']/2,o['center']['y']+o['height']/2); b=tp(o['center']['x']+o['width']/2,o['center']['y']-o['height']/2)
        (d.ellipse if o['type']=='oval' else d.rectangle)([a,b],fill=(130,130,140))
    for c in srj['connections']:
        for i,p in enumerate(c['pointsToConnect']):
            x,y=tp(p['x'],p['y']); col=(255,60,220) if i==1 else (0,230,255)
            d.ellipse([x-5,y-5,x+5,y+5],fill=col)
    return im,d
def paths(d,ps,w=4):
    n=len(ps)
    for i,p in enumerate(ps):
        if p: d.line([tp(q['x'],q['y']) for q in p],fill=tuple(int(255*v) for v in colorsys.hsv_to_rgb(i/n,0.75,1)),width=w,joint='curve')
def overlap(d,cells):
    for k in cells:
        c=k%(nx*ny); i,j=c%nx,c//nx; x,y=tp(x0+(i+.5)*h,y0+(j+.5)*h); r=S*h/2
        d.rectangle([x-r,y-r,x+r,y+r],outline=(255,40,40),width=3)
def card(im,title,lines,out):
    top=50+32*len(lines)+10
    C=Image.new('RGB',(W,H+top),'white'); C.paste(im,(0,top)); d=ImageDraw.Draw(C)
    d.text((14,10),title,fill='black',font=F)
    for i,l in enumerate(lines): d.text((14,54+32*i),l,fill=(40,40,40),font=f2)
    C.save(D+out); return C,top
R=P['rounds']
room=np.array(P['room']).reshape(ny,nx); rgb=np.full((ny,nx,3),22.0)+(room/2)[...,None]*np.array([200,100,0])
im,d=base(rgb); card(im,'Step 1: free space and room cost',['Dark grey: obstacles grown by clearance (1 mm grid).','Orange: dearer near obstacles (room cost, up to +2/mm).','Cyan: breakout row pins. Pink: the 32 pads.'],'step1-free-space.png')
phi=np.array(P['phi']).reshape(ny,nx); m=phi<0; v=np.where(m,0,phi); rgb=cmap(v/v.max())*0.75
iso=(np.floor(v/10)%2==0); e=np.zeros_like(iso); e[:,1:]|=iso[:,1:]!=iso[:,:-1]; e[1:,:]|=iso[1:,:]!=iso[:-1,:]; rgb[e&~m]=[235,235,235]
im,d=base(rgb); card(im,'Step 2: heat field to the row (one query)',['Colour: cost-to-go to the row, room cost included.',f'Edges between bands every 10 mm of cost. Factor {R[0]["factorMs"]} ms,',f'one query {R[0]["queryMs"]} ms (all 32 nets share it).'],'step2-heat-field.png')
s0=P['snaps'][0]; im,d=base(); paths(d,s0['paths']); overlap(d,s0['overlap'])
card(im,'Step 3: every net alone (round 0)',['Each net: octilinear A* to its own pin, heat field',f'as the guide. Red: cells two nets want ({R[0]["overlapMm2"]} mm²).',f'Round time {R[0]["ms"]} ms.'],'step3-round0.png')
best=min(P['snaps'],key=lambda s:len(s['overlap'])); im,d=base(); paths(d,best['paths']); overlap(d,best['overlap'])
C,top=card(im,f'Step 4: after negotiation (round {best["round"]})',['Shared cells get dearer each round; cells that stay',f'shared get history cost. Shared {R[0]["overlapMm2"]} -> {R[best["round"]]["overlapMm2"]} mm²,',f'mostly the fan-in at the row. {len(R)} rounds, {P["totalMs"]/1000:.1f} s total.'],'step4-negotiated.png')
hand=Image.open('out/p7-hand.png').convert('RGB').resize((W,H))
Z=Image.new('RGB',(W*2+20,H+60),'white'); Z.paste(C.crop((0,top,W,C.height)),(0,60)); Z.paste(hand,(W+20,60))
dd=ImageDraw.Draw(Z); dd.text((14,12),'Field plan, no routing',fill='black',font=F); dd.text((W+34,12),'Your drawn tree, routed',fill='black',font=F)
Z.save(D+'step5-vs-hand.png')
