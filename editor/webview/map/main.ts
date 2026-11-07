// The code map: a flowchart of the code the agent has explored (codemap.json from agent_core/cartographer.py).
// Each file is a box listing its functions; arrows show calls. Wide windows read left → right, narrow side panels
// read top → bottom, so text never has to shrink. Gold = the current lesson step, amber = changed code.
import './map.css';
import type { CodeMap, Session } from '../../src/shared/types';
import type { ToExt, ToPanel } from '../../src/shared/messages';

const vscode = acquireVsCodeApi();
const send = (m: ToExt) => vscode.postMessage(m);

const BOX_W = 240;
const GAP_X = 96;
const HEAD = 34;
const ROW = 22;
const MAX_ROWS = 14;
const GAP_Y = 26;
const PAD = 16;
const NARROW = 720;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const app = document.getElementById('app')!;
app.innerHTML = `
  <header class="head">
    <span class="title">Code map</span>
    <span class="hint" id="hint"></span>
    <span class="zoom" role="group" aria-label="Zoom">
      <button data-zoom="out" title="Zoom out">−</button><button data-zoom="fit" title="Fit to window">Fit</button><button data-zoom="in" title="Zoom in">+</button>
    </span>
  </header>
  <div class="canvas" id="canvas"></div>`;
const canvas = document.getElementById('canvas')!;
const hint = document.getElementById('hint')!;

let last: Session | undefined;
/** undefined = automatic (readable size); a number = the user's zoom */
let zoom: number | undefined;
let fit = false;

type RowPos = { x: number; y: number };

