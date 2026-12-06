import { describe, expect, test } from "bun:test"
import { locateTap, nodeOrders, treeParents } from "../src/order"

const P = (x: number, y: number) => ({ x, y })
const trunk = [P(0, 0), P(20, 0)]

describe("lane order across a tree", () => {
  test("taps: right-hand joiners first, the first to join farthest out; left-hand mirrored", () => {
    // Heading +x, right is -y. Right: r1 joins at s = 2, r2 at s = 5. Left: l1 at s = 3, l2 at s = 8.
    const taps = [
      { key: "r1", node: 0, s: 2, lat: -1 },
      { key: "r2", node: 0, s: 5, lat: -1 },
      { key: "l1", node: 0, s: 3, lat: 1 },
      { key: "l2", node: 0, s: 8, lat: 1 },
    ]
    expect(nodeOrders([trunk], [-1], taps)[0]).toEqual(["r2", "r1", "l1", "l2"])
  })

  test("a branch joins its parent as one block, in its own order, on the side it arrives from", () => {
    const branch = [P(10, -10), P(10, 0)] // arrives from the right of the trunk
    const lines = [trunk, branch]
    const parents = (treeParents(lines) as { parents: number[] }).parents
    expect(parents).toEqual([-1, 0])
    const taps = [
      { key: "b1", node: 1, s: 2, lat: 1 },
      { key: "b2", node: 1, s: 4, lat: -1 },
      { key: "r", node: 0, s: 15, lat: -1 },
      { key: "l", node: 0, s: 1, lat: 1 },
    ]
    const orders = nodeOrders(lines, parents, taps)
    expect(orders[1]).toEqual(["b2", "b1"])
    // The block joins at s = 10 on the right, before r (s = 15), so r is outside it.
    expect(orders[0]).toEqual(["r", "b2", "b1", "l"])
  })

  test("nested branches", () => {
    const lines = [trunk, [P(10, -10), P(10, 0)], [P(4, -5), P(10, -5)]]
    const parents = (treeParents(lines) as { parents: number[] }).parents
    expect(parents).toEqual([-1, 0, 1])
    const orders = nodeOrders(lines, parents, [
      { key: "deep", node: 2, s: 1, lat: 1 },
      { key: "mid", node: 1, s: 8, lat: 1 },
    ])
    // Heading +y up branch 1, the nested branch arrives from x < 10 (its left) at s = 5, before mid (s = 8).
    expect(orders[1]).toEqual(["deep", "mid"])
    expect(orders[0]).toEqual(orders[1])
  })

  test("parents: off the tree, and loops", () => {
    expect(treeParents([trunk, [P(5, -5), P(5, -1)]])).toMatchObject({ error: "off-tree", line: 1 })
    expect(treeParents([trunk, [P(0, -9), P(0, -4)], [P(-3, -4), P(0, -4), P(0, -7)]])).toMatchObject({ error: "loop" })
  })

  test("locateTap: the nearest straight beside the point, or the one through a hint", () => {
    const lines = [trunk, [P(10, -10), P(10, 0)]]
    expect(locateTap(lines, P(12, -1))).toMatchObject({ node: 0, lat: -1 })
    expect(locateTap(lines, P(12, -1), P(10, -1))).toMatchObject({ node: 1, lat: -2 })
    expect(locateTap(lines, P(30, 5))).toBeUndefined()
  })
})
