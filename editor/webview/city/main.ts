// The city tab: the codebase as a city. Every code file is a plot in its folder's district.
// Empty lot = not explored yet; scaffolding = looked at; a lit building = understood; fire = a skipped question.
// The data comes from src/game/city.ts; this file only draws it (isometric canvas).
import './city.css';
import type { Building, BuildingSize, Session } from '../../src/shared/types';
import type { ToExt, ToPanel } from '../../src/shared/messages';

const vscode = acquireVsCodeApi();
const send = (m: ToExt) => vscode.postMessage(m);
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

const app = document.getElementById('app')!;
app.innerHTML = `
  <canvas id="city" aria-label="Your codebase as a city"></canvas>
  <aside class="hud" id="hud">
    <div class="title">Your city</div>
    <div class="stats" id="stats"></div>
    <ul class="legend" id="legend"></ul>
    <div class="key"><span><i class="k-lot"></i>not explored</span><span><i class="k-scaf"></i>looked at</span><span><i class="k-built"></i>understood</span></div>
    <button class="news-toggle" id="newsToggle">News ▾</button>
    <div class="news" id="news">
      <div class="lbl">What happened</div>
      <ul class="feed" id="feed"></ul>
    </div>
  </aside>
  <div class="empty" id="empty">Every code file is a plot. Ask about the code and answer Pip's questions to build them.</div>
  <div class="tip" id="tip" hidden></div>`;

const canvas = document.getElementById('city') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const hud = document.getElementById('hud')!;
const tip = document.getElementById('tip')!;

const HUES = [172, 262, 38, 205, 330, 95];
const HEIGHT: Record<BuildingSize, number> = { lot: 0, scaffold: 0.8, kiosk: 0.45, small: 0.95, full: 1.5, landmark: 2.6 };
const BC = 3; // plots per row inside a district

let buildings: Building[] = [];
let districts: string[] = [];
let blockRows = 3;
const born = new Map<string, number>();
let raf = 0;
let hitboxes: { b: Building; x: number; y: number; r: number }[] = [];

/** Narrow tab: the info panel becomes a slim bar on top and the city uses the space below it. */
const isCompact = () => canvas.clientWidth < 900;
document.getElementById('newsToggle')!.addEventListener('click', () => {
  hud.classList.toggle('open');
  kick();
});

/** Districts sit 3 per row; each is BC plots wide and tall enough for its files; roads run between them. */
function grid() {
  const d = Math.max(1, districts.length);
  return { ni: Math.min(3, d) * (BC + 1) - 1, nj: Math.ceil(d / 3) * (blockRows + 1) - 1 };
}
const isRoad = (i: number, j: number) => i % (BC + 1) === BC || j % (blockRows + 1) === blockRows;
function slot(d: number, n: number) {
  return { i: (d % 3) * (BC + 1) + (n % BC), j: Math.floor(d / 3) * (blockRows + 1) + Math.floor(n / BC) };
}

function layout() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const { ni, nj } = grid();
  const compact = isCompact();
  hud.classList.toggle('compact', compact);
  const left = compact ? 0 : 280;
  const top = compact ? hud.offsetHeight + 20 : 0;
  const aw = w - left;
  const ah = h - top;
  const span = (ni + nj) / 2;
  const tw = Math.min((aw * 0.86) / span, (ah * 0.86) / (span / 2 + 3), 120);
  const th = tw / 2;
  return { w, h, tw, th, ni, nj, ox: left + aw / 2 - ((ni - nj) * tw) / 4, oy: top + (ah - (span * th + 3 * tw)) / 2 + 3 * tw };
}

function poly(pts: [number, number][], fill: string, stroke?: string) {
  ctx.beginPath();
  pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}
const hsl = (h: number, s: number, l: number, a = 1) => `hsla(${h},${s}%,${Math.max(0, Math.min(100, l))}%,${a})`;
const easeBack = (p: number) => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2);

