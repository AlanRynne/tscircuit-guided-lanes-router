#!/bin/sh
# usage: try.sh <jobId> '<json entry>'
cd /home/user/tscircuit-guided-lanes-router/bench/tscircuit-autorouter
python3 -I -c "
import json,sys
g=json.load(open('guides/hand-guides.json')); g[sys.argv[1]]=json.loads(sys.argv[2]); json.dump(g,open('guides/hand-guides.json','w'),indent=1)" "$1" "$2"
timeout 200 bun scripts/hand.ts "$1" | tail -1 | cut -c1-450
