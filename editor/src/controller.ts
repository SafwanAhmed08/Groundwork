// One user message: run ./agent (streaming the reply into the panel) → commit the workspace like the harness →
// read the agent's side files → update highlights, Pip, the profile card and the city.
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import type { Anchor, ChatMessage, Mode, Session, Walk } from './shared/types';
import type { BuddyMood, Meta, ToExt } from './shared/messages';
import { uid } from './shared/ids';
import { AgentRun, changedFiles, commitTurn, findAgent, headSha, isGitRepo, sideDir } from './agent/runner';
import {
  appendEditorEvent,
  carryProfile,
  readCodeMap,
  readEditorEvents,
  readEvents,
  readHistory,
  readMayor,
  readProfile,
  readWalkthrough,
  writeActivity,
} from './agent/sideFiles';
import { computeCity } from './game/city';
import { computeMetrics } from './game/metrics';
import { sessionNotes } from './game/notes';
import { validateAnchor } from './context/snippets';
import { readText, toUri, workspaceRoot } from './context/files';
import { LessonSessions } from './lessonSessions';
import { quizReady } from './shared/lessonProgress';
import { EditFollower, RevisionProvider } from './editor/follow';
import type { EditorEffects } from './editor/effects';
import type { ActivityTracker } from './editor/tracker';
import type { PanelHub } from './views/PanelHub';

const STUCK_ON_FILE_SEC = 300;
const STUCK_DEBUGGING_SEC = 600;

function freshSession(mode: Mode): Session {
  return {
    id: `gw-${Date.now().toString(36)}-${uid('s')}`,
    messages: [],
    turns: 0,
    currentStep: 0,
    profile: {},
    turnInfo: {},
    changes: {},
    city: [],
    feed: [],
    points: 0,
    mode,
    busy: false,
  };
}

