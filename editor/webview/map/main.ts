// The code map: a flowchart of the code the agent has explored (codemap.json from agent_core/cartographer.py).
// Each file is a box listing its functions; arrows show calls, callers on the left, what they call on the right.
// Gold = the current walkthrough step, amber = code the agent changed. Click a function to open it.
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
const TOP = 16;
const LEFT = 16;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const app = document.getElementById('app')!;
app.innerHTML = `
  <header class="head">
    <span class="title">Code map</span>
    <span class="hint">Callers on the left, what they call on the right. <b class="k cur">Gold</b> is the current step,
      <b class="k chg">amber</b> was changed. Click a function to open it.</span>
  </header>
  <div class="canvas" id="canvas"></div>`;
const canvas = document.getElementById('canvas')!;

type RowPos = { file: string; name: string; start: number; end: number; x: number; y: number };

/** Callers get lower columns than what they call. Cycles are capped, so this always finishes. */
function columns(files: string[], edges: [string, string][]): Map<string, number> {
  const col = new Map(files.map((f) => [f, 0]));
  for (let pass = 0; pass < files.length; pass++) {
    let moved = false;
    for (const [a, b] of edges) {
      const next = Math.min((col.get(a) ?? 0) + 1, files.length - 1);
      if (a !== b && (col.get(b) ?? 0) < next) {
        col.set(b, next);
        moved = true;
      }
    }
    if (!moved) break;
  }
  // Squash empty columns so the map stays compact.
  const used = [...new Set(col.values())].sort((x, y) => x - y);
  return new Map([...col].map(([f, c]) => [f, used.indexOf(c)]));
}

function render(s: Session): void {
  const map: CodeMap = s.codemap ?? { files: {}, edges: [] };
  const files = Object.keys(map.files).filter((f) => (map.files[f].functions ?? []).length > 0).sort();
  if (!files.length) {
    canvas.innerHTML = `<div class="empty">The map fills in as Groundwork explores your code. Ask a question to start.</div>`;
    return;
  }

  const split = (key: string) => {
    const i = key.lastIndexOf(':');
    return { file: key.slice(0, i), name: key.slice(i + 1) };
  };
  const fileEdges: [string, string][] = map.edges.map((e) => [split(e.from).file, split(e.to).file]);
  const col = columns(files, fileEdges);

  const steps = s.walkthrough?.steps ?? [];
  const cur = steps[s.currentStep]?.anchor;
  const overlaps = (file: string, a: number, b: number, an?: { file: string; start: number; end: number }) =>
    !!an && an.file === file && a <= an.end && b >= an.start;

  const rows = new Map<string, RowPos>();
  const heights = new Map<number, number>();
  let width = 0;
  let height = 0;
  const boxes: string[] = [];

  for (const file of files) {
    const c = col.get(file) ?? 0;
    const x = LEFT + c * (BOX_W + GAP_X);
    const y = heights.get(c) ?? TOP;
    const info = map.files[file];
    const fns = [...info.functions].sort((a, b) => a.start - b.start);
    const shown = fns.slice(0, MAX_ROWS);
    const h = HEAD + shown.length * ROW + (fns.length > MAX_ROWS ? ROW : 0) + 8;
    heights.set(c, y + h + GAP_Y);
    width = Math.max(width, x + BOX_W + LEFT);
    height = Math.max(height, y + h + TOP);

    const changed = (info.changed ?? 0) > 0;
    const stepHere = steps.findIndex((st) => st.anchor.file === file);
    const rowsSvg = shown
      .map((fn, i) => {
        const ry = y + HEAD + i * ROW;
        const key = `${file}:${fn.name}`;
        rows.set(key, { file, name: fn.name, start: fn.start, end: fn.end, x, y: ry + ROW / 2 });
        const isCur = overlaps(file, fn.start, fn.end, cur);
        const stepNo = steps.findIndex((st) => overlaps(file, fn.start, fn.end, st.anchor));
        const cls = ['fn', isCur ? 'cur' : stepNo >= 0 ? 'step' : ''].join(' ');
        return `<g class="${cls}" data-key="${esc(key)}" data-ref="${esc(`${file}:${fn.start}-${fn.end}`)}">
          <rect x="${x + 4}" y="${ry + 1}" width="${BOX_W - 8}" height="${ROW - 2}" rx="4"/>
          <text x="${x + 12}" y="${ry + 15}">${fn.kind === 'class' ? '◇ ' : ''}${esc(fn.name)}</text>
          ${stepNo >= 0 ? `<circle cx="${x + BOX_W - 18}" cy="${ry + ROW / 2}" r="8" class="badge"/><text class="badge-t" x="${x + BOX_W - 18}" y="${ry + 15}">${stepNo + 1}</text>` : ''}
        </g>`;
      })
      .join('');
    const more = fns.length > MAX_ROWS ? `<text class="more" x="${x + 12}" y="${y + HEAD + shown.length * ROW + 15}">+${fns.length - MAX_ROWS} more</text>` : '';
    boxes.push(`<g class="file ${changed ? 'changed' : ''} ${stepHere >= 0 ? 'has-step' : ''}">
      <rect class="box" x="${x}" y="${y}" width="${BOX_W}" height="${h}" rx="8"/>
      <text class="fname" x="${x + 12}" y="${y + 21}">${esc(file)}</text>
      <text class="visits" x="${x + BOX_W - 12}" y="${y + 21}">${changed ? 'changed · ' : ''}${info.visits}×</text>
      ${rowsSvg}${more}
    </g>`);
  }

  const edgeSvg = map.edges
    .map((e) => {
      const a = rows.get(e.from);
      const b = rows.get(e.to);
      if (!a || !b || a === b) return '';
      const x1 = a.x + BOX_W;
      const x2 = b.x;
      let d: string;
      if (x2 > x1) {
        const mid = (x1 + x2) / 2;
        d = `M${x1} ${a.y} C${mid} ${a.y} ${mid} ${b.y} ${x2 - 2} ${b.y}`;
      } else {
        // Same or earlier column: loop out to the right and come back in.
        const out = Math.max(x1, b.x + BOX_W) + 36;
        d = `M${x1} ${a.y} C${out} ${a.y} ${out} ${b.y} ${b.x + BOX_W} ${b.y}`;
      }
      return `<path class="edge" data-from="${esc(e.from)}" data-to="${esc(e.to)}" d="${d}" marker-end="url(#arrow)"/>`;
    })
    .join('');

  canvas.innerHTML = `<svg width="${width + 60}" height="${height}" viewBox="0 0 ${width + 60} ${height}" role="img" aria-label="Code map">
    <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" class="arrowhead"/></marker></defs>
    <g class="edges">${edgeSvg}</g>${boxes.join('')}</svg>`;
}

canvas.addEventListener('click', (e) => {
  const g = (e.target as Element).closest<SVGGElement>('g.fn');
  if (g?.dataset.ref) send({ type: 'openRef', ref: g.dataset.ref });
});
canvas.addEventListener('mouseover', (e) => {
  const g = (e.target as Element).closest<SVGGElement>('g.fn');
  const key = g?.dataset.key;
  canvas.querySelectorAll('path.edge').forEach((p) => {
    const el = p as SVGPathElement;
    el.classList.toggle('lit', !!key && (el.dataset.from === key || el.dataset.to === key));
  });
});

window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  if (e.data.type === 'state') render(e.data.session);
});
send({ type: 'ready' });
