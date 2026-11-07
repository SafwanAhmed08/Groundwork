// Everything the user sees inside the code editor.
//   focus  gold bar + tint on the lines a step talks about
//   dim    everything else in that file fades
//   trace  a highlight that walks the lines in the order the code runs
//   pins   numbered gutter icons that match the numbered sentences in the panel
//   follow each follow-up question's answer in its own colour
//   flash  blue highlight while hovering a sentence in the panel
import * as vscode from 'vscode';
import type { Anchor, FollowUp, Walk } from '../shared/types';
import { relPath, toUri } from '../context/files';

const GOLD = 'rgba(244, 183, 64, 0.95)';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Plan = {
  focus: vscode.Range[];
  pins: Map<number, number>; // pin number → 0-based line
  follow: Map<string, vscode.Range[]>; // colour → ranges
  hints: { line: number; text: string }[];
};

const toRange = (a: Anchor) => new vscode.Range(a.start - 1, 0, a.end - 1, 0);
const lineRange = (line0: number) => new vscode.Range(line0, 0, line0, 0);

function pinSvg(n: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#f4b740"/><text x="8" y="11.5" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="10" font-weight="700" fill="#1d1606">${n}</text></svg>`;
}

export class EditorEffects implements vscode.Disposable {
  private readonly focusT = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(244, 183, 64, 0.10)',
    borderColor: GOLD,
    borderStyle: 'solid',
    borderWidth: '0 0 0 3px',
    overviewRulerColor: GOLD,
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  private readonly dimT = vscode.window.createTextEditorDecorationType({ opacity: '0.55' });
  private readonly traceT = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(244, 183, 64, 0.34)',
  });
  private readonly flashT = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(130, 170, 255, 0.22)',
    borderColor: 'rgba(130, 170, 255, 0.95)',
    borderStyle: 'solid',
    borderWidth: '0 0 0 3px',
  });
  private readonly hintT = vscode.window.createTextEditorDecorationType({
    after: { color: GOLD, fontStyle: 'italic', margin: '0 0 0 3ch' },
  });
  private pinTs: vscode.TextEditorDecorationType[] = [];
  private readonly followTs = new Map<string, vscode.TextEditorDecorationType>();
  private readonly plans = new Map<string, Plan>();
  private token = 0;
  private flashToken = 0;
  /** Lines the agent changed this turn, per file (green). */
  private readonly edits = new Map<string, vscode.Range[]>();
  private readonly editT = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(80, 200, 120, 0.16)',
    borderColor: 'rgba(80, 200, 120, 0.9)',
    borderStyle: 'solid',
    borderWidth: '0 0 0 3px',
    overviewRulerColor: 'rgba(80, 200, 120, 0.9)',
    overviewRulerLane: vscode.OverviewRulerLane.Center,
  });
  /** The step being looked at right now: lit in gold with a label, until the next step. */
  private spot?: { anchor: Anchor; label: string };
  private readonly subs: vscode.Disposable[] = [];

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  async init(): Promise<void> {
    const dir = vscode.Uri.joinPath(this.ctx.globalStorageUri, 'pins');
    await vscode.workspace.fs.createDirectory(dir);
    for (let n = 1; n <= 9; n++) {
      const file = vscode.Uri.joinPath(dir, `${n}.svg`);
      await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(pinSvg(n)));
      this.pinTs.push(vscode.window.createTextEditorDecorationType({ gutterIconPath: file, gutterIconSize: 'contain' }));
    }
    this.subs.push(vscode.window.onDidChangeVisibleTextEditors(() => this.renderAll()));
  }

  /** Show a step: animate the trace, then leave focus + dim + pins in place. */
  async showStep(step: Walk, animate = true): Promise<void> {
    const token = ++this.token;
    this.plans.clear();
    this.spot = undefined;
    for (const seg of step.segments) {
      if (!seg.anchor) continue;
      const p = this.plan(seg.anchor.file);
      p.focus.push(toRange(seg.anchor));
      if (seg.pin && seg.pin <= 9) p.pins.set(seg.pin, seg.anchor.start - 1);
    }

    const path = step.trace.length ? step.trace : step.segments.flatMap((s) => (s.anchor ? [s.anchor] : []));
    if (animate) await this.trace(path, token);
    if (token !== this.token) return;
    const first = path[0];
    if (first) await this.reveal(first);
    this.renderAll();
  }

  /** Walk a highlight through the code, line by line, jumping between files as needed. */
  private async trace(path: Anchor[], token: number): Promise<void> {
    for (const a of path) {
      if (token !== this.token) return;
      const ed = await this.reveal(a);
      if (!ed) continue;
      this.render(ed);
      const lines = a.end - a.start + 1;
      if (lines <= 12) {
        for (let l = a.start; l <= a.end; l++) {
          if (token !== this.token) return;
          ed.setDecorations(this.traceT, [lineRange(l - 1)]);
          await sleep(120);
        }
      } else {
        ed.setDecorations(this.traceT, [toRange(a)]);
        await sleep(650);
      }
      ed.setDecorations(this.traceT, []);
    }
  }

  async reveal(a: Anchor): Promise<vscode.TextEditor | undefined> {
    try {
      const doc = await vscode.workspace.openTextDocument(toUri(a.file));
      const ed = await vscode.window.showTextDocument(doc, {
        preserveFocus: true,
        preview: false,
        viewColumn: vscode.ViewColumn.One,
      });
      ed.revealRange(toRange(a), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      return ed;
    } catch {
      return undefined;
    }
  }

  /** Light up one step: jump to it, sweep down its lines, and leave it lit with a label until the next step. */
  async spotlight(a: Anchor, label: string): Promise<void> {
    const token = ++this.token; // stops a running trace
    this.spot = undefined;
    const ed = await this.reveal(a);
    if (!ed || token !== this.token) return;
    this.renderAll();
    if (a.end - a.start <= 12) {
      for (let l = a.start; l <= a.end; l++) {
        if (token !== this.token) return;
        ed.setDecorations(this.traceT, [new vscode.Range(a.start - 1, 0, l - 1, 0)]);
        await sleep(70);
      }
    }
    if (token !== this.token) return;
    this.spot = { anchor: a, label: label.length > 70 ? `${label.slice(0, 67)}…` : label };
    this.renderAll();
  }

  /**
   * Blue highlight from the panel. Hover (open: false) lasts while hovering; a click (open: true) opens the file
   * and the highlight fades after a few seconds, so nothing stays lit permanently.
   */
  async flash(a: Anchor | undefined, open = false): Promise<void> {
    const token = ++this.flashToken;
    for (const ed of vscode.window.visibleTextEditors) ed.setDecorations(this.flashT, []);
    if (!a) return;
    let ed = vscode.window.visibleTextEditors.find((e) => relPath(e.document.uri) === a.file);
    if (!ed && open) ed = await this.reveal(a);
    if (!ed) return;
    ed.revealRange(toRange(a), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    ed.setDecorations(this.flashT, [toRange(a)]);
    if (open) {
      setTimeout(() => {
        if (token === this.flashToken) for (const e of vscode.window.visibleTextEditors) e.setDecorations(this.flashT, []);
      }, 2500);
    }
  }

  /** Follow the agent while it edits: open the file (without stealing focus) and mark the lines it wrote in green. */
  async showEdit(file: string, start: number, end: number): Promise<void> {
    const a: Anchor = { file, start, end };
    const list = this.edits.get(file) ?? [];
    list.push(toRange(a));
    this.edits.set(file, list);
    await this.reveal(a);
    this.renderAll();
  }

  clearEdits(): void {
    this.edits.clear();
    this.renderAll();
  }

  async showFollowUp(f: FollowUp): Promise<void> {
    this.addFollowUp(f);
    const first = f.answer.find((s) => s.anchor)?.anchor ?? f.selection;
    if (first) await this.reveal(first);
    this.renderAll();
  }

  clear(): void {
    this.token++;
    this.plans.clear();
    this.spot = undefined;
    this.renderAll();
  }

  private addFollowUp(f: FollowUp): void {
    if (f.pending) return;
    const anchors = f.answer.flatMap((s) => (s.anchor ? [s.anchor] : []));
    if (f.selection) anchors.push(f.selection);
    for (const a of anchors) {
      const p = this.plan(a.file);
      const list = p.follow.get(f.color) ?? [];
      list.push(toRange(a));
      p.follow.set(f.color, list);
    }
  }

  private plan(file: string): Plan {
    let p = this.plans.get(file);
    if (!p) {
      p = { focus: [], pins: new Map(), follow: new Map(), hints: [] };
      this.plans.set(file, p);
    }
    return p;
  }

  private followType(color: string): vscode.TextEditorDecorationType {
    let t = this.followTs.get(color);
    if (!t) {
      t = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: `${color}26`,
        borderColor: color,
        borderStyle: 'solid',
        borderWidth: '0 3px 0 0',
        overviewRulerColor: color,
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      });
      this.followTs.set(color, t);
    }
    return t;
  }

  renderAll(): void {
    for (const ed of vscode.window.visibleTextEditors) this.render(ed);
  }

  private render(ed: vscode.TextEditor): void {
    const file = relPath(ed.document.uri);
    const p = this.plans.get(file);
    const spot = this.spot?.anchor.file === file ? this.spot : undefined;
    ed.setDecorations(this.traceT, spot ? [toRange(spot.anchor)] : []);
    ed.setDecorations(this.editT, this.edits.get(file) ?? []);
    ed.setDecorations(this.focusT, p?.focus ?? []);
    ed.setDecorations(this.dimT, p && p.focus.length ? this.complement(ed.document, p.focus) : []);
    this.pinTs.forEach((t, i) => {
      const line = p?.pins.get(i + 1);
      ed.setDecorations(t, line === undefined ? [] : [lineRange(line)]);
    });
    for (const [color, t] of this.followTs) ed.setDecorations(t, p?.follow.get(color) ?? []);
    if (p) for (const color of p.follow.keys()) ed.setDecorations(this.followType(color), p.follow.get(color) ?? []);
    const hints = [...(p?.hints ?? []), ...(spot ? [{ line: spot.anchor.start - 1, text: `← ${spot.label}` }] : [])];
    // `after` text goes at the END of the line, never in front of the code.
    const lineEnd = (line: number) => {
      const end = ed.document.lineAt(Math.min(line, ed.document.lineCount - 1)).range.end;
      return new vscode.Range(end, end);
    };
    ed.setDecorations(
      this.hintT,
      hints.map((h) => ({ range: lineEnd(h.line), renderOptions: { after: { contentText: h.text } } })),
    );
  }

  /** Every line not covered by `focus`, as ranges. */
  private complement(doc: vscode.TextDocument, focus: vscode.Range[]): vscode.Range[] {
    const keep = new Set<number>();
    for (const r of focus) for (let l = r.start.line; l <= r.end.line; l++) keep.add(l);
    const out: vscode.Range[] = [];
    let start = -1;
    for (let l = 0; l <= doc.lineCount; l++) {
      const dim = l < doc.lineCount && !keep.has(l);
      if (dim && start < 0) start = l;
      if (!dim && start >= 0) {
        out.push(new vscode.Range(start, 0, l - 1, doc.lineAt(l - 1).text.length));
        start = -1;
      }
    }
    return out;
  }

  dispose(): void {
    for (const t of [this.focusT, this.dimT, this.traceT, this.flashT, this.hintT, this.editT, ...this.pinTs, ...this.followTs.values()]) t.dispose();
    for (const s of this.subs) s.dispose();
  }
}
