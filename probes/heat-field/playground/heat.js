// probes/heat-field/field.ts
var makeGrid = (b, h, nl) => {
  const nx = Math.ceil((b.maxX - b.minX) / h);
  const ny = Math.ceil((b.maxY - b.minY) / h);
  return { nx, ny, nl, h, x0: b.minX, y0: b.minY, n: nx * ny };
};
var cx = (g, i) => g.x0 + (i + 0.5) * g.h;
var cy = (g, j) => g.y0 + (j + 0.5) * g.h;
var cellAt = (g, p) => {
  const i = Math.max(0, Math.min(g.nx - 1, Math.floor((p.x - g.x0) / g.h)));
  const j = Math.max(0, Math.min(g.ny - 1, Math.floor((p.y - g.y0) / g.h)));
  return j * g.nx + i;
};
var ptOf = (g, node) => {
  const c = node % g.n;
  return { x: cx(g, c % g.nx), y: cy(g, Math.floor(c / g.nx)), layer: Math.floor(node / g.n) };
};
function shapeDist(s, px, py) {
  if (s.kind === "seg") {
    const dx = s.x2 - s.x, dy = s.y2 - s.y;
    const L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - s.x) * dx + (py - s.y) * dy) / L2)) : 0;
    return Math.max(0, Math.hypot(px - (s.x + t * dx), py - (s.y + t * dy)) - s.w);
  }
  if (s.kind === "rect") {
    const dx = Math.max(0, Math.abs(px - s.x) - s.w / 2);
    const dy = Math.max(0, Math.abs(py - s.y) - s.h / 2);
    return Math.hypot(dx, dy);
  }
  const r = Math.min(s.w, s.h) / 2;
  const hx = Math.max(0, s.w / 2 - r), hy = Math.max(0, s.h / 2 - r);
  const dx = Math.max(0, Math.abs(px - s.x) - hx);
  const dy = Math.max(0, Math.abs(py - s.y) - hy);
  return Math.max(0, Math.hypot(dx, dy) - r);
}
function rasterize(g, shapes, grow, outline, edgeGrow = grow) {
  const blocked = new Uint8Array(g.nl * g.n);
  for (const s of shapes) {
    const ext = s.kind === "seg" ? { minX: Math.min(s.x, s.x2) - s.w, maxX: Math.max(s.x, s.x2) + s.w, minY: Math.min(s.y, s.y2) - s.w, maxY: Math.max(s.y, s.y2) + s.w } : { minX: s.x - s.w / 2, maxX: s.x + s.w / 2, minY: s.y - s.h / 2, maxY: s.y + s.h / 2 };
    const i0 = Math.max(0, Math.floor((ext.minX - grow - g.x0) / g.h)), i1 = Math.min(g.nx - 1, Math.ceil((ext.maxX + grow - g.x0) / g.h));
    const j0 = Math.max(0, Math.floor((ext.minY - grow - g.y0) / g.h)), j1 = Math.min(g.ny - 1, Math.ceil((ext.maxY + grow - g.y0) / g.h));
    for (let j = j0;j <= j1; j++)
      for (let i = i0;i <= i1; i++) {
        if (shapeDist(s, cx(g, i), cy(g, j)) > grow)
          continue;
        for (const l of s.layers)
          if (l < g.nl)
            blocked[l * g.n + j * g.nx + i] = 1;
      }
  }
  if (outline && outline.length > 2)
    for (let j = 0;j < g.ny; j++)
      for (let i = 0;i < g.nx; i++) {
        const p = { x: cx(g, i), y: cy(g, j) };
        if (!inPoly(p, outline) || polyEdgeDist(p, outline) < edgeGrow)
          for (let l = 0;l < g.nl; l++)
            blocked[l * g.n + j * g.nx + i] = 1;
      }
  for (let l = 0;l < g.nl; l++)
    for (let j = 0;j < g.ny; j++)
      for (let i = 0;i < g.nx; i++)
        if (i === 0 || j === 0 || i === g.nx - 1 || j === g.ny - 1)
          blocked[l * g.n + j * g.nx + i] = 1;
  return blocked;
}
function inPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1;i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}
function polyEdgeDist(p, poly) {
  let d = Infinity;
  for (let i = 0;i < poly.length; i++)
    d = Math.min(d, segDist(p, poly[i], poly[(i + 1) % poly.length]));
  return d;
}
function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
function polyDist(p, line) {
  let d = Infinity;
  for (let i = 0;i + 1 < line.length; i++)
    d = Math.min(d, segDist(p, line[i], line[i + 1]));
  return line.length === 1 ? Math.hypot(p.x - line[0].x, p.y - line[0].y) : d;
}
function heatDistance(inp) {
  const t0 = now();
  const { g, free } = inp;
  const N = g.nl * g.n;
  const h = g.h;
  const m = inp.m ?? 2;
  const t = (m * h) ** 2;
  const wP = 1 / (h * h);
  const viaLen = inp.viaLen ?? 1;
  const wZ = 1 / (viaLen * viaLen);
  const via = inp.via;
  const c = inp.c;
  const isSrc = new Uint8Array(N);
  for (let k = 0;k < inp.sources.length; k++)
    isSrc[inp.sources[k]] = 1;
  const u = new Float64Array(N);
  const { nx, n } = g;
  const omega = inp.omega ?? 1.6;
  const NB = new Int32Array(N * 6).fill(-1);
  const NW = new Float64Array(N * 6);
  for (let k = 0;k < N; k++) {
    if (!free[k])
      continue;
    const l = k / n | 0;
    const cell = k - l * n;
    const i = cell % nx, j = cell / nx | 0;
    let e = k * 6;
    if (i > 0 && free[k - 1]) {
      NB[e] = k - 1;
      NW[e++] = wP;
    }
    if (i < nx - 1 && free[k + 1]) {
      NB[e] = k + 1;
      NW[e++] = wP;
    }
    if (j > 0 && free[k - nx]) {
      NB[e] = k - nx;
      NW[e++] = wP;
    }
    if (j < g.ny - 1 && free[k + nx]) {
      NB[e] = k + nx;
      NW[e++] = wP;
    }
    if (via && via[cell]) {
      if (l > 0 && free[k - n]) {
        NB[e] = k - n;
        NW[e++] = wZ;
      }
      if (l < g.nl - 1 && free[k + n]) {
        NB[e] = k + n;
        NW[e++] = wZ;
      }
    }
  }
  const relax = (k) => {
    if (!free[k])
      return 0;
    const ck = c ? c[k] : 1;
    const mass = ck * ck;
    let diag = mass, rhs = isSrc[k] ? mass : 0;
    for (let e = k * 6, e1 = e + 6;e < e1; e++) {
      const k2 = NB[e];
      if (k2 < 0)
        break;
      diag += t * NW[e];
      rhs += t * NW[e] * u[k2];
    }
    const old = u[k];
    const gsv = rhs / diag;
    const nu = Math.max(gsv * 0.01, old + omega * (gsv - old));
    u[k] = nu;
    return nu > 0.00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001 ? Math.abs(nu - old) / nu : 0;
  };
  let sweeps = 0;
  for (let cycle = 0;cycle < 600; cycle++) {
    let worst = 0;
    for (let order = 0;order < 4; order++) {
      const ri = order & 1, rj = order >> 1;
      for (let l = 0;l < g.nl; l++) {
        const ll = cycle & 1 ? g.nl - 1 - l : l;
        for (let jj = 0;jj < g.ny; jj++) {
          const j = rj ? g.ny - 1 - jj : jj;
          const base = ll * n + j * nx;
          if (ri)
            for (let i = nx - 1;i >= 0; i--)
              worst = Math.max(worst, relax(base + i));
          else
            for (let i = 0;i < nx; i++)
              worst = Math.max(worst, relax(base + i));
        }
      }
      sweeps++;
    }
    if (worst < (inp.tol ?? 0.0001) && cycle > 1)
      break;
  }
  const reach = new Uint8Array(N);
  for (let k = 0;k < N; k++)
    reach[k] = free[k] && u[k] > 0 ? 1 : 0;
  const Gx = new Float32Array(N), Gy = new Float32Array(N), Gz = new Float32Array(N);
  const Xx = new Float32Array(N), Xy = new Float32Array(N);
  for (let k = 0;k < N; k++) {
    if (!reach[k])
      continue;
    const l = k / n | 0;
    const cell = k - l * n;
    const i = cell % nx, j = cell / nx | 0;
    const L = i > 0 && reach[k - 1], R = i < nx - 1 && reach[k + 1];
    const D = j > 0 && reach[k - nx], U = j < g.ny - 1 && reach[k + nx];
    const lu = Math.log(u[k]);
    const gx = L && R ? (Math.log(u[k + 1]) - Math.log(u[k - 1])) / (2 * h) : R ? (Math.log(u[k + 1]) - lu) / h : L ? (lu - Math.log(u[k - 1])) / h : 0;
    const gy = D && U ? (Math.log(u[k + nx]) - Math.log(u[k - nx])) / (2 * h) : U ? (Math.log(u[k + nx]) - lu) / h : D ? (lu - Math.log(u[k - nx])) / h : 0;
    let gz = 0;
    if (via && via[cell] && g.nl > 1) {
      const up = l < g.nl - 1 && reach[k + n], dn = l > 0 && reach[k - n];
      gz = up && dn ? (Math.log(u[k + n]) - Math.log(u[k - n])) / (2 * viaLen) : up ? (Math.log(u[k + n]) - lu) / viaLen : dn ? (lu - Math.log(u[k - n])) / viaLen : 0;
    }
    const ck = c ? c[k] : 1;
    const mx = gx / ck, my = gy / ck;
    const norm = Math.hypot(mx, my, gz);
    if (norm === 0)
      continue;
    Xx[k] = -mx / norm;
    Xy[k] = -my / norm;
    Gx[k] = ck * Xx[k];
    Gy[k] = ck * Xy[k];
    Gz[k] = -gz / norm;
  }
  const act = new Uint8Array(N);
  for (let k = 0;k < N; k++)
    act[k] = reach[k] && !isSrc[k] ? 1 : 0;
  const diag = new Float64Array(N);
  const b = new Float64Array(N);
  const forEdges = (k, f) => {
    const l = k / n | 0;
    const cell = k - l * n;
    const i = cell % nx, j = cell / nx | 0;
    if (i > 0 && reach[k - 1])
      f(k - 1, wP, -h * (Gx[k] + Gx[k - 1]) / 2);
    if (i < nx - 1 && reach[k + 1])
      f(k + 1, wP, h * (Gx[k] + Gx[k + 1]) / 2);
    if (j > 0 && reach[k - nx])
      f(k - nx, wP, -h * (Gy[k] + Gy[k - nx]) / 2);
    if (j < g.ny - 1 && reach[k + nx])
      f(k + nx, wP, h * (Gy[k] + Gy[k + nx]) / 2);
    if (via && via[cell]) {
      if (l > 0 && reach[k - n])
        f(k - n, wZ, -viaLen * (Gz[k] + Gz[k - n]) / 2);
      if (l < g.nl - 1 && reach[k + n])
        f(k + n, wZ, viaLen * (Gz[k] + Gz[k + n]) / 2);
    }
  };
  for (let k = 0;k < N; k++) {
    if (!act[k])
      continue;
    let dg = 0, bb = 0;
    forEdges(k, (_k2, w, d) => {
      dg += w;
      bb -= w * d;
    });
    diag[k] = dg;
    b[k] = bb;
  }
  const apply = (x, out) => {
    for (let k = 0;k < N; k++) {
      if (!act[k]) {
        out[k] = 0;
        continue;
      }
      let s = diag[k] * x[k];
      for (let e = k * 6, e1 = e + 6;e < e1; e++) {
        const k2 = NB[e];
        if (k2 < 0)
          break;
        if (act[k2] && reach[k2])
          s -= NW[e] * x[k2];
      }
      out[k] = s;
    }
  };
  const phi = new Float64Array(N);
  const r = new Float64Array(b), z = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N);
  for (let k = 0;k < N; k++)
    z[k] = act[k] ? r[k] / diag[k] : 0;
  p.set(z);
  let rz = dot(r, z);
  const bn = Math.sqrt(dot(b, b)) || 1;
  let it = 0;
  for (;it < 5000; it++) {
    apply(p, Ap);
    const alpha = rz / (dot(p, Ap) || 0.000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001);
    for (let k = 0;k < N; k++) {
      phi[k] += alpha * p[k];
      r[k] -= alpha * Ap[k];
    }
    if (Math.sqrt(dot(r, r)) / bn < (inp.tol ?? 0.0001) * 0.1)
      break;
    for (let k = 0;k < N; k++)
      z[k] = act[k] ? r[k] / diag[k] : 0;
    const rz2 = dot(r, z);
    const beta = rz2 / rz;
    rz = rz2;
    for (let k = 0;k < N; k++)
      p[k] = z[k] + beta * p[k];
  }
  for (let k = 0;k < N; k++)
    phi[k] = !reach[k] ? Infinity : isSrc[k] ? 0 : Math.max(0, phi[k]);
  const div = new Float32Array(N);
  for (let k = 0;k < N; k++) {
    if (!reach[k])
      continue;
    const cell = k % n;
    const i = cell % nx, j = cell / nx | 0;
    if (i === 0 || j === 0 || i === nx - 1 || j === g.ny - 1)
      continue;
    if (!reach[k - 1] || !reach[k + 1] || !reach[k - nx] || !reach[k + nx])
      continue;
    div[k] = (Xx[k + 1] - Xx[k - 1] + (Xy[k + nx] - Xy[k - nx])) / (2 * h);
  }
  return { phi, u, div, stats: { sweeps, cg: it, ms: now() - t0 } };
}
var dot = (a, b) => {
  let s = 0;
  for (let k = 0;k < a.length; k++)
    s += a[k] * b[k];
  return s;
};
var now = () => typeof performance !== "undefined" ? performance.now() : Date.now();
function edt(g, blocked) {
  const out = new Float64Array(g.nl * g.n);
  const INF = 100000000000000000000;
  const f = new Float64Array(Math.max(g.nx, g.ny)), d = new Float64Array(Math.max(g.nx, g.ny));
  const v = new Int32Array(Math.max(g.nx, g.ny)), z = new Float64Array(Math.max(g.nx, g.ny) + 1);
  const dt1 = (len) => {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1;q < len; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0;q < len; q++) {
      while (z[k + 1] < q)
        k++;
      d[q] = (q - v[k]) ** 2 + f[v[k]];
    }
  };
  for (let l = 0;l < g.nl; l++) {
    const o = l * g.n;
    const tmp = new Float64Array(g.n);
    for (let i = 0;i < g.nx; i++) {
      for (let j = 0;j < g.ny; j++)
        f[j] = blocked[o + j * g.nx + i] ? 0 : INF;
      dt1(g.ny);
      for (let j = 0;j < g.ny; j++)
        tmp[j * g.nx + i] = d[j];
    }
    for (let j = 0;j < g.ny; j++) {
      for (let i = 0;i < g.nx; i++)
        f[i] = tmp[j * g.nx + i];
      dt1(g.nx);
      for (let i = 0;i < g.nx; i++)
        out[o + j * g.nx + i] = Math.sqrt(d[i]) * g.h;
    }
  }
  return out;
}
function heatClearance(g, blocked, m = 2) {
  const D = new Float64Array(g.nl * g.n);
  const div = new Float32Array(g.nl * g.n);
  let stats = { sweeps: 0, cg: 0, ms: 0 };
  for (let l = 0;l < g.nl; l++) {
    const g1 = { ...g, nl: 1 };
    const sources = [];
    const b1 = blocked.subarray(l * g.n, (l + 1) * g.n);
    const free = new Uint8Array(g.n);
    for (let k = 0;k < g.n; k++) {
      if (!b1[k]) {
        free[k] = 1;
        continue;
      }
      const i = k % g.nx;
      const edge = i > 0 && !b1[k - 1] || i < g.nx - 1 && !b1[k + 1] || k >= g.nx && !b1[k - g.nx] || k < g.n - g.nx && !b1[k + g.nx];
      if (edge) {
        free[k] = 1;
        sources.push(k);
      }
    }
    const r = heatDistance({ g: g1, free, sources, m });
    for (let k = 0;k < g.n; k++) {
      D[l * g.n + k] = b1[k] ? 0 : Number.isFinite(r.phi[k]) ? r.phi[k] : 0;
      div[l * g.n + k] = r.div[k];
    }
    stats = { sweeps: stats.sweeps + r.stats.sweeps, cg: stats.cg + r.stats.cg, ms: stats.ms + r.stats.ms };
  }
  return { D, div, stats };
}
var DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
var turnSteps = (a, b) => {
  const d = Math.abs(a - b) % 8;
  return Math.min(d, 8 - d);
};
function astar(a) {
  const { g, pass, c } = a;
  const S = g.nl * g.n * 8;
  const gs = new Float64Array(S).fill(Infinity);
  const from = new Int32Array(S).fill(-1);
  const heap = new Heap;
  const H = (node) => a.hval ? Number.isFinite(a.hval[node]) ? a.hval[node] : 1e9 : 0;
  for (const s of a.starts) {
    if (!pass[s])
      continue;
    for (let d = 0;d < 8; d++) {
      gs[s * 8 + d] = 0;
      heap.push(s * 8 + d, H(s));
    }
  }
  for (const st of a.startStates ?? [])
    if (pass[st / 8 | 0]) {
      gs[st] = 0;
      heap.push(st, H(st / 8 | 0));
    }
  let expanded = 0;
  const maxE = a.maxExpand ?? 4000000;
  const run = a.viaRun ?? 2;
  while (heap.size) {
    const [st, f] = heap.pop();
    const node = st / 8 | 0, dir = st % 8;
    const gcur = gs[st];
    if (f - H(node) > gcur + 0.000000001)
      continue;
    if (a.goal(node, dir) && gcur > 0)
      return trace(st);
    if (++expanded > maxE)
      return;
    const l = node / g.n | 0;
    const cell = node - l * g.n;
    const i = cell % g.nx, j = cell / g.nx | 0;
    for (let nd = 0;nd < 8; nd++) {
      const tsteps = turnSteps(dir, nd);
      if (tsteps > 2)
        continue;
      const [dx, dy] = DIRS[nd];
      const ni = i + dx, nj = j + dy;
      if (ni < 0 || nj < 0 || ni >= g.nx || nj >= g.ny)
        continue;
      const nn = l * g.n + nj * g.nx + ni;
      if (!pass[nn])
        continue;
      if (dx && dy && (!pass[l * g.n + j * g.nx + ni] || !pass[l * g.n + nj * g.nx + i]))
        continue;
      const len = (dx && dy ? Math.SQRT2 : 1) * g.h;
      const step = len * (c[node] + c[nn]) / 2 + (tsteps === 1 ? a.bend45 : tsteps === 2 ? a.bend90 : 0);
      relax(st, nn * 8 + nd, gcur + step, nn);
    }
    if (a.via && a.via[cell] && g.nl > 1) {
      const [dx, dy] = DIRS[dir];
      for (let l2 = 0;l2 < g.nl; l2++) {
        if (l2 === l)
          continue;
        let ok = true;
        for (let s = -run;s <= run && ok; s++) {
          const ii = i + dx * s, jj = j + dy * s;
          if (ii < 0 || jj < 0 || ii >= g.nx || jj >= g.ny) {
            ok = false;
            break;
          }
          const cc = jj * g.nx + ii;
          if (!pass[l * g.n + cc] || !pass[l2 * g.n + cc])
            ok = false;
          if (s >= 0 && !pass[l2 * g.n + cc])
            ok = false;
        }
        if (!ok)
          continue;
        const ii = i + dx * run, jj = j + dy * run;
        const nn = l2 * g.n + jj * g.nx + ii;
        const len = (dx && dy ? Math.SQRT2 : 1) * g.h * run;
        relax(st, nn * 8 + dir, gcur + (a.viaCost ?? 5) + len * c[nn], nn, true);
      }
    }
  }
  return;
  function relax(st, ns, ng, nn, _via = false) {
    if (ng >= gs[ns])
      return;
    gs[ns] = ng;
    from[ns] = st;
    heap.push(ns, ng + H(nn));
  }
  function trace(st) {
    const nodes = [], dirs = [];
    let s = st;
    while (s >= 0) {
      nodes.push(s / 8 | 0);
      dirs.push(s % 8);
      s = from[s];
    }
    nodes.reverse();
    dirs.reverse();
    return { nodes, dirs, cost: gs[st], expanded };
  }
}

