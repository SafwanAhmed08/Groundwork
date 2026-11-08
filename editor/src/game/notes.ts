// "Save session notes": a markdown summary to start a fresh chat from (files, decisions, open questions).
// Pure function of the side files; the controller asks the user where to save it (never inside the workspace).
import type { AgentEvent, HistoryTurn, Metrics } from '../shared/types';
import { promptFor } from './metrics';

const oneLine = (s: string, n = 140) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

export function sessionNotes(events: AgentEvent[], history: HistoryTurn[], m: Metrics | undefined, opts: { project: string; date: string; pendingQuestion?: string }): string {
  const turns = events.filter((e) => e.kind === 'turn').sort((a, b) => a.turn - b.turn);
  const changed = new Map<string, number>();
  const read = new Set<string>();
  for (const e of turns) {
    for (const f of e.files_read) read.add(f);
    for (const f of e.files_changed) changed.set(f, (changed.get(f) ?? 0) + 0);
    for (const [f, n] of Object.entries(e.ai_lines_changed ?? {})) changed.set(f, (changed.get(f) ?? 0) + n.added + n.removed);
  }
  const understood = new Map((m?.files ?? []).map((f) => [f.file, f]));

  const out: string[] = [];
  out.push(`# Groundwork session notes: ${opts.project}`, '', `${opts.date} · ${turns.length} messages`, '');
  out.push('Paste or attach this file at the start of a new chat to bring the context with you.', '');

  out.push('## Files', '');
  if (changed.size) {
    out.push('Changed by the AI:', '');
    for (const [f, n] of changed) {
      const u = understood.get(f);
      const state = u ? (u.understood >= u.lines - 1e-9 ? 'understood' : u.understood > 0 ? 'partly understood' : 'not yet checked') : '';
      out.push(`- \`${f}\`${n ? ` (${n} lines)` : ''}${state ? `, ${state}` : ''}`);
    }
    out.push('');
  }
  const onlyRead = [...read].filter((f) => !changed.has(f));
  if (onlyRead.length) out.push('Looked at:', '', ...onlyRead.map((f) => `- \`${f}\``), '');
  if (!changed.size && !onlyRead.length) out.push('(none)', '');

  out.push('## Decisions', '');
  for (const e of turns) {
    const ask = oneLine(promptFor(e.turn, turns, history)) || `message ${e.turn}`;
    const last = e.tests[e.tests.length - 1];
    const did = e.files_changed.length ? `changed ${e.files_changed.map((f) => `\`${f}\``).join(', ')}` : 'no code changed';
    const tests = last ? `; tests: ${last.ok ? 'pass' : 'fail'} (${oneLine(last.summary, 80)})` : '';
    const refused = e.refused.length ? `; left ${e.refused.map((f) => `\`${f}\``).join(', ')} untouched as asked` : '';
    out.push(`- **${e.turn}.** ${ask} → ${did}${tests}${refused}`);
  }
  if (!turns.length) out.push('(none)');
  out.push('');

  out.push('## Open questions', '');
  const open: string[] = [];
  if (opts.pendingQuestion) open.push(`Unanswered check: ${oneLine(opts.pendingQuestion, 200)}`);
  turns.forEach((e, i) => {
    const next = turns[i + 1];
    if (e.asked_question && next && (next.previous_check === 'wrong' || next.previous_check === 'not_answered')) {
      const q = history[history.length - (turns.length - i)]?.reply.trim().split(/(?<=[.!?])\s+|\n+/).pop();
      if (q?.endsWith('?')) open.push(`${next.previous_check === 'wrong' ? 'Got wrong' : 'Not answered'}: ${oneLine(q, 200)}`);
    }
  });
  const lastTests = turns.at(-1)?.tests.at(-1);
  if (lastTests && !lastTests.ok) open.push(`Tests still failing: ${oneLine(lastTests.summary, 120)}`);
  for (const f of m?.files ?? []) if (f.lines - f.understood > 0) open.push(`Not yet understood: \`${f.file}\` (${Math.round(f.lines - f.understood)} AI lines)`);
  out.push(...(open.length ? open.map((o) => `- ${o}`) : ['(none)']), '');

  if (m) {
    const pct = m.coverage === null ? 'n/a' : `${Math.round(m.coverage * 100)}%`;
    out.push('## Numbers', '');
    out.push(`- Coverage: ${pct} (${round(m.understood)} of ${m.changed} AI lines understood)`);
    out.push(`- Prompting cost (est.): $${m.cost.toFixed(4)}`);
    out.push(`- Prompt specificity: ${m.specificity.mean === null ? 'n/a' : m.specificity.mean.toFixed(1)}/5`);
    out.push('');
  }
  return out.join('\n');
}

const round = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
