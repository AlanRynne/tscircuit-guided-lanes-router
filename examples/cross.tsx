import type { ReactElement } from "react"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"
import type { BundleConfig } from "../src"
import type { Pt } from "../src/geometry"

/**
 * CROSS-2L, the Phase 3 gate board: two 16-line buses that must cross on a 2-layer board.
 *
 * - Bus H runs left to right along y = 0, on top, from J1 to J2.
 * - Bus V runs bottom to top along x = 0, from J3 to J4. Its pads are on top, so it starts on top, drops
 *   to the bottom layer at y = −CROSS_GAP (a via row), passes under bus H, and comes back up at
 *   y = +CROSS_GAP (a second via row): one via row per layer change.
 *
 * The layer change is written on the guide's vertices (Phase 3's shared contract: a vertex's `layer` holds
 * until a later vertex names another). Each bus has its own drawn guide; nothing is planned.
 *
 * Not in BENCH_BOARDS or on the site until via rows land (Phase 3 H): without them the `layer` on a
 * vertex has no effect, both buses stay on top and cross, and the board would fail gate 1. Phase 3 M
 * adds it to the lists and runs `bun run bench --gate 3`.
 */
export const CROSS_LINES = 16
/** Where bus V changes layer, either side of bus H (mm from its centreline). Bus H is 9.6 mm wide at the default pitch. */
export const CROSS_GAP = 14
const HEADER_AT = 50
const GUIDE_END = 40
/** The headers are at 1.27 mm pitch and the buses at 0.6 mm, so each line fans in over up to ~10 mm. */
const MAX_UNCOUPLED = "12mm"

/** A path vertex with the layer it switches to (Phase 3 contract; `GuidedPt` in src/types.ts once H lands). */
type LayerPt = Pt & { layer?: string }

const hPath: Pt[] = [{ x: -GUIDE_END, y: 0 }, { x: GUIDE_END, y: 0 }]
const vPathLayered: LayerPt[] = [
  { x: 0, y: -GUIDE_END },
  { x: 0, y: -CROSS_GAP, layer: "bottom" },
  { x: 0, y: CROSS_GAP, layer: "top" },
  { x: 0, y: GUIDE_END },
]
/** Bus V's guide without the layer changes: on one layer, crossing bus H (used to check each bus alone). */
export const vPathFlat: Pt[] = vPathLayered.map(({ x, y }) => ({ x, y }))

export const crossBundles: BundleConfig[] = [
  { bus: "H", path: hPath, maxUncoupled: MAX_UNCOUPLED },
  { bus: "V", path: vPathLayered, maxUncoupled: MAX_UNCOUPLED },
]

const crossBoard =
  (o: { h?: boolean; v?: boolean; holes?: [number, number, number?][]; hSkew?: string } = {}) =>
  (phase: ReactElement) => (
    <board width="120mm" height="120mm" layers={2}>
      {phase}
      {(o.holes ?? []).map(([x, y, d], i) => (
        <hole key={`hole${i}`} diameter={`${d ?? 3.2}mm`} pcbX={x} pcbY={y} />
      ))}
      {o.h !== false && [
        <PadRow key="j1" name="J1" n={CROSS_LINES} x={-HEADER_AT} y={0} />,
        <PadRow key="j2" name="J2" n={CROSS_LINES} x={HEADER_AT} y={0} />,
        ...laneTraces("H", CROSS_LINES, "J1", "J2"),
        <bus key="h" name="H" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("H", CROSS_LINES)} {...(o.hSkew ? { maxLengthSkew: o.hSkew } : {})} />,
      ]}
      {o.v !== false && [
        <PadRow key="j3" name="J3" n={CROSS_LINES} x={0} y={-HEADER_AT} rotation={90} />,
        <PadRow key="j4" name="J4" n={CROSS_LINES} x={0} y={HEADER_AT} rotation={90} />,
        ...laneTraces("V", CROSS_LINES, "J3", "J4"),
        <bus key="v" name="V" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("V", CROSS_LINES)} />,
      ]}
    </board>
  )

export const crossFixture: Fixture = {
  id: "CROSS-2L",
  title: "Two 16-line buses crossing on a 2-layer board: one drops to the bottom layer under the other",
  bundles: crossBundles,
  board: crossBoard(),
}

/**
 * CROSS-2L-AUTO: the same board with only straight guides, for the layer-aware search planner (Phase 3 K):
 * `tree: "auto"` has to find the layer change itself. Not benched until K lands.
 */
export const crossAutoFixture: Fixture = {
  id: "CROSS-2L-AUTO",
  title: "Two 16-line buses crossing on a 2-layer board, layers left to the search planner",
  bundles: [
    { bus: "H", path: hPath, maxUncoupled: MAX_UNCOUPLED },
    { bus: "V", tree: "auto", path: vPathFlat, maxUncoupled: MAX_UNCOUPLED },
  ],
  board: crossBoard(),
}

/** Each bus alone on the same board (the other's parts and lines left out): both route on top today. */
export const crossHalves: Fixture[] = [
  { id: "CROSS-2L-H", title: "CROSS-2L, bus H alone", bundles: [{ bus: "H", path: hPath, maxUncoupled: MAX_UNCOUPLED }], board: crossBoard({ v: false }) },
  { id: "CROSS-2L-V", title: "CROSS-2L, bus V alone, on top", bundles: [{ bus: "V", path: vPathFlat, maxUncoupled: MAX_UNCOUPLED }], board: crossBoard({ h: false }) },
]

