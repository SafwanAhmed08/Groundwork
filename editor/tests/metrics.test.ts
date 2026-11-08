import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { AgentEvent, HistoryTurn, Specificity } from '../src/shared/types';
import { computeMetrics, DEFINITIONS, rewritePrompt, THRESHOLDS } from '../src/game/metrics';
import { computeCity } from '../src/game/city';
import { sessionNotes } from '../src/game/notes';

const spec = (score: number, on: Partial<Specificity> = {}): Specificity => ({
  score,
  names_real_symbol: false,
  has_error: false,
  expected_vs_actual: false,
  has_hypothesis: false,
  has_constraint: false,
  ...on,
});

function ev(turn: number, o: Partial<AgentEvent> = {}): AgentEvent {
  return {
    t: turn,
    kind: 'turn',
    turn,
    persona: 'vibe_coder',
    intent: 'fix',
    edited: false,
    previous_check: 'none',
    files_read: [],
    files_changed: [],
    tests: [],
    refused: [],
    asked_question: false,
    seconds: 1,
    ...o,
  };
}
const edit = (file: string, added: number, removed: number) => ({ edited: true, files_changed: [file], files_read: [file], ai_lines_changed: { [file]: { added, removed } } });
const pass = [{ target: 'all', ok: true, passed: 3, failed: 0, summary: '3 passed' }];

test('no events: everything n/a, nothing breaks', () => {
  const m = computeMetrics([]);
  assert.equal(m.changed, 0);
  assert.equal(m.coverage, null);
  assert.equal(m.costPerUnderstood, null);
  assert.equal(m.specificity.mean, null);
  assert.equal(m.roadTier, 0);
  assert.deepEqual(m.tips, []);
});

test('unchecked AI lines are debt; a correct check on that file makes them understood', () => {
  const m1 = computeMetrics([ev(1, { ...edit('shop/receipt.py', 2, 1), asked_question: true, tests: pass })]);
  assert.equal(m1.changed, 3);
  assert.equal(m1.understood, 0); // a question was asked, so no half credit
  assert.equal(m1.debt, 3);
  assert.equal(m1.coverage, 0);
  const m2 = computeMetrics([
    ev(1, { ...edit('shop/receipt.py', 2, 1), asked_question: true, tests: pass }),
    ev(2, { previous_check: 'correct', intent: 'question' }),
  ]);
  assert.equal(m2.understood, 3);
  assert.equal(m2.coverage, 1);
  assert.equal(m2.debt, 0);
  assert.equal(m2.districts.shop.debt, 0);
});

test('partly = 0.5 credit; wrong and not_answered give none', () => {
  const base = ev(1, { ...edit('a/x.py', 4, 0), asked_question: true });
  assert.equal(computeMetrics([base, ev(2, { previous_check: 'partly' })]).understood, 2);
  assert.equal(computeMetrics([base, ev(2, { previous_check: 'wrong' })]).understood, 0);
  assert.equal(computeMetrics([base, ev(2, { previous_check: 'not_answered' })]).understood, 0);
});

test('a check only covers the files of the turn that asked it', () => {
  const m = computeMetrics([
    ev(1, { ...edit('a/x.py', 4, 0) }),
    ev(2, { ...edit('b/y.py', 2, 0), asked_question: true }),
    ev(3, { previous_check: 'correct' }),
  ]);
  assert.equal(m.understood, 2);
  assert.equal(m.districts.a.debt, 4);
  assert.equal(m.districts.b.debt, 0);
});

test('a tested fix with no check question counts half (engineers are not penalised)', () => {
  const m = computeMetrics([ev(1, { ...edit('x.py', 3, 1), tests: pass, persona: 'engineer' })]);
  assert.equal(m.understood, 2);
  assert.equal(m.coverage, 0.5);
  assert.equal(m.districts['(root)'].lines, 4);
  // untested: no credit
  assert.equal(computeMetrics([ev(1, { ...edit('x.py', 3, 1) })]).understood, 0);
});

