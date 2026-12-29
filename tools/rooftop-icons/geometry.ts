/** Drawing on the 24x24 grid: rounded boxes, capsules, arcs, polygons, the blade slash, all as path data. */

type Pt = [number, number]

const f = (n: number): string => {
  const v = Math.round(n * 100) / 100
  return Object.is(v, -0) ? '0' : String(v)
}

/** Smooth rounded rectangle (clockwise). */
export function rrect(x: number, y: number, w: number, h: number, r = 2.5): string {
  const rr = Math.min(r, w / 2, h / 2)
  if (rr <= 0.01) {
    return `M${f(x)} ${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`
  }
  return [
    `M${f(x + rr)} ${f(y)}`,
    `H${f(x + w - rr)}`,
    `A${f(rr)} ${f(rr)} 0 0 1 ${f(x + w)} ${f(y + rr)}`,
    `V${f(y + h - rr)}`,
    `A${f(rr)} ${f(rr)} 0 0 1 ${f(x + w - rr)} ${f(y + h)}`,
    `H${f(x + rr)}`,
    `A${f(rr)} ${f(rr)} 0 0 1 ${f(x)} ${f(y + h - rr)}`,
    `V${f(y + rr)}`,
    `A${f(rr)} ${f(rr)} 0 0 1 ${f(x + rr)} ${f(y)}Z`,
  ].join('')
}

/** Exact circle as two 180-degree arcs (works as solid or evenodd cutout). */
export function circle(cx: number, cy: number, r: number): string {
  return `M${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)}Z`
}

/** Thick capsule bar from A to B with smooth semicircular caps. */
export function pill(x1: number, y1: number, x2: number, y2: number, w = 2.2): string {
  const dx = x2 - x1
  const dy = y2 - y1
  const d = Math.hypot(dx, dy)
  const r = w / 2
  if (d < 0.001) return circle(x1, y1, r)
  const nx = (-dy / d) * r
  const ny = (dx / d) * r
  return [
    `M${f(x1 + nx)} ${f(y1 + ny)}`,
    `L${f(x2 + nx)} ${f(y2 + ny)}`,
    `A${f(r)} ${f(r)} 0 0 0 ${f(x2 - nx)} ${f(y2 - ny)}`,
    `L${f(x1 - nx)} ${f(y1 - ny)}`,
    `A${f(r)} ${f(r)} 0 0 0 ${f(x1 + nx)} ${f(y1 + ny)}Z`,
  ].join('')
}

/** Clockwise capsule bar from A to B with smooth semicircular caps (matches CW `arcBand` winding). */
export function pillCW(x1: number, y1: number, x2: number, y2: number, w = 2.2): string {
  const dx = x2 - x1
  const dy = y2 - y1
  const d = Math.hypot(dx, dy)
  const r = w / 2
  if (d < 0.001) return circle(x1, y1, r)
  const nx = (-dy / d) * r
  const ny = (dx / d) * r
  return [
    `M${f(x1 + nx)} ${f(y1 + ny)}`,
    `A${f(r)} ${f(r)} 0 0 1 ${f(x1 - nx)} ${f(y1 - ny)}`,
    `L${f(x2 - nx)} ${f(y2 - ny)}`,
    `A${f(r)} ${f(r)} 0 0 1 ${f(x2 + nx)} ${f(y2 + ny)}`,
    `L${f(x1 + nx)} ${f(y1 + ny)}Z`,
  ].join('')
}

/** Rooftop Blade bar: angled parallelogram ends with slight taper feel. */
export function bladeBar(x1: number, y1: number, x2: number, y2: number, w = 2.1, bevel = 0.65): string {
  const dx = x2 - x1
  const dy = y2 - y1
  const d = Math.hypot(dx, dy)
  const ux = dx / d
  const uy = dy / d
  const nx = -uy * (w / 2)
  const ny = ux * (w / 2)
  const bx = ux * bevel
  const by = uy * bevel
  return [
    `M${f(x1 + nx + bx)} ${f(y1 + ny + by)}`,
    `L${f(x2 + nx)} ${f(y2 + ny)}`,
    `L${f(x2 - nx - bx)} ${f(y2 - ny - by)}`,
    `L${f(x1 - nx)} ${f(y1 - ny)}Z`,
  ].join('')
}

