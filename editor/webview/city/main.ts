// The city tab. An isometric city drawn on a canvas from session.city (computed in src/game/city.ts).
// Each top-level folder is a district; buildings rise for understood steps and fixes; skipped checks burn.
// Ideas if there's time: three.js + free low-poly models, camera orbit/zoom, day/night, clicking a building.
import './city.css';
import type { Building, BuildingSize, Session } from '../../src/shared/types';
import type { ToExt, ToPanel } from '../../src/shared/messages';

const vscode = acquireVsCodeApi();
const send = (m: ToExt) => vscode.postMessage(m);
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

const app = document.getElementById('app')!;
app.innerHTML = `
  <canvas id="city" aria-label="Your city"></canvas>
  <aside class="hud" id="hud">
    <div class="title">Your city</div>
    <div class="stats" id="stats"></div>
    <ul class="legend" id="legend"></ul>
    <button class="news-toggle" id="newsToggle">News ▾</button>
    <div class="news" id="news">
      <div class="lbl">What happened</div>
      <ul class="feed" id="feed"></ul>
    </div>
  </aside>
  <div class="empty" id="empty">Answer Pip's check questions and fix bugs to build your first buildings.</div>
  <div class="tip" id="tip" hidden></div>`;

const canvas = document.getElementById('city') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;

const HUES = [172, 262, 38, 205, 330, 95];
const HEIGHT: Record<BuildingSize, number> = { kiosk: 0.45, small: 0.95, full: 1.5, landmark: 2.6 };
const hud = document.getElementById('hud')!;
/** Narrow tab: the info panel becomes a slim bar on top and the city uses the space below it. */
const isCompact = () => canvas.clientWidth < 900;
document.getElementById('newsToggle')!.addEventListener('click', () => {
  hud.classList.toggle('open');
  kick();
});

let buildings: Building[] = [];
let districts: string[] = [];
const born = new Map<string, number>();
let raf = 0;
/** Where each building was drawn last frame, for hover. */
let hitboxes: { b: Building; x: number; y: number; r: number }[] = [];

/** Each district gets a 3×5 block; roads run between blocks. Up to 6 districts. */
function slot(districtIndex: number, n: number): { i: number; j: number } {
  const block = districtIndex % 6;
  const col0 = (block % 3) * 4;
  const row0 = Math.floor(block / 3) * 6;
  return { i: col0 + (n % 3), j: row0 + (Math.floor(n / 3) % 5) };
}
const isRoad = (i: number, j: number) => i % 4 === 3 || j === 5;

/** The grid grows with the city: one district is a small plot that fills the view; up to 3 per row, 2 rows. */
function grid(): { ni: number; nj: number } {
  const d = Math.max(1, Math.min(6, districts.length));
  return { ni: Math.min(3, d) * 4 - 1, nj: d > 3 ? 11 : 5 };
}

function layout() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const { ni, nj } = grid();
  const compact = isCompact();
  hud.classList.toggle('compact', compact);
  const left = compact ? 0 : 280; // keep clear of the info panel
  const top = compact ? hud.offsetHeight + 20 : 0;
  const aw = w - left;
  const ah = h - top;
  const span = (ni + nj) / 2;
  const tw = Math.min((aw * 0.86) / span, (ah * 0.86) / (span / 2 + 3));
  const th = tw / 2;
  return { w, h, tw, th, ni, nj, ox: left + aw / 2 - ((ni - nj) * tw) / 4, oy: top + (ah - (span * th + 3 * tw)) / 2 + 3 * tw };
}

function poly(pts: [number, number][], fill: string) {
  ctx.beginPath();
  pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}
const hsl = (h: number, s: number, l: number, a = 1) => `hsla(${h},${s}%,${Math.max(0, Math.min(100, l))}%,${a})`;
const easeBack = (p: number) => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2);