/** Callers get lower ranks than what they call. Cycles are capped, so this always finishes. */
function ranks(files: string[], edges: [string, string][]): Map<string, number> {
  const rank = new Map(files.map((f) => [f, 0]));
  for (let pass = 0; pass < files.length; pass++) {
    let moved = false;
    for (const [a, b] of edges) {
      const next = Math.min((rank.get(a) ?? 0) + 1, files.length - 1);
      if (a !== b && rank.has(b) && (rank.get(b) ?? 0) < next) {
        rank.set(b, next);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const used = [...new Set(rank.values())].sort((x, y) => x - y);
  return new Map([...rank].map(([f, r]) => [f, used.indexOf(r)]));
}

function render(s: Session): void {
  last = s;
  const map: CodeMap = s.codemap ?? { files: {}, edges: [] };
  const files = Object.keys(map.files).filter((f) => (map.files[f].functions ?? []).length > 0).sort();
  const cw = Math.max(260, canvas.clientWidth - 8);
  const vertical = cw < NARROW;
  hint.innerHTML = vertical
    ? 'Callers above, what they call below. <b class="k cur">Gold</b> = current step, <b class="k chg">amber</b> = changed. Click to open.'
    : 'Callers on the left, what they call on the right. <b class="k cur">Gold</b> is the current step, <b class="k chg">amber</b> was changed. Click a function to open it.';
  if (!files.length) {
    canvas.innerHTML = `<div class="empty">The map fills in as Groundwork explores your code. Ask a question to start.</div>`;
    return;
  }

  const split = (key: string) => {
    const i = key.lastIndexOf(':');
    return { file: key.slice(0, i), name: key.slice(i + 1) };
  };
  const rank = ranks(files, map.edges.map((e) => [split(e.from).file, split(e.to).file]));
  const steps = s.lesson === 'active' ? (s.walkthrough?.steps ?? []) : [];
  const cur = steps[s.currentStep]?.anchor;
  const overlaps = (file: string, a: number, b: number, an?: { file: string; start: number; end: number }) =>
    !!an && an.file === file && a <= an.end && b >= an.start;

  const boxW = vertical ? Math.min(BOX_W + 40, cw - 2 * PAD) : BOX_W;
  const perLine = vertical ? Math.max(1, Math.floor((cw - PAD) / (boxW + 24))) : 1;
  const rows = new Map<string, RowPos>();
  const boxes: string[] = [];
  let width = 0;
  let height = 0;

  // Place boxes: by rank into columns (wide) or into bands that wrap across the width (narrow).
  const byRank = new Map<number, string[]>();
  for (const f of files) byRank.set(rank.get(f) ?? 0, [...(byRank.get(rank.get(f) ?? 0) ?? []), f]);
  const colY = new Map<number, number>();
  let bandY = PAD;
  for (const r of [...byRank.keys()].sort((a, b) => a - b)) {
    let lineH = 0;
    byRank.get(r)!.forEach((file, k) => {
      const info = map.files[file];
      const fns = [...info.functions].sort((a, b) => a.start - b.start);
      const shown = fns.slice(0, MAX_ROWS);
      const h = HEAD + shown.length * ROW + (fns.length > MAX_ROWS ? ROW : 0) + 8;
      let x: number;
      let y: number;
      if (vertical) {
        if (k > 0 && k % perLine === 0) {
          bandY += lineH + 16;
          lineH = 0;
        }
        x = PAD + (k % perLine) * (boxW + 24);
        y = bandY;
        lineH = Math.max(lineH, h);
      } else {
        x = PAD + r * (boxW + GAP_X);
        y = colY.get(r) ?? PAD;
        colY.set(r, y + h + GAP_Y);
      }
      width = Math.max(width, x + boxW + PAD + 40);
      height = Math.max(height, y + h + PAD);

      const changed = (info.changed ?? 0) > 0;
      const hasStep = steps.some((st) => st.anchor.file === file);
      const rowsSvg = shown
        .map((fn, i) => {
          const ry = y + HEAD + i * ROW;
          rows.set(`${file}:${fn.name}`, { x, y: ry + ROW / 2 });
          const stepNo = steps.findIndex((st) => overlaps(file, fn.start, fn.end, st.anchor));
          const cls = ['fn', overlaps(file, fn.start, fn.end, cur) ? 'cur' : stepNo >= 0 ? 'step' : ''].join(' ');
          return `<g class="${cls}" data-key="${esc(`${file}:${fn.name}`)}" data-ref="${esc(`${file}:${fn.start}-${fn.end}`)}">
            <rect x="${x + 4}" y="${ry + 1}" width="${boxW - 8}" height="${ROW - 2}" rx="4"/>
            <text x="${x + 12}" y="${ry + 15}">${fn.kind === 'class' ? '◇ ' : ''}${esc(fn.name)}</text>
            ${stepNo >= 0 ? `<circle cx="${x + boxW - 18}" cy="${ry + ROW / 2}" r="8" class="badge"/><text class="badge-t" x="${x + boxW - 18}" y="${ry + 15}">${stepNo + 1}</text>` : ''}
          </g>`;
        })
        .join('');
      const more = fns.length > MAX_ROWS ? `<text class="more" x="${x + 12}" y="${y + HEAD + shown.length * ROW + 15}">+${fns.length - MAX_ROWS} more</text>` : '';
      boxes.push(`<g class="file ${changed ? 'changed' : ''} ${hasStep ? 'has-step' : ''}">
        <rect class="box" x="${x}" y="${y}" width="${boxW}" height="${h}" rx="8"/>
        <text class="fname" x="${x + 12}" y="${y + 21}">${esc(file)}</text>
        <text class="visits" x="${x + boxW - 12}" y="${y + 21}">${changed ? 'changed · ' : ''}${info.visits}×</text>
        ${rowsSvg}${more}
      </g>`);
    });
    if (vertical) bandY += lineH + GAP_Y + 10;
  }

  const edgeSvg = map.edges
    .map((e) => {
      const a = rows.get(e.from);
      const b = rows.get(e.to);
      if (!a || !b || a === b) return '';
      let d: string;
      if (vertical) {
        // Down the right-hand side: out of the caller's row, into the callee's row.
        const x1 = a.x + boxW;
        const x2 = b.x + boxW;
        const out = Math.max(x1, x2) + 18 + Math.min(40, Math.abs(b.y - a.y) / 8);
        d = `M${x1} ${a.y} C${out} ${a.y} ${out} ${b.y} ${x2 + 2} ${b.y}`;
      } else if (b.x > a.x) {
        const x1 = a.x + boxW;
        const mid = (x1 + b.x) / 2;
        d = `M${x1} ${a.y} C${mid} ${a.y} ${mid} ${b.y} ${b.x - 2} ${b.y}`;
      } else {
        const x1 = a.x + boxW;
        const out = Math.max(x1, b.x + boxW) + 36;
        d = `M${x1} ${a.y} C${out} ${a.y} ${out} ${b.y} ${b.x + boxW} ${b.y}`;
      }
      return `<path class="edge" data-from="${esc(e.from)}" data-to="${esc(e.to)}" d="${d}" marker-end="url(#arrow)"/>`;
    })
    .join('');

  // Readable by default; Fit shrinks to the window only when asked.
  const fitScale = Math.min(1, cw / width);
  const scale = fit ? fitScale : (zoom ?? (vertical ? 1 : Math.max(0.85, fitScale)));
  canvas.innerHTML = `<svg width="${Math.round(width * scale)}" height="${Math.round(height * scale)}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Code map">
    <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" class="arrowhead"/></marker></defs>
    <g class="edges">${edgeSvg}</g>${boxes.join('')}</svg>`;
}

document.querySelector('.zoom')!.addEventListener('click', (e) => {
  const z = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.zoom;
  if (!z || !last) return;
  const svg = canvas.querySelector('svg');
  const current = svg ? svg.width.baseVal.value / svg.viewBox.baseVal.width : 1;
  fit = z === 'fit' ? !fit : false;
  if (z === 'in') zoom = Math.min(2, current * 1.2);
  if (z === 'out') zoom = Math.max(0.4, current / 1.2);
  if (z === 'fit') zoom = undefined;
  render(last);
});

canvas.addEventListener('click', (e) => {
  const g = (e.target as Element).closest<SVGGElement>('g.fn');
  if (g?.dataset.ref) send({ type: 'openRef', ref: g.dataset.ref });
});
canvas.addEventListener('mouseover', (e) => {
  const key = (e.target as Element).closest<SVGGElement>('g.fn')?.dataset.key;
  canvas.querySelectorAll('path.edge').forEach((p) => {
    const el = p as SVGPathElement;
    el.classList.toggle('lit', !!key && (el.dataset.from === key || el.dataset.to === key));
  });
});

let resizeTimer: ReturnType<typeof setTimeout> | undefined;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => last && render(last), 120);
});
window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  if (e.data.type === 'state') render(e.data.session);
});
send({ type: 'ready' });
