// The town. Every exchange with Pip builds one building; the Mayor (an observer agent) picks what kind fits the
// topic, and how well you did sets its size. New buildings are placed in a spiral out from the town centre, so
// the town grows organically and nothing moves once built. Data comes from src/game/city.ts; this only draws.
import './city.css';
import type { Building, BuildingKind, BuildingSize, Session } from '../../src/shared/types';
import type { ToExt, ToPanel } from '../../src/shared/messages';

const vscode = acquireVsCodeApi();
const send = (m: ToExt) => vscode.postMessage(m);
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

const app = document.getElementById('app')!;
app.innerHTML = `
  <canvas id="city" aria-label="Your town"></canvas>
  <aside class="hud" id="hud">
    <div class="title">Your town</div>
    <div class="stats" id="stats"></div>
    <button class="news-toggle" id="newsToggle">News ▾</button>
    <div class="news" id="news">
      <div class="lbl">What happened</div>
      <ul class="feed" id="feed"></ul>
    </div>
  </aside>
  <div class="empty" id="empty">Ask Pip something. Every exchange builds something new in your town.</div>
  <div class="tip" id="tip" hidden></div>`;

const canvas = document.getElementById('city') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const hud = document.getElementById('hud')!;
const tip = document.getElementById('tip')!;

const SCALE: Record<BuildingSize, number> = { kiosk: 0.65, small: 0.85, full: 1.1, landmark: 1.45 };
const NICE: Record<BuildingKind, string> = {
  cottage: 'Cottage', bakery: 'Bakery', tower: 'Tower', lighthouse: 'Lighthouse', windmill: 'Windmill',
  clocktower: 'Clock tower', library: 'Library', fountain: 'Fountain', park: 'Park', observatory: 'Observatory',
  castle: 'Castle', greenhouse: 'Greenhouse',
};
const HUES = [172, 28, 210, 340, 48, 262, 130, 8];

let buildings: Building[] = [];
const born = new Map<string, number>();
let hitboxes: { b: Building; x: number; y: number; r: number }[] = [];
let running = false;

/** Lot n of a square spiral around the town centre: (0,0), (1,0), (1,1), (0,1), (-1,1), ... */
function spiral(n: number): { a: number; b: number } {
  let a = 0, b = 0, da = 1, db = 0, len = 1, k = 0;
  for (let i = 0; i < n; i++) {
    a += da;
    b += db;
    if (++k === len) {
      k = 0;
      [da, db] = [-db, da];
      if (db === 0) len++;
    }
  }
  return { a, b };
}
/** Lots sit on even tiles; the tiles between them are streets. */
const lotTile = (n: number) => {
  const { a, b } = spiral(n);
  return { i: a * 2, j: b * 2 };
};

const isCompact = () => canvas.clientWidth < 900;
document.getElementById('newsToggle')!.addEventListener('click', () => {
  hud.classList.toggle('open');
  frame();
});

function layout() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  // Town extent: every built lot plus one ring of empty lots around it.
  const tiles = buildings.map((_, n) => lotTile(n));
  if (!tiles.length) tiles.push({ i: 0, j: 0 });
  const minI = Math.min(...tiles.map((t) => t.i)) - 2, maxI = Math.max(...tiles.map((t) => t.i)) + 2;
  const minJ = Math.min(...tiles.map((t) => t.j)) - 2, maxJ = Math.max(...tiles.map((t) => t.j)) + 2;
  const ni = maxI - minI + 1, nj = maxJ - minJ + 1;
  const compact = isCompact();
  hud.classList.toggle('compact', compact);
  const left = compact ? 0 : 280;
  const top = compact ? hud.offsetHeight + 20 : 0;
  const aw = w - left, ah = h - top;
  const span = (ni + nj) / 2;
  const tw = Math.min((aw * 0.88) / span, (ah * 0.85) / (span / 2 + 3), 130);
  const th = tw / 2;
  return { w, h, tw, th, minI, minJ, ni, nj, ox: left + aw / 2 - ((ni - nj) * tw) / 4, oy: top + (ah - (span * th + 3 * tw)) / 2 + 3 * tw };
}
type L = ReturnType<typeof layout>;