function draw() {
  // Use the real clock, not the frame timestamp: frames can be delayed or throttled (e.g. a background tab).
  const now = performance.now();
  const L = layout();
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(L.w * dpr) || canvas.height !== Math.round(L.h * dpr)) {
    canvas.width = Math.round(L.w * dpr);
    canvas.height = Math.round(L.h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, L.w, L.h);
  const pos = (i: number, j: number) => ({ x: L.ox + ((i - j) * L.tw) / 2, y: L.oy + ((i + j) * L.th) / 2 + L.th / 2 });

  // ground
  for (let i = 0; i < L.ni; i++)
    for (let j = 0; j < L.nj; j++) {
      const { x, y } = pos(i, j);
      const block = Math.floor(j / 6) * 3 + Math.floor(i / 4);
      const used = block < districts.length;
      const fill = isRoad(i, j) ? 'hsl(222,10%,16%)' : used ? hsl(HUES[block % 6], 18, 20) : 'hsl(150,10%,17%)';
      poly([[x, y - L.th / 2], [x + L.tw / 2, y], [x, y + L.th / 2], [x - L.tw / 2, y]], fill);
      ctx.strokeStyle = 'rgba(0,0,0,.35)';
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }

  // district names, on the ground in front of each block
  ctx.font = `600 ${Math.max(10, L.tw / 3.2)}px ${getComputedStyle(document.body).fontFamily}`;
  ctx.textAlign = 'center';
  districts.forEach((d, k) => {
    const block = k % 6;
    const { x, y } = pos((block % 3) * 4 + 1, Math.floor(block / 3) * 6 + 5);
    ctx.fillStyle = hsl(HUES[k % 6], 60, 72, 0.9);
    ctx.fillText(`${d}/`, x, y + L.th * 0.9);
  });

  // objects, back to front
  hitboxes = [];
  const counts = new Map<string, number>();
  const placed = buildings.map((b) => {
    const d = Math.max(0, districts.indexOf(b.district));
    const n = counts.get(b.district) ?? 0;
    counts.set(b.district, n + 1);
    return { b, d, ...slot(d, n) };
  });
  placed.sort((a, b) => a.i + a.j - (b.i + b.j));
  let animating = false;
  for (const { b, d, i, j } of placed) {
    const { x, y } = pos(i, j);
    const t0 = born.get(b.id) ?? now;
    const p = RM ? 1 : Math.max(0, Math.min(1, (now - t0) / 650));
    if (p < 1) animating = true;
    if (b.kind === 'tree') drawTree(x, y, L.tw, easeBack(p));
    else drawBuilding(x, y, L, HUES[d % 6], b, easeBack(p), now);
    hitboxes.push({ b, x, y: y - (b.kind === 'tree' ? L.tw * 0.3 : HEIGHT[b.size] * L.tw * 0.5), r: L.tw * 0.45 });
    if (b.onFire) {
      drawFire(x, y, L.tw, RM ? 0 : now);
      animating = !RM;
    }
  }
  raf = animating ? requestAnimationFrame(draw) : 0;
}

function drawBuilding(cx: number, cy: number, L: ReturnType<typeof layout>, hue: number, b: Building, grow: number, now: number) {
  const a = (L.tw / 2) * 0.72;
  const bb = (L.th / 2) * 0.72;
  const H = Math.max(1, HEIGHT[b.size] * L.tw * grow);
  const sat = b.onFire ? 10 : 55;
  const l = b.onFire ? 26 : 52;
  poly([[cx - a, cy], [cx, cy + bb], [cx, cy + bb - H], [cx - a, cy - H]], hsl(hue, sat, l - 6));
  poly([[cx, cy + bb], [cx + a, cy], [cx + a, cy - H], [cx, cy + bb - H]], hsl(hue, sat, l - 18));
  poly([[cx, cy - bb - H], [cx + a, cy - H], [cx, cy + bb - H], [cx - a, cy - H]], hsl(hue, sat, l + 10));
  if (!b.onFire) {
    ctx.strokeStyle = 'rgba(255,214,120,.85)';
    ctx.lineWidth = Math.max(1, L.tw / 22);
    for (let y = L.tw * 0.18; y < H - L.tw * 0.1; y += L.tw * 0.18)
      for (const f of [0.25, 0.62]) {
        ctx.beginPath();
        ctx.moveTo(cx - a + a * f, cy + bb * f - y);
        ctx.lineTo(cx - a + a * (f + 0.18), cy + bb * (f + 0.18) - y);
        ctx.stroke();
      }
  }
  if (b.size === 'landmark') {
    ctx.strokeStyle = hsl(hue, 60, 75);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - H);
    ctx.lineTo(cx, cy - H - L.tw * 0.4);
    ctx.stroke();
    ctx.fillStyle = Math.floor(now / 600) % 2 ? '#ff6b3d' : '#ffd38a';
    ctx.beginPath();
    ctx.arc(cx, cy - H - L.tw * 0.42, L.tw / 14, 0, 7);
    ctx.fill();
  }
}

