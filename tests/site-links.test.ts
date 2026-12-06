import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkLinks } from "../scripts/site/check-links"

test("link checker: finds missing files, missing anchors and absolute paths; passes good links", () => {
  const d = mkdtempSync(join(tmpdir(), "site-"))
  mkdirSync(join(d, "img"))
  writeFileSync(join(d, "img/a.svg"), "<svg/>")
  writeFileSync(join(d, "b.html"), '<h2 id="sec">x</h2>')
  writeFileSync(
    join(d, "index.html"),
    '<a href="b.html#sec">ok</a><img src="img/a.svg"><a href="https://example.com/x">ext</a><a href="#top" id="top">self</a>' +
      '<a href="b.html#nope">anchor</a><img src="img/missing.svg"><a href="/abs.html">abs</a>',
  )
  const problems = checkLinks(d)
  expect(problems).toHaveLength(3)
  expect(problems.join("\n")).toContain("no #nope in b.html")
  expect(problems.join("\n")).toContain("missing img/missing.svg")
  expect(problems.join("\n")).toContain("absolute path /abs.html")
})
