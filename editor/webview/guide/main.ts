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
const saved = (vscode.getState() as { draft?: string } | undefined) ?? {};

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
  <footer class="composer">
    <textarea id="input" rows="3" placeholder="Ask about the code, or describe a bug…"></textarea>
    <div class="row">
      <button class="btn ghost" data-act="city">Open city</button>
      <button class="btn ghost" data-act="new">New session</button>
      <span class="grow"></span>
      <button class="btn" id="stop" data-act="stop" hidden>Stop</button>
      <button class="btn primary" id="send" data-act="send">Send</button>
    </div>
  </footer>`;

const input = document.getElementById('input') as HTMLTextAreaElement;
input.value = saved.draft ?? '';
input.addEventListener('input', () => vscode.setState({ draft: input.value }));
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submit();
  }
});

function submit(): void {
  const text = input.value.trim();
  if (!text || session?.busy) return;
  send({ type: 'send', text });
  input.value = '';
  vscode.setState({ draft: '' });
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
  return `<section class="card persona">
    <div class="lbl">How I think you learn</div>
    <div class="who"><strong>${PERSONA[p.persona] ?? esc(p.persona)}</strong><span class="conf">${Math.round((p.confidence ?? 0) * 100)}% sure</span></div>
    ${notes.length ? `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}${limits}
  </section>`;
}

function walkthroughCard(s: Session): string {
  const w = s.walkthrough;
  if (!w?.steps.length) return '';
  const steps = w.steps
    .map(
      (st, i) => `<li class="step ${i === s.currentStep ? 'cur' : ''}" data-act="step" data-i="${i}" tabindex="0">
        <span class="pin">${i + 1}</span>
        <div><div class="st-title">${esc(st.title)}</div><div class="st-text">${esc(st.text)}</div>
        <div class="loc">${esc(st.anchor.file)}:${st.anchor.start}${st.anchor.end !== st.anchor.start ? `–${st.anchor.end}` : ''}</div></div>
      </li>`,
    )
    .join('');
  return `<section class="card walk">
    <div class="card-top"><span class="lbl">Walkthrough · ${w.steps.length} steps · about ${w.minutes} min</span><button class="link" data-act="replay">Replay ▶</button></div>
    <ol class="steps">${steps}</ol>
    ${w.check_question ? `<div class="check"><span class="lbl">Pip's check</span>${esc(w.check_question)}</div>` : ''}
  </section>`;
}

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
        return `<div class="msg user">${sel}${esc(m.text)}</div>`;
      }
      const body = m.text ? markdown(m.text) : '<span class="typing"><i></i><i></i><i></i></span>';
      return `<div class="msg agent ${m.pending ? 'pending' : ''}">${body}</div>`;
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
  main.innerHTML = missing + personaCard(s) + walkthroughCard(s) + chat(s) + status + error;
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
  else if (act === 'new') send({ type: 'newSession' });
  else if (act === 'replay') send({ type: 'replay' });
  else if (act === 'step') send({ type: 'openStep', index: Number(el.dataset.i) });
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
  const step = (e.target as HTMLElement).closest<HTMLElement>('.step');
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
