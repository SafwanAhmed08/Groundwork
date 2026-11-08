// Owner: B. Turns files into numbered code for prompts, and checks the line ranges Claude sends back.
import type { Anchor } from '../shared/types';
import { readText } from './files';

/** "  12| const x = 1" — Claude cites these numbers back to us. */
export function numbered(text: string, from = 1, to?: number): string {
  const lines = text.split(/\r?\n/);
  const end = Math.min(to ?? lines.length, lines.length);
  const width = String(end).length;
  const out: string[] = [];
  for (let i = Math.max(1, from); i <= end; i++) out.push(`${String(i).padStart(width)}| ${lines[i - 1]}`);
  return out.join('\n');
}

/** Whole file when short; otherwise windows around the given ranges. */
export function fileBlock(path: string, text: string, ranges: [number, number][] = []): string {
  const total = text.split(/\r?\n/).length;
  if (total <= 300 || ranges.length === 0) return `=== ${path} ===\n${numbered(text)}`;
  const windows = ranges
    .map(([s, e]) => [Math.max(1, s - 30), Math.min(total, e + 30)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w[0] <= last[1] + 1) last[1] = Math.max(last[1], w[1]);
    else merged.push([...w]);
  }
  return `=== ${path} (excerpts) ===\n` + merged.map(([s, e]) => numbered(text, s, e)).join('\n   ...\n');
}

/** Numbered code for every file the anchors touch. */
export async function codeFor(anchors: Anchor[]): Promise<string> {
  const byFile = new Map<string, [number, number][]>();
  for (const a of anchors) {
    const list = byFile.get(a.file) ?? [];
    list.push([a.start, a.end]);
    byFile.set(a.file, list);
  }
  const blocks: string[] = [];
  for (const [file, ranges] of byFile) {
    const text = await readText(file);
    if (text !== undefined) blocks.push(fileBlock(file, text, ranges));
  }
  return blocks.join('\n\n');
}

type LooseAnchor = { file: string; start: number; end: number; symbol?: string | null };

/**
 * Makes sure an anchor from Claude points at real lines: the file exists, the lines are in range,
 * and if a symbol is named, the range contains it (otherwise we move the range to where the symbol is).
 */
export async function validateAnchor(a: LooseAnchor | null | undefined): Promise<Anchor | undefined> {
  if (!a?.file || !Number.isFinite(a.start) || !Number.isFinite(a.end)) return undefined;
  const file = a.file.replace(/\\/g, '/').replace(/^\.\//, '');
  const text = await readText(file);
  if (text === undefined) return undefined;
  const lines = text.split(/\r?\n/);
  const n = lines.length;
  let start = Math.max(1, Math.min(Math.round(a.start), n));
  let end = Math.max(1, Math.min(Math.round(a.end), n));
  if (end < start) [start, end] = [end, start];
  const symbol = a.symbol || undefined;
  if (symbol && !lines.slice(start - 1, end).some((l) => l.includes(symbol))) {
    const idx = lines.findIndex((l) => l.includes(symbol));
    if (idx >= 0) {
      const span = end - start;
      start = idx + 1;
      end = Math.min(n, start + span);
    }
  }
  return symbol ? { file, start, end, symbol } : { file, start, end };
}

export async function validateAll(list: (LooseAnchor | null | undefined)[]): Promise<Anchor[]> {
  const out: Anchor[] = [];
  for (const a of list) {
    const v = await validateAnchor(a);
    if (v) out.push(v);
  }
  return out;
}
