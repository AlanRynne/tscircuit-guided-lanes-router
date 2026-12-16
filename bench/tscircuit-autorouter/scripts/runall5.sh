#!/bin/bash
date
xargs -P 3 -I{} bash -c 'timeout 240 bun /tmp/scan/runjob5.ts "{}" >/dev/null 2>&1 || [ -f "/tmp/res5/{}.json" ] || echo "{\"id\":\"{}\",\"ok\":false,\"code\":\"TIMEOUT_OR_CRASH\"}" > "/tmp/res5/{}.json"' < /tmp/joblist5
date