/** The question a reply ends with (its whole last sentence), if any. A dot inside `a.b` is not a sentence break. */
function replyQuestion(text: string): string {
  const t = text.trim().replace(/[\s*_`"')]+$/, '');
  if (!t.endsWith('?')) return '';
  const last = t.split(/(?<=[.!?])\s+|\n+/).pop() ?? '';
  return last.replace(/^[*_\s]+|[*_\s]+$/g, '').replace(/^(quick check|check|question|over to you)\s*:\s*/i, '');
}

export class Controller {
  private sessions: LessonSessions;
  private transitioning = false;
  private get session(): Session { return this.sessions.current; }
  private run?: AgentRun;
  private pushTimer?: ReturnType<typeof setTimeout>;
  private warnedGit = false;
  private readonly nudged = new Set<string>();
  private readonly follower: EditFollower;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly fx: EditorEffects,
    private readonly hub: PanelHub,
    private readonly tracker: ActivityTracker,
  ) {
    this.sessions = new LessonSessions(freshSession(vscode.workspace.getConfiguration('groundwork').get<Mode>('mode', 'lenient')));
    const timer = setInterval(() => this.checkStuck(), 30_000);
    // Watch the agent write: open the file it's editing and mark the lines in green.
    this.follower = new EditFollower((file, start, end) => {
      this.session.status = `Editing ${file}…`;
      void this.fx.showEdit(file, start, end);
      this.pushSoon();
    });
    ctx.subscriptions.push(
      { dispose: () => { clearInterval(timer); clearTimeout(this.pushTimer); this.run?.stop(); } },
      this.follower,
      vscode.workspace.registerTextDocumentContentProvider(RevisionProvider.scheme, new RevisionProvider()),
    );
  }

  /** Pip offers help when the user seems stuck: a long time in one file, or a long debugging session. */
  private checkStuck(): void {
    if (this.session.busy) return;
    const dwell = this.tracker.dwelling();
    if (dwell && dwell.seconds > STUCK_ON_FILE_SEC && !this.nudged.has(dwell.file)) {
      this.nudged.add(dwell.file);
      this.buddy('think', `You've been in ${dwell.file} for a while. Want me to walk you through it? Select the confusing part and press Ctrl+Alt+G.`);
      return;
    }
    if (this.tracker.debuggingFor() > STUCK_DEBUGGING_SEC && !this.nudged.has('debug')) {
      this.nudged.add('debug');
      this.buddy('think', 'Long debugging session. Tell me what you expected to happen and what happens instead, and I\'ll trace it with you.');
    }
  }

  private sideDir(): string {
    return sideDir(this.stateDir(), this.session.id);
  }

  private meta(): Meta {
    const spec = findAgent(this.ctx);
    return { agentFound: !!spec, agentPath: spec?.agentFile ?? path.resolve(this.ctx.extensionUri.fsPath, '..', 'agent') };
  }

  pushState(): void {
    this.hub.post({ type: 'state', session: this.session, meta: this.meta(), navigation: this.sessions.navigation() });
  }

  /** Streaming updates arrive many times a second; send at most ~8 per second. */
  private pushSoon(): void {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      this.pushState();
    }, 120);
  }

  private stateDir(): string {
    return path.join(this.ctx.globalStorageUri.fsPath, 'state');
  }

  async handle(m: ToExt): Promise<void> {
    try {
      switch (m.type) {
        case 'ready':
          this.pushState();
          return;
        case 'send':
          return await this.send(m.text, m.selection);
        case 'returnToParent':
          return await this.switchLesson();
        case 'openChild':
          return await this.switchLesson(m.id);
        case 'refreshLesson':
          if (this.session.staleLessonFiles?.length) {
            await this.send(`Explain this saved lesson again using current code, without editing files.\n\n${this.sessions.context(false)}`, undefined, false);
          }
          return;
        case 'stop':
          if (this.run) {
            this.session.status = 'Stopping…';
            this.pushState();
            this.run.stop();
          }
          return;
        case 'openTab':
          return void (await vscode.commands.executeCommand('groundwork.openGuideTab'));
        case 'openFile':
          return await this.openFile(m.file);
        case 'answer':
          if (quizReady(this.session)) await this.send(m.text, undefined, false);
          return;
        case 'hint':
          return await this.hint();
        case 'skipQuestion':
          return this.skipQuestion();
        case 'viewDiff':
          return await this.viewDiff(m.turn, m.file);
        case 'startLesson':
          return await this.startLesson(m.index ?? 0);
        case 'exitLesson':
          return this.exitLesson();
        case 'finishLesson':
          return await this.finishLesson();
        case 'openStep':
          return await this.openStep(m.index);
        case 'stepBy':
          return await this.stepBy(m.delta);
        case 'hoverAnchor':
          return await this.fx.flash(m.anchor, m.open);
        case 'openRef':
          return await this.openRef(m.ref);
        case 'replay':
          if (this.session.walkthrough && this.session.lesson === 'active') {
            await this.startLesson(this.session.currentStep);
          }
          return;
        case 'setMode':
          this.session.mode = m.mode;
          this.recomputeGame(false);
          this.pushState();
          return;
        case 'openCity':
          await vscode.commands.executeCommand('groundwork.openCity');
          return;
        case 'openMap':
          await vscode.commands.executeCommand('groundwork.openMap');
          return;
        case 'saveNotes':
          return await this.saveNotes();
        case 'newSession': {
          if (this.session.busy || this.transitioning) return;
          this.fx.clear();
          void vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', false);
          const oldDir = this.sideDir();
          this.fx.clearEdits();
          this.sessions = new LessonSessions(freshSession(this.session.mode));
          carryProfile(oldDir, this.sideDir());
          this.session.profile = readProfile(this.sideDir());
          this.nudged.clear();
          this.buddy('idle', this.session.profile.persona ? "New session. I still remember how you like to learn." : 'New session. Ask me anything about this code.');
          this.pushState();
          return;
        }
      }
    } catch (e) {
      this.session.error = e instanceof Error ? e.message : String(e);
      this.session.busy = false;
      this.buddy('worry', 'Something went wrong. Details are in the panel.');
      this.pushState();
    }
  }

  async send(text: string, selection?: Anchor, fork = true): Promise<void> {
    if (!text.trim() || this.session.busy || this.transitioning) return;
    this.transitioning = true;
    try {
      await this.sendTurn(text, selection, fork);
    } finally {
      this.transitioning = false;
    }
  }

  private async sendTurn(text: string, selection: Anchor | undefined, fork: boolean): Promise<void> {
    let s = this.session;
    const ask = text.trim();
    if (!ask || s.busy) return;
    const spec = findAgent(this.ctx);
    const ws = workspaceRoot();
    if (!spec) throw new Error('Could not find ./agent. Set groundwork.agentPath to your team repo folder.');
    if (!ws) throw new Error('Open the project folder first.');
    if (/[\\/]/.test(spec.cmd) && !fs.existsSync(spec.cmd)) {
      throw new Error(`groundwork.python points to "${spec.cmd}", which doesn't exist. Use forward slashes in settings.json, e.g. C:/path/to/python.exe.`);
    }
    if (!this.warnedGit && !(await isGitRepo(ws.fsPath))) {
      this.warnedGit = true;
      void vscode.window.showWarningMessage('Groundwork works best in a git repository: undo and "what changed" rely on it.');
    }

    let parentContext = '';
    if (fork && this.sessions.canBranch) {
      parentContext = this.sessions.context();
      const oldDir = this.sideDir();
      this.sessions.branch(freshSession(s.mode));
      s = this.session;
      carryProfile(oldDir, this.sideDir());
      s.profile = readProfile(this.sideDir());
      this.fx.clear();
      this.fx.clearEdits();
      void vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', false);
    }

    // Only the current session's lesson is replaced. A branched parent is left intact.
    if (s.lesson === 'active' || s.lesson === 'offered') {
      s.lesson = 'closed';
      void vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', false);
      this.fx.clear();
    }

    const turn = ++s.turns;
    const userMsg: ChatMessage = { id: uid('m'), role: 'user', text: ask, turn, selection };
    const reply: ChatMessage = { id: uid('m'), role: 'agent', text: '', turn, pending: true };
    s.messages.push(userMsg, reply);
    s.pending = undefined; // any message answers (or moves past) Pip's open question
    s.busy = true;
    s.error = undefined;
    s.status = 'Reading the code…';
    this.buddy('think', 'Let me look at the code.');
    this.pushState();

    const selected = selection ? `${ask}\n\n(I have ${selection.file} lines ${selection.start}-${selection.end} selected in the editor.)` : ask;
    const message = parentContext ? `${parentContext}\n\nUser's follow-up:\n${selected}` : selected;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WORKSPACE: ws.fsPath,
      STATE_DIR: this.stateDir(),
      SESSION_ID: s.id,
      GROUNDWORK_EDITOR: '1',
      PYTHONIOENCODING: 'utf-8',
      TURN_TIMEOUT_SEC: '600',
    };
    // Tell the agent what the user did in the editor since their last message.
    writeActivity(this.sideDir(), this.tracker.takeSnapshot(turn));
    this.tracker.paused = true;
    const before = await headSha(ws.fsPath);
    this.fx.clearEdits();
    this.follower.start(ws, before);
    this.run = new AgentRun();
    const result = await this.run
      .run(spec, message, env, (soFar) => {
        reply.text = soFar;
        if (!s.status?.startsWith('Editing')) s.status = 'Working on it…';
        this.pushSoon();
      })
      .finally(() => {
        this.tracker.paused = false;
        this.follower.stop();
      });
    this.run = undefined;
    reply.text = result.stdout.trim() || (result.stopped ? '(stopped)' : '(no reply)');
    reply.pending = false;
    if (result.code !== 0 && !result.stopped) s.error = `The agent exited with code ${result.code}. ${result.stderr.slice(-300)}`;
    s.status = 'Updating your city…';
    this.pushState();

    await commitTurn(ws.fsPath, turn);
    const after = await headSha(ws.fsPath);
    s.changes[turn] = await changedFiles(ws.fsPath, before, after);
    s.turnInfo[turn] = { files_read: [], files_changed: s.changes[turn].map((c) => c.file), before, after };
    await this.afterTurn(turn, reply.text);
    s.busy = false;
    s.status = undefined;
    this.pushState();
  }

  /** Read the side files the agent wrote and update everything that depends on them. */
  private async afterTurn(turn: number, replyText: string): Promise<void> {
    const s = this.session;
    const dir = this.sideDir();
    s.profile = readProfile(dir);
    s.codemap = readCodeMap(dir);

    // What the agent did, and how the user's answer to the last question was judged.
    const event = readEvents(dir).find((e) => e.turn === turn);
    if (event) {
      const last = event.tests[event.tests.length - 1];
      s.turnInfo[turn] = { ...s.turnInfo[turn], files_read: event.files_read, files_changed: event.files_changed, tests: last?.summary, tests_ok: last?.ok };
      const grade = event.previous_check;
      const userMsg = s.messages.find((m) => m.role === 'user' && m.turn === turn);
      if (userMsg && (grade === 'correct' || grade === 'partly' || grade === 'wrong')) userMsg.grade = grade;
    }
    const rewards = this.recomputeGame(true, turn);
    const news = s.feed.find((f) => f.turn === turn && f.news);

    const walk = readWalkthrough(dir);
    const fresh = walk && walk.turn === turn ? walk : undefined;
    if (fresh) {
      for (const step of fresh.steps) step.anchor = (await validateAnchor(step.anchor)) ?? step.anchor;
      s.walkthrough = fresh;
      s.currentStep = 0;
      s.completedLessonTurn = undefined;
      await this.sessions.captureLesson(readText);
      if (fresh.summary) s.turnInfo[turn] = { ...s.turnInfo[turn], summary: fresh.summary };
      // Offer a lesson only when there is one; nothing moves in the editor until the user starts it.
      s.lesson = fresh.steps.length ? 'offered' : undefined;
    }
    // Store this turn's quiz, but the UI and answer handler unlock it only after Finish lesson.
    const question = fresh?.question || replyQuestion(replyText);
    s.pending = question ? { turn, question } : undefined;

    const best = rewards.filter((r) => !r.news).sort((a, b) => b.points - a.points)[0];
    if (best && best.points > 0) this.buddy('cheer', `${best.text}! +${best.points}${news ? `  ${news.text}` : ''}`);
    else if (s.feed.some((f) => f.turn === turn && f.text.startsWith('Skipped'))) this.buddy('worry', 'Skipping the check started a fire. Answer it to put it out.');
    else if (s.error) this.buddy('worry', 'Something went wrong. Details are below.');
    else if (fresh?.steps.length && s.pending) this.buddy('think', 'Start the lesson when you are ready. The quiz appears after you finish it.');
    else if (s.changes[turn]?.length) this.buddy('point', 'Done. The changes are marked in green; View diff shows exactly what changed.');
    else this.buddy('idle', 'Ask me anything else about this code.');
  }

  /** A hint for Pip's question: walk the lesson if there is one, otherwise ask the agent for a hint. */
  private async hint(): Promise<void> {
    const s = this.session;
    if (s.busy || this.transitioning || !quizReady(s) || !s.pending) return;
    if (s.walkthrough?.steps.length && s.walkthrough.turn === s.pending.turn) {
      this.buddy('point', 'Here is a hint: step through this lesson, then answer.');
      await this.startLesson(0);
      return;
    }
    const pending = s.pending;
    await this.send("Can I have a hint for your question? Please don't give me the answer yet.", undefined, false);
    if (!this.session.pending) this.session.pending = pending; // keep the original question open
    this.pushState();
  }

  /** The user chose to skip Pip's question. In strict mode that starts a fire. */
  private skipQuestion(): void {
    const s = this.session;
    if (this.transitioning || !quizReady(s) || !s.pending) return;
    appendEditorEvent(this.sideDir(), { turn: s.pending.turn + 1, files: [], debug_sessions: 0, debug_seconds: 0, selections: [], skipped_question: true });
    s.pending = undefined;
    this.recomputeGame(false);
    if (s.mode === 'strict') this.buddy('worry', 'Skipped. In strict mode that starts a fire. Answer a later question about that code to put it out.');
    else this.buddy('idle', 'Skipped. No problem, ask me about it later if you like.');
    this.pushState();
  }

  /** VS Code's diff view: the file before and after this message. */
  private async viewDiff(turn: number, file: string): Promise<void> {
    const info = this.session.turnInfo[turn];
    if (!info?.before || !info.after) return;
    const rev = (sha: string) => vscode.Uri.from({ scheme: RevisionProvider.scheme, path: `/${file}`, query: sha });
    await vscode.commands.executeCommand('vscode.diff', rev(info.before), rev(info.after), `${file} · message ${turn}`, { preview: true });
  }

  private recomputeGame(announce: boolean, turn?: number) {
    const s = this.session;
    const dir = this.sideDir();
    const events = readEvents(dir);
    const editorEvents = readEditorEvents(dir);
    const game = computeCity(events, s.mode, editorEvents, readMayor(dir));
    s.metrics = computeMetrics(events, readHistory(dir), editorEvents);
    s.city = game.buildings;
    s.feed = game.feed;
    s.points = game.points;
    s.streak = game.streak;
    const fresh = turn === undefined ? [] : game.feed.filter((f) => f.turn === turn);
    if (announce) for (const r of fresh) if (r.points > 0 && !r.news) this.hub.post({ type: 'reward', points: r.points, reason: r.text });
    return fresh;
  }

  /** A markdown summary for a fresh chat, saved where the user picks (e.g. an Obsidian vault). Never the workspace. */
  private async saveNotes(): Promise<void> {
    const dir = this.sideDir();
    const ws = workspaceRoot();
    const project = ws ? path.basename(ws.fsPath) : 'project';
    const date = new Date().toISOString().slice(0, 10);
    const md = sessionNotes(readEvents(dir), readHistory(dir), this.session.metrics, { project, date, pendingQuestion: this.session.pending?.question });
    const home = process.env.HOME || process.env.USERPROFILE || '';
    const target = await vscode.window.showSaveDialog({
      title: 'Save Groundwork session notes',
      saveLabel: 'Save notes',
      defaultUri: home ? vscode.Uri.file(path.join(home, `groundwork-${project}-${date}.md`)) : undefined,
      filters: { Markdown: ['md'] },
    });
    if (!target) return;
    const inside = (vscode.workspace.workspaceFolders ?? []).some((f) => {
      const rel = path.relative(f.uri.fsPath, target.fsPath);
      return !rel.startsWith('..') && !path.isAbsolute(rel);
    });
    if (inside) {
      void vscode.window.showErrorMessage('Pick a folder outside this project (for example your notes vault): session notes are never written into the workspace.');
      return;
    }
    await fs.promises.writeFile(target.fsPath, md, 'utf8');
    this.buddy('cheer', `Notes saved to ${path.basename(target.fsPath)}. Start a new session and bring them in.`);
    void vscode.window.showInformationMessage(`Groundwork notes saved: ${target.fsPath}`, 'Open').then((pick) => {
      if (pick === 'Open') void vscode.window.showTextDocument(target);
    });
  }

  private walk(): Walk {
    const steps = this.session.walkthrough?.steps ?? [];
    return {
      segments: steps.map((st, i) => ({ text: st.title, anchor: st.anchor, pin: i + 1 })),
      trace: steps.map((st) => st.anchor),
    };
  }

  /** The user chose to start the lesson: highlights go on, the editor follows their Back/Next only. */
  async startLesson(index: number): Promise<void> {
    const s = this.session;
    if (s.busy || this.transitioning) return;
    if (!s.walkthrough?.steps.length) return;
    const changed = await this.sessions.checkLesson(readText);
    if (s !== this.session || s.busy || this.transitioning) return;
    if (changed.length) return this.pauseStaleLesson();
    s.lesson = 'active';
    void vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', true);
    await this.fx.showStep(this.walk(), false);
    await this.openStep(index);
  }

  /** Close the lesson and clear every highlight, so the user can roam the code freely. */
  exitLesson(): void {
    if (this.session.busy || this.transitioning) return;
    const s = this.session;
    if (s.lesson === 'active' || s.lesson === 'offered') s.lesson = 'closed';
    void vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', false);
    this.fx.clear();
    this.buddy('idle', 'Lesson closed. Reopen it from the chat any time.');
    this.pushState();
  }

  async openStep(index: number): Promise<void> {
    if (this.session.busy || this.transitioning || this.session.staleLessonFiles?.length) return;
    const steps = this.session.walkthrough?.steps ?? [];
    const step = steps[index];
    if (!step) return;
    if (this.session.lesson !== 'active') return this.startLesson(index);
    this.session.currentStep = index;
    this.pushState();
    this.buddy('point', `Step ${index + 1} of ${steps.length}: ${step.text}`);
    await this.fx.spotlight(step.anchor, `${index + 1}. ${step.title}`);
  }

  stepBy(delta: number): Promise<void> {
    return this.openStep(this.session.currentStep + delta);
  }

  /** Only the explicit Finish action on the final step unlocks the quiz. */
  async finishLesson(): Promise<void> {
    const s = this.session;
    const w = s.walkthrough;
    if (s.busy || this.transitioning || s.lesson !== 'active' || !w?.steps.length || s.currentStep !== w.steps.length - 1) return;
    const changed = await this.sessions.checkLesson(readText);
    if (s !== this.session || s.busy || this.transitioning) return;
    if (changed.length) return this.pauseStaleLesson();
    s.completedLessonTurn = w.turn;
    s.lesson = 'closed';
    this.fx.clear();
    void vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', false);
    this.buddy('cheer', quizReady(s) ? 'Lesson complete. Your quiz is ready below.' : 'Lesson complete.');
    this.pushState();
  }

  private pauseStaleLesson(): void {
    this.fx.clear();
    void vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', false);
    this.buddy('worry', 'The shared code changed. Refresh the saved lesson before using its highlights or quiz.');
    this.pushState();
  }

  private async switchLesson(childId?: string): Promise<void> {
    if (this.session.busy || this.transitioning) return;
    this.transitioning = true;
    try {
      if (!(childId ? this.sessions.openChild(childId) : this.sessions.returnToParent())) return;
      this.fx.clear();
      this.fx.clearEdits();
      await this.sessions.checkLesson(readText);
      const active = this.session.lesson === 'active' && !this.session.staleLessonFiles?.length;
      await vscode.commands.executeCommand('setContext', 'groundwork.lessonActive', active);
      if (active) {
        await this.fx.showStep(this.walk(), false);
        const step = this.session.walkthrough?.steps[this.session.currentStep];
        if (step) await this.fx.spotlight(step.anchor, `${this.session.currentStep + 1}. ${step.title}`);
      }
      this.buddy(this.session.staleLessonFiles?.length ? 'worry' : 'idle', this.session.staleLessonFiles?.length
        ? 'Your lesson is saved, but shared code changed. Refresh it before continuing.'
        : `Resumed your ${childId ? 'follow-up' : 'original'} lesson where you left off.`);
      this.pushState();
    } finally {
      this.transitioning = false;
    }
  }

  /** Open a changed file as it is now (a normal editor, not a diff). */
  async openFile(file: string): Promise<void> {
    await vscode.window.showTextDocument(toUri(file), { preview: false }).then(undefined, () => undefined);
  }

  private async openRef(ref: string): Promise<void> {
    const m = ref.match(/^(.+?)(?::(\d+)(?:[-–](\d+))?)?$/);
    if (!m) return;
    const line = m[2] ? Number(m[2]) : 1;
    const anchor = await validateAnchor({ file: m[1], start: line, end: m[3] ? Number(m[3]) : line });
    if (anchor) await this.fx.flash(anchor, true);
    else void vscode.window.showTextDocument(toUri(m[1])).then(undefined, () => undefined);
  }

  private buddy(mood: BuddyMood, text: string): void {
    this.hub.post({ type: 'buddy', mood, text });
  }
}