const hsl = (h: number, s: number, l: number, a = 1) => `hsla(${h},${s}%,${Math.max(0, Math.min(100, l))}%,${a})`;
const easeBack = (p: number) => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2);
function poly(pts: [number, number][], fill?: string, stroke?: string, width = 1) {
  ctx.beginPath();
  pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.lineWidth = width;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

/** An isometric box: footprint half-widths (a, b) on screen, height H. Returns its top centre. */
function box(cx: number, cy: number, a: number, b: number, H: number, hue: number, sat: number, light: number, alpha = 1) {
  poly([[cx - a, cy], [cx, cy + b], [cx, cy + b - H], [cx - a, cy - H]], hsl(hue, sat, light - 6, alpha));
  poly([[cx, cy + b], [cx + a, cy], [cx + a, cy - H], [cx, cy + b - H]], hsl(hue, sat, light - 18, alpha));
  poly([[cx, cy - b - H], [cx + a, cy - H], [cx, cy + b - H], [cx - a, cy - H]], hsl(hue, sat, light + 10, alpha));
  return { x: cx, y: cy - H };
}
function pyramid(cx: number, cy: number, a: number, b: number, rise: number, hue: number, sat: number, light: number) {
  const apex: [number, number] = [cx, cy - rise];
  poly([[cx - a, cy], [cx, cy + b], apex], hsl(hue, sat, light - 4));
  poly([[cx, cy + b], [cx + a, cy], apex], hsl(hue, sat, light - 16));
}
function windows(cx: number, cy: number, a: number, b: number, H: number, lit: boolean, tw: number) {
  ctx.strokeStyle = lit ? 'rgba(255,214,120,.9)' : 'rgba(255,214,120,.35)';
  ctx.lineWidth = Math.max(1, tw / 24);
  for (let y = tw * 0.16; y < H - tw * 0.08; y += tw * 0.17)
    for (const f of [0.28, 0.64]) {
      ctx.beginPath();
      ctx.moveTo(cx - a + a * f, cy + b * f - y);
      ctx.lineTo(cx - a + a * (f + 0.16), cy + b * (f + 0.16) - y);
      ctx.stroke();
    }
}
function tree(cx: number, cy: number, s: number) {
  ctx.fillStyle = '#6b4a2b';
  ctx.fillRect(cx - s * 0.05, cy - s * 0.3, s * 0.1, s * 0.3);
  ctx.fillStyle = 'hsl(140,38%,36%)';
  ctx.beginPath();
  ctx.arc(cx, cy - s * 0.45, s * 0.22, 0, 7);
  ctx.fill();
  ctx.fillStyle = 'hsl(140,42%,48%)';
  ctx.beginPath();
  ctx.arc(cx - s * 0.07, cy - s * 0.52, s * 0.1, 0, 7);
  ctx.fill();
}

/** Draws one building; returns the y of its top, for hover. */
function drawBuilding(b: Building, cx: number, cy: number, L: L, grow: number, t: number): number {
  const tw = L.tw;
  const m = SCALE[b.size] * grow;
  const hue = HUES[(b.turn * 5 + b.kind.length) % HUES.length];
  const A = (tw / 2) * 0.72, B = (L.th / 2) * 0.72;
  const lit = b.size === 'full' || b.size === 'landmark';
  const sat = b.onFire ? 8 : 50, li = b.onFire ? 28 : 56;
  const spin = RM ? 0 : t / 900;
  switch (b.kind) {
    case 'cottage': {
      const H = tw * 0.42 * m;
      box(cx, cy, A * 0.85, B * 0.85, H, hue, sat, li);
      pyramid(cx, cy - H, A * 0.95, B * 0.95, tw * 0.32 * m, 8, b.onFire ? 8 : 55, 45);
      ctx.fillStyle = 'rgba(60,35,20,.9)';
      ctx.fillRect(cx - A * 0.55, cy + B * 0.05 - H * 0.55, A * 0.18, H * 0.5);
      return cy - H - tw * 0.32 * m;
    }
    case 'bakery': {
      const H = tw * 0.5 * m;
      box(cx, cy, A, B, H, hue, sat, li);
      for (let k = 0; k < 4; k++) {
        const f0 = k / 4, f1 = (k + 1) / 4;
        poly([[cx - A + A * f0, cy + B * f0 - H * 0.55], [cx - A + A * f1, cy + B * f1 - H * 0.55], [cx - A + A * f1 - 3, cy + B * f1 - H * 0.42], [cx - A + A * f0 - 3, cy + B * f0 - H * 0.42]], k % 2 ? '#f2efe8' : hsl(hue, 70, 55));
      }
      box(cx + A * 0.45, cy - H - B * 0.2, A * 0.12, B * 0.12, tw * 0.18 * m, 15, 20, 40);
      if (!RM) for (let k = 0; k < 3; k++) {
        const ph = (t / 1600 + k / 3) % 1;
        ctx.fillStyle = `rgba(220,220,230,${0.35 * (1 - ph)})`;
        ctx.beginPath();
        ctx.arc(cx + A * 0.45 + ph * 6, cy - H - tw * 0.3 * m - ph * tw * 0.4, 2 + ph * tw * 0.08, 0, 7);
        ctx.fill();
      }
      return cy - H - tw * 0.3 * m;
    }
    case 'tower': {
      const H = tw * 1.0 * m;
      box(cx, cy, A * 0.7, B * 0.7, H, hue, sat, li);
      windows(cx, cy, A * 0.7, B * 0.7, H, lit, tw);
      ctx.strokeStyle = hsl(hue, 40, 75);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy - H);
      ctx.lineTo(cx, cy - H - tw * 0.35);
      ctx.stroke();
      ctx.fillStyle = Math.floor(t / 600) % 2 ? '#ff6b3d' : '#ffd38a';
      ctx.beginPath();
      ctx.arc(cx, cy - H - tw * 0.37, tw / 18, 0, 7);
      ctx.fill();
      return cy - H - tw * 0.37;
    }
    case 'lighthouse': {
      const H = tw * 0.9 * m;
      const bands = 5;
      for (let k = 0; k < bands; k++) {
        const w0 = 0.6 - k * 0.05;
        box(cx, cy - (H * k) / bands, A * w0, B * w0, H / bands, k % 2 ? 0 : 0, k % 2 ? 0 : 70, k % 2 ? 90 : 52);
      }
      const top = cy - H;
      box(cx, top, A * 0.32, B * 0.32, tw * 0.16, 48, 90, 70);
      pyramid(cx, top - tw * 0.16, A * 0.36, B * 0.36, tw * 0.14, 0, 60, 40);
      const glow = RM ? 0.5 : 0.35 + 0.35 * Math.sin(t / 300);
      ctx.fillStyle = `rgba(255,230,140,${glow})`;
      ctx.beginPath();
      ctx.arc(cx, top - tw * 0.08, tw * 0.22, 0, 7);
      ctx.fill();
      return top - tw * 0.3;
    }
    case 'windmill': {
      const H = tw * 0.75 * m;
      box(cx, cy, A * 0.6, B * 0.6, H, 35, b.onFire ? 8 : 25, 70);
      pyramid(cx, cy - H, A * 0.68, B * 0.68, tw * 0.28 * m, 8, b.onFire ? 8 : 45, 42);
      const hx = cx - A * 0.15, hy = cy - H * 0.75;
      ctx.strokeStyle = 'rgba(240,235,225,.95)';
      ctx.lineWidth = Math.max(2, tw / 22);
      for (let k = 0; k < 4; k++) {
        const ang = spin + (k * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(hx + Math.cos(ang) * tw * 0.42 * m, hy + Math.sin(ang) * tw * 0.42 * m);
        ctx.stroke();
      }
      ctx.fillStyle = '#5a3b22';
      ctx.beginPath();
      ctx.arc(hx, hy, tw / 22, 0, 7);
      ctx.fill();
      return cy - H - tw * 0.4 * m;
    }
    case 'clocktower': {
      const H = tw * 0.9 * m;
      box(cx, cy, A * 0.58, B * 0.58, H, hue, sat * 0.6, li);
      pyramid(cx, cy - H, A * 0.66, B * 0.66, tw * 0.35 * m, hue, sat, 38);
      const fx = cx - A * 0.3, fy = cy - H * 0.78;
      ctx.fillStyle = '#f4f0e6';
      ctx.beginPath();
      ctx.ellipse(fx, fy, tw * 0.1, tw * 0.12, -0.45, 0, 7);
      ctx.fill();
      ctx.strokeStyle = '#2a2a2a';
      ctx.lineWidth = 1.5;
      const hand = RM ? 1 : t / 4000;
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + Math.cos(hand) * tw * 0.08, fy + Math.sin(hand) * tw * 0.08);
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx, fy - tw * 0.06);
      ctx.stroke();
      return cy - H - tw * 0.35 * m;
    }
    case 'library': {
      const H = tw * 0.5 * m;
      box(cx, cy, A * 1.05, B * 1.05, H, 40, b.onFire ? 8 : 18, 74);
      ctx.strokeStyle = 'rgba(255,255,255,.75)';
      ctx.lineWidth = Math.max(1.5, tw / 26);
      for (let k = 1; k < 6; k++) {
        const f = k / 6;
        ctx.beginPath();
        ctx.moveTo(cx - A * 1.05 + A * 1.05 * f, cy + B * 1.05 * f - 2);
        ctx.lineTo(cx - A * 1.05 + A * 1.05 * f, cy + B * 1.05 * f - H * 0.85);
        ctx.stroke();
      }
      pyramid(cx, cy - H, A * 1.1, B * 1.1, tw * 0.18 * m, hue, sat * 0.5, 50);
      return cy - H - tw * 0.18 * m;
    }
    case 'fountain': {
      poly([[cx, cy - B * 1.1], [cx + A * 1.1, cy], [cx, cy + B * 1.1], [cx - A * 1.1, cy]], hsl(30, 10, 62));
      poly([[cx, cy - B * 0.8], [cx + A * 0.8, cy], [cx, cy + B * 0.8], [cx - A * 0.8, cy]], 'hsl(200,70%,55%)');
      box(cx, cy, A * 0.12, B * 0.12, tw * 0.3 * m, 30, 10, 70);
      if (!RM) for (let k = 0; k < 8; k++) {
        const ph = (t / 900 + k / 8) % 1;
        const ang = (k / 8) * Math.PI * 2;
        const r = ph * A * 0.7;
        ctx.fillStyle = `rgba(180,225,255,${1 - ph})`;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * r, cy - tw * 0.3 * m + Math.sin(ang) * r * 0.5 - Math.sin(ph * Math.PI) * tw * 0.22, 1.8, 0, 7);
        ctx.fill();
      }
      return cy - tw * 0.55 * m;
    }
    case 'park': {
      poly([[cx, cy - B], [cx + A, cy], [cx, cy + B], [cx - A, cy]], 'hsl(130,38%,32%)');
      tree(cx - A * 0.4, cy, tw * 0.75 * m);
      tree(cx + A * 0.35, cy - B * 0.2, tw * 0.65 * m);
      tree(cx, cy + B * 0.45, tw * 0.6 * m);
      return cy - tw * 0.5 * m;
    }
    case 'observatory': {
      const H = tw * 0.5 * m;
      box(cx, cy, A * 0.8, B * 0.8, H, hue, sat * 0.4, li);
      ctx.fillStyle = hsl(210, 15, b.onFire ? 30 : 78);
      ctx.beginPath();
      ctx.ellipse(cx, cy - H, A * 0.7, A * 0.7, 0, Math.PI, 0);
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,24,34,.85)';
      ctx.lineWidth = Math.max(2, tw / 18);
      ctx.beginPath();
      ctx.moveTo(cx - A * 0.1, cy - H - A * 0.68);
      ctx.lineTo(cx + A * 0.05, cy - H - A * 0.2);
      ctx.stroke();
      return cy - H - A * 0.7;
    }
    case 'castle': {
      const H = tw * 0.62 * m;
      box(cx, cy, A * 0.95, B * 0.95, H, 30, b.onFire ? 6 : 12, 62);
      for (const [dx, dy] of [[-A * 0.85, 0], [A * 0.85, 0], [0, -B * 0.85], [0, B * 0.85]] as [number, number][]) {
        box(cx + dx, cy + dy, A * 0.18, B * 0.18, H * 1.35, 30, b.onFire ? 6 : 12, 66);
      }
      ctx.strokeStyle = '#ccc';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(cx, cy - B * 0.85 - H * 1.35);
      ctx.lineTo(cx, cy - B * 0.85 - H * 1.35 - tw * 0.3);
      ctx.stroke();
      const wave = RM ? 0 : Math.sin(t / 250) * 2;
      poly([[cx, cy - B * 0.85 - H * 1.35 - tw * 0.3], [cx + tw * 0.2, cy - B * 0.85 - H * 1.35 - tw * 0.25 + wave], [cx, cy - B * 0.85 - H * 1.35 - tw * 0.2]], hsl(hue, 70, 55));
      return cy - H * 1.35 - tw * 0.3;
    }
    case 'greenhouse': {
      const H = tw * 0.42 * m;
      tree(cx - A * 0.2, cy, tw * 0.45 * m);
      tree(cx + A * 0.25, cy - B * 0.1, tw * 0.4 * m);
      box(cx, cy, A * 0.95, B * 0.95, H, 175, 50, 70, 0.35);
      ctx.strokeStyle = 'rgba(220,255,250,.7)';
      ctx.lineWidth = 1;
      poly([[cx - A * 0.95, cy - H], [cx, cy - B * 0.95 - H], [cx + A * 0.95, cy - H], [cx, cy + B * 0.95 - H]], undefined, 'rgba(220,255,250,.7)');
      return cy - H;
    }
  }
}