function drawTree(cx: number, cy: number, tw: number, s: number) {
  ctx.fillStyle = '#6b4a2b';
  ctx.fillRect(cx - tw / 26, cy - (tw / 4) * s, tw / 13, (tw / 4) * s);
  ctx.fillStyle = 'hsl(140,38%,36%)';
  ctx.beginPath();
  ctx.arc(cx, cy - (tw / 2.6) * s, (tw / 4.6) * s, 0, 7);
  ctx.fill();
  ctx.fillStyle = 'hsl(140,42%,48%)';
  ctx.beginPath();
  ctx.arc(cx - tw / 14, cy - (tw / 2.3) * s, (tw / 10) * s, 0, 7);
  ctx.fill();
}

function drawFire(cx: number, cy: number, tw: number, t: number) {
  for (let k = 0; k < 9; k++) {
    const ph = (t / 900 + k / 9) % 1;
    const x = cx + Math.sin(k * 2.3 + t / 260) * (tw / 7) * (1 - ph);
    const y = cy - tw * 0.15 - ph * tw * 0.8;
    ctx.fillStyle = ph < 0.3 ? 'rgba(255,224,138,.95)' : ph < 0.6 ? 'rgba(255,150,60,.9)' : `rgba(255,90,50,${1 - ph})`;
    ctx.beginPath();
    ctx.arc(x, y, (1 - ph) * (tw / 7) + 1, 0, 7);
    ctx.fill();
  }
}

let finalFrame: ReturnType<typeof setTimeout> | undefined;
function kick() {
  if (!raf) raf = requestAnimationFrame(draw);
  // Safety net: whatever happens to animation frames, draw the finished city once the grow animation is over.
  clearTimeout(finalFrame);
  finalFrame = setTimeout(draw, 800);
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && kick());

function render(s: Session) {
  const now = performance.now();
  for (const b of s.city) if (!born.has(b.id)) born.set(b.id, now);
  buildings = s.city;
  districts = [...new Set(s.city.map((b) => b.district))];
  const fires = s.city.filter((b) => b.onFire).length;
  const count = s.city.filter((b) => b.kind === 'building').length;
  const trees = s.city.filter((b) => b.kind === 'tree').length;
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  document.getElementById('stats')!.textContent =
    `★ ${s.points} · ${n(count, 'building', 'buildings')} · ${n(trees, 'tree', 'trees')} · ${n(fires, 'fire', 'fires')}`;
  document.getElementById('legend')!.innerHTML = districts
    .map((d, i) => `<li><i style="background:${hsl(HUES[i % 6], 55, 52)}"></i>${d}/</li>`)
    .join('');
  document.getElementById('feed')!.innerHTML = s.feed
    .slice(-10)
    .reverse()
    .map((f) =>
      f.news
        ? `<li class="news">${f.text.replace(/[<>&]/g, '')}</li>`
        : `<li><b>${f.points ? `+${f.points}` : '!'}</b> ${f.text.replace(/[<>&]/g, '')}</li>`,
    )
    .join('');
  document.getElementById('empty')!.hidden = s.city.length > 0;
  kick();
}

window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  if (e.data.type === 'state') render(e.data.session);
});
window.addEventListener('resize', kick);

const tip = document.getElementById('tip')!;
canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  const mx = e.clientX - r.left;
  const my = e.clientY - r.top;
  let best: (typeof hitboxes)[number] | undefined;
  for (const h of hitboxes) if (Math.hypot(mx - h.x, my - h.y) < h.r) best = h; // last drawn = front-most
  if (!best) {
    tip.hidden = true;
    return;
  }
  const b = best.b;
  const what = b.onFire ? 'On fire: answer the check to put it out' : b.kind === 'tree' ? 'Tree' : `${b.size} building`;
  tip.innerHTML = `<b>${b.label.replace(/[<>&]/g, '')}</b><span>${what} · ${b.district}/ · message ${b.turn}</span>${
    b.story ? `<p>${b.story.replace(/[<>&]/g, '')}</p>` : ''
  }`;
  tip.style.left = `${Math.min(mx + 14, r.width - 260)}px`;
  tip.style.top = `${my + 14}px`;
  tip.hidden = false;
});
canvas.addEventListener('mouseleave', () => (tip.hidden = true));
send({ type: 'ready' });
