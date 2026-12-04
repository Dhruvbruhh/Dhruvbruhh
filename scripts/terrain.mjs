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
// The SVG plays a loop like the site's Flat/Terrain switch: the flat calendar
// rises into a terrain, sways side to side, and settles back. README images
// cannot run scripts, so each pose is a pre-drawn frame shown in turn by CSS.
const DEG = Math.PI / 180
const CELL = 17, GAP = 0.22, MAX_H = 3.6
const LEVELS = ['#241b3d', '#3b2a6b', '#5b3fb0', '#8b5cf6', '#c4b5fd']
const SHADES = [1.0, 0.72, 0.55]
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
const ncols = cal.weeks.length
const cx = ncols / 2, cz = 3.5 // turn around the middle of the grid

const area = (pts) => pts.reduce((a, [x1, y1], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return a + x1 * y2 - x2 * y1 }, 0)
const hex = (h, k) => '#' + [16, 8, 0].map((s) => Math.round(((parseInt(h.slice(1), 16) >> s) & 255) * k).toString(16).padStart(2, '0')).join('')

let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
/** One pose of the terrain: boxes sorted back to front, faces as [shadeClass, points]. */
function pose(yaw, pitch, grow) {
  const proj = (x, z, h) => {
    x -= cx; z -= cz
    const sx = x * Math.cos(yaw) - z * Math.sin(yaw)
    const d = x * Math.sin(yaw) + z * Math.cos(yaw)
    const p = [sx * CELL, (d * Math.cos(pitch) - h * Math.sin(pitch)) * CELL, d]
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1])
    return p
  }
  const boxes = cells.map((c) => {
    const level = levelOf(c.count)
    const h = (0.08 + Math.min(1, c.count / cap) ** 0.7 * MAX_H) * grow
    const x0 = c.col, x1 = c.col + 1 - GAP, z0 = c.row, z1 = c.row + 1 - GAP
    // Faces wound so the outward normal gives positive area when visible.
    const faces = [
      [0, [proj(x0, z0, h), proj(x1, z0, h), proj(x1, z1, h), proj(x0, z1, h)]],   // top
      [1, [proj(x0, z1, 0), proj(x0, z1, h), proj(x1, z1, h), proj(x1, z1, 0)]],  // front (+z)
      [1, [proj(x1, z0, 0), proj(x1, z0, h), proj(x0, z0, h), proj(x0, z0, 0)]],  // back (-z)
      [2, [proj(x1, z1, 0), proj(x1, z1, h), proj(x1, z0, h), proj(x1, z0, 0)]],  // right (+x)
      [2, [proj(x0, z0, 0), proj(x0, z0, h), proj(x0, z1, h), proj(x0, z1, 0)]],  // left (-x)
    ]
    const topSign = Math.sign(area(faces[0][1]))
    // Side faces only once the box has real height; a flat pose is tops only.
    const visible = faces.filter(([, pts], i) => i === 0 || (h * Math.sin(pitch) > 0.05 && Math.sign(area(pts)) === topSign))
    return { level, depth: proj((x0 + x1) / 2, (z0 + z1) / 2, 0)[2], visible }
  })
  return boxes.sort((a, b) => a.depth - b.depth)
}

const ease = (t) => t * t * (3 - 2 * t)
const RISE = 7, SWAY = 10
const poses = [pose(0, 0, 0)] // flat calendar
for (let i = 1; i <= RISE; i++) { const t = ease(i / RISE); poses.push(pose(-12 * DEG * t, 50 * DEG * t, t)) }
for (let i = 1; i <= SWAY; i++) poses.push(pose(-12 * DEG * Math.cos((2 * Math.PI * i) / SWAY), 50 * DEG, 1))
// Play order (frame ids, repeats are holds): flat, rise, two sways, settle back down.
const hold = (f, n) => Array(n).fill(f)
const rise = [...Array(RISE).keys()].map((i) => i + 1)
const sway = [...Array(SWAY).keys()].map((i) => RISE + 1 + i)
const order = [...hold(0, 6), ...rise, ...hold(RISE, 3), ...sway, ...sway, ...hold(RISE, 3), ...[...rise].reverse()]
const SLOT = 0.16 // seconds per slot
const T = order.length * SLOT

// ---- svg -------------------------------------------------------------------
const PAD = 28, HEAD = 46
const W = Math.ceil(maxX - minX + PAD * 2), H = Math.ceil(maxY - minY + PAD * 2 + HEAD)
const ox = PAD - minX, oy = PAD + HEAD - minY
const fmt = (pts) => pts.map(([x, y]) => `${Math.round(x + ox)},${Math.round(y + oy)}`).join(' ')

const frames = poses.map((boxes, f) => `<g id="f${f}">${boxes.map(({ level, visible }) =>
  visible.map(([k, pts]) => `<polygon class="c${level}${k}" points="${fmt(pts)}"/>`).join('')).join('')}</g>`).join('\n')
const classes = LEVELS.flatMap((c, l) => SHADES.map((k, s) => `.c${l}${s}{fill:${hex(c, k)}}`)).join('')
const pct = (100 / order.length).toFixed(3)
const slots = order.map((f, i) => `<use href="#f${f}" class="u" style="animation-delay:${(i * SLOT - T).toFixed(2)}s"/>`).join('')

const total = cal.totalContributions.toLocaleString('en-US')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${total} contributions in the last year, shown as a turning 3D terrain">
<style>
  ${classes}
  .u{visibility:hidden;animation:show ${T.toFixed(2)}s step-end infinite}
  @keyframes show{0%{visibility:visible}${pct}%{visibility:hidden}100%{visibility:hidden}}
  .still{visibility:hidden}
  @media (prefers-reduced-motion:reduce){.u{animation:none}.still{visibility:visible}}
  text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
</style>
<defs><radialGradient id="g" cx="50%" cy="60%" r="60%"><stop offset="0" stop-color="#8b5cf6" stop-opacity=".22"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/></radialGradient>
${frames}
</defs>
<rect width="${W}" height="${H}" rx="14" fill="#0b0814"/>
<rect width="${W}" height="${H}" rx="14" fill="url(#g)"/>
<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="#ffffff" stroke-opacity=".08"/>
<text x="${PAD}" y="${PAD + 6}" fill="#ede9fe" font-size="16" font-weight="600">${total} contributions in the last year</text>
<text x="${PAD}" y="${PAD + 26}" fill="#8b84a3" font-size="12">@${login} · updated ${new Date().toISOString().slice(0, 10)}</text>
<circle cx="${W - PAD - 4}" cy="${PAD + 1}" r="4" fill="${ACCENT}"/>
${slots}
<use href="#f${RISE}" class="still"/>
</svg>
`
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, svg)
console.log(`Wrote ${out} (${W}x${H}, ${cells.length} days, ${poses.length} poses, ${order.length} slots, ${(svg.length / 1024).toFixed(0)} KB).`)