/** Closed polygon from point array. */
export function poly(pts: Pt[]): string {
  return `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z`
}

/** Thick stroked polyline converted to a smooth filled path with rounded joins & caps. */
export function strokePath(pts: Pt[], w = 2.2, closed = false): string {
  if (pts.length < 2) return ''
  const parts: string[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!, b = pts[i + 1]!
    parts.push(pill(a[0], a[1], b[0], b[1], w))
  }
  if (closed && pts.length > 2) {
    const last = pts[pts.length - 1]!, first = pts[0]!
    parts.push(pill(last[0], last[1], first[0], first[1], w))
  }
  return parts.join('')
}

/** Circular arc band (solid ring segment from deg0 to deg1 clockwise, rounded caps). */
export function arcBand(cx: number, cy: number, r: number, w: number, deg0: number, deg1: number): string {
  const rOut = r + w / 2
  const rIn = Math.max(0.1, r - w / 2)
  const a0 = (deg0 * Math.PI) / 180
  const a1 = (deg1 * Math.PI) / 180
  const large = Math.abs(deg1 - deg0) > 180 ? 1 : 0
  const x0o = cx + rOut * Math.cos(a0), y0o = cy + rOut * Math.sin(a0)
  const x1o = cx + rOut * Math.cos(a1), y1o = cy + rOut * Math.sin(a1)
  const x1i = cx + rIn * Math.cos(a1), y1i = cy + rIn * Math.sin(a1)
  const x0i = cx + rIn * Math.cos(a0), y0i = cy + rIn * Math.sin(a0)
  const cap = w / 2
  return [
    `M${f(x0o)} ${f(y0o)}`,
    `A${f(rOut)} ${f(rOut)} 0 ${large} 1 ${f(x1o)} ${f(y1o)}`,
    `A${f(cap)} ${f(cap)} 0 0 1 ${f(x1i)} ${f(y1i)}`,
    `A${f(rIn)} ${f(rIn)} 0 ${large} 0 ${f(x0i)} ${f(y0i)}`,
    `A${f(cap)} ${f(cap)} 0 0 1 ${f(x0o)} ${f(y0o)}Z`,
  ].join('')
}

// ---- Exact SVG path flattener + Sutherland-Hodgman diagonal slash clipper ----
// Allows every "-off" icon to be mathematically sliced from its exact "on" icon
// with zero <mask> elements and silky-smooth subpixel precision.

function arcToPoints(
  x1: number, y1: number, rxIn: number, ryIn: number,
  phiDeg: number, largeArc: number, sweep: number, x2: number, y2: number, segs = 20,
): Pt[] {
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn)
  if (rx < 1e-6 || ry < 1e-6 || (Math.abs(x1 - x2) < 1e-6 && Math.abs(y1 - y2) < 1e-6)) {
    return [[x2, y2]]
  }
  const phi = (phiDeg * Math.PI) / 180
  const cosP = Math.cos(phi), sinP = Math.sin(phi)
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2
  const x1p = cosP * dx + sinP * dy
  const y1p = -sinP * dx + cosP * dy
  let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
  if (lambda > 1) {
    const s = Math.sqrt(lambda)
    rx *= s; ry *= s
  }
  const rx2 = rx * rx, ry2 = ry * ry, x1p2 = x1p * x1p, y1p2 = y1p * y1p
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2)
  const den = rx2 * y1p2 + ry2 * x1p2
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(den > 1e-12 ? num / den : 0)
  const cxp = coef * ((rx * y1p) / ry)
  const cyp = coef * (-(ry * x1p) / rx)
  const cx = cosP * cxp - sinP * cyp + (x1 + x2) / 2
  const cy = sinP * cxp + cosP * cyp + (y1 + y2) / 2

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy
    const mag = Math.hypot(ux, uy) * Math.hypot(vx, vy)
    let ang = Math.acos(Math.max(-1, Math.min(1, dot / Math.max(1e-12, mag))))
    if (ux * vy - uy * vx < 0) ang = -ang
    return ang
  }
  const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry
  const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry
  const theta1 = vecAngle(1, 0, ux, uy)
  let dTheta = vecAngle(ux, uy, vx, vy)
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI

  const n = Math.max(4, Math.ceil((Math.abs(dTheta) / (Math.PI / 2)) * segs))
  const out: Pt[] = []
  for (let i = 1; i <= n; i++) {
    const t = theta1 + (dTheta * i) / n
    const ct = Math.cos(t), st = Math.sin(t)
    out.push([
      cx + cosP * rx * ct - sinP * ry * st,
      cy + sinP * rx * ct + cosP * ry * st,
    ])
  }
  return out
}

