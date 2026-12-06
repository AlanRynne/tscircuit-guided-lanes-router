import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

/**
 * Check a built site: every relative href, src and data-full must point to a file that exists,
 * and every #fragment to an id in the target page. Returns one message per problem.
 */
export function checkLinks(root: string): string[] {
  const files: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (p.endsWith(".html")) files.push(p)
    }
  }
  walk(root)
  const ids = new Map<string, Set<string>>()
  const idsOf = (file: string) => {
    let s = ids.get(file)
    if (!s) {
      s = new Set([...readFileSync(file, "utf8").matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!))
      ids.set(file, s)
    }
    return s
  }
  const problems: string[] = []
  for (const f of files) {
    const html = readFileSync(f, "utf8")
    for (const m of html.matchAll(/\b(?:href|src|data-full)="([^"]*)"/g)) {
      const url = m[1]!.replace(/&amp;/g, "&")
      if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) continue
      if (url.startsWith("/")) {
        problems.push(`${relative(root, f)}: absolute path ${url} (breaks under a project subpath)`)
        continue
      }
      const [path, hash] = url.split("#") as [string, string | undefined]
      const target = path ? resolve(dirname(f), path) : f
      if (!existsSync(target) || statSync(target).isDirectory()) {
        problems.push(`${relative(root, f)}: missing ${url}`)
        continue
      }
      if (hash && target.endsWith(".html") && !idsOf(target).has(decodeURIComponent(hash))) problems.push(`${relative(root, f)}: no #${hash} in ${relative(root, target)}`)
    }
  }
  return problems
}
