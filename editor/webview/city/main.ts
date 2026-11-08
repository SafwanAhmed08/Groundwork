// The town. Every exchange with Pip builds one building; the Mayor (an observer agent) picks what kind fits the
// topic, and how much of that exchange's code you understand sets its size and lit windows. Buildings stand in the
// district of the folder they were about (one city block per folder, roads between). The top-left panel shows the
// understanding-vs-cost metrics; click a tile for its definition, sparkline, what moved it, and tips.
// Data comes from src/game/city.ts and src/game/metrics.ts; this only draws. Original art throughout.
import './city.css';
import type { Building, BuildingKind, BuildingSize, MetricKey, Metrics, Session, SpecFeature } from '../../src/shared/types';
import type { ToExt, ToPanel } from '../../src/shared/messages';
import { DEFINITIONS, FEATURE_TEXT, THRESHOLDS } from '../../src/game/metrics';

const vscode = acquireVsCodeApi();
const send = (m: ToExt) => vscode.postMessage(m);
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const KEYS: MetricKey[] = ['population', 'treasury', 'efficiency', 'approval', 'pollution'];

const ICONS: Record<MetricKey, string> = {
  population: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="5" r="2.2"/><circle cx="11" cy="5" r="2.2"/><path d="M1.5 13c0-2.5 1.6-4 3.5-4s3.5 1.5 3.5 4zM7.5 13c0-2.5 1.6-4 3.5-4s3.5 1.5 3.5 4z"/></svg>',
  treasury: '<svg viewBox="0 0 16 16" aria-hidden="true"><ellipse cx="8" cy="4" rx="5.5" ry="2"/><path d="M2.5 4v3c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 7.5v3c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-3" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  efficiency: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 1 3 9h4l-1 6 6-8H8z"/></svg>',
  approval: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12v7H7l-3 3v-3H2z"/></svg>',
  pollution: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="9" r="3"/><circle cx="9.5" cy="7" r="3.5"/><circle cx="12" cy="10" r="2.5"/><rect x="3" y="12" width="2" height="3"/></svg>',
};

const app = document.getElementById('app')!;
app.innerHTML = `
  <canvas id="city" role="img" aria-label="Your town"></canvas>
  <header class="topbar" id="topbar">
    <span class="brand">Groundwork Town</span>
    <span class="chip" id="tbTurn"></span>
    <span class="chip" id="tbPoints"></span>
    <span class="chip" id="tbStreak"></span>
    <span class="chip muted" id="tbMode"></span>
  </header>
  <aside class="hud" id="hud" aria-label="Town stats">
    <div class="tiles" id="tiles">
      ${KEYS.map(
        (k) => `<button class="tile" id="tile-${k}" data-k="${k}" aria-expanded="false" aria-controls="detail">
          <span class="ic ic-${k}">${ICONS[k]}</span>
          <span class="tl">${DEFINITIONS[k].tile}</span>
          <span class="tv" id="tv-${k}">n/a</span>
          <span class="ts" id="ts-${k}"></span>
          <span class="badge" id="tb-${k}" hidden aria-label="has a tip">!</span>
        </button>`,
      ).join('')}
    </div>
    <button class="news-toggle" id="newsToggle" aria-expanded="false" aria-controls="news">News ▾</button>
    <div class="news" id="news">
      <div class="lbl">What happened</div>
      <ul class="feed" id="feed"></ul>
    </div>
  </aside>
  <section class="detail" id="detail" role="dialog" aria-modal="false" aria-labelledby="detailTitle" hidden></section>
  <div class="empty" id="empty">Ask Pip something. Every exchange builds something new in your town.</div>
  <div class="tip" id="tip" hidden></div>`;

const canvas = document.getElementById('city') as HTMLCanvasElement;
let ctx: CanvasRenderingContext2D = canvas.getContext('2d')!;
const hud = document.getElementById('hud')!;
const tip = document.getElementById('tip')!;
const detail = document.getElementById('detail')!;

const SCALE: Record<BuildingSize, number> = { kiosk: 0.65, small: 0.85, full: 1.1, landmark: 1.45 };
const NICE: Record<BuildingKind, string> = {
  cottage: 'Cottage', bakery: 'Bakery', tower: 'Tower', lighthouse: 'Lighthouse', windmill: 'Windmill',
  clocktower: 'Clock tower', library: 'Library', fountain: 'Fountain', park: 'Park', observatory: 'Observatory',
  castle: 'Castle', greenhouse: 'Greenhouse',
};
const HUES = [172, 28, 210, 340, 48, 262, 130, 8];
/** zone tints per district (soft greens, blues, ambers), like zoning colours on a planning map */
const ZONES = [130, 205, 42, 280, 170, 12];

let session: Session | undefined;
let metrics: Metrics | undefined;
let buildings: Building[] = [];
const born = new Map<string, number>();
let hitboxes: { b: Building; x: number; y: number; r: number }[] = [];
let running = false;
let openKey: MetricKey | undefined;

/** Lot n of a square spiral around the centre: (0,0), (1,0), (1,1), (0,1), (-1,1), ... */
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

// City blocks: each district (top-level folder) gets blocks of K x K lots. Inside a block lots sit on even tiles and
// alleys between them; the last tile row/column of each block is a main road. A full block spills into the next
// free block, so nothing moves once built.
const K = 3;
const P = 2 * K; // tiles per block, including its road
const mod = (n: number, m: number) => ((n % m) + m) % m;
type Block = { district: string; zone: number; i0: number; j0: number; debt: number };
type Placed = { b: Building; i: number; j: number };

function plan(): { blocks: Block[]; placed: Placed[] } {
  const blocks: Block[] = [];
  const placed: Placed[] = [];
  const zoneOf = new Map<string, number>();
  const open = new Map<string, { block: Block; used: number }>();
  for (const b of buildings) {
    let cur = open.get(b.district);
    if (!cur || cur.used >= K * K) {
      if (!zoneOf.has(b.district)) zoneOf.set(b.district, zoneOf.size);
      const { a, b: bb } = spiral(blocks.length);
      const block = { district: b.district, zone: zoneOf.get(b.district)!, i0: a * P, j0: bb * P, debt: metrics?.districts[b.district]?.debt ?? 0 };
      blocks.push(block);
      cur = { block, used: 0 };
      open.set(b.district, cur);
    }
    // fill lots from the back corner of the block forwards, so later buildings never hide earlier ones
    const order = [0, 1, 3, 4, 2, 6, 5, 7, 8][cur.used];
    placed.push({ b, i: cur.block.i0 + 2 * (order % K), j: cur.block.j0 + 2 * Math.floor(order / K) });
    cur.used++;
  }
  if (!blocks.length) blocks.push({ district: '', zone: 0, i0: 0, j0: 0, debt: 0 });
  return { blocks, placed };
}