function flattenSubpaths(d: string): Pt[][] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g) ?? []
  const rings: Pt[][] = []
  let cur: Pt[] = []
  let x = 0, y = 0, sx = 0, sy = 0
  let cmd = ''
  let i = 0
  const num = () => Number(tokens[i++])

  while (i < tokens.length) {
    const tok = tokens[i]!
    if (/^[a-zA-Z]$/.test(tok)) {
      cmd = tok
      i++
    }
    switch (cmd) {
      case 'M': {
        if (cur.length >= 3) rings.push(cur)
        x = num(); y = num(); sx = x; sy = y
        cur = [[x, y]]
        cmd = 'L'
        break
      }
      case 'm': {
        if (cur.length >= 3) rings.push(cur)
        x += num(); y += num(); sx = x; sy = y
        cur = [[x, y]]
        cmd = 'l'
        break
      }
      case 'L': x = num(); y = num(); cur.push([x, y]); break
      case 'l': x += num(); y += num(); cur.push([x, y]); break
      case 'H': x = num(); cur.push([x, y]); break
      case 'h': x += num(); cur.push([x, y]); break
      case 'V': y = num(); cur.push([x, y]); break
      case 'v': y += num(); cur.push([x, y]); break
      case 'Q': {
        const cx = num(), cy = num(), nx = num(), ny = num()
        for (let k = 1; k <= 12; k++) {
          const t = k / 12, mt = 1 - t
          cur.push([mt * mt * x + 2 * mt * t * cx + t * t * nx, mt * mt * y + 2 * mt * t * cy + t * t * ny])
        }
        x = nx; y = ny
        break
      }
      case 'C': {
        const c1x = num(), c1y = num(), c2x = num(), c2y = num(), nx = num(), ny = num()
        for (let k = 1; k <= 16; k++) {
          const t = k / 16, mt = 1 - t
          cur.push([
            mt * mt * mt * x + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * nx,
            mt * mt * mt * y + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * ny,
          ])
        }
        x = nx; y = ny
        break
      }
      case 'A': {
        const rx = num(), ry = num(), rot = num(), la = num(), sw = num(), nx = num(), ny = num()
        cur.push(...arcToPoints(x, y, rx, ry, rot, la, sw, nx, ny, 14))
        x = nx; y = ny
        break
      }
      case 'Z':
      case 'z': {
        if (cur.length >= 3) rings.push(cur)
        cur = []
        x = sx; y = sy
        break
      }
      default:
        i++
    }
  }
  if (cur.length >= 3) rings.push(cur)
  return rings
}

function clipHalfPlane(ring: Pt[], ax: number, ay: number, bx: number, by: number, offset: number): Pt[] {
  const len = Math.hypot(bx - ax, by - ay)
  const signed = (p: Pt) => ((p[0] - ax) * (by - ay) - (p[1] - ay) * (bx - ax)) / len - offset
  const out: Pt[] = []
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!
    const q = ring[(i + 1) % ring.length]!
    const sp = signed(p), sq = signed(q)
    if (sp >= 0) out.push(p)
    if ((sp >= 0) !== (sq >= 0)) {
      const t = sp / (sp - sq)
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
    }
  }
  return out
}

/**
 * Slices any filled SVG path cleanly along Rooftop's diagonal blade trench and inserts
 * the bold angled Rooftop slash blade. Preserves inner holes via evenodd.
 */
export function rooftopSlash(baseD: string, x1 = 3.2, y1 = 3.2, x2 = 20.8, y2 = 20.8, bladeW = 2.05, trenchPad = 1.45): string {
  const halfTrench = bladeW / 2 + trenchPad
  const rings = flattenSubpaths(baseD)
  const sliced: string[] = []
  for (const ring of rings) {
    const sideA = clipHalfPlane(ring, x1, y1, x2, y2, halfTrench)
    const sideB = clipHalfPlane(ring, x2, y2, x1, y1, halfTrench)
    if (sideA.length >= 3) sliced.push(poly(sideA))
    if (sideB.length >= 3) sliced.push(poly(sideB))
  }
  sliced.push(bladeBar(x1, y1, x2, y2, bladeW, 0.7))
  return sliced.join('')
}