function draw() {
  const now = performance.now(); // real clock: frames can be delayed (background tab)
  const L = layout();
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(L.w * dpr) || canvas.height !== Math.round(L.h * dpr)) {
    canvas.width = Math.round(L.w * dpr);
    canvas.height = Math.round(L.h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, L.w, L.h);
  const pos = (i: number, j: number) => ({ x: L.ox + ((i - j) * L.tw) / 2, y: L.oy + ((i + j) * L.th) / 2 + L.th / 2 });

  // ground and roads
  for (let i = 0; i < L.ni; i++)
    for (let j = 0; j < L.nj; j++) {
      const { x, y } = pos(i, j);
      const d = Math.floor(j / (blockRows + 1)) * 3 + Math.floor(i / (BC + 1));
      const fill = isRoad(i, j) ? 'hsl(222,10%,15%)' : d < districts.length ? hsl(HUES[d % 6], 14, 17) : 'hsl(150,8%,15%)';
      poly([[x, y - L.th / 2], [x + L.tw / 2, y], [x, y + L.th / 2], [x - L.tw / 2, y]], fill, 'rgba(0,0,0,.35)');
    }

  // district names in front of each block
  ctx.font = `600 ${Math.max(11, Math.min(22, L.tw / 3.2))}px ${getComputedStyle(document.body).fontFamily}`;
  ctx.textAlign = 'center';
  districts.forEach((d, k) => {
    const { x, y } = pos((k % 3) * (BC + 1) + 1, Math.floor(k / 3) * (blockRows + 1) + blockRows);
    ctx.fillStyle = hsl(HUES[k % 6], 60, 72, 0.9);
    ctx.fillText(`${d}/`, x, y + L.th * 0.9);
  });

  // plots, back to front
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
    const hue = HUES[d % 6];
    if (b.kind === 'tree') drawTree(x, y, L.tw, easeBack(p));
    else if (b.size === 'lot') drawLot(x, y, L, hue);
    else if (b.size === 'scaffold') drawScaffold(x, y, L, hue, easeBack(p));
    else drawBuilding(x, y, L, hue, b, easeBack(p), now);
    if (b.onFire) {
      drawFire(x, y, L.tw, RM ? 0 : now);
      animating = !RM;
    }
    const lift = b.size === 'lot' ? 0 : HEIGHT[b.size] * L.tw * 0.5;
    hitboxes.push({ b, x, y: y - lift, r: L.tw * 0.45 });
  }
  raf = animating ? requestAnimationFrame(draw) : 0;
}

/** Not explored yet: a bare, faintly outlined lot. */
function drawLot(cx: number, cy: number, L: ReturnType<typeof layout>, hue: number) {
  const a = (L.tw / 2) * 0.72;
  const b = (L.th / 2) * 0.72;
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1;
  poly([[cx, cy - b], [cx + a, cy], [cx, cy + b], [cx - a, cy]], hsl(hue, 10, 21), hsl(hue, 30, 55, 0.35));
  ctx.setLineDash([]);
}

/** Looked at, not understood yet: an outline frame with a couple of floors. */
function drawScaffold(cx: number, cy: number, L: ReturnType<typeof layout>, hue: number, grow: number) {
  const a = (L.tw / 2) * 0.72;
  const bb = (L.th / 2) * 0.72;
  const H = Math.max(1, HEIGHT.scaffold * L.tw * grow);
  ctx.lineWidth = Math.max(1, L.tw / 40);
  ctx.strokeStyle = hsl(hue, 45, 65, 0.8);
  const corners: [number, number][] = [[cx - a, cy], [cx, cy + bb], [cx + a, cy], [cx, cy - bb]];
  for (const [x, y] of corners) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - H);
    ctx.stroke();
  }
  for (const f of [0.5, 1]) {
    ctx.beginPath();
    corners.forEach(([x, y], k) => (k ? ctx.lineTo(x, y - H * f) : ctx.moveTo(x, y - H * f)));
    ctx.closePath();
    ctx.stroke();
  }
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
    ctx.strokeStyle = b.size === 'full' || b.size === 'landmark' ? 'rgba(255,214,120,.9)' : 'rgba(255,214,120,.45)';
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
  clearTimeout(finalFrame); // safety net: always draw the finished city
  finalFrame = setTimeout(draw, 800);
}