const isCompact = () => canvas.clientWidth < 900;
document.getElementById('newsToggle')!.addEventListener('click', (e) => {
  const open = hud.classList.toggle('open');
  (e.currentTarget as HTMLElement).setAttribute('aria-expanded', String(open));
  frame();
});

function layout(blocks: Block[]) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  // the town box: every block plus the road on each side
  const minI = Math.min(...blocks.map((b) => b.i0)) - 1, maxI = Math.max(...blocks.map((b) => b.i0)) + P - 1;
  const minJ = Math.min(...blocks.map((b) => b.j0)) - 1, maxJ = Math.max(...blocks.map((b) => b.j0)) + P - 1;
  const ni = maxI - minI + 1, nj = maxJ - minJ + 1;
  const compact = isCompact();
  hud.classList.toggle('compact', compact);
  const bar = document.getElementById('topbar')!.offsetHeight + 8;
  const left = compact ? 0 : 300;
  const top = bar + (compact ? hud.offsetHeight + 12 : 0);
  const aw = w - left, ah = h - top;
  const span = (ni + nj) / 2 + 1;
  const tw = Math.min(aw / span, ah / (span / 2 + 2.2), 150);
  const th = tw / 2;
  return { w, h, tw, th, minI, minJ, ni, nj, ox: left + aw / 2 - ((ni - nj) * tw) / 4, oy: top + (ah - (span * th + 2.2 * tw)) / 2 + 2.2 * tw };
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
/** Windows on both visible faces; `occupancy` (0-1) is the share that are lit (occupied): how much of this
 *  exchange's code is understood. Unlit windows are dark glass. */
function windows(cx: number, cy: number, a: number, b: number, H: number, occupancy: number, tw: number) {
  ctx.lineWidth = Math.max(1.2, tw / 22);
  let k = 0;
  for (let y = tw * 0.16; y < H - tw * 0.08; y += tw * 0.17)
    for (const f of [0.22, 0.58]) {
      for (const side of [-1, 1]) {
        const on = ((k++ * 37) % 100) / 100 < occupancy;
        ctx.strokeStyle = on ? 'rgba(255,224,140,.95)' : side < 0 ? 'rgba(40,62,92,.75)' : 'rgba(28,44,66,.8)';
        ctx.beginPath();
        if (side < 0) {
          ctx.moveTo(cx - a + a * f, cy + b * f - y);
          ctx.lineTo(cx - a + a * (f + 0.18), cy + b * (f + 0.18) - y);
        } else {
          ctx.moveTo(cx + a * f, cy + b - b * f - y);
          ctx.lineTo(cx + a * (f + 0.18), cy + b - b * (f + 0.18) - y);
        }
        ctx.stroke();
      }
    }
}
/** Rooftop clutter on flat roofs: AC units, and a water tank on busy buildings. */
function roofUnits(cx: number, top: number, a: number, b: number, tw: number, busy: boolean) {
  box(cx - a * 0.35, top + b * 0.1, a * 0.16, b * 0.16, tw * 0.06, 210, 6, 74);
  box(cx + a * 0.25, top - b * 0.15, a * 0.14, b * 0.14, tw * 0.05, 210, 6, 70);
  if (!busy) return;
  const x = cx + a * 0.05, y = top + b * 0.35;
  ctx.strokeStyle = '#5b4632';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x - a * 0.1, y);
  ctx.lineTo(x - a * 0.1, y - tw * 0.08);
  ctx.moveTo(x + a * 0.1, y);
  ctx.lineTo(x + a * 0.1, y - tw * 0.08);
  ctx.stroke();
  box(x, y - tw * 0.08, a * 0.14, b * 0.14, tw * 0.1, 25, 35, 45);
  pyramid(x, y - tw * 0.18, a * 0.15, b * 0.15, tw * 0.05, 25, 30, 38);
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
      windows(cx, cy, A * 0.7, B * 0.7, H, b.occupancy ?? 0.5, tw);
      roofUnits(cx, cy - H, A * 0.7, B * 0.7, tw, (b.occupancy ?? 0) >= 0.5);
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


/** Unchecked AI code: the building stands half-built behind a scaffold. */
function drawScaffold(cx: number, cy: number, topY: number, tw: number) {
  const a = tw * 0.36, b = tw * 0.18;
  const h = Math.max(tw * 0.3, cy - topY);
  ctx.strokeStyle = 'rgba(214,168,92,.9)';
  ctx.lineWidth = Math.max(1, tw / 40);
  const corners: [number, number][] = [[cx - a, cy], [cx, cy + b], [cx + a, cy]];
  for (const [x, y] of corners) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - h);
    ctx.stroke();
  }
  for (let k = 1; k <= 3; k++) {
    const y = (k / 3) * h;
    ctx.beginPath();
    ctx.moveTo(cx - a, cy - y);
    ctx.lineTo(cx, cy + b - y);
    ctx.lineTo(cx + a, cy - y);
    ctx.stroke();
  }
  ctx.beginPath(); // cross braces
  ctx.moveTo(cx - a, cy);
  ctx.lineTo(cx, cy + b - h);
  ctx.moveTo(cx, cy + b);
  ctx.lineTo(cx + a, cy - h);
  ctx.stroke();
}

function drawSmog(x: number, y: number, tw: number, debt: number, t: number) {
  const alpha = Math.min(0.42, 0.1 + debt / 60);
  const drift = RM ? 0 : Math.sin(t / 4000) * tw * 0.3;
  for (let k = 0; k < 5; k++) {
    const bx = x + drift + Math.cos(k * 1.7) * tw * 1.1;
    const by = y - tw * 1.3 + Math.sin(k * 2.3) * tw * 0.3;
    const r = tw * (0.7 + (k % 3) * 0.2);
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, r);
    g.addColorStop(0, `rgba(122,112,92,${alpha})`);
    g.addColorStop(1, 'rgba(122,112,92,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(bx, by, r, 0, 7);
    ctx.fill();
  }
}

