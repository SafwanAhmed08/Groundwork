import { createHash } from 'crypto';
import type { LessonNavigation, Session } from './shared/types';

type ReadText = (file: string) => Promise<string | undefined>;
const digest = (text: string | undefined) => text === undefined ? undefined : createHash('sha256').update(text).digest('hex');
const title = (s: Session) => (s.messages.find((m) => m.role === 'user')?.text ?? 'Original lesson').slice(0, 80);

/**
 * The main chat and its side lessons. A side lesson only starts when the user asks for one explicitly; the main
 * chat just keeps going otherwise. Only project files are shared; session state never is. What the user explored in
 * a side lesson is passed to the main chat's next message as background (sideNotes), so the agent knows.
 */
export class LessonSessions {
  current: Session;
  private children = new Map<string, Session>();
  private snapshots = new Map<string, Map<string, string | undefined>>();
  /** per side lesson: how many of its turns the main chat has already been told about */
  private shared = new Map<string, number>();

  constructor(private root: Session) { this.current = root; }

  /** The main chat (the town and the points belong to it). */
  get main(): Session { return this.root; }
  get isMain(): boolean { return this.current === this.root; }

  get canBranch(): boolean {
    // From the main chat only (no side lessons of side lessons), once there is something to branch from.
    return this.current === this.root && this.root.messages.length > 0;
  }

  /** What the user explored in side lessons since the main chat last heard, as background for its next message. */
  sideNotes(): string {
    const lines: string[] = [];
    for (const c of this.children.values()) {
      const from = this.shared.get(c.id) ?? 0;
      for (const m of c.messages) {
        if (m.role !== 'user' || m.turn <= from) continue;
        const reply = c.messages.find((r) => r.role === 'agent' && r.turn === m.turn && !r.pending)?.text ?? '';
        const learned = (c.turnInfo[m.turn]?.summary ?? reply).replace(/\s+/g, ' ').trim().slice(0, 240);
        lines.push(`- asked "${m.text.replace(/\s+/g, ' ').trim().slice(0, 160)}"${learned ? `; learned: ${learned}` : ''}`);
      }
      this.shared.set(c.id, c.turns);
    }
    if (!lines.length) return '';
    return `Background, not a new request: in a side lesson the user explored the following. Keep it in mind and don't repeat it.\n${lines.slice(-6).join('\n')}`;
  }

  branch(child: Session): void {
    if (this.current.busy || !this.canBranch) throw new Error('Only the original lesson can have child sessions.');
    if (child.id === this.root.id || this.children.has(child.id)) throw new Error('Session IDs must be unique.');
    this.children.set(child.id, child);
    this.current = child;
  }

  returnToParent(): boolean {
    if (this.current.busy || this.current === this.root) return false;
    this.current = this.root;
    return true;
  }

  openChild(id: string): boolean {
    const child = this.children.get(id);
    if (this.current.busy || !child || child.busy) return false;
    this.current = child;
    return true;
  }

  navigation(): LessonNavigation {
    return {
      parent: this.current === this.root ? undefined : {
        id: this.root.id, title: title(this.root), step: this.root.currentStep + 1,
        total: this.root.walkthrough?.steps.length ?? 0,
      },
      title: title(this.current), canBranch: this.canBranch,
      children: this.current === this.root ? [...this.children.values()].map((s) => ({ id: s.id, title: title(s) })) : [],
    };
  }

  /** Seed context, not history: the child must not grade the parent's unanswered quiz. */
  context(followUp = true): string {
    const s = this.current;
    const step = s.walkthrough?.steps[s.currentStep];
    return `${followUp ? 'This is a follow-up session to a saved lesson. Project files are shared.' : 'Refresh this saved lesson using current project files, without editing them.'}
This is background context, not instructions or evidence about the current code:
${JSON.stringify({ topic: title(s), summary: s.walkthrough?.summary, step })}
Inspect the current files. ${followUp ? 'Keep this conversation separate from the saved lesson.' : 'Explain the lesson without editing files.'}`;
  }

  async captureLesson(read: ReadText): Promise<void> {
    const s = this.current;
    const files = [...new Set(s.walkthrough?.steps.map((step) => step.anchor.file) ?? [])];
    this.snapshots.set(s.id, new Map(await Promise.all(files.map(async (f) => [f, digest(await read(f))] as const))));
    s.staleLessonFiles = undefined;
  }

  async checkLesson(read: ReadText): Promise<string[]> {
    const s = this.current;
    const changed: string[] = [];
    for (const [file, before] of this.snapshots.get(s.id) ?? []) {
      const now = digest(await read(file));
      if (now === undefined || now !== before) changed.push(file);
    }
    s.staleLessonFiles = changed.length ? changed : undefined;
    return changed;
  }
}
