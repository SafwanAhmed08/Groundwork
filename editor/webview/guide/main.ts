// The Guide panel: Pip, who Pip thinks you are, the walkthrough (hover a step to see it in the code), the chat.
// It only draws what the extension sends; every action is posted back as a ToExt message.
import './guide.css';
import type { LessonNavigation, Mode, Session } from '../../src/shared/types';
import { quizReady } from '../../src/shared/lessonProgress';
import type { BuddyMood, Meta, ToExt, ToPanel } from '../../src/shared/messages';
import { PIP_SVG } from './pip';
import { esc, markdown } from './markdown';

const vscode = acquireVsCodeApi();
const send = (m: ToExt) => vscode.postMessage(m);

let session: Session | undefined;
let navigation: LessonNavigation | undefined;
const scrollPositions = new Map<string, number>();
let meta: Meta = { agentFound: true, agentPath: '' };
let moodTimer: ReturnType<typeof setTimeout> | undefined;
const saved = (vscode.getState() as { draft?: string; drafts?: Record<string, string>; quizDrafts?: Record<string, string>; personaOpen?: boolean } | undefined) ?? {};
const drafts = saved.drafts ?? {};
const quizDrafts = saved.quizDrafts ?? {};
let quizKey: string | undefined;
const persistDrafts = () => {
  if (session) drafts[session.id] = input.value;
  if (quizKey) quizDrafts[quizKey] = quizInput.value;
  vscode.setState({ ...saved, draft: input.value, drafts, quizDrafts });
};

const PERSONA: Record<string, string> = { beginner: 'Beginner', engineer: 'Engineer', vibe_coder: 'Vibe coder' };

const app = document.getElementById('app')!;
app.innerHTML = `
  <header class="head">
    <span class="brand">GROUNDWORK</span>
    <div class="seg" role="group" aria-label="Mode">
      <button data-act="mode" data-mode="lenient" id="m-lenient" title="Learn at your pace: questions are optional and skipping costs nothing.">Lenient</button>
      <button data-act="mode" data-mode="strict" id="m-strict" title="Higher stakes: right answers score double, wrong ones score nothing, and skipping a check on code the agent changed sets that building on fire.">Strict</button>
    </div>
    <span class="pts" id="pts">★ 0</span>
    ${document.body.dataset.surface === 'tab' ? '' : '<button class="icon-btn" data-act="tab" title="Open as a tab you can drag to any side of the window" aria-label="Open as a tab">⧉</button>'}
  </header>
  <section class="buddy-row">${PIP_SVG}<div class="bubble" id="bubble" aria-live="polite">Hi, I'm Pip. Ask me about this code, or select some code and press Ctrl+Alt+G.</div></section>
  <main id="main"></main>
  <footer class="composer">
    <nav id="session-nav" class="session-nav" hidden aria-label="Lesson sessions">
      <div id="parent-return" class="parent-return" hidden>
        <button class="btn" id="parent-return-button" data-act="parent">← Back to main chat</button>
        <small id="parent-step"></small>
      </div>
      <details id="child-sessions" hidden><summary id="child-summary">Side lessons</summary><div id="child-list"></div></details>
    </nav>
    <section class="quiz-composer" id="quiz" hidden aria-label="Lesson quiz">
      <label for="quiz-answer">Quiz answer</label>
      <p id="quiz-prompt"></p>
      <textarea id="quiz-answer" rows="2" aria-describedby="quiz-prompt" placeholder="Write your quiz answer here…"></textarea>
      <div class="row">
        <button class="btn primary" id="submit-answer" data-act="answer">Submit answer</button>
        <button class="btn ghost" id="quiz-hint" data-act="hint">Hint</button>
        <button class="btn ghost" id="quiz-skip" data-act="skip">Skip</button>
      </div>
    </section>
    <label for="input" id="input-label">Message</label>
    <textarea id="input" rows="3" placeholder="Ask about the code, or describe a bug…"></textarea>
    <div class="row">
      <button class="btn ghost" data-act="city">City</button>
      <button class="btn ghost" data-act="map">Code map</button>
      <button class="btn ghost" id="new-session" data-act="new">New independent session</button>
      <span class="grow"></span>
      <button class="btn stop" id="stop" data-act="stop" title="Stop the agent (Esc)" hidden>■ Stop</button>
      <button class="btn ghost" id="side" data-act="side" hidden title="Ask this in a side lesson. The main chat waits where it is, and you can come back any time.">Side lesson ↗</button>
      <button class="btn primary" id="send" data-act="send">Send</button>
    </div>
  </footer>`;