/** A citizen with a speech bubble: shown when your prompts leave out what the agent needs. */
function drawGrumble(x: number, y: number, tw: number, text: string, t: number, k: number) {
  const bob = RM ? 0 : Math.sin(t / 500 + k) * 1.5;
  const s = Math.max(6, tw * 0.12);
  ctx.fillStyle = '#e8d6b8';
  ctx.beginPath();
  ctx.arc(x, y - s * 2.1 + bob, s * 0.45, 0, 7);
  ctx.fill();
  ctx.fillStyle = hsl(210 + k * 50, 45, 55);
  ctx.fillRect(x - s * 0.4, y - s * 1.6 + bob, s * 0.8, s * 1.3);
  ctx.font = `600 ${Math.max(10, Math.round(tw * 0.13))}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width + 12, h = Math.max(16, tw * 0.22);
  const bx = x + s * 0.6, by = y - s * 2.6 - h + bob;
  ctx.fillStyle = 'rgba(250,246,236,.95)';
  ctx.beginPath();
  ctx.roundRect(bx, by, w, h, 5);
  ctx.moveTo(bx + 4, by + h);
  ctx.lineTo(bx - 2, by + h + 5);
  ctx.lineTo(bx + 10, by + h);
  ctx.fill();
  ctx.fillStyle = '#3a2f22';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + 6, by + h / 2 + 0.5);
}

/** Deterministic 0-1 noise per tile, so the terrain and trees never shimmer between frames. */
const hash = (i: number, j: number, k = 0) => {
  let h = (i * 374761393 + j * 668265263 + k * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Zone colour by what a district holds: tests (blue), data and config (amber), source code (green). */
function zoneHue(district: string): { h: number; s: number } {
  if (/^(tests?|specs?|__tests__|e2e)$/i.test(district)) return { h: 205, s: 45 };
  if (/^(data|config|conf|settings|fixtures|migrations|db|assets|static)$/i.test(district)) return { h: 40, s: 55 };
  return { h: 115, s: 38 };
}

const CAR_HUES = [0, 210, 48, 160, 280, 20];

/** A box on an arbitrary footprint (4 corners, front corner third): sides facing the viewer, then the top. */
function isoBox(f: [number, number][], H: number, hue: number, sat: number, light: number) {
  const up = (p: [number, number]): [number, number] => [p[0], p[1] - H];
  poly([f[1], f[2], up(f[2]), up(f[1])], hsl(hue, sat, light - 16));
  poly([f[2], f[3], up(f[3]), up(f[2])], hsl(hue, sat, light - 6));
  poly(f.map(up), hsl(hue, sat, light + 8), 'rgba(0,0,0,.25)', 0.6);
}

// ---------------------------------------------------------------- the world around the town
// The town sits on an island: a ring of countryside (roads leading out, houses along them, fields and woods), a
// beach, then sea, with bridges carrying the two central roads off the map. All of it is deterministic decoration,
// drawn once into a cached layer; only the town itself carries meaning.

/** Smooth 0-1 value noise, for coastlines, fields and woods. */
function vnoise(i: number, j: number, k: number, s = 5): number {
  const x = i / s, y = j / s, x0 = Math.floor(x), y0 = Math.floor(y);
  const sm = (q: number) => q * q * (3 - 2 * q);
  const u = sm(x - x0), v = sm(y - y0);
  const a = hash(x0, y0, k), b = hash(x0 + 1, y0, k), c = hash(x0, y0 + 1, k), d = hash(x0 + 1, y0 + 1, k);
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

const COUNTRY = 4; // tiles of countryside around the town, before the coast (varies with noise)
type Cell = { kind: 'town' | 'road' | 'country' | 'sand' | 'water' | 'bridge'; ri: boolean; rj: boolean; shallow?: boolean };

function makeWorld(L: L) {
  const ci = nearestLine((L.minI + L.minI + L.ni - 1) / 2), cj = nearestLine((L.minJ + L.minJ + L.nj - 1) / 2);
  const inI = (i: number) => i >= L.minI && i < L.minI + L.ni;
  const inJ = (j: number) => j >= L.minJ && j < L.minJ + L.nj;
  const dist = (i: number, j: number) => Math.max(L.minI - i, i - (L.minI + L.ni - 1), L.minJ - j, j - (L.minJ + L.nj - 1), 0);
  const coast = (i: number, j: number) => COUNTRY + Math.round(vnoise(i, j, 21) * 4 - 1);
  function cell(i: number, j: number): Cell {
    const d = dist(i, j);
    const lineI = mod(i, P) === P - 1, lineJ = mod(j, P) === P - 1;
    if (d === 0) return { kind: 'town', ri: lineI, rj: lineJ };
    // outside the town, roads only continue straight out of it
    const ri = lineI && inI(i), rj = lineJ && inJ(j);
    const c = coast(i, j);
    if (d <= c) {
      if (ri || rj) return { kind: 'road', ri, rj };
      return { kind: d === c ? 'sand' : 'country', ri: false, rj: false };
    }
    const bi = ri && i === ci, bj = rj && j === cj;
    if (bi || bj) return { kind: 'bridge', ri: bi, rj: bj };
    return { kind: 'water', ri: false, rj: false, shallow: d === c + 1 };
  }
  return { cell, dist };
}
function nearestLine(x: number): number {
  const base = Math.floor((x - (P - 1)) / P) * P + (P - 1);
  return Math.abs(base - x) <= Math.abs(base + P - x) ? base : base + P;
}

/** A small countryside house (or, now and then, a little apartment block). Not clickable: scenery. */
function drawHouse(x: number, y: number, tw: number, seed: number) {
  const ROOFS = [8, 18, 205, 30];
  const roof = ROOFS[Math.floor(seed * 4)];
  const a = tw * 0.2, b = tw * 0.1;
  if (seed > 0.85) {
    const H = tw * 0.34;
    box(x, y, a * 1.1, b * 1.1, H, 35, 18, 74);
    windows(x, y, a * 1.1, b * 1.1, H, 0.5, tw * 0.8);
    box(x, y - H, a * 1.15, b * 1.15, tw * 0.03, 30, 8, 55);
    return;
  }
  const H = tw * 0.14;
  box(x, y, a, b, H, 40, 30, 84);
  pyramid(x, y - H, a * 1.1, b * 1.1, tw * 0.12, roof, roof === 30 ? 6 : 50, 44);
  ctx.fillStyle = 'rgba(60,40,25,.85)';
  ctx.fillRect(x - a * 0.55, y + b * 0.1 - H * 0.6, a * 0.18, H * 0.55);
}

/** Draws the static landscape (everything outside the town, plus all roads) for the visible area. */
function paintWorld(L: L, view: { i0: number; i1: number; j0: number; j1: number }, tier: number, sparkles: [number, number][]) {
  const W = 0.34;
  const world = makeWorld(L);
  const pos = posFn(L);
  const at = atFn(L);
  const rect = (x: number, y: number, u0: number, u1: number, v0: number, v1: number): [number, number][] => [at(x, y, u0, v0), at(x, y, u1, v0), at(x, y, u1, v1), at(x, y, u0, v1)];
  const isRoadAt = (i: number, j: number) => {
    const c = world.cell(i, j);
    return c.kind === 'road' || c.kind === 'bridge' || (c.kind === 'town' && (c.ri || c.rj));
  };
  const scenery: { depth: number; draw: () => void }[] = [];

  for (let i = view.i0; i <= view.i1; i++)
    for (let j = view.j0; j <= view.j1; j++) {
      const c = world.cell(i, j);
      const { x, y } = pos(i, j);
      const full = rect(x, y, -0.5, 0.5, -0.5, 0.5);
      if (c.kind === 'water' || c.kind === 'bridge') {
        const deep = Math.min(1, (world.dist(i, j) - COUNTRY) / 8);
        const sea = c.shallow ? 'hsl(186,52%,60%)' : hsl(200, 58, Math.round(50 - deep * 10));
        poly(full, sea, sea, 0.8); // stroked in its own colour so no seams show between tiles
        if (hash(i, j, 8) < 0.12) sparkles.push(at(x, y, hash(i, j, 9) - 0.5, hash(i, j, 10) - 0.5));
        if (c.kind === 'bridge') {
          // deck, kerbs and railings; a pier every third tile
          if (mod(c.ri ? j : i, 3) === 0) {
            const [px, py] = at(x, y, 0, 0);
            ctx.fillStyle = 'hsl(30,6%,52%)';
            ctx.fillRect(px - L.tw * 0.05, py, L.tw * 0.1, L.th * 0.5);
          }
          const deck = c.ri ? rect(x, y, -W - 0.08, W + 0.08, -0.5, 0.5) : rect(x, y, -0.5, 0.5, -W - 0.08, W + 0.08);
          poly(deck.map(([px, py]) => [px, py + L.th * 0.12] as [number, number]), 'rgba(10,40,60,.25)');
          poly(deck, 'hsl(30,6%,74%)');
          poly(c.ri ? rect(x, y, -W, W, -0.5, 0.5) : rect(x, y, -0.5, 0.5, -W, W), tier === 0 ? 'hsl(34,34%,52%)' : 'hsl(220,6%,40%)');
          ctx.strokeStyle = 'rgba(70,60,50,.9)';
          ctx.lineWidth = Math.max(1, L.tw / 50);
          for (const side of [-1, 1]) {
            const e = side * (W + 0.08);
            const [p0, p1] = c.ri ? [at(x, y, e, -0.5), at(x, y, e, 0.5)] : [at(x, y, -0.5, e), at(x, y, 0.5, e)];
            ctx.beginPath();
            ctx.moveTo(p0[0], p0[1] - L.tw * 0.05);
            ctx.lineTo(p1[0], p1[1] - L.tw * 0.05);
            ctx.stroke();
          }
        }
        continue;
      }
      if (c.kind === 'sand') {
        poly(full, 'hsl(45,55%,73%)', 'hsl(45,55%,73%)', 0.8);
        continue;
      }
      if ((c.kind === 'road' || c.kind === 'town') && (c.ri || c.rj)) {
        drawRoad(x, y, c.ri, c.rj, i, j, tier, rect, at, L, isRoadAt);
        continue;
      }
      if (c.kind === 'town') continue; // lots and verges are drawn live with the buildings
      // countryside: houses along the roads, fields and woods behind
      const nearRoad = isRoadAt(i + 1, j) || isRoadAt(i - 1, j) || isRoadAt(i, j + 1) || isRoadAt(i, j - 1);
      const field = !nearRoad && hash(Math.floor(i / 3), Math.floor(j / 3), 31) < 0.28;
      if (field) {
        const hue = [52, 80, 38][Math.floor(hash(Math.floor(i / 3), Math.floor(j / 3), 32) * 3)];
        poly(full, hsl(hue, 45, 56));
        ctx.strokeStyle = hsl(hue, 40, 44, 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let s = -0.35; s <= 0.36; s += 0.175) {
          ctx.moveTo(...at(x, y, s, -0.5));
          ctx.lineTo(...at(x, y, s, 0.5));
        }
        ctx.stroke();
        continue;
      }
      poly(full, hsl(98, 36, 42 + hash(i, j) * 7));
      if (nearRoad && hash(i, j, 5) < 0.6) {
        scenery.push({ depth: i + j, draw: () => drawHouse(x, y, L.tw, hash(i, j, 6)) });
      } else if (vnoise(i, j, 41, 4) > 0.55) {
        for (let k = 0; k < 3; k++) {
          const [tx, ty] = at(x, y, hash(i, j, 50 + k) * 0.8 - 0.4, hash(i, j, 60 + k) * 0.8 - 0.4);
          scenery.push({ depth: i + j + k * 0.01, draw: () => tree(tx, ty, L.tw * (0.5 + hash(i, j, 70 + k) * 0.3)) });
        }
      } else if (hash(i, j, 1) < 0.15) {
        scenery.push({ depth: i + j, draw: () => tree(x, y, L.tw * 0.6) });
      }
    }
  scenery.sort((a, b) => a.depth - b.depth).forEach((s) => s.draw());
}

function drawRoad(
  x: number, y: number, ri: boolean, rj: boolean, i: number, j: number, tier: number,
  rect: (x: number, y: number, u0: number, u1: number, v0: number, v1: number) => [number, number][],
  at: (x: number, y: number, u: number, v: number) => [number, number], L: L,
  isRoadAt: (i: number, j: number) => boolean,
) {
  const W = 0.34;
  const full = rect(x, y, -0.5, 0.5, -0.5, 0.5);
  if (tier === 0) {
    poly(full, hsl(95, 32, 44 + hash(i, j) * 4));
    if (ri) poly(rect(x, y, -W, W, -0.5, 0.5), 'hsl(34,34%,52%)');
    if (rj) poly(rect(x, y, -0.5, 0.5, -W, W), 'hsl(34,34%,52%)');
    return;
  }
  poly(full, 'hsl(40,8%,80%)'); // sidewalk
  const asphalt = 'hsl(220,6%,40%)';
  if (ri) poly(rect(x, y, -W, W, -0.5, 0.5), asphalt);
  if (rj) poly(rect(x, y, -0.5, 0.5, -W, W), asphalt);
  if (ri === rj) return;
  ctx.lineWidth = Math.max(1, L.tw / 45);
  ctx.strokeStyle = 'rgba(250,215,90,.9)';
  ctx.setLineDash([L.tw * 0.08, L.tw * 0.08]);
  ctx.beginPath();
  const [a0, a1] = ri ? [at(x, y, 0, -0.5), at(x, y, 0, 0.5)] : [at(x, y, -0.5, 0), at(x, y, 0.5, 0)];
  ctx.moveTo(...a0);
  ctx.lineTo(...a1);
  ctx.stroke();
  ctx.setLineDash([]);
  // zebra crossings next to junctions
  ctx.strokeStyle = 'rgba(255,255,255,.85)';
  for (const side of [-1, 1]) {
    const ni = ri ? i : i + side, nj = ri ? j + side : j;
    const junction = isRoadAt(ni, nj) && (ri ? isRoadAt(ni + 1, nj) || isRoadAt(ni - 1, nj) : isRoadAt(ni, nj + 1) || isRoadAt(ni, nj - 1));
    if (!junction) continue;
    ctx.beginPath();
    for (let s = -W + 0.06; s <= W - 0.05; s += 0.11) {
      const p0 = ri ? at(x, y, s, side * 0.32) : at(x, y, side * 0.32, s);
      const p1 = ri ? at(x, y, s, side * 0.47) : at(x, y, side * 0.47, s);
      ctx.moveTo(...p0);
      ctx.lineTo(...p1);
    }
    ctx.stroke();
  }
}

const posFn = (L: L) => (i: number, j: number) => {
  const ii = i - L.minI, jj = j - L.minJ;
  return { x: L.ox + ((ii - jj) * L.tw) / 2, y: L.oy + ((ii + jj) * L.th) / 2 + L.th / 2 };
};
const atFn = (L: L) => (x: number, y: number, u: number, v: number): [number, number] => [x + ((u - v) * L.tw) / 2, y + ((u + v) * L.th) / 2];

/** The tiles that can show on screen (with room for tall things just below the bottom edge). */
function visible(L: L) {
  const inv = (sx: number, sy: number) => {
    const a = (2 * (sx - L.ox)) / L.tw, b = (2 * (sy - L.oy - L.th / 2)) / L.th;
    return { i: (a + b) / 2 + L.minI, j: (b - a) / 2 + L.minJ };
  };
  const cs = [inv(0, 0), inv(L.w, 0), inv(0, L.h + L.tw * 2), inv(L.w, L.h + L.tw * 2)];
  return {
    i0: Math.floor(Math.min(...cs.map((c) => c.i))) - 1, i1: Math.ceil(Math.max(...cs.map((c) => c.i))) + 1,
    j0: Math.floor(Math.min(...cs.map((c) => c.j))) - 1, j1: Math.ceil(Math.max(...cs.map((c) => c.j))) + 1,
  };
}

const groundCanvas = document.createElement('canvas');
let groundKey = '';
let sparkles: [number, number][] = [];

function draw() {
  const t = RM ? 0 : performance.now();
  const { blocks, placed } = plan();
  const L = layout(blocks);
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
  /** a point inside tile (i, j): u along i, v along j, both in [-0.5, 0.5] */
  const at = (x: number, y: number, u: number, v: number): [number, number] => [x + ((u - v) * L.tw) / 2, y + ((u + v) * L.th) / 2];
  const rect = (x: number, y: number, u0: number, u1: number, v0: number, v1: number): [number, number][] => [at(x, y, u0, v0), at(x, y, u1, v0), at(x, y, u1, v1), at(x, y, u0, v1)];
  const blockAt = (i: number, j: number) => blocks.find((b) => i >= b.i0 && i < b.i0 + P - 1 && j >= b.j0 && j < b.j0 + P - 1);
  const tier = metrics?.roadTier ?? 0;
  const taken = new Set(placed.map((p) => `${p.i},${p.j}`));
  const sprites: { depth: number; draw: () => void }[] = [];

  // 1. the landscape and all roads: painted once into a cached layer, redrawn only when the town or view changes
  const key = [canvas.width, canvas.height, dpr, L.tw.toFixed(3), L.ox.toFixed(1), L.oy.toFixed(1), L.minI, L.minJ, L.ni, L.nj, tier].join('|');
  if (key !== groundKey) {
    groundCanvas.width = canvas.width;
    groundCanvas.height = canvas.height;
    const main = ctx;
    ctx = groundCanvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, L.w, L.h);
    sparkles = [];
    ctx.fillStyle = 'hsl(200,58%,42%)'; // open sea under everything
    ctx.fillRect(0, 0, L.w, L.h);
    paintWorld(L, visible(L), tier, sparkles);
    ctx = main;
    groundKey = key;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(groundCanvas, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!RM)
    for (const [k, [sx, sy]] of sparkles.entries()) {
      const a = Math.max(0, Math.sin(t / 700 + k * 1.7));
      if (a < 0.4) continue;
      ctx.strokeStyle = `rgba(255,255,255,${(a - 0.4) * 1.2})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(sx - L.tw * 0.06, sy);
      ctx.lineTo(sx + L.tw * 0.06, sy);
      ctx.stroke();
    }

  // town lots and verges (live, so for-sale signs come and go with the buildings)
  for (let i = L.minI; i < L.minI + L.ni; i++)
    for (let j = L.minJ; j < L.minJ + L.nj; j++) {
      if (mod(i, P) === P - 1 || mod(j, P) === P - 1) continue; // roads are in the cached layer
      const { x, y } = pos(i, j);
      const full = rect(x, y, -0.5, 0.5, -0.5, 0.5);
      const blk = blockAt(i, j);
      const lot = mod(i, 2) === 0 && mod(j, 2) === 0;
      if (!blk || !blk.district) {
        poly(full, hsl(98, 34, 42 + hash(i, j) * 7));
        if (hash(i, j, 1) < 0.32) sprites.push({ depth: i + j, draw: () => tree(x + (hash(i, j, 2) - 0.5) * L.tw * 0.3, y, L.tw * (0.55 + hash(i, j, 3) * 0.3)) });
        continue;
      }
      if (lot) {
        const z = zoneHue(blk.district);
        poly(full, hsl(98, 30, 46));
        poly(rect(x, y, -0.44, 0.44, -0.44, 0.44), hsl(z.h, z.s, 66), hsl(z.h, z.s + 10, 42), 1.2);
        if (!taken.has(`${i},${j}`)) {
          sprites.push({
            depth: i + j,
            draw: () => {
              const [sx, sy] = at(x, y, 0.15, 0.2);
              ctx.strokeStyle = '#6b4a2b';
              ctx.lineWidth = Math.max(1, L.tw / 50);
              ctx.beginPath();
              ctx.moveTo(sx, sy);
              ctx.lineTo(sx, sy - L.tw * 0.16);
              ctx.stroke();
              ctx.fillStyle = '#fbfbf6';
              ctx.fillRect(sx - L.tw * 0.07, sy - L.tw * 0.2, L.tw * 0.14, L.tw * 0.07);
              ctx.fillStyle = hsl(z.h, 60, 38);
              ctx.fillRect(sx - L.tw * 0.07, sy - L.tw * 0.2, L.tw * 0.14, L.tw * 0.02);
            },
          });
        }
      } else {
        poly(full, hsl(100, 36, 47 + hash(i, j) * 4));
        if (hash(i, j, 4) < 0.18) sprites.push({ depth: i + j, draw: () => tree(x, y, L.tw * 0.5) });
      }
    }

  // 2. soft shadows under buildings (sun from the upper left)
  for (const { b, i, j } of placed) {
    const { x, y } = pos(i, j);
    const s = SCALE[b.size];
    ctx.fillStyle = 'rgba(20,30,20,.22)';
    ctx.beginPath();
    ctx.ellipse(x + L.tw * 0.14 * s, y + L.th * 0.06, L.tw * 0.36 * s, L.th * 0.36 * s, 0, 0, 7);
    ctx.fill();
  }

  // 3. traffic: more cars as more of the code is understood. Static (parked) with reduced motion.
  const lanes: { fixed: number; alongI: boolean }[] = [];
  for (let i = L.minI; i < L.minI + L.ni; i++) if (mod(i, P) === P - 1) lanes.push({ fixed: i, alongI: false });
  for (let j = L.minJ; j < L.minJ + L.nj; j++) if (mod(j, P) === P - 1) lanes.push({ fixed: j, alongI: true });
  const cars = buildings.length ? 2 + Math.round((metrics?.coverage ?? 0) * 6) : 0;
  for (let c = 0; c < cars && lanes.length; c++) {
    const lane = lanes[c % lanes.length];
    const dir = c % 2 ? 1 : -1;
    const len = lane.alongI ? L.ni : L.nj;
    const start = lane.alongI ? L.minI : L.minJ;
    const s = mod(hash(c, 7) * len + dir * (t / 1000) * (0.6 + hash(c, 9) * 0.5), len);
    const along = start + s;
    const cell = Math.floor(along);
    const frac = along - cell - 0.5;
    const ti = lane.alongI ? cell : lane.fixed, tj = lane.alongI ? lane.fixed : cell;
    const { x, y } = pos(ti, tj);
    const lanePos = dir * 0.15;
    const [cx, cy] = lane.alongI ? at(x, y, frac, lanePos) : at(x, y, lanePos, frac);
    const [lu, lv] = lane.alongI ? [0.16, 0.08] : [0.08, 0.16];
    const hue = CAR_HUES[c % CAR_HUES.length];
    sprites.push({
      depth: ti + tj + 0.4,
      draw: () => {
        const H = L.tw * 0.05;
        isoBox(rect(cx, cy, -lu, lu, -lv, lv), H, hue, 60, 52);
        isoBox(rect(cx, cy - H, -lu * 0.55, lu * 0.55, -lv * 0.55, lv * 0.55), H * 0.7, 200, 40, 80); // cabin
      },
    });
  }

  // 4. power lines along the roads (best efficiency)
  if (tier === 2) {
    const top = L.tw * 0.5;
    for (let i = L.minI; i < L.minI + L.ni; i++) {
      if (mod(i, P) !== P - 1) continue;
      const poles: { x: number; y: number; d: number }[] = [];
      for (let j = L.minJ; j < L.minJ + L.nj; j++) if (mod(j, P) === P - 1) {
        const { x, y } = pos(i, j);
        const [px, py] = at(x, y, -0.46, -0.46);
        poles.push({ x: px, y: py, d: i + j - 0.5 });
      }
      poles.forEach((p, k) => {
        const q = poles[k + 1];
        sprites.push({
          depth: p.d,
          draw: () => {
            ctx.strokeStyle = '#5b4632';
            ctx.lineWidth = Math.max(1.5, L.tw / 30);
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x, p.y - top);
            ctx.moveTo(p.x - L.tw * 0.08, p.y - top + 2);
            ctx.lineTo(p.x + L.tw * 0.08, p.y - top + 2);
            ctx.stroke();
            if (!q) return;
            ctx.strokeStyle = 'rgba(30,30,34,.75)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y - top);
            ctx.quadraticCurveTo((p.x + q.x) / 2, (p.y + q.y) / 2 - top + L.tw * 0.14, q.x, q.y - top);
            ctx.stroke();
          },
        });
      });
    }
  }

  // 5. buildings, in depth order with the trees, signs and cars
  hitboxes = [];
  for (const { b, i, j } of placed) {
    const { x, y } = pos(i, j);
    sprites.push({
      depth: i + j + 0.5,
      draw: () => {
        const p = RM ? 1 : Math.max(0, Math.min(1, (performance.now() - (born.get(b.id) ?? 0)) / 700));
        if (b.scaffolding) ctx.globalAlpha = 0.6;
        const topY = drawBuilding(b, x, y, L, easeBack(p), t);
        ctx.globalAlpha = 1;
        if (b.scaffolding) drawScaffold(x, y, topY, L.tw);
        if (b.onFire) drawFire(x, y, L.tw, t);
        hitboxes.push({ b, x, y: (y + topY) / 2, r: Math.max(L.tw * 0.45, (y - topY) / 2) });
      },
    });
  }
  sprites.sort((a, b) => a.depth - b.depth).forEach((s) => s.draw());

  // district names on sign plates (after the buildings, so they're never hidden)
  ctx.font = `700 ${Math.max(10, Math.round(L.tw * 0.15))}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const named = new Set<string>();
  for (const b of blocks) {
    if (!b.district || named.has(b.district)) continue;
    named.add(b.district);
    // a small district sign plate halfway along the block's own front-left street (junctions are shared by four
    // blocks; this edge belongs to one, and buildings fill from the back so it stays clear)
    const mid = pos(b.i0 + K - 1, b.j0 + P - 2);
    const x = mid.x - L.tw * 0.25, y = mid.y + L.th * 0.25;
    const label = b.district === '(root)' ? 'Town square' : `${b.district}/`;
    const w = ctx.measureText(label).width + 14, h = Math.max(16, L.tw * 0.22);
    const sy = y;
    ctx.fillStyle = 'rgba(28,48,36,.88)';
    ctx.beginPath();
    ctx.roundRect(x - w / 2, sy - h / 2, w, h, 4);
    ctx.fill();
    ctx.fillStyle = '#f2f6ee';
    ctx.fillText(label, x, sy + 0.5);
  }
  ctx.textAlign = 'start';

  // 6. smog over districts with understanding debt
  for (const b of blocks) {
    if (b.debt <= 0) continue;
    const { x, y } = pos(b.i0 + K - 1, b.j0 + K - 1);
    drawSmog(x, y, L.tw, b.debt, t);
  }

  // 7. cloud shadows drifting over the town
  if (!RM) {
    for (let k = 0; k < 3; k++) {
      const span = L.w + 600;
      const cx = mod(hash(k, 11) * span + (t / 1000) * (8 + k * 3), span) - 300;
      const cy = L.h * (0.3 + hash(k, 13) * 0.5);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 220);
      g.addColorStop(0, 'rgba(20,40,60,.10)');
      g.addColorStop(1, 'rgba(20,40,60,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 220, 110, 0, 0, 7);
      ctx.fill();
    }
  }

  // low approval: a few citizens on the roads ask for what your prompts usually leave out
  if (metrics?.approvalLow) {
    const missing = (Object.entries(metrics.specificity.missing) as [SpecFeature, number][]).filter(([, v]) => v >= THRESHOLDS.usuallyMissed).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const b0 = blocks[0];
    const spots = [pos(b0.i0 + P - 1, b0.j0 + 1), pos(b0.i0 + P - 1, b0.j0 + 4), pos(b0.i0 - 1, b0.j0 + 3)]; // clear of the name plate
    missing.forEach(([f], k) => drawGrumble(spots[k].x, spots[k].y, L.tw, FEATURE_TEXT[f].ask, t, k));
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

// ---------------------------------------------------------------- HUD

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
const usd = (n: number) => `$${n.toFixed(4)}`;
const pct = (n: number | null) => (n === null ? 'n/a' : `${Math.round(n * 100)}%`);
const lines = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const kTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function tileValues(m: Metrics | undefined): Record<MetricKey, { v: string; s: string }> {
  const sp = m?.specificity;
  const trend = sp?.trend == null ? '' : sp.trend > 0.05 ? ` ▲${sp.trend.toFixed(1)}` : sp.trend < -0.05 ? ` ▼${Math.abs(sp.trend).toFixed(1)}` : ' ◆';
  return {
    population: { v: pct(m?.coverage ?? null), s: m ? `${lines(m.understood)}/${m.changed} lines` : 'coverage' },
    treasury: { v: m ? usd(m.cost) : '$0.0000', s: 'prompting, est.' },
    efficiency: { v: m?.costPerUnderstood == null ? 'n/a' : usd(m.costPerUnderstood), s: 'per understood line' },
    approval: { v: sp?.mean == null ? 'n/a' : `${sp.mean.toFixed(1)}/5`, s: `specificity${trend}` },
    pollution: { v: m ? `${lines(m.debt)}` : '0', s: 'debt lines' },
  };
}

function seriesFor(k: MetricKey, m: Metrics): (number | null)[] {
  return m.series.map((r) =>
    k === 'population' ? (r.coverage === null ? null : r.coverage * 100) : k === 'treasury' ? r.cost : k === 'efficiency' ? r.costPerUnderstood : k === 'approval' ? r.specificity : r.debt,
  );
}

function sparkline(vals: (number | null)[], label: string): string {
  const W = 260, H = 54, pad = 4;
  const pts = vals.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null && Number.isFinite(p.v));
  if (!pts.length) return `<p class="muted small">No data yet.</p>`;
  const lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v));
  const n = Math.max(1, vals.length - 1);
  const X = (i: number) => pad + (i / n) * (W - 2 * pad);
  const Y = (v: number) => (hi === lo ? H / 2 : H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad));
  const d = pts.map((p, k) => `${k ? 'L' : 'M'}${X(p.i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  const dots = pts.map((p) => `<circle cx="${X(p.i).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="1.8"/>`).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"><path d="${d}"/>${dots}<circle class="last" cx="${X(last.i).toFixed(1)}" cy="${Y(last.v).toFixed(1)}" r="3"/></svg>
    <div class="spark-axis"><span>msg ${vals.length ? 1 : 0}</span><span>per message</span><span>msg ${vals.length}</span></div>`;
}

function bar(frac: number, good = true): string {
  const f = Math.max(0, Math.min(1, frac));
  return `<span class="bar ${good ? '' : 'bad'}"><i style="width:${(f * 100).toFixed(0)}%"></i></span>`;
}

function extra(k: MetricKey, m: Metrics, s: Session): string {
  switch (k) {
    case 'population': {
      const done = m.files.filter((f) => f.understood >= f.lines - 1e-9).length;
      return `<h3>Understood files: ${done} of ${m.files.length}</h3>
        <ul class="rows">${m.files.map((f) => `<li><code>${esc(f.file)}</code>${bar(f.lines ? f.understood / f.lines : 0)}<span>${lines(f.understood)}/${f.lines}</span></li>`).join('') || '<li class="muted">No AI-changed code yet.</li>'}</ul>`;
    }
    case 'treasury': {
      const rows = Object.entries(m.budget);
      return `<h3>Budget by call</h3>
        <table class="budget"><thead><tr><th scope="col">Call</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Cost (est.)</th></tr></thead><tbody>
        ${rows.map(([r, b]) => `<tr><td>${esc(r)}</td><td>${kTok(b.in)}</td><td>${kTok(b.out)}</td><td>${usd(b.cost)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No prompting calls logged yet.</td></tr>'}
        </tbody><tfoot><tr><td>Total</td><td>${kTok(rows.reduce((a, [, b]) => a + b.in, 0))}</td><td>${kTok(rows.reduce((a, [, b]) => a + b.out, 0))}</td><td>${usd(m.cost)}</td></tr></tfoot></table>
        <p class="muted small">Teaching calls (walkthrough, Mayor) are Groundwork's cost and are not counted. Prices are estimates.</p>`;
    }
    case 'efficiency': {
      const names = ['Dirt tracks', 'Paved roads', 'Paved roads + power lines'];
      return `<h3>Roads: ${names[m.roadTier]}</h3>
        <p class="small">Power lines at ≤ ${usd(THRESHOLDS.roadPowerLines)} per understood line, paved at ≤ ${usd(THRESHOLDS.roadPaved)}.</p>`;
    }
    case 'approval':
      return `<h3>How often your last ${m.specificity.n} messages had each part</h3>
        <ul class="rows">${(Object.keys(FEATURE_TEXT) as SpecFeature[]).map((f) => `<li><span class="feat">${esc(FEATURE_TEXT[f].name)}</span>${bar(1 - m.specificity.missing[f], m.specificity.missing[f] < THRESHOLDS.usuallyMissed)}<span>${pct(m.specificity.n ? 1 - m.specificity.missing[f] : null)}</span></li>`).join('')}</ul>`;
    case 'pollution': {
      const fires = s.city.filter((b) => b.onFire).length;
      const scaff = s.city.filter((b) => b.scaffolding).length;
      const ds = Object.entries(m.districts).filter(([, d]) => d.lines > 0);
      return `<h3>On fire: ${fires} · Scaffolding: ${scaff}</h3>
        <ul class="rows">${ds.map(([d, v]) => `<li><span class="feat">${esc(d === '(root)' ? 'Town square' : d + '/')}</span>${bar(v.lines ? v.debt / v.lines : 0, false)}<span>${lines(v.debt)} lines</span></li>`).join('') || '<li class="muted">No smog: no unchecked AI code.</li>'}</ul>`;
    }
  }
}

function renderDetail() {
  if (!openKey || !metrics || !session) {
    detail.hidden = true;
    return;
  }
  const k = openKey, m = metrics, d = DEFINITIONS[k];
  const moved = m.moved[k].slice(-8).reverse();
  const tips = m.tips.filter((t) => t.metric === k);
  const val = tileValues(m)[k];
  detail.innerHTML = `
    <div class="dh"><span class="ic ic-${k}">${ICONS[k]}</span><h2 id="detailTitle">${d.tile}: ${esc(d.title)}</h2>
      <button class="close" id="detailClose" aria-label="Close ${d.tile} details">×</button></div>
    <p class="big${document.getElementById(`tile-${k}`)!.classList.contains('warn') ? ' warn' : ''}">${esc(val.v)} <span class="muted">${esc(val.s)}</span></p>
    <p class="def">${esc(d.text)}</p>
    ${sparkline(seriesFor(k, m), `${d.title} per message`)}
    ${extra(k, m, session)}
    <h3>What moved it this session</h3>
    <ul class="moved">${moved.map((mv) => `<li><span class="turn">msg ${mv.turn}</span>${mv.delta ? `<b class="${mv.good === false ? 'bad' : mv.good ? 'good' : ''}">${esc(mv.delta)}</b>` : ''} ${esc(mv.text)}</li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul>
    ${tips.length ? `<h3>Tips</h3>${tips.map((t) => `<div class="tipcard"><b>${esc(t.title)}</b><p>${esc(t.body)}</p>${t.example ? `<p class="small muted">Your last message, rewritten:</p><pre>${esc(t.example)}</pre>` : ''}${t.action ? `<button class="act" data-act="${t.action.message}">${esc(t.action.label)}</button>` : ''}</div>`).join('')}` : ''}`;
  detail.hidden = false;
  document.getElementById('detailClose')!.addEventListener('click', () => closeDetail(true));
  detail.querySelectorAll<HTMLButtonElement>('button.act').forEach((b) => b.addEventListener('click', () => send({ type: b.dataset.act as 'saveNotes' | 'startLesson' })));
}

function openDetail(k: MetricKey) {
  openKey = openKey === k ? undefined : k;
  for (const key of KEYS) {
    const el = document.getElementById(`tile-${key}`)!;
    el.setAttribute('aria-expanded', String(key === openKey));
    el.classList.toggle('on', key === openKey);
  }
  renderDetail();
  if (openKey) document.getElementById('detailClose')?.focus();
}
function closeDetail(refocus: boolean) {
  const k = openKey;
  if (!k) return;
  openDetail(k); // toggles closed
  if (refocus) document.getElementById(`tile-${k}`)!.focus();
}
for (const k of KEYS) document.getElementById(`tile-${k}`)!.addEventListener('click', () => openDetail(k));
document.getElementById('tiles')!.addEventListener('keydown', (e) => {
  const i = KEYS.findIndex((k) => document.activeElement?.id === `tile-${k}`);
  if (i < 0 || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const next = (i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : KEYS.length - 1)) % KEYS.length;
  document.getElementById(`tile-${KEYS[next]}`)!.focus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openKey) {
    e.preventDefault();
    closeDetail(true);
  }
});

function render(s: Session) {
  session = s;
  metrics = s.metrics;
  const now = performance.now();
  for (const b of s.city) if (!born.has(b.id)) born.set(b.id, now);
  buildings = [...s.city].sort((a, b) => a.turn - b.turn);
  const n = buildings.length;

  document.getElementById('tbTurn')!.textContent = `Message ${s.turns}`;
  document.getElementById('tbPoints')!.textContent = `★ ${s.points}`;
  document.getElementById('tbStreak')!.textContent = `Streak ${s.streak ?? 0}`;
  document.getElementById('tbMode')!.textContent = `${n} ${n === 1 ? 'building' : 'buildings'} · ${s.mode}`;
  const vals = tileValues(metrics);
  for (const k of KEYS) {
    document.getElementById(`tv-${k}`)!.textContent = vals[k].v;
    document.getElementById(`ts-${k}`)!.textContent = vals[k].s;
    document.getElementById(`tile-${k}`)!.setAttribute('aria-label', `${DEFINITIONS[k].tile}: ${vals[k].v}, ${vals[k].s}. Show details`);
    document.getElementById(`tb-${k}`)!.hidden = !metrics?.tips.some((t) => t.metric === k);
  }
  document.getElementById('tile-approval')!.classList.toggle('warn', !!metrics?.approvalLow);
  document.getElementById('tile-pollution')!.classList.toggle('warn', (metrics?.debt ?? 0) > 0);

  document.getElementById('feed')!.innerHTML = s.feed
    .slice(-12)
    .reverse()
    .map((f) => (f.news ? `<li class="news">${esc(f.text)}</li>` : `<li><b>${f.points ? `+${f.points}` : '!'}</b> ${esc(f.text)}</li>`))
    .join('');
  document.getElementById('empty')!.hidden = n > 0;
  canvas.setAttribute('aria-label', `Your town: ${n} buildings. Coverage ${vals.population.v}, debt ${vals.pollution.v} lines.`);
  renderDetail();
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
  const what = b.onFire
    ? 'On fire: a skipped question. Answer the next one right to put it out.'
    : b.scaffolding
      ? `${NICE[b.kind]} · Scaffolding: AI code nobody has checked yet`
      : `${NICE[b.kind]} · ${SIZE_TEXT[b.size]}`;
  const cov = b.coverage === undefined ? '' : ` · ${Math.round(b.coverage * 100)}% understood`;
  tip.innerHTML = `<b>${esc(b.label)}</b><span>${what}${cov} · message ${b.turn}</span>${b.story ? `<p>${esc(b.story)}</p>` : ''}`;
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