/** Smooth 5-point or 4-point star helper. */
export function starPath(cx: number, cy: number, rOut: number, rIn: number, pts: number, rotDeg = -90): string {
  const out: Pt[] = []
  for (let i = 0; i < pts * 2; i++) {
    const r = i % 2 === 0 ? rOut : rIn
    const a = ((rotDeg + (i * 180) / pts) * Math.PI) / 180
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
  }
  return poly(out)
}

/** Clean non-overlapping chevron / L-bend filled polygon (safe under evenodd!). */
export function chevronPoly(pts: Pt[], w = 2.0): string {
  // Exact mitred thick polyline with square/beveled tips — zero self-overlap under evenodd!
  const h = w / 2
  const ns: Pt[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1]![0] - pts[i]![0]
    const dy = pts[i + 1]![1] - pts[i]![1]
    const d = Math.hypot(dx, dy)
    ns.push([-dy / d, dx / d])
  }
  const side = (s: number): Pt[] =>
    pts.map((p, i) => {
      if (i === 0) return [p[0] + ns[0]![0] * h * s, p[1] + ns[0]![1] * h * s]
      if (i === pts.length - 1) return [p[0] + ns[i - 1]![0] * h * s, p[1] + ns[i - 1]![1] * h * s]
      const a = ns[i - 1]!, b = ns[i]!
      const k = (h * s) / Math.max(0.25, 1 + a[0] * b[0] + a[1] * b[1])
      return [p[0] + (a[0] + b[0]) * k, p[1] + (a[1] + b[1]) * k]
    })
  return poly([...side(1), ...side(-1).reverse()])
}

/** Clean cross "+" as one non-overlapping 12-vertex polygon (razor crisp at 14px, evenodd-safe). */
export function crossPlus(cx: number, cy: number, arm: number, w = 1.9): string {
  const h = w / 2
  return poly([
    [cx - h, cy - arm], [cx + h, cy - arm],
    [cx + h, cy - h], [cx + arm, cy - h],
    [cx + arm, cy + h], [cx + h, cy + h],
    [cx + h, cy + arm], [cx - h, cy + arm],
    [cx - h, cy + h], [cx - arm, cy + h],
    [cx - arm, cy - h], [cx - h, cy - h],
  ])
}

/** Precision machined gear with 8 rounded teeth & circular center cutout. */
export function gearPath(): string {
  const cx = 12, cy = 12, teeth = 8
  const rInner = 6.7, rOuter = 9.6
  const pts: Pt[] = []
  for (let i = 0; i < teeth; i++) {
    const base = (i * 2 * Math.PI) / teeth
    const step = (2 * Math.PI) / teeth
    const angles: Array<[number, number]> = [
      [base - step * 0.28, rInner],
      [base - step * 0.17, rOuter],
      [base + step * 0.17, rOuter],
      [base + step * 0.28, rInner],
    ]
    for (const [a, r] of angles) {
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
  }
  // Smooth corners by turning each vertex into a tiny rounded bevel via Q curves
  const n = pts.length
  const segs: string[] = []
  const rad = 0.55
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!
    const cur = pts[i]!
    const next = pts[(i + 1) % n]!
    const d1 = Math.hypot(cur[0] - prev[0], cur[1] - prev[1])
    const d2 = Math.hypot(next[0] - cur[0], next[1] - cur[1])
    const t1 = Math.min(0.35, rad / d1)
    const t2 = Math.min(0.35, rad / d2)
    const pA: Pt = [cur[0] - (cur[0] - prev[0]) * t1, cur[1] - (cur[1] - prev[1]) * t1]
    const pB: Pt = [cur[0] + (next[0] - cur[0]) * t2, cur[1] + (next[1] - cur[1]) * t2]
    segs.push(i === 0 ? `M${f(pA[0])} ${f(pA[1])}` : `L${f(pA[0])} ${f(pA[1])}`)
    segs.push(`Q${f(cur[0])} ${f(cur[1])} ${f(pB[0])} ${f(pB[1])}`)
  }
  return segs.join('') + 'Z' + circle(12, 12, 3.1)
}