function drawFire(cx: number, cy: number, tw: number, t: number) {
  for (let k = 0; k < 10; k++) {
    const ph = (t / 900 + k / 10) % 1;
    const x = cx + Math.sin(k * 2.3 + t / 260) * (tw / 6) * (1 - ph);
    const y = cy - tw * 0.2 - ph * tw * 0.9;
    ctx.fillStyle = ph < 0.3 ? 'rgba(255,224,138,.95)' : ph < 0.6 ? 'rgba(255,150,60,.9)' : `rgba(255,90,50,${1 - ph})`;
    ctx.beginPath();
    ctx.arc(x, y, (1 - ph) * (tw / 6) + 1, 0, 7);
    ctx.fill();
  }
}

function draw() {
  const t = performance.now();
  const L = layout();
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(L.w * dpr) || canvas.height !== Math.round(L.h * dpr)) {
    canvas.width = Math.round(L.w * dpr);
    canvas.height = Math.round(L.h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, L.w, L.h);
  const pos = (i: number, j: number) => {
    const ii = i - L.minI, jj = j - L.minJ;
    return { x: L.ox + ((ii - jj) * L.tw) / 2, y: L.oy + ((ii + jj) * L.th) / 2 + L.th / 2 };
  };

  // ground: lots on even tiles, streets between
  for (let i = L.minI; i < L.minI + L.ni; i++)
    for (let j = L.minJ; j < L.minJ + L.nj; j++) {
      const { x, y } = pos(i, j);
      const street = i % 2 !== 0 || j % 2 !== 0;
      poly([[x, y - L.th / 2], [x + L.tw / 2, y], [x, y + L.th / 2], [x - L.tw / 2, y]], street ? 'hsl(222,10%,16%)' : 'hsl(140,12%,18%)', 'rgba(0,0,0,.3)', 0.6);
    }

  // buildings, back to front
  const placed = buildings.map((b, n) => ({ b, ...lotTile(n) })).sort((p, q) => p.i + p.j - (q.i + q.j));
  hitboxes = [];
  for (const { b, i, j } of placed) {
    const { x, y } = pos(i, j);
    const p = RM ? 1 : Math.max(0, Math.min(1, (t - (born.get(b.id) ?? t)) / 700));
    const topY = drawBuilding(b, x, y, L, easeBack(p), t);
    if (b.onFire) drawFire(x, y, L.tw, RM ? 0 : t);
    hitboxes.push({ b, x, y: (y + topY) / 2, r: Math.max(L.tw * 0.45, (y - topY) / 2) });
  }
}