test('credit never goes down, and lines changed after a check are new debt', () => {
  const m = computeMetrics([
    ev(1, { ...edit('a/x.py', 2, 0), asked_question: true }),
    ev(2, { previous_check: 'correct', asked_question: true, files_read: ['a/x.py'] }),
    ev(3, { previous_check: 'partly', ...edit('a/x.py', 5, 0) }),
  ]);
  assert.equal(m.understood, 2); // the partly answer does not lower turn 1's full credit
  assert.equal(m.debt, 5); // turn 3's lines came after the check
});

test('cost, cost per understood line, budget by role', () => {
  const m = computeMetrics([
    ev(1, { ...edit('x.py', 4, 0), tests: pass, cost_usd_est: 0.02, tokens_in: 1000, tokens_out: 100, tokens: { fixer: { in: 900, out: 90, cost_usd_est: 0.018 }, persona: { in: 100, out: 10, cost_usd_est: 0.002 } } }),
    ev(2, { cost_usd_est: 0.01, tokens: { fixer: { in: 500, out: 50, cost_usd_est: 0.01 } } }),
  ]);
  assert.ok(Math.abs(m.cost - 0.03) < 1e-12);
  assert.ok(Math.abs(m.costPerUnderstood! - 0.03 / 2) < 1e-12);
  assert.equal(m.budget.fixer.in, 1400);
  assert.ok(Math.abs(m.budget.fixer.cost - 0.028) < 1e-12);
  assert.equal(m.roadTier, 2);
  assert.equal(m.moved.treasury.length, 2);
});

test('road tiers follow the thresholds', () => {
  const at = (cost: number) => computeMetrics([ev(1, { ...edit('x.py', 2, 0), tests: pass, cost_usd_est: cost })]).roadTier; // 1 understood line
  assert.equal(at(THRESHOLDS.roadPowerLines), 2);
  assert.equal(at(THRESHOLDS.roadPaved), 1);
  assert.equal(at(THRESHOLDS.roadPaved + 0.01), 0);
});

test('specificity: mean of the last 10, trend, usually-missed features', () => {
  const evs = Array.from({ length: 12 }, (_, i) => ev(i + 1, { specificity: spec(i < 7 ? 1 : 4, { names_real_symbol: true }) }));
  const m = computeMetrics(evs);
  // last 10 = turns 3..12: five 1s (3..7) and five 4s (8..12)
  assert.equal(m.specificity.n, 10);
  assert.equal(m.specificity.mean, 2.5);
  assert.equal(m.specificity.trend, 3);
  assert.equal(m.specificity.missing.names_real_symbol, 0);
  assert.equal(m.specificity.missing.has_error, 1);
  assert.equal(m.approvalLow, false);
});

test('low specificity tip lists only what they miss, with their own prompt rewritten', () => {
  const evs = [1, 2, 3].map((t) => ev(t, { files_read: ['shop/receipt.py'], specificity: spec(1, { has_constraint: true }) }));
  const history: HistoryTurn[] = [1, 2, 3].map((t) => ({ user: `the receipt is wrong ${t}`, reply: 'ok.' }));
  const tip = computeMetrics(evs, history).tips.find((t) => t.id === 'specificity');
  assert.ok(tip);
  assert.ok(!tip.body.includes('set a limit'));
  assert.ok(tip.body.includes('name the file'));
  assert.ok(tip.example?.startsWith('In shop/receipt.py: the receipt is wrong 3'));
  assert.ok(!tip.example?.includes('Smallest fix'));
});

test('rewritePrompt adds fill-ins only for missing features', () => {
  const out = rewritePrompt('fix it', ['expected_vs_actual', 'has_hypothesis'], ev(1));
  assert.equal(out, 'fix it I expected <...> but got <...>. I think the cause is <...>.');
});

test('tips: long session, rising tokens, pasting, explanation-only, repeated file', () => {
  const short = computeMetrics([ev(1, { tokens_in: 1000 }), ev(2, { tokens_in: 1000 })]);
  assert.deepEqual(short.tips.map((t) => t.id), []);
  const rising = computeMetrics(Array.from({ length: 6 }, (_, i) => ev(i + 1, { tokens_in: 1000 * (i + 1) })));
  assert.ok(rising.tips.some((t) => t.id === 'new-chat' && t.action?.message === 'saveNotes'));
  const pasted = computeMetrics([ev(1, { pasted_code_lines: 40 })]);
  assert.ok(pasted.tips.some((t) => t.id === 'paste'));
  const explain = computeMetrics([1, 2, 3].map((t) => ev(t, { intent: 'explain', files_read: ['a/b.py'] })));
  const ids = explain.tips.map((t) => t.id);
  assert.ok(ids.includes('cheap-model'));
  assert.ok(ids.includes('walkthrough'));
});

