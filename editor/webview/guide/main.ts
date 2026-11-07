// The Guide panel: Pip, who Pip thinks you are, the walkthrough (hover a step to see it in the code), the chat.
// It only draws what the extension sends; every action is posted back as a ToExt message.
import './guide.css';
import type { Mode, Session } from '../../src/shared/types';
import type { BuddyMood, Meta, ToExt, ToPanel } from '../../src/shared/messages';
import { PIP_SVG } from './pip';
import { esc, markdown } from './markdown';

const vscode = acquireVsCodeApi();
const send = (m: ToExt) => vscode.postMessage(m);

let session: Session | undefined;
let meta: Meta = { agentFound: true, agentPath: '' };
let moodTimer: ReturnType<typeof setTimeout> | undefined;
const saved = (vscode.getState() as { draft?: string; personaOpen?: boolean } | undefined) ?? {};

const PERSONA: Record<string, string> = { beginner: 'Beginner', engineer: 'Engineer', vibe_coder: 'Vibe coder' };

const app = document.getElementById('app')!;
app.innerHTML = `
  <header class="head">
    <span class="brand">GROUNDWORK</span>
    <div class="seg" role="group" aria-label="Mode">
      <button data-act="mode" data-mode="lenient" id="m-lenient">Lenient</button>
      <button data-act="mode" data-mode="strict" id="m-strict">Strict</button>
    </div>
    <span class="pts" id="pts">★ 0</span>
  </header>
  <section class="buddy-row">${PIP_SVG}<div class="bubble" id="bubble" aria-live="polite">Hi, I'm Pip. Ask me about this code, or select some code and press Ctrl+Alt+G.</div></section>
  <main id="main"></main>
  <section class="ask-card" id="ask" hidden aria-live="polite">
    <div class="ask-head"><span class="q-mark">?</span><span class="lbl">Pip asks</span></div>
    <p class="ask-q" id="askQ"></p>
    <textarea id="answer" rows="2" placeholder="Your answer, in your own words…"></textarea>
    <div class="row">
      <button class="btn primary" data-act="sendAnswer">Answer</button>
      <button class="btn ghost" data-act="hint">Give me a hint</button>
      <span class="grow"></span>
      <button class="btn ghost" data-act="skip" id="skipBtn">Skip</button>
    </div>
  </section>
  <footer class="composer">
    <textarea id="input" rows="3" placeholder="Ask about the code, or describe a bug…"></textarea>
    <div class="row">
      <button class="btn ghost" data-act="city">City</button>
      <button class="btn ghost" data-act="map">Code map</button>
      <button class="btn ghost" data-act="new">New session</button>
      <span class="grow"></span>
      <button class="btn" id="stop" data-act="stop" hidden>Stop</button>
      <button class="btn primary" id="send" data-act="send">Send</button>
    </div>
  </footer>`;

const input = document.getElementById('input') as HTMLTextAreaElement;
input.value = saved.draft ?? '';
input.addEventListener('input', () => vscode.setState({ ...saved, draft: input.value }));
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submit();
  }
});

const answer = document.getElementById('answer') as HTMLTextAreaElement;
answer.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submitAnswer();
  }
});

function submitAnswer(): void {
  const text = answer.value.trim();
  if (!text || session?.busy) return;
  send({ type: 'answer', text });
  answer.value = '';
}

function submit(): void {
  const text = input.value.trim();
  if (!text || session?.busy) return;
  send({ type: 'send', text });
  input.value = '';
  input.placeholder = 'Ask about the code, or describe a bug…';
  vscode.setState({ ...saved, draft: '' });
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
    ${last ? `<div class="row end"><button class="btn" data-act="exit">Finish lesson</button></div>` : ''}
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
        <button class="btn sm" data-act="diff" data-turn="${turn}" data-file="${esc(c.file)}">View diff</button></li>`,
    )
    .join('');
  return `<section class="changes"><span class="lbl">Changes</span><ul>${rows}</ul></section>`;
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
          ${summary ? `<div class="short"><span class="lbl">In short</span><p>${esc(summary)}</p></div>` : ''}
          ${didLine(s, m.turn)}${changesCard(s, m.turn)}${walk}${full}
        </div>`;
    })
    .join('')}</section>`;
}

function render(): void {
  const s = session;
  const main = document.getElementById('main')!;
  const nearBottom = main.scrollHeight - main.scrollTop - main.clientHeight < 80;
  if (!s) return;
  document.getElementById('pts')!.textContent = `★ ${s.points}`;
  document.getElementById('m-lenient')!.classList.toggle('on', s.mode === 'lenient');
  document.getElementById('m-strict')!.classList.toggle('on', s.mode === 'strict');
  (document.getElementById('send') as HTMLButtonElement).disabled = s.busy || !meta.agentFound;
  document.getElementById('stop')!.hidden = !s.busy;

  const missing = meta.agentFound
    ? ''
    : `<div class="fb no">Can't find the agent at <code>${esc(meta.agentPath)}</code>. Set <code>groundwork.agentPath</code> to your team repo folder.</div>`;
  const status = s.busy && s.status ? `<div class="status"><span class="dot"></span>${esc(s.status)}</div>` : '';
  const error = s.error ? `<div class="fb no">${esc(s.error)}</div>` : '';
  main.innerHTML = missing + personaCard(s) + chat(s) + status + error;

  // Pip's open question, pinned above the input until it's answered or skipped.
  const ask = document.getElementById('ask')!;
  const showAsk = !!s.pending && !s.busy;
  ask.hidden = !showAsk;
  if (showAsk) {
    document.getElementById('askQ')!.textContent = s.pending!.question;
    document.getElementById('skipBtn')!.title = s.mode === 'strict' ? 'Skipping starts a fire in your city (strict mode)' : 'Skip this question';
  }
  input.placeholder = showAsk ? 'Or ask something else…' : 'Ask about the code, or describe a bug…';
  main.querySelector('details.persona')?.addEventListener('toggle', (e) => {
    saved.personaOpen = (e.target as HTMLDetailsElement).open;
    vscode.setState({ ...saved, draft: input.value });
  });
  if (nearBottom || s.busy) main.scrollTop = main.scrollHeight;
}

// ---------- events ----------

document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'send') submit();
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
  else if (act === 'sendAnswer') submitAnswer();
  else if (act === 'hint') send({ type: 'hint' });
  else if (act === 'skip') send({ type: 'skipQuestion' });
  else if (act === 'diff') send({ type: 'viewDiff', turn: Number(el.dataset.turn), file: el.dataset.file ?? '' });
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
  const step = (e.target as HTMLElement).closest<HTMLElement>('.cur-step, .dot-step');
  const key = step?.dataset.i;
  if (key === hovered) return;
  hovered = key;
  const anchor = key !== undefined ? session?.walkthrough?.steps[Number(key)]?.anchor : undefined;
  send({ type: 'hoverAnchor', anchor });
});

window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  const m = e.data;
  if (m.type === 'state') {
    session = m.session;
    meta = m.meta;
    render();
  } else if (m.type === 'buddy') say(m.text, m.mood);
  else if (m.type === 'reward') floatReward(m.points);
});

send({ type: 'ready' });
