// Renders a GitHub user's last year of contributions as a 3D terrain SVG
// (inspired by KokonutUI's ActivityTerrain, MIT). Pure Node, no browser.
//
//   GITHUB_TOKEN=... node scripts/terrain.mjs <login> [out.svg]
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const login = process.argv[2]
const out = process.argv[3] ?? 'assets/activity-terrain.svg'
const token = process.env.GITHUB_TOKEN
if (!login || !token) {
  console.error('Usage: GITHUB_TOKEN=... node scripts/terrain.mjs <login> [out.svg]')
  process.exit(1)
}

const res = await fetch('https://api.github.com/graphql', {
  method: 'POST',
  headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'activity-terrain' },
  body: JSON.stringify({
    query: `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{
      totalContributions weeks{contributionDays{date contributionCount weekday}}}}}}`,
    variables: { login },
  }),
})
const json = await res.json()
const cal = json.data?.user?.contributionsCollection?.contributionCalendar
if (!cal) { console.error(JSON.stringify(json.errors ?? json)); process.exit(1) }

// ---- geometry -------------------------------------------------------------
const DEG = Math.PI / 180
const YAW = -12 * DEG, PITCH = 50 * DEG
const CELL = 17, GAP = 0.22, MAX_H = 3.6
const LEVELS = ['#241b3d', '#3b2a6b', '#5b3fb0', '#8b5cf6', '#c4b5fd']
const ACCENT = '#a78bfa'

const cells = []
cal.weeks.forEach((w, col) => w.contributionDays.forEach((d) => {
  cells.push({ col, row: (d.weekday + 6) % 7, count: d.contributionCount, date: d.date })
}))
const max = Math.max(1, ...cells.map((c) => c.count))
// GitHub-style levels: quartiles of the non-zero days, so one huge day does not flatten the rest.
const nz = cells.map((c) => c.count).filter((n) => n > 0).sort((a, b) => a - b)
const q = [0.25, 0.5, 0.75].map((f) => nz[Math.floor(f * (nz.length - 1))] ?? 1)
const levelOf = (n) => (n === 0 ? 0 : n <= q[0] ? 1 : n <= q[1] ? 2 : n <= q[2] ? 3 : 4)
const cap = nz[Math.floor(0.95 * (nz.length - 1))] ?? max

const proj = (x, z, h) => {
  const sx = x * Math.cos(YAW) - z * Math.sin(YAW)
  const d = x * Math.sin(YAW) + z * Math.cos(YAW)
  return [sx * CELL, (d * Math.cos(PITCH) - h * Math.sin(PITCH)) * CELL, d]
}
const area = (pts) => pts.reduce((a, [x1, y1], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return a + x1 * y2 - x2 * y1 }, 0)
const shade = (hex, k) => {
  const n = parseInt(hex.slice(1), 16)
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v * k))
  return `rgb(${c.join(',')})`
}

let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
const boxes = cells.map((c) => {
  const norm = Math.min(1, c.count / cap)
  const level = levelOf(c.count)
  const h = 0.08 + norm ** 0.7 * MAX_H
  const x0 = c.col, x1 = c.col + 1 - GAP, z0 = c.row, z1 = c.row + 1 - GAP
  const P = (x, z, y) => { const [sx, sy] = proj(x, z, y); minX = Math.min(minX, sx); maxX = Math.max(maxX, sx); minY = Math.min(minY, sy); maxY = Math.max(maxY, sy); return [sx, sy] }
  // Faces wound so the outward normal gives positive area when visible.
  const faces = [
    { k: 1.0, pts: [P(x0, z0, h), P(x1, z0, h), P(x1, z1, h), P(x0, z1, h)] },   // top
    { k: 0.72, pts: [P(x0, z1, 0), P(x0, z1, h), P(x1, z1, h), P(x1, z1, 0)] },  // front (+z)
    { k: 0.72, pts: [P(x1, z0, 0), P(x1, z0, h), P(x0, z0, h), P(x0, z0, 0)] },  // back (-z)
    { k: 0.55, pts: [P(x1, z1, 0), P(x1, z1, h), P(x1, z0, h), P(x1, z0, 0)] },  // right (+x)
    { k: 0.55, pts: [P(x0, z0, 0), P(x0, z0, h), P(x0, z1, h), P(x0, z1, 0)] },  // left (-x)
  ]
  const topSign = Math.sign(area(faces[0].pts))
  const visible = faces.filter((f, i) => i === 0 || Math.sign(area(f.pts)) === topSign)
  const [, , depth] = proj((x0 + x1) / 2, (z0 + z1) / 2, 0)
  return { c, level, depth, visible }
})
boxes.sort((a, b) => a.depth - b.depth)

// ---- svg -------------------------------------------------------------------
const PAD = 28, HEAD = 46
const W = Math.ceil(maxX - minX + PAD * 2), H = Math.ceil(maxY - minY + PAD * 2 + HEAD)
const ox = PAD - minX, oy = PAD + HEAD - minY
const fmt = (pts) => pts.map(([x, y]) => `${(x + ox).toFixed(1)},${(y + oy).toFixed(1)}`).join(' ')
const ncols = cal.weeks.length

const body = boxes.map(({ c, level, visible }) => {
  const color = LEVELS[level]
  const polys = visible.map((f) => `<polygon points="${fmt(f.pts)}" fill="${shade(color, f.k)}"/>`).join('')
  const delay = ((c.col / ncols) * 1.6).toFixed(2)
  return `<g class="b" style="animation-delay:${delay}s"><title>${c.count} on ${c.date}</title>${polys}</g>`
}).join('\n')

const total = cal.totalContributions.toLocaleString('en-US')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${total} contributions in the last year">
<style>
  .b{animation:rise .9s cubic-bezier(.22,1,.36,1) both}
  @keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
  @media (prefers-reduced-motion:reduce){.b{animation:none}}
  text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
</style>
<defs><radialGradient id="g" cx="50%" cy="60%" r="60%"><stop offset="0" stop-color="#8b5cf6" stop-opacity=".22"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/></radialGradient></defs>
<rect width="${W}" height="${H}" rx="14" fill="#0b0814"/>
<rect width="${W}" height="${H}" rx="14" fill="url(#g)"/>
<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="#ffffff" stroke-opacity=".08"/>
<text x="${PAD}" y="${PAD + 6}" fill="#ede9fe" font-size="16" font-weight="600">${total} contributions in the last year</text>
<text x="${PAD}" y="${PAD + 26}" fill="#8b84a3" font-size="12">@${login} · updated ${new Date().toISOString().slice(0, 10)}</text>
<circle cx="${W - PAD - 4}" cy="${PAD + 1}" r="4" fill="${ACCENT}"/>
${body}
</svg>
`
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, svg)
console.log(`Wrote ${out} (${W}x${H}, ${cells.length} days, max ${max}/day).`)