test('city: building size follows coverage, scaffolding for unchecked code, district by folder', () => {
  const evs = [ev(1, { ...edit('shop/receipt.py', 2, 0), asked_question: true }), ev(2, { intent: 'question' })];
  const before = computeCity(evs.slice(0, 1), 'lenient').buildings[0];
  assert.equal(before.scaffolding, true);
  assert.equal(before.size, 'kiosk');
  assert.equal(before.district, 'shop');
  const after = computeCity([evs[0], { ...evs[1], previous_check: 'correct' }], 'lenient').buildings[0];
  assert.equal(after.scaffolding, false);
  assert.equal(after.size, 'full');
  assert.equal(after.occupancy, 1);
});

test('session notes list files, decisions and open questions', () => {
  const evs = [ev(1, { ...edit('shop/receipt.py', 2, 1), asked_question: true, tests: pass }), ev(2, { previous_check: 'wrong' })];
  const history: HistoryTurn[] = [{ user: 'Fix the receipt', reply: 'Done. Can you say why it broke?' }, { user: 'no idea', reply: 'ok.' }];
  const md = sessionNotes(evs, history, computeMetrics(evs, history), { project: 'shop', date: '2026-11-07' });
  assert.match(md, /`shop\/receipt.py` \(3 lines\), not yet checked/);
  assert.match(md, /\*\*1\.\*\* Fix the receipt → changed `shop\/receipt.py`; tests: pass/);
  assert.match(md, /Got wrong: Can you say why it broke\?/);
  assert.match(md, /Not yet understood: `shop\/receipt.py`/);
});

test('HUD definitions match docs/metrics.md word for word', () => {
  const doc = readFileSync(join(process.cwd(), '..', 'docs', 'metrics.md'), 'utf8'); // npm test runs in editor/
  for (const [key, d] of Object.entries(DEFINITIONS)) assert.ok(doc.includes(`"${d.text}"`), `${key} definition is not in docs/metrics.md`);
});

test('city modes: strict doubles right answers, scores nothing for wrong ones, lenient is generous', () => {
  const asked = ev(1, { intent: 'explain', files_read: ['shop/a.py'], asked_question: true });
  const pts = (mode: 'lenient' | 'strict', check: AgentEvent['previous_check']) =>
    computeCity([asked, ev(2, { previous_check: check })], mode).points;
  assert.equal(pts('strict', 'correct') - pts('lenient', 'correct'), 40);
  assert.ok(pts('strict', 'wrong') < pts('lenient', 'wrong'));
});

test('city modes: only strict burns, only for changes to code, and the mode is the one set when the message was sent', () => {
  const changed = ev(1, { ...edit('shop/a.py', 3, 1), asked_question: true });
  const readOnly = ev(1, { intent: 'explain', files_read: ['shop/a.py'], asked_question: true });
  const movedOn = ev(2, { previous_check: 'not_answered' });
  const fire = (evs: AgentEvent[], mode: 'lenient' | 'strict', editorEvents: any[] = []) =>
    computeCity(evs, mode, editorEvents).buildings.some((b) => b.onFire);
  assert.equal(fire([changed, movedOn], 'strict'), true, 'strict: moving on from a code change burns it');
  assert.equal(fire([readOnly, movedOn], 'strict'), false, 'a plain question never burns');
  assert.equal(fire([changed, movedOn], 'lenient'), false, 'lenient never burns');
  const sentLenient = [{ turn: 2, files: [], debug_sessions: 0, debug_seconds: 0, selections: [], mode: 'lenient' }];
  assert.equal(fire([changed, movedOn], 'strict', sentLenient), false, 'switching to strict later does not re-score the past');
  const skippedStrict = [{ turn: 2, files: [], debug_sessions: 0, debug_seconds: 0, selections: [], skipped_question: true, mode: 'strict' }];
  assert.equal(fire([changed], 'lenient', skippedStrict), true, 'a skip in strict mode counts even if you switch back');
});
