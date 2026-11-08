// Understanding vs cost. Pure functions of the side files (events.jsonl, history.json, editor_events.jsonl), so the
// numbers can be rebuilt any time and always agree with what happened. Exact definitions: docs/metrics.md (the
// DEFINITIONS strings below are checked against it by test/metrics.test.ts). Cost covers prompting only (persona
// reader, fixer, reviewer), never Groundwork's own teaching calls.
import type { AgentEvent, EditorEvent, HistoryTurn, MetricKey, Metrics, Mover, SpecFeature, Tip, TurnMetric } from '../shared/types';
import { SPEC_FEATURES } from '../shared/types';

export const DEFINITIONS: Record<MetricKey, { tile: string; title: string; text: string }> = {
  population: {
    tile: 'Population',
    title: 'Coverage',
    text: 'Share of the AI-changed lines you have shown you understand: understood AI lines / AI lines changed.',
  },
  treasury: {
    tile: 'Treasury',
    title: 'Prompting cost (est.)',
    text: "Estimated prompting cost this session, for the calls that answer your requests (not Groundwork's teaching).",
  },
  efficiency: {
    tile: 'Efficiency',
    title: 'Cost per understood line',
    text: 'Estimated prompting cost per AI line you understood: cost / understood AI lines.',
  },
  approval: {
    tile: 'Approval',
    title: 'Prompt specificity',
    text: 'How specific your recent messages were: mean prompt specificity (0-5) over your last 10 messages.',
  },
  pollution: {
    tile: 'Pollution',
    title: 'Understanding debt',
    text: 'AI-changed lines you have not yet shown you understand: AI lines changed minus understood AI lines.',
  },
};

export const FEATURE_TEXT: Record<SpecFeature, { name: string; ask: string }> = {
  names_real_symbol: { name: 'name the file or function', ask: 'Which file?' },
  has_error: { name: 'paste the error line', ask: "What's the error?" },
  expected_vs_actual: { name: 'say what you expected vs what happened', ask: 'Expected what?' },
  has_hypothesis: { name: 'say what you think the cause is', ask: 'Any hunch?' },
  has_constraint: { name: 'set a limit ("smallest fix", "don\'t touch X")', ask: 'Any limits?' },
};

/** Tune here; docs/metrics.md states the same numbers. */
export const THRESHOLDS = {
  /** cost per understood line (USD) */
  roadPowerLines: 0.02,
  roadPaved: 0.08,
  approvalLow: 2.5,
  longSessionTurns: 12,
  risingTurns: 6,
  risingFactor: 1.5,
  pastedLines: 15,
  explainTurns: 3,
  repeatedFile: 3,
  /** a feature is "usually missed" when absent from at least this share of the last 10 messages */
  usuallyMissed: 0.5,
};

const GRADE: Record<string, number> = { correct: 1, partly: 0.5 };
const TEACHING = new Set(['explain', 'question', 'hints']);

export const district = (file: string) => (file.includes('/') ? file.split('/')[0] : '(root)');
const usd = (n: number) => `$${n.toFixed(4)}`;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const linesOf = (e: AgentEvent) => Object.entries(e.ai_lines_changed ?? {}).map(([file, n]) => ({ file, lines: (n.added || 0) + (n.removed || 0) })).filter((c) => c.lines > 0);
const testsPassed = (e: AgentEvent) => {
  const last = e.tests[e.tests.length - 1];
  return !!last?.ok && (e.revision === undefined || last.revision === e.revision);
};

type Chunk = { file: string; turn: number; lines: number; credit: number };

/**
 * The understanding ledger: one chunk per (file, turn) with AI lines, and its credit (0, 0.5 or 1).
 * `onStep` sees the ledger after each turn, for per-turn series and "what moved it".
 */
