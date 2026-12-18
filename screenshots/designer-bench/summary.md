# Designer benchmark, 2026-12-18

**27 of 44 buses kept intent as written; 4 more after the fix loop. 12 refusals: 4 fixed by the loop, 5 where the mechanical fix didn't work, 3 asking the user, 0 with no fix. For 8 of 12 refusals the whole phase (every bus on that board) answered in under 2 s.**

Run took 3.1 min. Intent kept = all lines routed, DRC 0, no crossings, at least 80% parallel, no more vias than the default router on the same bus.

| Board | Bus | Lines | Verdict | Ours as written | After fix loop | Default router |
| --- | --- | --- | --- | --- | --- | --- |
| srj12-006 | BUS | 19 | intent kept | routed, 19/19, 0 vias, 423 mm |  | 19/19, 0 vias, 408 mm |
| srj12-007 | BUS | 19 | refused, fix fails | refused BUNDLE_DOES_NOT_FIT (mechanical fix) | routed, 7 vias vs 4 | 19/19, 4 vias, 466 mm |
| srj12-008 | BUS | 19 | fixed by the loop | refused BUNDLE_DOES_NOT_FIT (mechanical fix) | routed, 19/19, 13 vias, 631 mm | 19/19, 17 vias, 614 mm |
| srj12-009 | BUS | 19 | refused, fix fails | refused BUNDLE_DOES_NOT_FIT (mechanical fix) | routed, 13 vias vs 8 | 19/19, 8 vias, 463 mm |
| srj12-010 | BUS | 19 | fixed by the loop | refused BUNDLE_DOES_NOT_FIT (mechanical fix) | routed, 19/19, 9 vias, 645 mm | 19/19, 13 vias, 589 mm |
| srj12-007-hand | BUS | 19 | refused, fix fails | refused SEGMENT_TOO_SHORT (mechanical fix) | still refused BUNDLE_DOES_NOT_FIT | 19/19, 4 vias, 466 mm |
| srj12-008-hand | BUS | 19 | asks the user | refused SEGMENT_TOO_SHORT (design question) |  | 19/19, 17 vias, 614 mm |
| srj12-009-hand | BUS | 19 | asks the user | refused SEGMENT_TOO_SHORT (design question) |  | 19/19, 8 vias, 463 mm |
| srj12-010-hand | BUS | 19 | asks the user | refused SEGMENT_TOO_SHORT (design question) |  | 19/19, 13 vias, 589 mm |
| srj13-04 | J12_U3 | 6 | intent broken | routed, 6 vias vs 1 |  | 6/6, 1 vias, 279 mm |
| srj13-04 | J7_U2 | 6 | intent kept | routed, 6/6, 10 vias, 311 mm |  | 6/6, 12 vias, 305 mm |
| srj13-04 | J11_U2 | 8 | intent kept | routed, 8/8, 8 vias, 379 mm |  | 8/8, 17 vias, 334 mm |
| srj13-04 | J9_U2 | 14 | fixed by the loop | refused OBSTACLE_COLLISION (mechanical fix) | routed, 14/14, 28 vias, 505 mm | 14/14, 36 vias, 557 mm |
| srj13-04 | J4_U2 | 15 | intent broken | routed, 68 vias vs 50 |  | 15/15, 50 vias, 1135 mm |
| srj13-20 | J8_U1 | 6 | intent broken | routed, 16 vias vs 11 |  | 6/6, 11 vias, 310 mm |
| srj13-20 | J9_U2 | 10 | intent broken | routed, 10 vias vs 8 |  | 10/10, 8 vias, 331 mm |
| srj13-20 | J5_U2 | 17 | fixed by the loop | refused SWAP_NO_ROOM (mechanical fix) | routed, 17/17, 34 vias, 570 mm | 17/17, 36 vias, 536 mm |
| srj13-20 | J7_U1 | 14 | refused, fix fails | refused SWAP_NO_ROOM (mechanical fix) | still refused SWAP_NO_ROOM | 14/14, 50 vias, 706 mm |
| srj13-20 | J4_U2 | 8 | intent kept | routed, 8/8, 16 vias, 294 mm |  | 8/8, 18 vias, 307 mm |
| srj13-24 | J1_U1 | 6 | intent kept | routed, 6/6, 10 vias, 293 mm |  | 6/6, 14 vias, 279 mm |
| srj13-24 | J9_U2 | 10 | intent kept | routed, 10/10, 10 vias, 571 mm |  | 10/10, 19 vias, 491 mm |
| srj13-24 | J13_U3 | 6 | intent kept | routed, 6/6, 0 vias, 235 mm |  | 6/6, 1 vias, 211 mm |
| srj13-24 | J12_U3 | 17 | refused, fix fails | refused BUNDLE_DOES_NOT_FIT (mechanical fix) | still refused BUNDLE_DOES_NOT_FIT | 17/17, 40 vias, 545 mm |
| srj13-24 | J3_U1 | 14 | intent broken | routed, 62 vias vs 30 |  | 14/14, 30 vias, 593 mm |
| FANOUT-QFN | QBUS | 16 | intent kept | routed, 16/16, 16 vias, 670 mm |  | 16/16, 16 vias, 681 mm |
| F1 | BUS | 8 | intent kept | routed, 8/8, 0 vias, 372 mm |  | 8/8, 0 vias, 380 mm |
| F2 | BUS | 8 | intent kept | routed, 8/8, 8 vias, 370 mm |  | 8/8, 8 vias, 372 mm |
| MEM32 | DQ | 32 | intent kept | routed, 32/32, 64 vias, 2840 mm |  | 0/32, 0 vias, 0 mm |
| MEM32 | DQS | 2 | intent kept | routed, 2/2, 4 vias, 178 mm |  | 0/2, 0 vias, 0 mm |
| USB-ETH-4L | USB | 2 | intent kept | routed, 2/2, 0 vias, 78 mm |  | 2/2, 0 vias, 77 mm |
| USB-ETH-4L | ETH_TX | 2 | intent kept | routed, 2/2, 0 vias, 74 mm |  | 2/2, 0 vias, 74 mm, 1 DRC |
| USB-ETH-4L | ETH_RX | 2 | intent kept | routed, 2/2, 0 vias, 74 mm |  | 2/2, 0 vias, 74 mm, 1 DRC |
| MIXED-4L | QSPI | 6 | intent kept | routed, 6/6, 0 vias, 276 mm |  | 6/6, 8 vias, 312 mm, 2 DRC |
| MIXED-4L | ANALOG | 4 | intent kept | routed, 4/4, 0 vias, 86 mm |  | 4/4, 0 vias, 86 mm |
| MIXED-4L | P3V3 | 1 | intent kept | routed, 1/1, 0 vias, 39 mm |  | 1/1, 0 vias, 26 mm |
| MIXED-4L | USB | 2 | intent kept | routed, 2/2, 0 vias, 61 mm |  | 2/2, 0 vias, 61 mm |
| MIXED-4L-more | QSPI | 6 | intent kept | routed, 6/6, 0 vias, 276 mm |  | 6/6, 8 vias, 312 mm, 2 DRC |
| MIXED-4L-more | ANALOG | 4 | intent kept | routed, 4/4, 0 vias, 86 mm |  | 4/4, 0 vias, 86 mm |
| MIXED-4L-more | P3V3 | 1 | intent kept | routed, 1/1, 0 vias, 39 mm |  | 1/1, 0 vias, 26 mm |
| MIXED-4L-more | SWD | 3 | intent kept | routed, 3/3, 4 vias, 81 mm |  | 3/3, 4 vias, 77 mm |
| MIXED-4L-more | ADC_SPI | 4 | intent kept | routed, 4/4, 6 vias, 109 mm |  | 4/4, 8 vias, 113 mm |
| MIXED-4L-more | USB | 2 | intent kept | routed, 2/2, 0 vias, 63 mm |  | 2/2, 0 vias, 62 mm |
| CROSS-HOLE | H | 16 | intent kept | routed, 16/16, 0 vias, 1657 mm |  | 16/16, 38 vias, 1673 mm |
| CROSS-HOLE | V | 16 | intent kept | routed, 16/16, 32 vias, 1657 mm |  | 16/16, 32 vias, 1689 mm |