const input = document.getElementById('input') as HTMLTextAreaElement;
const quizInput = document.getElementById('quiz-answer') as HTMLTextAreaElement;
input.value = saved.draft ?? '';
input.addEventListener('input', persistDrafts);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && session?.busy) send({ type: 'stop' });
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
});

quizInput.addEventListener('input', persistDrafts);
quizInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && session?.busy) send({ type: 'stop' });
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submitAnswer();
  }
});

/** Send continues the chat. A side lesson only opens when the user presses "Side lesson ↗". */
function submit(branch = false): void {
  const text = input.value.trim();
  if (!text || !session || session.busy || !meta.agentFound) {
    if (branch && !text) input.focus();
    return;
  }
  send(branch ? { type: 'send', text, branch: true } : { type: 'send', text });
  input.value = '';
  input.placeholder = 'Ask about the code, or describe a bug…';
  persistDrafts();
}

function submitAnswer(): void {
  const text = quizInput.value.trim();
  if (!text || !session || !quizReady(session) || !meta.agentFound) return;
  send({ type: 'answer', text });
  quizInput.value = '';
  persistDrafts();
}

function setMood(mood: BuddyMood): void {
  const pip = document.getElementById('pip')!;
  pip.classList.remove('m-point', 'm-cheer', 'm-worry', 'm-think');
  if (mood !== 'idle') pip.classList.add(`m-${mood}`);
  if (moodTimer) clearTimeout(moodTimer);
  if (mood === 'cheer' || mood === 'worry') moodTimer = setTimeout(() => pip.classList.remove(`m-${mood}`), 1800);
}

function say(text: string, mood: BuddyMood): void {
  const b = document.getElementById('bubble')!;
  b.textContent = text;
  b.classList.remove('pop');
  void b.offsetWidth;
  b.classList.add('pop');
  setMood(mood);
}

function floatReward(points: number): void {
  const el = document.createElement('span');
  el.className = 'float';
  el.textContent = `+${points}`;
  document.querySelector('.head')!.appendChild(el);
  setTimeout(() => el.remove(), 1300);
}

// ---------- rendering ----------