export function understanding(events: AgentEvent[], onStep?: (e: AgentEvent, chunks: Chunk[], passed: { files: string[]; grade: number; gained: number } | undefined) => void): Chunk[] {
  const turns = events.filter((e) => e.kind === 'turn').sort((a, b) => a.turn - b.turn);
  const chunks: Chunk[] = [];
  turns.forEach((e, i) => {
    const prev = i > 0 ? turns[i - 1] : undefined;
    let passed: { files: string[]; grade: number; gained: number } | undefined;
    // 1. the answer to the previous turn's check question raises credit on the files it covered
    const grade = GRADE[e.previous_check];
    if (prev?.asked_question && grade) {
      const covered = new Set([...prev.files_changed, ...prev.files_read]);
      let gained = 0;
      for (const c of chunks) {
        if (c.turn <= prev.turn && covered.has(c.file) && c.credit < grade) {
          gained += (grade - c.credit) * c.lines;
          c.credit = grade;
        }
      }
      passed = { files: [...covered], grade, gained };
    }
    // 2. this turn's AI lines: new chunks (a tested fix with no check question starts at half credit)
    const start = !e.asked_question && testsPassed(e) ? 0.5 : 0;
    for (const { file, lines } of linesOf(e)) chunks.push({ file, turn: e.turn, lines, credit: start });
    onStep?.(e, chunks, passed);
  });
  return chunks;
}

/** Share of a turn's own AI lines that are understood now; undefined if it changed no code. */
export function turnCoverage(chunks: Chunk[]): Map<number, number> {
  const by = new Map<number, { l: number; u: number }>();
  for (const c of chunks) {
    const r = by.get(c.turn) ?? { l: 0, u: 0 };
    r.l += c.lines;
    r.u += c.lines * c.credit;
    by.set(c.turn, r);
  }
  return new Map([...by].map(([t, r]) => [t, r.u / r.l]));
}

export function computeMetrics(events: AgentEvent[], history: HistoryTurn[] = [], editorEvents: EditorEvent[] = []): Metrics {
  const turns = events.filter((e) => e.kind === 'turn').sort((a, b) => a.turn - b.turn);
  const moved: Record<MetricKey, Mover[]> = { population: [], treasury: [], efficiency: [], approval: [], pollution: [] };
  const series: TurnMetric[] = [];
  const budget: Metrics['budget'] = {};
  let cost = 0;
  let prevDebt = 0;
  let prevEff: number | null = null;

  const chunks = understanding(turns, (e, ch, passed) => {
    const changed = ch.reduce((a, c) => a + c.lines, 0);
    const understood = ch.reduce((a, c) => a + c.lines * c.credit, 0);
    const costTurn = e.cost_usd_est ?? 0;
    cost += costTurn;
    for (const [role, t] of Object.entries(e.tokens ?? {})) {
      const b = (budget[role] ??= { in: 0, out: 0, cost: 0 });
      b.in += t.in || 0;
      b.out += t.out || 0;
      b.cost += t.cost_usd_est || 0;
    }
    const lines = linesOf(e);
    const linesChanged = lines.reduce((a, c) => a + c.lines, 0);
    const debt = changed - understood;
    const eff = understood > 0 ? cost / understood : null;
    series.push({
      turn: e.turn,
      linesChanged,
      changed,
      understood,
      coverage: changed ? understood / changed : null,
      debt,
      cost,
      costPerUnderstood: eff,
      costTurn,
      tokensIn: e.tokens_in ?? 0,
      tokensOut: e.tokens_out ?? 0,
      specificity: e.specificity ? e.specificity.score : null,
    });

    // what moved each metric this turn
    if (passed && passed.gained > 0)
      moved.population.push({ turn: e.turn, good: true, delta: `+${fmtLines(passed.gained)}`, text: `${passed.grade === 1 ? 'Check passed' : 'Check partly right'} on ${short(passed.files)}` });
    for (const { file, lines: n } of lines) {
      const half = !e.asked_question && testsPassed(e);
      moved.population.push({ turn: e.turn, delta: `${n} lines`, text: half ? `Tested fix in ${file}, no check asked: half credit` : `AI changed ${file}, not checked yet` });
    }
    if (costTurn > 0) {
      const roles = Object.entries(e.tokens ?? {}).map(([r, t]) => `${r} ${kTok(t.in)}/${kTok(t.out)}`).join(', ');
      moved.treasury.push({ turn: e.turn, delta: `+${usd(costTurn)}`, text: roles ? `tokens in/out: ${roles}` : 'prompting calls' });
    }
    if (eff !== prevEff && eff !== null)
      moved.efficiency.push({ turn: e.turn, delta: `${usd(eff)}/line`, good: prevEff === null || eff < prevEff, text: `${usd(cost)} over ${fmtLines(understood)} understood lines` });
    if (e.specificity) {
      const miss = SPEC_FEATURES.filter((f) => !e.specificity![f]).map((f) => FEATURE_TEXT[f].name);
      moved.approval.push({ turn: e.turn, delta: `${e.specificity.score}/5`, good: e.specificity.score >= THRESHOLDS.approvalLow, text: miss.length ? `missed: ${miss.join('; ')}` : 'all five features' });
    }
    if (Math.abs(debt - prevDebt) > 1e-9) {
      const up = debt > prevDebt;
      moved.pollution.push({ turn: e.turn, good: !up, delta: `${up ? '+' : ''}${fmtLines(debt - prevDebt)}`, text: up ? `unchecked AI lines in ${short(lines.map((l) => l.file))}` : `understood after a check on ${short(passed?.files ?? [])}` });
    }
    prevDebt = debt;
    prevEff = eff;
  });

  const changed = chunks.reduce((a, c) => a + c.lines, 0);
  const understood = chunks.reduce((a, c) => a + c.lines * c.credit, 0);
  const debt = changed - understood;

  // per file and per district
  const fileMap = new Map<string, { lines: number; understood: number }>();
  for (const c of chunks) {
    const f = fileMap.get(c.file) ?? { lines: 0, understood: 0 };
    f.lines += c.lines;
    f.understood += c.lines * c.credit;
    fileMap.set(c.file, f);
  }
  const files = [...fileMap].map(([file, f]) => ({ file, ...f })).sort((a, b) => b.lines - b.understood - (a.lines - a.understood));
  const districts: Metrics['districts'] = {};
  for (const f of files) {
    const d = (districts[district(f.file)] ??= { lines: 0, debt: 0 });
    d.lines += f.lines;
    d.debt += f.lines - f.understood;
  }

  // specificity
  const scored = turns.filter((e) => e.specificity);
  const last10 = scored.slice(-10);
  const scores = scored.map((e) => e.specificity!.score);
  const recent = mean(scores.slice(-5));
  const before = mean(scores.slice(-10, -5));
  const missing = Object.fromEntries(SPEC_FEATURES.map((f) => [f, last10.length ? last10.filter((e) => !e.specificity![f]).length / last10.length : 0])) as Record<SpecFeature, number>;
  const specificity = { mean: mean(last10.map((e) => e.specificity!.score)), trend: recent !== null && before !== null ? recent - before : null, n: last10.length, missing };

  const costPerUnderstood = understood > 0 ? cost / understood : null;
  const roadTier: 0 | 1 | 2 = costPerUnderstood === null ? 0 : costPerUnderstood <= THRESHOLDS.roadPowerLines ? 2 : costPerUnderstood <= THRESHOLDS.roadPaved ? 1 : 0;
  const approvalLow = specificity.mean !== null && specificity.mean < THRESHOLDS.approvalLow;

  const m: Metrics = { changed, understood, coverage: changed ? understood / changed : null, debt, cost, costPerUnderstood, specificity, series, moved, files, districts, budget, roadTier, approvalLow, tips: [] };
  m.tips = tips(turns, history, m, editorEvents);
  return m;
}