class Heap {
  k = [];
  v = [];
  get size() {
    return this.k.length;
  }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = i - 1 >> 1;
      if (v[p] <= val)
        break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = [k[0], v[0]];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;; ) {
        let c = 2 * i + 1;
        if (c >= n)
          break;
        if (c + 1 < n && v[c + 1] < v[c])
          c++;
        if (v[c] >= lv)
          break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}
function toPolyline(g, nodes) {
  const pts = nodes.map((nd) => ptOf(g, nd));
  const out = [];
  for (let k = 0;k < pts.length; k++) {
    const p = pts[k];
    if (k === 0 || k === pts.length - 1) {
      out.push(p);
      continue;
    }
    const a = pts[k - 1], b = pts[k + 1];
    if (a.layer !== p.layer || b.layer !== p.layer) {
      out.push(p);
      continue;
    }
    const d1x = Math.sign(round3(p.x - a.x)), d1y = Math.sign(round3(p.y - a.y));
    const d2x = Math.sign(round3(b.x - p.x)), d2y = Math.sign(round3(b.y - p.y));
    if (d1x !== d2x || d1y !== d2y)
      out.push(p);
  }
  return out;
}
var round3 = (v) => Math.round(v * 1000) / 1000;
// probes/heat-field/negotiate.ts
var half = (b) => (b.lines - 1) * b.pitch / 2;
function spaceFor(w, bus, placed) {
  const { g } = w;
  const pass = new Uint8Array(g.nl * g.n);
  for (let k = 0;k < pass.length; k++)
    pass[k] = w.D[k] >= half(bus) ? 1 : 0;
  for (const p of placed) {
    if (p.bus.name === bus.name)
      continue;
    const mask = new Uint8Array(g.nl * g.n);
    for (const nd of p.nodes)
      mask[nd] = 1;
    const dist = edt(g, mask);
    const r = half(p.bus) + half(bus) + w.gap + p.bus.pitch;
    for (let k = 0;k < pass.length; k++)
      if (dist[k] < r)
        pass[k] = 0;
  }
  const viaOk = new Uint8Array(g.n);
  const need = half(bus) + w.via / 2;
  for (let c = 0;c < g.n; c++) {
    let ok = true;
    for (let l = 0;l < g.nl; l++)
      if (w.D[l * g.n + c] < need || !pass[l * g.n + c])
        ok = false;
    viaOk[c] = ok ? 1 : 0;
  }
  return { pass, viaOk };
}
function routeBus(w, bus, placed, allowVias = true) {
  const { g } = w;
  const { pass, viaOk } = spaceFor(w, bus, placed);
  const start = bus.padLayer * g.n + cellAt(g, bus.a);
  const goal = bus.padLayer * g.n + cellAt(g, bus.b);
  const viaLen = bus.lines * w.viaCost * 2;
  const c = new Float32Array(g.nl * g.n).fill(1);
  for (let l = 0;l < g.nl; l++)
    if (l !== bus.padLayer)
      c.fill(1 + w.offLayer, l * g.n, (l + 1) * g.n);
  const field = heatDistance({ g, free: pass, c, sources: [goal], via: allowVias ? viaOk : undefined, viaLen: viaLen / 2, m: 2, tol: 0.001 });
  const res = astar({
    g,
    pass,
    c,
    startStates: [start * 8 + bus.aOut],
    starts: [],
    goal: (n, d) => n === goal && d === bus.bIn,
    hval: field.phi,
    bend45: w.bendCost / 2,
    bend90: w.bendCost,
    via: allowVias ? viaOk : undefined,
    viaCost: bus.lines * w.viaCost,
    viaRun: Math.ceil(3 / g.h)
  });
  if (!res)
    return;
  let vias = 0;
  for (let k = 1;k < res.nodes.length; k++)
    if (Math.floor(res.nodes[k] / g.n) !== Math.floor(res.nodes[k - 1] / g.n))
      vias += bus.lines;
  return { bus, nodes: res.nodes, dirs: res.dirs, cost: res.cost, vias, heatMs: field.stats.ms };
}
var crosses = (g, a, b) => {
  const cells = new Set(a.nodes.map((n) => n % g.n));
  return b.nodes.some((n) => cells.has(n % g.n));
};
function negotiate(w, buses) {
  const placed = [];
  const out = [];
  for (const bus of buses) {
    const alone = routeBus(w, bus, [], false) ?? routeBus(w, bus, []);
    if (!alone) {
      out.push({ bus: bus.name, options: [], chosen: { kind: "around", cost: Infinity, extra: Infinity, vias: 0, detail: "no way even alone", feasible: false }, placed: [...placed] });
      continue;
    }
    const hit = placed.find((p) => crosses(w.g, p, alone));
    if (!hit) {
      placed.push(alone);
      out.push({ bus: bus.name, options: [], chosen: { kind: "around", cost: alone.cost, extra: 0, vias: alone.vias, detail: "meets nothing", feasible: true }, placed: [...placed] });
      continue;
    }
    const others = placed;
    const dip = routeBus(w, bus, others, true);
    const around = routeBus(w, bus, others, false);
    const options = [];
    options.push(dip && dip.vias > 0 ? { kind: "dip", cost: dip.cost, extra: dip.cost - alone.cost, vias: dip.vias, detail: `${bus.name} dips under ${hit.bus.name}: ${dip.vias / bus.lines} via rows, ${dip.vias} vias`, feasible: true } : { kind: "dip", cost: Infinity, extra: Infinity, vias: 0, detail: `no room for ${bus.name}'s via rows`, feasible: false });
    options.push(around ? { kind: "around", cost: around.cost, extra: around.cost - alone.cost, vias: 0, detail: `${bus.name} goes round ${hit.bus.name}`, feasible: true } : { kind: "around", cost: Infinity, extra: Infinity, vias: 0, detail: `no way round ${hit.bus.name} on one layer`, feasible: false });
    let pushed;
    if (hit.bus.locked)
      options.push({ kind: "push", cost: Infinity, extra: Infinity, vias: 0, detail: `${hit.bus.name} is locked`, feasible: false });
    else {
      pushed = routeBus(w, hit.bus, [...others.filter((p) => p !== hit), alone], true);
      const ok = !!pushed;
      const total = ok ? alone.cost + (pushed.cost - hit.cost) + w.ripUp * hit.bus.lines : Infinity;
      options.push({ kind: "push", cost: total, extra: total - alone.cost, vias: ok ? pushed.vias : 0, detail: ok ? `${hit.bus.name} moves for ${bus.name}: ${pushed.vias ? `${pushed.vias / hit.bus.lines} via rows, ${pushed.vias} vias` : "goes round"}` : `${hit.bus.name} has no other way`, feasible: ok });
    }
    const chosen = options.filter((o) => o.feasible).sort((x, y) => x.cost - y.cost)[0];
    if (!chosen) {
      out.push({ bus: bus.name, against: hit.bus.name, options, chosen: options[0], placed: [...placed] });
      continue;
    }
    if (chosen.kind === "dip")
      placed.push(dip);
    else if (chosen.kind === "around")
      placed.push(around);
    else {
      placed.splice(placed.indexOf(hit), 1, pushed);
      placed.push(alone);
    }
    out.push({ bus: bus.name, against: hit.bus.name, options, chosen, placed: [...placed] });
  }
  return out;
}
function guideOf(g, p, layerNames, a, b) {
  const pts = p.nodes.map((n) => ptOf(g, n));
  const out = [{ x: a.x, y: a.y }];
  for (let k = 1;k < pts.length; k++) {
    const prev = pts[k - 1], cur = pts[k], next = pts[k + 1];
    if (cur.layer !== prev.layer) {
      out.push({ x: (prev.x + cur.x) / 2, y: (prev.y + cur.y) / 2, layer: layerNames[cur.layer] });
      continue;
    }
    if (!next || next.layer !== cur.layer)
      continue;
    const d1 = Math.atan2(cur.y - prev.y, cur.x - prev.x), d2 = Math.atan2(next.y - cur.y, next.x - cur.x);
    if (Math.abs(d1 - d2) > 0.000001)
      out.push({ x: cur.x, y: cur.y });
  }
  out.push({ x: b.x, y: b.y });
  return out.map((q) => ({ ...q, x: Math.round(q.x * 1000) / 1000, y: Math.round(q.y * 1000) / 1000 }));
}
// probes/heat-field/tree.ts
var env = typeof process !== "undefined" ? process.env : {};
var MARGIN = +(env.MARGIN ?? 3);
function buildTapTree(t) {
  const { g, pass, D } = t;
  const openCost = t.openCost ?? +(env.OPEN ?? 4);
  const openRoom = t.openRoom ?? +(env.ROOM ?? Math.max(1, t.pitch * 4));
  const c = new Float32Array(g.n);
  for (let k = 0;k < g.n; k++)
    c[k] = 1 + openCost * Math.max(0, 1 - D[k] / openRoom) ** 2 + (t.history?.[k] ?? 0) + (t.extra?.[k] ?? 0);
  const rc = { x: avg(t.row.map((p) => p.x)), y: avg(t.row.map((p) => p.y)) };
  const spanX = Math.max(...t.row.map((p) => p.x)) - Math.min(...t.row.map((p) => p.x));
  const spanY = Math.max(...t.row.map((p) => p.y)) - Math.min(...t.row.map((p) => p.y));
  const tc = { x: avg(t.taps.map((p) => p.x)), y: avg(t.taps.map((p) => p.y)) };
  const horiz = spanX >= spanY;
  const nrm = horiz ? { x: 0, y: Math.sign(tc.y - rc.y) || -1 } : { x: Math.sign(tc.x - rc.x) || -1, y: 0 };
  const half = t.row.length * t.pitch / 2;
  let stub = Math.max(half * 0.7, 2);
  let S = cellAt(g, { x: rc.x + nrm.x * stub, y: rc.y + nrm.y * stub });
  while (!pass[S] && stub < half * 3) {
    stub += g.h;
    S = cellAt(g, { x: rc.x + nrm.x * stub, y: rc.y + nrm.y * stub });
  }
  const intoRow = DIRS.findIndex(([dx, dy]) => dx === -Math.sign(nrm.x) && dy === -Math.sign(nrm.y));
  const finalRun = Math.ceil(half / g.h);
  const Sfar = cellAt(g, { x: rc.x + nrm.x * (stub + finalRun * g.h), y: rc.y + nrm.y * (stub + finalRun * g.h) });
  const runCells = [];
  for (let s = finalRun;s >= 0; s--)
    runCells.push(cellAt(g, { x: rc.x + nrm.x * (stub + s * g.h), y: rc.y + nrm.y * (stub + s * g.h) }));
  const t0 = now2();
  const field = heatDistance({ g: { ...g, nl: 1 }, free: pass, c, sources: [Sfar], m: 2 });
  const heatMs = now2() - t0;
  const phiRow = field.phi;
  const tapBudget = t.maxUncoupled - 2;
  const joinOk = new Uint8Array(g.n);
  const flow = new Int8Array(g.n).fill(-1);
  const owner = new Int32Array(g.n).fill(-1);
  const paths = [];
  const tapOf = new Array(t.taps.length).fill(-1);
  flow[Sfar] = intoRow;
  owner[Sfar] = -2;
  const order = t.taps.map((p, i) => i).sort((a, b) => phiAt(b) - phiAt(a));
  function phiAt(i) {
    const v = phiRow[nearPass(t.taps[i])];
    return Number.isFinite(v) ? v : 1e9;
  }
  function nearPass(p) {
    const k0 = cellAt(g, p);
    let best = k0, bd = Infinity;
    const r = Math.ceil(3 / g.h);
    const i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx);
    for (let dj = -r;dj <= r; dj++)
      for (let di = -r;di <= r; di++) {
        const i = i0 + di, j = j0 + dj;
        if (i < 0 || j < 0 || i >= g.nx || j >= g.ny)
          continue;
        const k = j * g.nx + i;
        if (!pass[k])
          continue;
        const d = Math.hypot(di, dj);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
    return best;
  }
  let searchMs = 0, expanded = 0, joins = 0;
  for (const i of order) {
    const p = t.taps[i];
    const startStates = [];
    const r = Math.ceil(4 / g.h);
    const k0 = cellAt(g, p);
    const i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx);
    for (let dj = -r;dj <= r; dj++)
      for (let di = -r;di <= r; di++) {
        const ii = i0 + di, jj = j0 + dj;
        if (ii < 0 || jj < 0 || ii >= g.nx || jj >= g.ny)
          continue;
        const k = jj * g.nx + ii;
        if (!pass[k])
          continue;
        const q = ptOf(g, k);
        for (let d = 0;d < 8; d++) {
          const [dx, dy] = DIRS[d];
          const L = Math.hypot(dx, dy);
          const along = ((p.x - q.x) * dx + (p.y - q.y) * dy) / L;
          const perp = Math.abs((p.x - q.x) * dy - (p.y - q.y) * dx) / L;
          if (along >= 1.5 && along <= 2.5 && perp >= 1 && perp <= 2.5)
            startStates.push(k * 8 + d);
        }
      }
    const starts = [];
    const prefix = new Map;
    const straighten = (states) => {
      const out = [];
      for (const st of states) {
        const k = st / 8 | 0, d = st % 8;
        const [dx, dy] = DIRS[d];
        const q = ptOf(g, k);
        const L = Math.hypot(dx, dy);
        const along = ((p.x - q.x) * dx + (p.y - q.y) * dy) / L;
        const steps = Math.max(1, Math.ceil((Math.max(0, along) + MARGIN) / (L * g.h)));
        const i0 = k % g.nx, j0 = Math.floor(k / g.nx);
        const cells = [];
        let ok = true;
        for (let s = 0;s <= steps; s++) {
          const ii = i0 + dx * s, jj = j0 + dy * s;
          if (ii < 0 || jj < 0 || ii >= g.nx || jj >= g.ny || !pass[jj * g.nx + ii]) {
            ok = false;
            break;
          }
          cells.push(jj * g.nx + ii);
        }
        if (!ok)
          continue;
        const end = cells[cells.length - 1] * 8 + d;
        if (!prefix.has(end)) {
          prefix.set(end, cells.slice(0, -1));
          out.push(end);
        }
      }
      return out;
    };
    const force = t.forced?.find((f) => f.pad === i);
    if (force) {
      startStates.length = 0;
      for (let d = 0;d < 8; d++) {
        const [dx, dy] = DIRS[d];
        const L = Math.hypot(dx, dy);
        const perp = Math.abs((p.x - force.exit.x) * dy - (p.y - force.exit.y) * dx) / L;
        if (perp < 0.8 || perp > 3)
          continue;
        const back = { x: force.exit.x - dx / L * 2.5, y: force.exit.y - dy / L * 2.5 };
        startStates.push(cellAt(g, back) * 8 + d);
      }
    }
    const straightStarts = straighten(startStates);
    startStates.length = 0;
    startStates.push(...straightStarts);
    const s0 = now2();
    const res = astar({
      g: { ...g, nl: 1 },
      pass,
      c,
      starts,
      startStates,
      goal: (node, dir) => owner[node] === -2 ? !paths.length && dir === intoRow : flow[node] >= 0 && joinOk[node] === 1 && turnSteps(dir, flow[node]) <= 2 && dir !== flow[node],
      hval: paths.length ? undefined : phiRow,
      bend45: t.bendCost / 2,
      bend90: t.bendCost
    });
    searchMs += now2() - s0;
    if (!res) {
      if (force)
        console.error(`forced pad ${i}: no way from its exit`);
      continue;
    }
    const pre = prefix.get(res.nodes[0] * 8 + res.dirs[0]) ?? [];
    res.nodes.unshift(...pre);
    res.dirs.unshift(...pre.map(() => res.dirs[0]));
    expanded += res.expanded;
    if (!paths.length) {
      for (const k of runCells.slice(1)) {
        res.nodes.push(k);
        res.dirs.push(intoRow);
      }
    }
    let len = 0;
    for (let k = 1;k < res.nodes.length; k++) {
      const a = ptOf(g, res.nodes[k - 1]), b = ptOf(g, res.nodes[k]);
      len += Math.hypot(a.x - b.x, a.y - b.y);
    }
    const end = res.nodes[res.nodes.length - 1];
    const treeLines = paths.map((q) => toPolyline({ ...g, nl: 1 }, q.nodes));
    if (env.EARLY_TAP && paths.length && len + Math.hypot(ptOf(g, res.nodes[0]).x - p.x, ptOf(g, res.nodes[0]).y - p.y) <= tapBudget && treeLines.some((l) => footOn(p, l, tapBudget, MARGIN))) {
      tapOf[i] = owner[end] >= 0 ? owner[end] : 0;
      if (owner[end] >= 0)
        paths[owner[end]].pads.push(i);
      continue;
    }
    joins++;
    const id = paths.length;
    paths.push({ nodes: res.nodes, dirs: res.dirs, parent: paths.length ? owner[end] : -2, joinAt: end, pads: [i], forced: !!force });
    tapOf[i] = id;
    for (let k = 0;k < res.nodes.length - 1; k++) {
      const nd = res.nodes[k];
      if (flow[nd] >= 0 && owner[nd] !== -2)
        continue;
      flow[nd] = res.dirs[k + 1];
      owner[nd] = id;
      const w = Math.ceil(2 / g.h);
      let straight = k >= w && k + w + 1 < res.nodes.length;
      for (let q = k - w + 1;straight && q <= k + w + 1; q++)
        if (res.dirs[q] !== res.dirs[k + 1])
          straight = false;
      joinOk[nd] = straight ? 1 : 0;
    }
  }
  const full = paths.map((p) => toPolyline({ ...g, nl: 1 }, p.nodes).map(({ x, y }) => ({ x, y })));
  const alive = paths.map(() => true);
  const cut = paths.map((p) => 0);
  const children = (id) => paths.map((p, k) => alive[k] && p.parent === id ? k : -1).filter((k) => k >= 0);
  const pts = (id) => toPolyline({ ...g, nl: 1 }, paths[id].nodes.slice(cut[id]));
  const rest = (skip) => paths.map((_, k) => alive[k] && k !== skip ? pts(k) : []).filter((l) => l.length > 1);
  const reaches = (pad, lines) => lines.some((l) => footOn(pad, l, tapBudget, MARGIN));
  for (let changed = true;changed; ) {
    changed = false;
    for (let id = paths.length - 1;id >= 1; id--) {
      if (!alive[id] || children(id).length || paths[id].forced)
        continue;
      const others = rest(id);
      if (paths[id].pads.every((pi) => reaches(t.taps[pi], others))) {
        alive[id] = false;
        for (const pi of paths[id].pads) {
          const nearest = others.map((l, k) => [polyDist(t.taps[pi], l), k]).sort((a, b) => a[0] - b[0])[0];
          const live = paths.map((_, k) => k).filter((k) => alive[k]);
          const target = live.find((k) => pts(k).length > 1 && polyDist(t.taps[pi], pts(k)) === nearest?.[0]) ?? paths[id].parent;
          if (target >= 0)
            paths[target].pads.push(pi);
        }
        changed = true;
      }
    }
  }
  for (let id = 0;id < paths.length; id++) {
    if (!alive[id])
      continue;
    const P = paths[id];
    if (P.forced)
      continue;
    const lastJoin = Math.min(P.nodes.length - 2, ...paths.filter((q, k) => alive[k] && q.parent === id).map((q) => P.nodes.indexOf(q.joinAt)).filter((x) => x >= 0).map((x) => Math.max(0, x - Math.ceil(3 / g.h))));
    for (let k = 1;k <= lastJoin; k++) {
      const trial = toPolyline({ ...g, nl: 1 }, P.nodes.slice(k));
      const lines = [...rest(id), trial];
      if (P.pads.every((pi) => reaches(t.taps[pi], lines)))
        cut[id] = k;
      else
        break;
    }
  }
  const ext = paths.map(() => []);
  for (let id = 0;id < paths.length; id++) {
    if (!alive[id])
      continue;
    const P = paths[id];
    const nodes = P.nodes.slice(cut[id]);
    if (nodes.length < 2)
      continue;
    const a = ptOf(g, nodes[0]), b = ptOf(g, nodes[1]);
    const dx = Math.sign(Math.round((b.x - a.x) * 1000)), dy = Math.sign(Math.round((b.y - a.y) * 1000));
    for (const pi of P.pads) {
      const pad = t.taps[pi];
      for (let s = 1;s <= Math.ceil(6 / g.h); s++) {
        const lines = [...rest(-1).filter((_l, k) => true)];
        const head = { x: a.x - dx * s * g.h, y: a.y - dy * s * g.h };
        const k = cellAt(g, head);
        if (!pass[k])
          break;
        const cur = [head, ...toPolyline({ ...g, nl: 1 }, nodes)];
        if (lines.some((l) => footOn(pad, l, tapBudget, MARGIN)) && ext[id].length === 0 && s === 1)
          break;
        if (footOn(pad, cur, tapBudget, MARGIN)) {
          if (!ext[id][0] || Math.hypot(ext[id][0].x - a.x, ext[id][0].y - a.y) < s * g.h)
            ext[id] = [head];
          break;
        }
      }
    }
  }
  const lines = paths.map((_, k) => alive[k] ? [...ext[k], ...toPolyline({ ...g, nl: 1 }, paths[k].nodes.slice(cut[k])).map(({ x, y }) => ({ x, y }))] : []);
  const lanes = new Array(paths.length).fill(0);
  const sub = (id) => lanes[id] = paths[id].pads.length + paths.map((q, k) => alive[k] && q.parent === id ? sub(k) : 0).reduce((a, b) => a + b, 0);
  for (let id = 0;id < paths.length; id++)
    if (alive[id] && paths[id].parent === -2)
      sub(id);
  const overflow = [];
  for (let id = 0;id < paths.length; id++) {
    if (!alive[id])
      continue;
    const P = paths[id];
    const nodes = P.nodes.slice(cut[id]);
    const joins = paths.map((q, k) => alive[k] && q.parent === id ? [nodes.indexOf(q.joinAt), lanes[k]] : [-1, 0]).filter(([at]) => at >= 0);
    let carried = P.pads.length;
    for (let k = 0;k < nodes.length; k++) {
      for (const [at, n] of joins)
        if (at === k)
          carried += n;
      const needHalf = (carried - 1) * t.pitch / 2;
      const nd = nodes[k];
      if (D[nd] + 0.000001 >= needHalf)
        continue;
      const q = ptOf(g, nd);
      if (Math.hypot(q.x - rc.x, q.y - rc.y) < half + stub)
        continue;
      overflow.push({ at: q, need: needHalf, have: D[nd] });
    }
  }
  const Sp = ptOf(g, S);
  const trunkId = paths.findIndex((p, k) => alive[k] && p.parent === -2);
  const path = env.STUB_TRUNK ? [{ x: Sp.x, y: Sp.y }, rc] : [...lines[trunkId] ?? [], rc];
  const branches = env.STUB_TRUNK ? lines.filter((l) => l.length > 1) : lines.filter((l, k) => k !== trunkId && l.length > 1);
  return { path, branches, full, tapOf, phiRow, div: field.div, c, overflow, stats: { heatMs, searchMs, joins, taps: t.taps.length - joins, expanded } };
}
var avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
var now2 = () => typeof performance !== "undefined" ? performance.now() : Date.now();
function footOn(p, line, reach, margin, minPerp = 0.9) {
  for (let i = 0;i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 2 * margin)
      continue;
    const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    const t = (p.x - a.x) * ux + (p.y - a.y) * uy;
    if (t < margin || t > L - margin)
      continue;
    const perp = Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
    if (perp <= reach && perp >= minPerp)
      return true;
  }
  return false;
}
export {
  DIRS,
  astar,
  buildTapTree,
  cellAt,
  cx,
  cy,
  edt,
  guideOf,
  heatClearance,
  heatDistance,
  makeGrid,
  negotiate,
  polyDist,
  ptOf,
  rasterize,
  routeBus,
  segDist,
  shapeDist,
  toPolyline,
  turnSteps
};