function personaCard(s: Session): string {
  const p = s.profile;
  if (!p.persona) return '';
  const notes = (p.notes ?? []).slice(-3);
  const limits = p.off_limits?.length ? `<div class="limits">Off-limits: ${p.off_limits.map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
  return `<details class="persona" ${saved.personaOpen ? 'open' : ''}>
    <summary><span class="lbl">Talking to</span> <strong>${PERSONA[p.persona] ?? esc(p.persona)}</strong>
      <span class="conf">${Math.round((p.confidence ?? 0) * 100)}% sure</span></summary>
    ${notes.length ? `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}${limits}
  </details>`;
}

const loc = (a: { file: string; start: number; end: number }) => `${a.file}:${a.start}${a.end !== a.start ? `–${a.end}` : ''}`;

/**
 * The lesson for a reply. Opt-in: first a compact card you can start or skip; only a started lesson highlights
 * code (one step at a time, Back/Next); a closed lesson shrinks to a chip you can reopen.
 * One question at a time: if the reply already ends with a question, the lesson adds no check of its own.
 */
function walkthroughCard(s: Session): string {
  const w = s.walkthrough;
  if (!w?.steps.length) return '';
  const state = s.lesson ?? 'offered';
  const meta = `${w.steps.length} steps · about ${w.minutes} min`;
  if (s.staleLessonFiles?.length) {
    return `<section class="card walk"><span class="lbl">Saved lesson · step ${s.currentStep + 1} of ${w.steps.length}</span>
      <p>The shared code changed in ${s.staleLessonFiles.map((f) => `<code>${esc(f)}</code>`).join(', ')}.
      Your place is saved, but highlights and the quiz are paused.</p>
      <button class="btn" data-act="refresh" ${s.busy ? 'disabled' : ''}>Refresh lesson from current code</button></section>`;
  }
  if (state === 'closed') {
    return `<div class="lesson-chip"><span class="lbl">Lesson</span> ${esc(meta)}
      <button class="link" data-act="start">Open</button></div>`;
  }
  if (state === 'offered') {
    const list = w.steps.map((st, k) => `<li><span class="pin sm">${k + 1}</span>${esc(st.title)}</li>`).join('');
    return `<section class="card walk offered">
      <div class="card-top"><span class="lbl">Lesson · ${esc(meta)}</span></div>
      <ol class="outline">${list}</ol>
      <div class="row"><button class="btn primary" data-act="start">Start lesson</button>
        <button class="btn ghost" data-act="exit">Not now</button></div>
    </section>`;
  }
  const i = Math.min(s.currentStep, w.steps.length - 1);
  const st = w.steps[i];
  const dots = w.steps
    .map((x, k) => `<button class="dot-step ${k === i ? 'cur' : ''}" data-act="step" data-i="${k}" title="${esc(x.title)}">${k + 1}</button>`)
    .join('');
  const last = i === w.steps.length - 1;
  return `<section class="card walk">
    <div class="card-top"><span class="lbl">Lesson · step ${i + 1} of ${w.steps.length}</span>
      <span class="top-actions"><button class="link" data-act="replay" title="Play all steps again">▶ Replay</button>
      <span class="sep" aria-hidden="true">|</span>
      <button class="link" data-act="exit" title="Close the lesson and clear highlights (Esc)">✕ Exit</button></span></div>
    <div class="cur-step" data-i="${i}">
      <div class="st-head"><span class="pin">${i + 1}</span><span class="st-title">${esc(st.title)}</span></div>
      <p class="st-text">${esc(st.text)}</p>
      <a href="#" class="ref" data-act="ref" data-ref="${esc(loc(st.anchor))}">${esc(loc(st.anchor))}</a>
    </div>
    <div class="walk-nav">
      <button class="btn ghost" data-act="back" ${i === 0 ? 'disabled' : ''}>← Back</button>
      <div class="dots">${dots}</div>
      <button class="btn ${last ? 'ghost' : 'primary'}" data-act="next" ${last ? 'disabled' : ''}>Next →</button>
    </div>
    ${last ? `<div class="row end"><button class="btn" data-act="finish">Finish lesson</button></div>` : ''}
  </section>`;
}

const ref = (f: string) => `<a href="#" class="ref" data-act="ref" data-ref="${esc(f)}">${esc(f)}</a>`;
const codeOnly = (files: string[]) => files.filter((f) => /\.(py|pyi|ts|tsx|js|jsx|mjs|go|rs|java|kt|rb|php|cs|swift|vue|svelte|sql)$/i.test(f));

/** "Looked at web.py, orders.py · changed nothing · tests pass": what the agent did, in one quiet line. */
function didLine(s: Session, turn: number): string {
  const info = s.turnInfo[turn];
  if (!info) return '';
  const read = codeOnly(info.files_read).filter((f) => !info.files_changed.includes(f));
  const parts: string[] = [];
  if (read.length) parts.push(`Looked at ${read.slice(0, 3).map(ref).join(', ')}${read.length > 3 ? ` +${read.length - 3} more` : ''}`);
  parts.push(info.files_changed.length ? `changed ${info.files_changed.length} ${info.files_changed.length === 1 ? 'file' : 'files'}` : 'changed nothing');
  if (info.tests) parts.push(info.tests_ok ? '<span class="ok">tests pass</span>' : '<span class="bad">tests failing</span>');
  return `<div class="did">${parts.join(' · ')}</div>`;
}

/** Each file the agent changed, with line counts and a button to open VS Code's diff view. */
function changesCard(s: Session, turn: number): string {
  const changes = s.changes[turn] ?? [];
  if (!changes.length) return '';
  const rows = changes
    .map(
      (c) => `<li>${ref(c.file)} <span class="plus">+${c.added}</span> <span class="minus">−${c.removed}</span>
        <span class="row-btns"><button class="btn sm" data-act="openfile" data-file="${esc(c.file)}" title="Open the file as it is now">Open file</button>
        <button class="btn sm" data-act="diff" data-turn="${turn}" data-file="${esc(c.file)}" title="Before and after, side by side">View diff</button></span></li>`,
    )
    .join('');
  return `<section class="changes"><span class="lbl">Changes</span><ul>${rows}</ul></section>`;
}

const TRAIL_TITLE = { flow: 'Flow', links: 'Connections', where: 'Where' } as const;

/**
 * "Show me how it runs / how these connect / where is it": the places, in order, as chips. Click one to jump to it,
 * or light them all. It needs no lesson. Hovering a chip shows its lines in the code.
 */
function trailCard(s: Session, turn: number): string {
  const t = s.trails?.[turn];
  if (!t?.items.length) return '';
  const lit = s.litTrail?.turn === turn;
  const idx = lit ? s.litTrail?.index : undefined;
  const chips = t.items
    .map((it, i) => {
      const cur = idx === i ? ' cur' : '';
      const num = t.kind === 'where' ? '' : `<span class="pin sm">${i + 1}</span>`;
      const chip = `<button class="trail-chip${cur}" data-act="trail" data-turn="${turn}" data-i="${i}" title="${esc(loc(it.anchor))}">${num}${esc(it.label)}</button>`;
      return t.kind === 'flow' && i < t.items.length - 1 ? `${chip}<span class="arrow" aria-hidden="true">›</span>` : chip;
    })
    .join('');
  const many = t.items.length > 1;
  const action = lit
    ? `<button class="link" data-act="trail-hide" title="Clear the highlights (Esc)">✕ Hide</button>`
    : `<button class="link" data-act="trail-all" data-turn="${turn}" title="Light these up in your code">▶ Show in code</button>`;
  return `<section class="trail ${lit ? 'lit' : ''}">
    <div class="card-top"><span class="lbl">${TRAIL_TITLE[t.kind]}${many ? ` · ${t.items.length} places` : ''}</span><span class="top-actions">${action}</span></div>
    <div class="trail-chips ${t.kind}">${chips}</div>
  </section>`;
}

/** What each persona changes about the answer, in the user's words (shown on hover). */
const STYLE: Record<string, string> = {
  beginner: 'Plain words, where I looked and why, and a check question. Longer lessons with small steps.',
  engineer: 'Short: cause, change, test result. No questions you did not need.',
  vibe_coder: 'Gets it working, then says what changed, what could bite you, and asks one quick check.',
};
const INTENT: Record<string, string> = {
  fix: 'Fixing', explain: 'Explaining', hints: 'Hints only, the fix is yours', review_attempt: 'Reviewing your attempt',
  add_test: 'Adding a test', undo: 'Undoing', question: 'Answering', risky: 'Risky request: asked before acting',
};
const MAY_EDIT = new Set(['fix', 'add_test', 'undo']);

/**
 * How this reply was shaped, from the agent's own record of the turn (events.jsonl): who it thought you were, what it
 * thought you wanted, and any guard rail that held. Makes the persona and the rules visible while you code.
 */
function howLine(s: Session, turn: number): string {
  const info = s.turnInfo[turn];
  if (!info?.persona) return '';
  const chips: string[] = [];
  const prevTurn = Object.keys(s.turnInfo).map(Number).filter((t) => t < turn).sort((a, b) => b - a)[0];
  const switched = prevTurn !== undefined && s.turnInfo[prevTurn]?.persona && s.turnInfo[prevTurn]?.persona !== info.persona;
  const who = PERSONA[info.persona] ?? info.persona;
  chips.push(`<span class="how-chip persona" title="${esc(STYLE[info.persona] ?? '')}">${switched ? `Now: ${esc(who)}` : esc(who)}</span>`);
  if (info.intent && INTENT[info.intent]) chips.push(`<span class="how-chip">${esc(INTENT[info.intent])}</span>`);
  if (info.intent && !MAY_EDIT.has(info.intent) && !info.files_changed.length) {
    chips.push('<span class="how-chip safe" title="It only had read-only tools for this message">Your code untouched</span>');
  }
  const kept = (s.profile.off_limits ?? []).filter((f) => !info.files_changed.some((c) => c === f || c.startsWith(`${f.replace(/\/$/, '')}/`)));
  if (info.intent && MAY_EDIT.has(info.intent) && kept.length) {
    chips.push(`<span class="how-chip safe" title="You put these off-limits">Left ${kept.map(esc).join(', ')} alone</span>`);
  }
  for (const r of info.refused ?? []) chips.push(`<span class="how-chip warn" title="A guard rail blocked this">Blocked: ${esc(r)}</span>`);
  return `<div class="how" aria-label="How this was answered">${chips.join('')}</div>`;
}

/** The check question a reply ended with, made visible: answer it in the chat, or after the lesson if there is one. */
function askLine(s: Session, turn: number): string {
  const q = s.turnInfo[turn]?.question;
  if (!q) return '';
  const lesson = !!(s.walkthrough?.turn === turn && s.walkthrough.steps.length);
  if (lesson && s.completedLessonTurn !== turn) {
    return '<div class="ask-line muted"><span class="q-mark">?</span>A check question waits at the end of the lesson.</div>';
  }
  if (lesson) return '';
  return `<div class="ask-line"><span class="q-mark">?</span><div><b>${esc(q)}</b><small>Answer it in the chat when you're ready.</small></div></div>`;
}

const GRADE: Record<string, string> = { correct: '✓ Correct', partly: '◐ Partly right', wrong: '✗ Not quite' };

function chat(s: Session): string {
  if (!s.messages.length) {
    return `<section class="empty"><p>Try:</p>
      <button class="chip" data-act="suggest">Why does nothing happen when I click Place order?</button>
      <button class="chip" data-act="suggest">How does the retry logic work?</button>
      <button class="chip" data-act="suggest">Fix the failing test, smallest change please.</button></section>`;
  }
  return `<section class="chat">${s.messages
    .map((m) => {
      if (m.role === 'user') {
        const sel = m.selection ? `<div class="sel">${esc(m.selection.file)}:${m.selection.start}–${m.selection.end}</div>` : '';
        const grade = m.grade ? `<div class="grade g-${m.grade}">${GRADE[m.grade]}</div>` : '';
        return `<div class="msg user">${sel}${esc(m.text)}</div>${grade}`;
      }
      if (m.pending) {
        // While the agent works: show its reply as it streams in.
        const body = m.text ? markdown(m.text) : '<span class="typing"><i></i><i></i><i></i></span>';
        return `<div class="msg agent pending">${body}</div>`;
      }
      // Finished reply: the answer in short, what was done, changes, the lesson, then the full text folded.
      const summary = s.turnInfo[m.turn]?.summary;
      const walk = s.walkthrough && s.walkthrough.turn === m.turn ? walkthroughCard(s) : '';
      const full = summary
        ? `<details class="full"><summary>Full explanation</summary><div class="full-body">${markdown(m.text)}</div></details>`
        : `<div class="full-body">${markdown(m.text)}</div>`;
      return `<div class="msg agent">
          ${howLine(s, m.turn)}
          ${summary ? `<div class="short"><span class="lbl">In short</span><p>${esc(summary)}</p></div>` : ''}
          ${askLine(s, m.turn)}
          ${didLine(s, m.turn)}${changesCard(s, m.turn)}${trailCard(s, m.turn)}${walk}${full}
        </div>`;
    })
    .join('')}</section>`;
}

function render(): void {
  const s = session;
  const main = document.getElementById('main')!;
  const nearBottom = main.scrollHeight - main.scrollTop - main.clientHeight < 80;
  if (!s) return;
  const parent = navigation?.parent;
  const children = navigation?.children ?? [];
  document.getElementById('session-nav')!.hidden = !parent && !children.length;
  document.getElementById('parent-return')!.hidden = !parent;
  const returnButton = document.getElementById('parent-return-button') as HTMLButtonElement;
  returnButton.disabled = s.busy;
  returnButton.title = parent?.title ?? '';
  document.getElementById('parent-step')!.textContent = parent?.total ? `It's waiting at lesson step ${parent.step} of ${parent.total}` : parent ? 'It waits where you left it' : '';
  document.getElementById('child-sessions')!.hidden = !children.length;
  document.getElementById('child-summary')!.textContent = `Side lessons (${children.length})`;
  document.getElementById('input-label')!.textContent = parent ? 'Side lesson' : 'Message';
  document.getElementById('child-list')!.innerHTML = children.map((child) =>
    `<button class="btn child-link" data-act="child" data-id="${esc(child.id)}" ${s.busy ? 'disabled' : ''}>${esc(child.title)}</button>`).join('');
  const ready = quizReady(s);
  document.getElementById('quiz')!.hidden = !ready;
  document.getElementById('quiz-prompt')!.textContent = ready ? s.pending?.question ?? '' : '';
  quizInput.disabled = !ready || !meta.agentFound;
  for (const id of ['submit-answer', 'quiz-hint', 'quiz-skip']) {
    (document.getElementById(id) as HTMLButtonElement).disabled = !ready || !meta.agentFound;
  }
  document.getElementById('quiz-skip')!.title = s.mode === 'strict' ? 'Strict: skipping a check on code the agent changed sets that building on fire' : 'Skip this quiz (no penalty in lenient mode)';
  (document.getElementById('new-session') as HTMLButtonElement).disabled = s.busy;
  document.getElementById('pts')!.textContent = `★ ${s.points}`;
  document.getElementById('m-lenient')!.classList.toggle('on', s.mode === 'lenient');
  document.getElementById('m-strict')!.classList.toggle('on', s.mode === 'strict');
  // While the agent works, Send turns into Stop.
  const sendBtn = document.getElementById('send') as HTMLButtonElement;
  sendBtn.disabled = !meta.agentFound;
  sendBtn.hidden = s.busy;
  sendBtn.textContent = 'Send';
  const sideBtn = document.getElementById('side') as HTMLButtonElement;
  sideBtn.hidden = s.busy || !navigation?.canBranch;
  sideBtn.disabled = !meta.agentFound;
  const stopBtn = document.getElementById('stop') as HTMLButtonElement;
  stopBtn.hidden = !s.busy;
  stopBtn.disabled = s.status === 'Stopping…';

  const missing = meta.agentFound
    ? ''
    : `<div class="fb no">Can't find the agent at <code>${esc(meta.agentPath)}</code>. Set <code>groundwork.agentPath</code> to your team repo folder.</div>`;
  const status = s.busy && s.status ? `<div class="status"><span class="dot"></span>${esc(s.status)}</div>` : '';
  const error = s.error ? `<div class="fb no">${esc(s.error)}</div>` : '';
  main.innerHTML = missing + personaCard(s) + chat(s) + status + error;

  input.placeholder = parent ? 'Ask more in this side lesson…' : 'Ask about the code, or describe a bug…';
  main.querySelector('details.persona')?.addEventListener('toggle', (e) => {
    saved.personaOpen = (e.target as HTMLDetailsElement).open;
    persistDrafts();
  });
  if (nearBottom || s.busy) main.scrollTop = main.scrollHeight;
}

// ---------- events ----------

document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'send') submit();
  else if (act === 'side') submit(true);
  else if (act === 'answer') submitAnswer();
  else if (act === 'finish') send({ type: 'finishLesson' });
  else if (act === 'parent') send({ type: 'returnToParent' });
  else if (act === 'child') send({ type: 'openChild', id: el.dataset.id ?? '' });
  else if (act === 'refresh') send({ type: 'refreshLesson' });
  else if (act === 'stop') send({ type: 'stop' });
  else if (act === 'mode') send({ type: 'setMode', mode: el.dataset.mode as Mode });
  else if (act === 'city') send({ type: 'openCity' });
  else if (act === 'map') send({ type: 'openMap' });
  else if (act === 'new') send({ type: 'newSession' });
  else if (act === 'replay') send({ type: 'replay' });
  else if (act === 'step') send({ type: 'openStep', index: Number(el.dataset.i) });
  else if (act === 'start') send({ type: 'startLesson' });
  else if (act === 'exit') send({ type: 'exitLesson' });
  else if (act === 'next') send({ type: 'stepBy', delta: 1 });
  else if (act === 'back') send({ type: 'stepBy', delta: -1 });
  else if (act === 'hint') send({ type: 'hint' });
  else if (act === 'skip') send({ type: 'skipQuestion' });
  else if (act === 'trail') send({ type: 'showTrail', turn: Number(el.dataset.turn), index: Number(el.dataset.i) });
  else if (act === 'trail-all') send({ type: 'showTrail', turn: Number(el.dataset.turn) });
  else if (act === 'trail-hide') send({ type: 'hideTrail' });
  else if (act === 'tab') send({ type: 'openTab' });
  else if (act === 'openfile') send({ type: 'openFile', file: el.dataset.file ?? '' });
  else if (act === 'diff')send({ type: 'viewDiff', turn: Number(el.dataset.turn), file: el.dataset.file ?? '' });
  else if (act === 'ref') {
    e.preventDefault();
    send({ type: 'openRef', ref: el.dataset.ref ?? '' });
  } else if (act === 'suggest') {
    input.value = el.textContent ?? '';
    input.focus();
  }
});

