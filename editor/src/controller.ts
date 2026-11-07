// One user message: run ./agent (streaming the reply into the panel) → commit the workspace like the harness →
// read the agent's side files → update highlights, Pip, the profile card and the city.
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import type { Anchor, ChatMessage, Mode, Session, Walk } from './shared/types';
import type { BuddyMood, Meta, ToExt } from './shared/messages';
import { uid } from './shared/ids';
import { AgentRun, commitTurn, findAgent, isGitRepo, sideDir } from './agent/runner';
import { readEvents, readProfile, readWalkthrough } from './agent/sideFiles';
import { computeCity } from './game/city';
import { validateAnchor } from './context/snippets';
import { toUri, workspaceRoot } from './context/files';
import type { EditorEffects } from './editor/effects';
import type { PanelHub } from './views/PanelHub';

function freshSession(mode: Mode): Session {
  return { id: `gw-${Date.now().toString(36)}`, messages: [], turns: 0, currentStep: 0, profile: {}, city: [], feed: [], points: 0, mode, busy: false };
}

export class Controller {
  private session: Session;
  private run?: AgentRun;
  private pushTimer?: ReturnType<typeof setTimeout>;
  private warnedGit = false;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly fx: EditorEffects,
    private readonly hub: PanelHub,
  ) {
    this.session = freshSession(vscode.workspace.getConfiguration('groundwork').get<Mode>('mode', 'lenient'));
  }

  private meta(): Meta {
    const spec = findAgent(this.ctx);
    return { agentFound: !!spec, agentPath: spec?.agentFile ?? path.resolve(this.ctx.extensionUri.fsPath, '..', 'agent') };
  }

  pushState(): void {
    this.hub.post({ type: 'state', session: this.session, meta: this.meta() });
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
        case 'stop':
          this.run?.stop();
          return;
        case 'openStep':
          return await this.openStep(m.index);
        case 'stepBy':
          return await this.stepBy(m.delta);
        case 'hoverAnchor':
          return await this.fx.flash(m.anchor, m.open);
        case 'openRef':
          return await this.openRef(m.ref);
        case 'replay':
          if (this.session.walkthrough) await this.fx.showStep(this.walk());
          return;
        case 'setMode':
          this.session.mode = m.mode;
          this.recomputeGame(false);
          this.pushState();
          return;
        case 'openCity':
          await vscode.commands.executeCommand('groundwork.openCity');
          return;
        case 'newSession':
          this.run?.stop();
          this.fx.clear();
          this.session = freshSession(this.session.mode);
          this.buddy('idle', 'New session. Ask me anything about this code.');
          this.pushState();
          return;
      }
    } catch (e) {
      this.session.error = e instanceof Error ? e.message : String(e);
      this.session.busy = false;
      this.buddy('worry', 'Something went wrong. Details are in the panel.');
      this.pushState();
    }
  }

  async send(text: string, selection?: Anchor): Promise<void> {
    const s = this.session;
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

    const turn = ++s.turns;
    const userMsg: ChatMessage = { id: uid('m'), role: 'user', text: ask, turn, selection };
    const reply: ChatMessage = { id: uid('m'), role: 'agent', text: '', turn, pending: true };
    s.messages.push(userMsg, reply);
    s.busy = true;
    s.error = undefined;
    s.status = 'Reading the code…';
    this.buddy('think', 'Let me look at the code.');
    this.pushState();

    const message = selection ? `${ask}\n\n(I have ${selection.file} lines ${selection.start}-${selection.end} selected in the editor.)` : ask;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WORKSPACE: ws.fsPath,
      STATE_DIR: this.stateDir(),
      SESSION_ID: s.id,
      GROUNDWORK_EDITOR: '1',
      PYTHONIOENCODING: 'utf-8',
      TURN_TIMEOUT_SEC: '600',
    };
    this.run = new AgentRun();
    const result = await this.run.run(spec, message, env, (soFar) => {
      reply.text = soFar;
      s.status = 'Working on it…';
      this.pushSoon();
    });
    this.run = undefined;
    reply.text = result.stdout.trim() || (result.stopped ? '(stopped)' : '(no reply)');
    reply.pending = false;
    if (result.code !== 0 && !result.stopped) s.error = `The agent exited with code ${result.code}. ${result.stderr.slice(-300)}`;
    s.status = 'Updating your city…';
    this.pushState();

    await commitTurn(ws.fsPath, turn);
    await this.afterTurn(turn);
    s.busy = false;
    s.status = undefined;
    this.pushState();
  }

  /** Read the side files the agent wrote and update everything that depends on them. */
  private async afterTurn(turn: number): Promise<void> {
    const s = this.session;
    const dir = sideDir(this.stateDir(), s.id);
    s.profile = readProfile(dir);
    const rewards = this.recomputeGame(true, turn);

    const walk = readWalkthrough(dir);
    if (walk && walk.turn === turn) {
      for (const step of walk.steps) step.anchor = (await validateAnchor(step.anchor)) ?? step.anchor;
      s.walkthrough = walk;
      s.currentStep = 0;
      void this.fx.showStep(this.walk()).then(() => {
        if (this.session === s && s.walkthrough === walk && s.currentStep === 0) void this.openStep(0);
      });
    }

    const best = rewards.sort((a, b) => b.points - a.points)[0];
    if (best && best.points > 0) this.buddy('cheer', `${best.text}! +${best.points}`);
    else if (s.feed.some((f) => f.turn === turn && f.text.startsWith('Skipped'))) this.buddy('worry', 'Skipping the check started a fire. Answer it to put it out.');
    else if (walk && walk.turn === turn) this.buddy('point', `${walk.steps.length} steps, about ${walk.minutes} min. Hover a step to see it in the code.`);
    else if (s.error) this.buddy('worry', 'Something went wrong. Details are below.');
    else this.buddy('idle', 'Ask me anything else about this code.');
  }

  private recomputeGame(announce: boolean, turn?: number) {
    const s = this.session;
    const game = computeCity(readEvents(sideDir(this.stateDir(), s.id)), s.mode);
    s.city = game.buildings;
    s.feed = game.feed;
    s.points = game.points;
    const fresh = turn === undefined ? [] : game.feed.filter((f) => f.turn === turn);
    if (announce) for (const r of fresh) if (r.points > 0) this.hub.post({ type: 'reward', points: r.points, reason: r.text });
    return fresh;
  }

  private walk(): Walk {
    const steps = this.session.walkthrough?.steps ?? [];
    return {
      segments: steps.map((st, i) => ({ text: st.title, anchor: st.anchor, pin: i + 1 })),
      trace: steps.map((st) => st.anchor),
    };
  }

  async openStep(index: number): Promise<void> {
    const steps = this.session.walkthrough?.steps ?? [];
    const step = steps[index];
    if (!step) return;
    this.session.currentStep = index;
    this.pushState();
    this.buddy('point', `Step ${index + 1} of ${steps.length}: ${step.text}`);
    await this.fx.spotlight(step.anchor, `${index + 1}. ${step.title}`);
  }

  stepBy(delta: number): Promise<void> {
    return this.openStep(this.session.currentStep + delta);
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
