/** A small markdown renderer for the README: headings, paragraphs, lists, tables, fenced code, quotes, inline code/bold/italic/links. */

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9 -]/g, "")
    .trim()
    .replace(/ +/g, "-")

export interface MdOptions {
  /** Rewrite a link target (relative repo paths to GitHub, etc.). */
  link?: (href: string) => string
  /** Slugs already used on the page are suffixed to stay unique. */
  idPrefix?: string
}

export interface MdResult {
  html: string
  headings: { level: number; text: string; id: string }[]
}

export function inline(src: string, opt: MdOptions = {}): string {
  const codes: string[] = []
  let s = src.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(`<code>${esc(c)}</code>`)
    return `\u0000${codes.length - 1}\u0000`
  })
  s = esc(s)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, href) => `<img src="${opt.link ? opt.link(href) : href}" alt="${alt}">`)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => `<a href="${opt.link ? opt.link(href) : href}">${text}</a>`)
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:]|$)/g, "$1<em>$2</em>")
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[+i]!)
}

export function markdown(md: string, opt: MdOptions = {}): MdResult {
  const lines = md.replace(/\r\n/g, "\n").split("\n")
  const out: string[] = []
  const headings: MdResult["headings"] = []
  const used = new Set<string>()
  let i = 0
  const para: string[] = []
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "), opt)}</p>`)
    para.length = 0
  }
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"))

  while (i < lines.length) {
    const line = lines[i]!
    const fence = /^```(\w*)/.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i]!.startsWith("```")) body.push(lines[i++]!)
      i++
      out.push(`<pre><code class="language-${fence[1] || "text"}">${esc(body.join("\n"))}</code></pre>`)
      continue
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      flush()
      const level = h[1]!.length
      let id = (opt.idPrefix ?? "") + slug(h[2]!)
      for (let n = 2; used.has(id); n++) id = `${(opt.idPrefix ?? "") + slug(h[2]!)}-${n}`
      used.add(id)
      headings.push({ level, text: h[2]!.replace(/[`*]/g, ""), id })
      out.push(`<h${level} id="${id}">${inline(h[2]!, opt)}<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${level}>`)
      i++
      continue
    }
    if (/^\|/.test(line) && /^\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      flush()
      const head = cells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && /^\|/.test(lines[i]!)) rows.push(cells(lines[i++]!))
      out.push(
        `<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c, opt)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c, opt)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      )
      continue
    }
    const li = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line)
    if (li) {
      flush()
      const ordered = /\d/.test(li[2]!)
      const items: string[] = []
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]!)
        if (m && m[1]!.length <= li[1]!.length) {
          items.push(m[3]!)
          i++
        } else if (/^\s+\S/.test(lines[i]!) && items.length) {
          // continuation, or a nested list item: fold into the current item
          const nested = /^\s+([-*]|\d+\.)\s+(.*)$/.exec(lines[i]!)
          items[items.length - 1] += nested ? `\n- ${nested[2]}` : ` ${lines[i]!.trim()}`
          i++
        } else break
      }
      const tag = ordered ? "ol" : "ul"
      out.push(
        `<${tag}>${items
          .map((it) => {
            const [first, ...rest] = it.split("\n- ")
            return `<li>${inline(first!, opt)}${rest.length ? `<ul>${rest.map((r) => `<li>${inline(r, opt)}</li>`).join("")}</ul>` : ""}</li>`
          })
          .join("")}</${tag}>`,
      )
      continue
    }
    if (/^>\s?/.test(line)) {
      flush()
      const q: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i]!)) q.push(lines[i++]!.replace(/^>\s?/, ""))
      out.push(`<blockquote>${markdown(q.join("\n"), opt).html}</blockquote>`)
      continue
    }
    if (/^\s*$/.test(line)) {
      flush()
      i++
      continue
    }
    if (/^---+$/.test(line)) {
      flush()
      out.push("<hr>")
      i++
      continue
    }
    para.push(line.trim())
    i++
  }
  flush()
  return { html: out.join("\n"), headings }
}