/** Rules on the user's own logs; each tip only when they are not already doing what it suggests. */
export function tips(turns: AgentEvent[], history: HistoryTurn[], m: Metrics, _editorEvents: EditorEvent[] = []): Tip[] {
  const out: Tip[] = [];
  const n = turns.length;

  // 1. long session, or tokens per turn rising
  const tin = turns.map((e) => e.tokens_in ?? 0);
  const first = mean(tin.slice(0, 3)) ?? 0;
  const last = mean(tin.slice(-3)) ?? 0;
  const rising = n >= THRESHOLDS.risingTurns && first > 0 && last >= first * THRESHOLDS.risingFactor;
  if (n >= THRESHOLDS.longSessionTurns || rising) {
    out.push({
      id: 'new-chat',
      metric: 'treasury',
      title: 'Start a new chat and bring context in a notes file',
      body: rising
        ? `Each message now sends about ${kTok(last)} tokens, up from ${kTok(first)} at the start: the whole history is re-read every time. A fresh chat plus a short notes file is cheaper.`
        : `${n} messages in one chat: every message re-sends the history. A fresh chat plus a short notes file is cheaper.`,
      action: { label: 'Save session notes', message: 'saveNotes' },
    });
  }

  // 2. low specificity: only the features they usually leave out, plus their own last prompt rewritten
  if (m.approvalLow) {
    const missed = SPEC_FEATURES.filter((f) => m.specificity.missing[f] >= THRESHOLDS.usuallyMissed);
    if (missed.length) {
      const lastTurn = [...turns].reverse().find((e) => e.specificity);
      const prompt = lastTurn ? promptFor(lastTurn.turn, turns, history) : '';
      out.push({
        id: 'specificity',
        metric: 'approval',
        title: 'Say what you usually leave out',
        body: `Your recent messages usually don't ${missed.map((f) => FEATURE_TEXT[f].name).join(', ')}. Each one saves the agent a search, and you tokens.`,
        example: prompt && lastTurn ? rewritePrompt(prompt, missed.filter((f) => !lastTurn.specificity![f]), lastTurn) : undefined,
      });
    }
  }

  // 3. pasting large code
  const pasted = turns.slice(-5).filter((e) => (e.pasted_code_lines ?? 0) >= THRESHOLDS.pastedLines);
  if (pasted.length) {
    const most = Math.max(...pasted.map((e) => e.pasted_code_lines ?? 0));
    out.push({
      id: 'paste',
      metric: 'treasury',
      title: 'Reference the file path instead of pasting code',
      body: `You pasted up to ${most} lines of code. The agent can read the file itself: write the path and line numbers (e.g. shop/cart.py:40-60) and keep your message short.`,
    });
  }

  // 4. explanation-only questions
  const recent = turns.slice(-6);
  const explain = recent.filter((e) => TEACHING.has(e.intent ?? '') && !e.edited);
  if (explain.length >= THRESHOLDS.explainTurns) {
    const c = explain.reduce((a, e) => a + (e.cost_usd_est ?? 0), 0);
    out.push({
      id: 'cheap-model',
      metric: 'efficiency',
      title: 'A faster, cheaper model is enough for these',
      body: `${explain.length} of your last ${recent.length} messages only asked for explanations (${usd(c)} est.). Questions that change no code rarely need the strongest model.`,
    });
  }

  // 5. repeated asks about the same file
  const asks = new Map<string, number>();
  for (const e of turns) if (TEACHING.has(e.intent ?? '')) for (const f of new Set(e.files_read)) asks.set(f, (asks.get(f) ?? 0) + 1);
  const [file, count] = [...asks].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  if (count >= THRESHOLDS.repeatedFile) {
    out.push({
      id: 'walkthrough',
      metric: 'population',
      title: 'Re-open the walkthrough',
      body: `You've asked about ${file} ${count} times. Stepping through the walkthrough once may answer the next question before you ask it.`,
      action: { label: 'Open walkthrough', message: 'startLesson' },
    });
  }
  return out;
}