## Seeded mistakes

3 of 12 seeded mistakes end with the bus routed and intent kept (by the router itself, or by the fix loop).

| Board | Bus | Mistake | Verdict | As seeded | After fix loop |
| --- | --- | --- | --- | --- | --- |
| srj12-006 | BUS | shift | asks the user | refused UNCOUPLED_TOO_LONG (design question) |  |
| srj13-04 | J7_U2 | jog | asks the user | refused SEGMENT_TOO_SHORT (design question) |  |
| srj13-20 | J4_U2 | straight | asks the user | refused UNSUPPORTED_ANGLE (design question) |  |
| srj13-24 | J1_U1 | shift | intent kept | routed, 6/6, 10 vias, 287 mm |  |
| FANOUT-QFN | QBUS | jog | asks the user | refused SEGMENT_TOO_SHORT (design question) |  |
| F1 | BUS | straight | intent kept | routed, 8/8, 0 vias, 372 mm |  |
| F2 | BUS | shift | asks the user | refused UNCOUPLED_TOO_LONG (design question) |  |
| MEM32 | DQ | jog | asks the user | refused SEGMENT_TOO_SHORT (design question) |  |
| USB-ETH-4L | USB | straight | asks the user | refused UNSUPPORTED_ANGLE (design question) |  |
| MIXED-4L | QSPI | shift | intent kept | routed, 6/6, 0 vias, 257 mm |  |
| MIXED-4L-more | QSPI | jog | asks the user | refused SEGMENT_TOO_SHORT (design question) |  |
| srj13-04 | J11_U2 | straight | asks the user | refused LAYER_MISMATCH (design question) |  |