let hovered: string | undefined;
document.addEventListener('mouseover', (e) => {
  const target = (e.target as HTMLElement).closest<HTMLElement>('.cur-step, .dot-step, .trail-chip');
  const isChip = !!target?.classList.contains('trail-chip');
  const key = target ? `${isChip ? `t${target.dataset.turn}-` : ''}${target.dataset.i}` : undefined;
  if (key === hovered) return;
  hovered = key;
  const anchor = !target
    ? undefined
    : isChip
      ? session?.trails?.[Number(target.dataset.turn)]?.items[Number(target.dataset.i)]?.anchor
      : session?.walkthrough?.steps[Number(target.dataset.i)]?.anchor;
  send({ type: 'hoverAnchor', anchor });
});

window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  const m = e.data;
  if (m.type === 'state') {
    const switched = session?.id !== m.session.id;
    if (switched && session) {
      drafts[session.id] = input.value;
      scrollPositions.set(session.id, document.getElementById('main')!.scrollTop);
    }
    if (quizKey) quizDrafts[quizKey] = quizInput.value;
    session = m.session;
    meta = m.meta;
    navigation = m.navigation;
    const nextKey = session.pending ? `${session.id}:${session.pending.turn}` : undefined;
    if (nextKey !== quizKey) {
      quizKey = nextKey;
      quizInput.value = quizKey ? quizDrafts[quizKey] ?? '' : '';
    }
    if (switched) {
      input.value = drafts[session.id] ?? (Object.keys(drafts).length ? '' : saved.draft ?? '');
      hovered = undefined;
    }
    persistDrafts();
    render();
    if (switched && scrollPositions.has(session.id)) document.getElementById('main')!.scrollTop = scrollPositions.get(session.id)!;
  } else if (m.type === 'buddy') say(m.text, m.mood);
  else if (m.type === 'reward') floatReward(m.points);
});

send({ type: 'ready' });
