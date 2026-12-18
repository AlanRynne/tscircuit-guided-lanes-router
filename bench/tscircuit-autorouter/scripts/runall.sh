#!/bin/sh
date
xargs -P 4 -L 1 sh -c 'timeout 180 bun /tmp/scan/runjob.ts $0 $1 >/dev/null 2>&1 || [ -f /tmp/res/$0.$1.json ] || echo "{\"id\":\"$0\",\"which\":\"$1\",\"ok\":false,\"code\":\"TIMEOUT_OR_CRASH\"}" > /tmp/res/$0.$1.json' < /tmp/joblist2
date