/** Animate while visible (windmills turn, smoke rises); otherwise draw once. */
function loop() {
  if (!running) return;
  draw();
  setTimeout(() => requestAnimationFrame(loop), 33); // ~30 fps is plenty
}
function frame() {
  draw();
  if (!RM && !running && document.visibilityState === 'visible') {
    running = true;
    requestAnimationFrame(loop);
  }
}
document.addEventListener('visibilitychange', () => {
  running = false;
  if (document.visibilityState === 'visible') frame();
});

function render(s: Session) {
  const now = performance.now();
  for (const b of s.city) if (!born.has(b.id)) born.set(b.id, now);
  buildings = [...s.city].sort((a, b) => a.turn - b.turn);
  const fires = buildings.filter((b) => b.onFire).length;
  const n = buildings.length;
  document.getElementById('stats')!.textContent = `★ ${s.points} · ${n} ${n === 1 ? 'building' : 'buildings'}${fires ? ` · ${fires} on fire` : ''}`;
  document.getElementById('feed')!.innerHTML = s.feed
    .slice(-12)
    .reverse()
    .map((f) =>
      f.news
        ? `<li class="news">${f.text.replace(/[<>&]/g, '')}</li>`
        : `<li><b>${f.points ? `+${f.points}` : '!'}</b> ${f.text.replace(/[<>&]/g, '')}</li>`,
    )
    .join('');
  document.getElementById('empty')!.hidden = n > 0;
  frame();
}