/**
 * CROSS-2L with an M3 mounting hole (3.2 mm) on the guides as drawn. Where the buses meet, neither fits beside it,
 * and each forks round it, half its lanes either side (`around`, src/around.ts). At the edge of bus H, the whole
 * bus jogs round it instead, which costs less copper there.
 */
export const crossHoleFixture: Fixture = {
  id: "CROSS-HOLE",
  title: "CROSS-2L with a mounting hole where the buses meet: each bus forks round it",
  bundles: crossBundles,
  board: crossBoard({ holes: [[0, 0]] }),
}
export const crossHoleEdgeFixture: Fixture = {
  id: "CROSS-HOLE-EDGE",
  title: "CROSS-2L with a mounting hole at the edge of one bus: that bus jogs round it",
  bundles: crossBundles,
  board: crossBoard({ holes: [[-22, -5]] }),
}

/** Holes on both buses at different points and one where they meet: each bus forks round its own. */
export const crossHolesFixture: Fixture = {
  id: "CROSS-HOLES",
  title: "CROSS-2L with holes on each bus at different points and one where they meet",
  bundles: crossBundles,
  board: crossBoard({ holes: [[-24, 0], [0, 24], [0, 0]] }),
}

/** Two holes 6 mm apart across bus H: a three-way fork, the middle lanes through the gap between them. */
export const crossHolePairFixture: Fixture = {
  id: "CROSS-HOLE-PAIR",
  title: "CROSS-2L with two holes across bus H: a three-way fork",
  bundles: crossBundles,
  board: crossBoard({ holes: [[-15, 3], [-15, -3]] }),
}

/**
 * CROSS-HOLE-MATCH: bus H alone, length-matched (maxLengthSkew on the <bus>), with a hole near its edge: H forks
 * round it, and its parts are tuned as one match group (brief D-011), not each on its own.
 */
export const crossHoleMatchFixture: Fixture = {
  id: "CROSS-HOLE-MATCH",
  title: "A length-matched bus forks round a hole near its edge; its parts stay matched as one group",
  bundles: [{ ...crossBundles[0]!, tune: { at: "auto" } }],
  board: crossBoard({ v: false, holes: [[-22, -5]], hSkew: "5mm" }),
}

/**
 * A wall of M3 holes across bus H's way, open only in a 14 mm gap with a screw hole in its middle: no corridor holds
 * the 9.8 mm bus, but 8 lanes fit either side of the screw hole. Bus H has no drawn guide (`path: "auto"`), so the
 * planner must fork it round the hole (brief D-042).
 */
export const WALL_GAP = 7
const wallHoles: [number, number][] = []
for (let y = WALL_GAP + 1.6; y <= 58; y += 3.4) wallHoles.push([0, y], [0, -y])
/** The same wall with no gap at all: holes all the way across, so there is nothing to fork round, only a wall. */
export const crossWallFixture: Fixture = {
  id: "CROSS-WALL-AUTO",
  title: "A planned bus against a wall of holes with no gap: refused, never forked through the wall",
  bundles: [{ bus: "H", path: "auto", maxUncoupled: MAX_UNCOUPLED }],
  board: crossBoard({ v: false, holes: [[0, 0], [0, 3.4], [0, -3.4], ...wallHoles] }),
}
export const crossHoleAutoFixture: Fixture = {
  id: "CROSS-HOLE-AUTO",
  title: "A planned bus through a gap with a screw hole in it: the planner forks it round the hole",
  bundles: [{ bus: "H", path: "auto", maxUncoupled: MAX_UNCOUPLED }],
  board: crossBoard({ v: false, holes: [[0, 0], ...wallHoles] }),
}

/**
 * Two screw holes in two walls' gaps: the first needs the lanes split 8 | 8, the second 3 | 13. One split for the
 * whole bus fits neither alone; three parts (3 + 5 + 8) do, the middle one jogging up at the first and down at the
 * second, each outer part making room where it jogs towards it (brief D-043).
 */
const twoWalls: [number, number][] = []
for (let y = WALL_GAP + 1.6; y <= 58; y += 3.4) twoWalls.push([-15, y], [-15, -y], [15, y], [15, -y])
export const crossTwoHolesFixture: Fixture = {
  id: "CROSS-TWO-HOLES",
  title: "Two holes that split the lanes differently (8 | 8, then 3 | 13): a three-way fork, the parts making room for each other",
  bundles: [{ bus: "H", path: hPath, maxUncoupled: MAX_UNCOUPLED }],
  board: crossBoard({ v: false, holes: [[-15, 0], [15, 3], ...twoWalls] }),
}
export const crossTwoHolesAutoFixture: Fixture = { ...crossTwoHolesFixture, id: "CROSS-TWO-HOLES-AUTO", title: `${crossTwoHolesFixture.title}, planned (path: "auto")`, bundles: [{ bus: "H", path: "auto", maxUncoupled: MAX_UNCOUPLED }] }