const STATE_TEXT: Record<string, string> = {
  lot: 'Not explored yet',
  scaffold: 'Looked at. Answer a question about it to build it.',
  small: 'Partly understood',
  full: 'Understood',
  landmark: 'Landmark: 3 right in a row',
  kiosk: 'Small step',
};

function render(s: Session) {
  const now = performance.now();
  for (const b of s.city) if (!born.has(b.id)) born.set(b.id, now);
  // Stable order inside each district: by file name, extras last.
  buildings = [...s.city].sort((a, b) => (a.file ? 0 : 1) - (b.file ? 0 : 1) || (a.file ?? '').localeCompare(b.file ?? ''));
  districts = [...new Set(buildings.map((b) => b.district))].sort();
  const perDistrict = Math.max(1, ...districts.map((d) => buildings.filter((b) => b.district === d).length));
  blockRows = Math.max(2, Math.ceil(perDistrict / BC));

  const plots = s.city.filter((b) => b.file);
  const understood = plots.filter((b) => (b.size === 'full' || b.size === 'small') && !b.onFire).length;
  const looked = plots.filter((b) => b.size === 'scaffold').length;
  const fires = s.city.filter((b) => b.onFire).length;
  document.getElementById('stats')!.textContent =
    `★ ${s.points} · understood ${understood}/${plots.length} files · ${looked} looked at${fires ? ` · ${fires} on fire` : ''}`;
  document.getElementById('legend')!.innerHTML = districts
    .map((d, i) => `<li><i style="background:${hsl(HUES[i % 6], 55, 52)}"></i>${d}/ <span>${buildings.filter((b) => b.district === d && b.file).length} files</span></li>`)
    .join('');
  document.getElementById('feed')!.innerHTML = s.feed
    .slice(-12)
    .reverse()
    .map((f) =>
      f.news
        ? `<li class="news">${f.text.replace(/[<>&]/g, '')}</li>`
        : `<li><b>${f.points ? `+${f.points}` : '!'}</b> ${f.text.replace(/[<>&]/g, '')}</li>`,
    )
    .join('');
  document.getElementById('empty')!.hidden = understood + looked > 0; // only before anything is explored
  kick();
}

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
  const what = b.onFire ? 'On fire: you skipped a question about it' : (STATE_TEXT[b.size] ?? b.size);
  tip.innerHTML = `<b>${(b.file ?? b.label).replace(/[<>&]/g, '')}</b><span>${what}</span>${b.story ? `<p>${b.story.replace(/[<>&]/g, '')}</p>` : ''}${
    b.file ? '<em>Click to open the file</em>' : ''
  }`;
  tip.style.left = `${Math.min(mx + 14, r.width - 260)}px`;
  tip.style.top = `${my + 14}px`;
  tip.hidden = false;
  canvas.style.cursor = b.file ? 'pointer' : 'default';
});
canvas.addEventListener('mouseleave', () => (tip.hidden = true));
canvas.addEventListener('click', (e) => {
  const r = canvas.getBoundingClientRect();
  let best: (typeof hitboxes)[number] | undefined;
  for (const h of hitboxes) if (Math.hypot(e.clientX - r.left - h.x, e.clientY - r.top - h.y) < h.r) best = h;
  if (best?.b.file) send({ type: 'openRef', ref: best.b.file });
});

window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  if (e.data.type === 'state') render(e.data.session);
});
window.addEventListener('resize', kick);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && kick());
send({ type: 'ready' });