/** The user's text for a turn, from history.json (aligned from the end, since history keeps the last 40). */
export function promptFor(turn: number, turns: AgentEvent[], history: HistoryTurn[]): string {
  const idx = turns.findIndex((e) => e.turn === turn);
  const h = history[history.length - (turns.length - idx)];
  return (h?.user ?? '').replace(/\n\n\(I have .* selected in the editor\.\)$/, '').trim();
}

/** Their own prompt, with the missing pieces added as fill-in-the-blanks (real file names where we know them). */
export function rewritePrompt(prompt: string, missing: SpecFeature[], e: AgentEvent): string {
  const text = prompt.replace(/\s+/g, ' ').trim();
  const body = text.length > 160 ? text.slice(0, 157) + '…' : text;
  const file = e.files_changed[0] ?? e.files_read[0];
  const parts: string[] = [];
  if (missing.includes('names_real_symbol')) parts.push(file ? `In ${file}: ${body}` : `In <file>: ${body}`);
  else parts.push(body);
  if (missing.includes('has_error')) parts.push('The error is: <paste the error line>.');
  if (missing.includes('expected_vs_actual')) parts.push('I expected <...> but got <...>.');
  if (missing.includes('has_hypothesis')) parts.push('I think the cause is <...>.');
  if (missing.includes('has_constraint')) parts.push("Smallest fix only, don't change the tests.");
  return parts.join(' ');
}

function short(files: string[]): string {
  const code = files.filter(Boolean);
  if (!code.length) return 'that code';
  return code.length <= 2 ? code.join(', ') : `${code.slice(0, 2).join(', ')} +${code.length - 2}`;
}
const fmtLines = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const kTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