const SIZE_TEXT: Record<BuildingSize, string> = { kiosk: 'You tried', small: 'Partly there', full: 'You got it', landmark: 'Landmark: 3 right in a row' };
canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  const mx = e.clientX - r.left, my = e.clientY - r.top;
  let best: (typeof hitboxes)[number] | undefined;
  for (const h of hitboxes) if (Math.hypot(mx - h.x, my - h.y) < h.r) best = h; // last drawn = front-most
  if (!best) {
    tip.hidden = true;
    return;
  }
  const b = best.b;
  const what = b.onFire ? 'On fire: a skipped question. Answer the next one right to put it out.' : `${NICE[b.kind]} · ${SIZE_TEXT[b.size]}`;
  tip.innerHTML = `<b>${b.label.replace(/[<>&]/g, '')}</b><span>${what} · message ${b.turn}</span>${b.story ? `<p>${b.story.replace(/[<>&]/g, '')}</p>` : ''}`;
  tip.style.left = `${Math.min(mx + 14, r.width - 260)}px`;
  tip.style.top = `${my + 14}px`;
  tip.hidden = false;
});
canvas.addEventListener('mouseleave', () => (tip.hidden = true));

window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  if (e.data.type === 'state') render(e.data.session);
});
window.addEventListener('resize', frame);
send({ type: 'ready' });
