import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Controller } from '../src/controller';
import { AgentRun, sideDir } from '../src/agent/runner';
import { quizReady } from '../src/shared/lessonProgress';
import { config, workspace, Uri, commandCalls } from './vscodeMock';
import { mountGuide } from './guideHarness';

async function fixture(t: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groundwork-lessons-'));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'feature.py'), 'first\nsecond\nthird\n');
  fs.writeFileSync(path.join(project, 'agent'), 'test fixture');
  execFileSync('git', ['init', '-q'], { cwd: project });
  execFileSync('git', ['add', '-A'], { cwd: project });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'baseline'], { cwd: project });
  config.agentPath = project;
  workspace.workspaceFolders = [{ uri: Uri.file(project) }];
  workspace.textDocuments = [];
  commandCalls.length = 0;
  const posts: any[] = [];
  const spots: any[] = [];
  const subscriptions: any[] = [];
  let guide: ReturnType<typeof mountGuide>;
  const controller = new Controller({
    globalStorageUri: Uri.file(path.join(dir, 'storage')), extensionUri: Uri.file(project), subscriptions,
  } as any, {
    clear() {}, clearEdits() {}, showEdit: async () => {}, showStep: async () => {},
    spotlight: async (anchor: unknown) => { spots.push(anchor); },
  } as any, { post: (m: any) => { posts.push(structuredClone(m)); guide?.receive(m); } } as any, {
    dwelling: () => undefined, debuggingFor: () => 0,
    takeSnapshot: (turn: number) => ({ turn, files: [], selections: [], debug_sessions: 0, debug_seconds: 0 }),
  } as any);
  guide = mountGuide((m) => controller.handle(m));
  await guide.flush();
  const calls: { message: string; env: NodeJS.ProcessEnv; historyExisted: boolean; initialProfile?: any }[] = [];
  const turns = new Map<string, number>();
  let release: (() => void) | undefined;
  let wait: Promise<void> | undefined;
  let failure = false;
  let stopped = false;
  const oldRun = AgentRun.prototype.run;
  const oldStop = AgentRun.prototype.stop;
  AgentRun.prototype.stop = () => { stopped = true; release?.(); };
  AgentRun.prototype.run = async (_spec, message, env) => {
    const id = env.SESSION_ID!;
    const state = sideDir(env.STATE_DIR!, id);
    calls.push({ message, env, historyExisted: fs.existsSync(path.join(state, 'history.json')),
      initialProfile: fs.existsSync(path.join(state, 'profile.json')) ? JSON.parse(fs.readFileSync(path.join(state, 'profile.json'), 'utf8')) : undefined });
    if (wait) await wait;
    if (failure) throw new Error('Test process failure');
    if (message.includes('CHANGE_SHARED_CODE')) fs.writeFileSync(path.join(project, 'feature.py'), 'changed\nsecond\nthird\n');
    const turn = (turns.get(id) ?? 0) + 1;
    turns.set(id, turn);
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'profile.json'), JSON.stringify({ persona: 'beginner', off_limits: ['protected.py'] }));
    fs.writeFileSync(path.join(state, 'history.json'), JSON.stringify({ id, turn, message }));
    fs.writeFileSync(path.join(state, 'steps.json'), JSON.stringify({
      turn, summary: 'Explain the feature.', question: 'Why this order?', check_question: 'Why this order?', minutes: 1,
      steps: [1, 2, 3].map((n) => ({ title: `Step ${n}`, text: `Explanation ${n}.`, anchor: { file: 'feature.py', start: n, end: n } })),
    }));
    return { code: stopped ? null : 0, stdout: 'An explanation. Why this order?', stderr: '', stopped, ms: 1 };
  };
  t.after(() => {
    release?.();
    for (const sub of subscriptions) sub.dispose();
    AgentRun.prototype.run = oldRun;
    AgentRun.prototype.stop = oldStop;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const state = () => { controller.pushState(); return posts.filter((p) => p.type === 'state').at(-1); };
  return { controller, guide, state, calls, spots, project,
    pause() { wait = new Promise<void>((resolve) => { release = resolve; }); },
    resume() { wait = undefined; release?.(); },
    fail() { failure = true; }, wasStopped: () => stopped,
  };
}

async function activeParent(t: any) {
  const f = await fixture(t);
  await f.controller.send('Explain the feature');
  await f.controller.startLesson(1);
  return f;
}

test('full Guide → controller flow: preserve parent, branch, finish child, return at bottom, finish parent, answer quiz', async (t) => {
  const f = await fixture(t);
  const ui = f.guide;
  ui.type('input', 'Explain the feature');
  ui.enter('input');
  await ui.flush();
  assert.equal(ui.el('quiz').hidden, true, 'offered lessons do not show a quiz');
  ui.click('start'); await ui.flush();
  ui.click('next'); await ui.flush();
  assert.equal(ui.el('quiz').hidden, true, 'active lessons do not show a quiz');
  const parent = structuredClone(f.state().session);
  ui.el('main').scrollTop = 123;
  ui.type('input', 'A new lesson about this step');
  ui.click('side'); await ui.flush();
  const childId = f.state().session.id;
  assert.notEqual(childId, parent.id);
  assert.equal(ui.el('parent-return').hidden, false);
  assert.match(ui.el('app').innerHTML, /<footer class="composer">\s*<nav id="session-nav"/);
  assert.doesNotMatch(ui.el('main').innerHTML, /data-act="parent"/, 'no return box at the top of the answer');
  assert.equal(ui.el('quiz').hidden, true);
  ui.click('start'); await ui.flush();
  ui.click('next'); await ui.flush();
  ui.click('next'); await ui.flush();
  assert.equal(ui.el('quiz').hidden, true, 'reaching the final step is not completion');
  ui.click('finish'); await ui.flush();
  assert.equal(ui.el('quiz').hidden, false);
  ui.click('parent'); await ui.flush();
  assert.deepEqual(f.state().session, parent);
  assert.equal(ui.el('main').scrollTop, 123);
  assert.equal(ui.el('parent-return').hidden, true);
  assert.equal(ui.el('quiz').hidden, true, 'a completed child must not unlock the parent quiz');
  ui.click('next'); await ui.flush();
  ui.click('finish'); await ui.flush();
  assert.equal(ui.el('quiz').hidden, false);
  ui.type('input', 'An unsent new-question draft');
  ui.type('quiz-answer', 'MY_QUIZ_ANSWER');
  ui.enter('quiz-answer'); await ui.flush();
  assert.equal(f.state().session.id, parent.id, 'answers stay in their lesson session');
  assert.equal(f.calls.at(-1)!.message, 'MY_QUIZ_ANSWER');
  assert.equal(ui.el('input').value, 'An unsent new-question draft');
  assert.equal(ui.el('quiz').hidden, true, 'a new lesson starts incomplete');
});

test('children share files but get separate history, inherited restrictions, and no grandchildren', async (t) => {
  const f = await activeParent(t);
  const parent = structuredClone(f.state().session);
  const historyFile = path.join(sideDir(f.calls[0].env.STATE_DIR!, parent.id), 'history.json');
  const history = fs.readFileSync(historyFile, 'utf8');
  await f.controller.send('A follow-up', undefined, true);
  const childId = f.state().session.id;
  assert.equal(f.calls[0].env.WORKSPACE, f.calls[1].env.WORKSPACE);
  assert.equal(f.calls[1].historyExisted, false);
  assert.deepEqual(f.calls[1].initialProfile.off_limits, ['protected.py']);
  assert.match(f.calls[1].message, /Explanation 2/);
  await f.controller.startLesson(2);
  await f.controller.send('Another question in the child');
  assert.equal(f.state().session.id, childId);
  await f.controller.startLesson(2);
  await f.controller.handle({ type: 'returnToParent' });
  assert.deepEqual(f.state().session, parent);
  assert.equal(fs.readFileSync(historyFile, 'utf8'), history);
  assert.equal(f.spots.at(-1).start, 2);
  await f.controller.handle({ type: 'openChild', id: childId });
  assert.equal(f.state().session.currentStep, 2);
  assert.equal(f.state().session.turns, 2);
});

test('Exit, Not now, first step, and premature answer/skip cannot unlock a quiz', async (t) => {
  const f = await activeParent(t);
  await f.controller.handle({ type: 'answer', text: 'Too soon' });
  await f.controller.handle({ type: 'skipQuestion' });
  assert.equal(f.calls.length, 1);
  assert.ok(f.state().session.pending);
  await f.controller.finishLesson();
  assert.equal(quizReady(f.state().session), false, 'not on final step');
  await f.controller.openStep(2);
  await f.controller.handle({ type: 'exitLesson' });
  await f.controller.finishLesson();
  assert.equal(quizReady(f.state().session), false, 'Exit is not Finish');
  await f.controller.startLesson(2);
  await f.controller.finishLesson();
  assert.equal(quizReady(f.state().session), true);
  assert.equal(f.guide.el('quiz').hidden, false);
});

test('a parent remains branchable when offered, closed or complete; completion survives returning', async (t) => {
  const f = await fixture(t);
  await f.controller.send('Explain the feature');
  const parentId = f.state().session.id;
  await f.controller.send('A question before starting', undefined, true);
  assert.notEqual(f.state().session.id, parentId);
  await f.controller.handle({ type: 'returnToParent' });
  await f.controller.startLesson(2);
  await f.controller.finishLesson();
  const parent = structuredClone(f.state().session);
  await f.controller.send('A question after completion', undefined, true);
  assert.notEqual(f.state().session.id, parentId);
  await f.controller.handle({ type: 'returnToParent' });
  assert.deepEqual(f.state().session, parent);
  assert.equal(f.guide.el('quiz').hidden, false);
});

test('return preserves shared edits and pauses stale parent highlights/quiz until a requested refresh', async (t) => {
  const f = await activeParent(t);
  const parentId = f.state().session.id;
  await f.controller.send('CHANGE_SHARED_CODE', undefined, true);
  const spots = f.spots.length;
  await f.controller.handle({ type: 'returnToParent' });
  assert.equal(f.state().session.id, parentId);
  assert.equal(f.state().session.currentStep, 1);
  assert.deepEqual(f.state().session.staleLessonFiles, ['feature.py']);
  assert.equal(f.spots.length, spots);
  assert.match(fs.readFileSync(path.join(f.project, 'feature.py'), 'utf8'), /changed/);
  assert.equal(f.guide.el('quiz').hidden, true);
  await f.controller.handle({ type: 'refreshLesson' });
  assert.equal(f.state().session.id, parentId);
  assert.equal(f.state().session.staleLessonFiles, undefined);
  assert.equal(f.state().session.completedLessonTurn, undefined);
  assert.match(f.calls.at(-1)!.message, /without editing files/);
});

test('unsaved editor changes also invalidate a returning lesson', async (t) => {
  const f = await activeParent(t);
  await f.controller.send('A follow-up', undefined, true);
  workspace.textDocuments = [{ uri: Uri.file(path.join(f.project, 'feature.py')), getText: () => 'unsaved change' }];
  await f.controller.handle({ type: 'returnToParent' });
  assert.deepEqual(f.state().session.staleLessonFiles, ['feature.py']);
});

test('busy child blocks navigation and new sessions, and existing Stop still works', async (t) => {
  const f = await activeParent(t);
  f.pause();
  const running = f.controller.send('A follow-up', undefined, true);
  const deadline = Date.now() + 3000;
  while (f.calls.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  assert.equal(f.calls.length, 2, 'the child run must start');
  const childId = f.state().session.id;
  assert.equal(f.guide.el('parent-return-button').disabled, true);
  await f.controller.handle({ type: 'returnToParent' });
  await f.controller.handle({ type: 'newSession' });
  await f.controller.send('Overlapping request');
  assert.equal(f.state().session.id, childId);
  assert.equal(f.calls.length, 2);
  await f.controller.handle({ type: 'stop' });
  await running;
  assert.equal(f.wasStopped(), true);
  assert.equal(f.state().session.busy, false);
  await f.controller.handle({ type: 'returnToParent' });
  assert.notEqual(f.state().session.id, childId);
});

test('a failed child keeps a working return path and the parent intact', async (t) => {
  const f = await activeParent(t);
  const parent = structuredClone(f.state().session);
  f.fail();
  await f.controller.handle({ type: 'send', text: 'A failing follow-up', branch: true });
  assert.equal(f.state().session.busy, false);
  assert.match(f.state().session.error, /Test process failure/);
  assert.equal(f.guide.el('parent-return').hidden, false);
  await f.controller.handle({ type: 'returnToParent' });
  assert.deepEqual(f.state().session, parent);
});

test('independent new sessions reset the tree while carrying the profile', async (t) => {
  const f = await activeParent(t);
  await f.controller.send('A follow-up', undefined, true);
  await f.controller.handle({ type: 'newSession' });
  assert.deepEqual(f.state().navigation.children, []);
  assert.equal(f.state().navigation.parent, undefined);
  assert.equal(f.state().session.messages.length, 0);
  assert.equal(f.guide.el('quiz').hidden, true);
  assert.equal(f.guide.el('parent-return').hidden, true);
  assert.deepEqual(f.state().session.profile.off_limits, ['protected.py']);
});

test('quiz and new-question drafts survive parent/child switching independently', async (t) => {
  const f = await activeParent(t);
  const ui = f.guide;
  await f.controller.openStep(2);
  await f.controller.finishLesson();
  ui.type('quiz-answer', 'Parent quiz draft');
  ui.type('input', 'New child lesson');
  ui.click('side'); await ui.flush();
  const childId = f.state().session.id;
  assert.equal(ui.el('quiz-answer').value, '');
  await f.controller.startLesson(2);
  await f.controller.finishLesson();
  ui.type('quiz-answer', 'Child quiz draft');
  ui.type('input', 'Child new-question draft');
  ui.click('parent'); await ui.flush();
  assert.equal(ui.el('quiz-answer').value, 'Parent quiz draft');
  assert.equal(ui.el('input').value, '');
  await f.controller.handle({ type: 'openChild', id: childId });
  assert.equal(ui.el('quiz-answer').value, 'Child quiz draft');
  assert.equal(ui.el('input').value, 'Child new-question draft');
});

test('Send keeps one chat going, even with a lesson open; only "Side lesson" branches', async (t) => {
  const f = await activeParent(t);
  const main = f.state().session.id;
  const ui = f.guide;
  assert.equal(ui.el('side').hidden, false, 'the side-lesson button is offered once there is something to branch from');
  ui.type('input', 'A plain next question');
  ui.enter('input'); await ui.flush();
  assert.equal(f.state().session.id, main, 'Enter / Send continue the same chat');
  assert.equal(f.state().session.turns, 2);
  assert.deepEqual(f.state().navigation.children, []);
  ui.type('input', 'Explore this on the side');
  ui.click('side'); await ui.flush();
  assert.notEqual(f.state().session.id, main);
  assert.equal(ui.el('side').hidden, true, 'no side lessons of side lessons');
  assert.equal(ui.el('parent-return-button').textContent === '' || /main chat/.test(ui.el('app').innerHTML), true);
});

test('what you explored in a side lesson reaches the next main-chat message once, never a quiz answer', async (t) => {
  const f = await activeParent(t);
  await f.controller.send('What does step two do?', undefined, true);
  await f.controller.handle({ type: 'returnToParent' });
  await f.controller.handle({ type: 'send', text: 'Back to the main thing' });
  const told = f.calls.at(-1)!.message;
  assert.match(told, /side lesson/);
  assert.match(told, /What does step two do\?/);
  assert.match(told, /Back to the main thing$/);
  await f.controller.handle({ type: 'send', text: 'And one more' });
  assert.equal(f.calls.at(-1)!.message, 'And one more', 'notes are passed on once');
});

test('a side lesson shows the main chat\'s town, and its own turns never earn main-chat rewards', async (t) => {
  const f = await activeParent(t);
  const town = structuredClone(f.state().session.city);
  const points = f.state().session.points;
  await f.controller.send('A side question', undefined, true);
  assert.deepEqual(f.state().session.city, town);
  assert.equal(f.state().session.points, points);
});
