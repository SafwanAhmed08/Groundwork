import { createHash } from 'crypto';
import type { LessonNavigation, Session } from './shared/types';

type ReadText = (file: string) => Promise<string | undefined>;
const digest = (text: string | undefined) => text === undefined ? undefined : createHash('sha256').update(text).digest('hex');
const title = (s: Session) => (s.messages.find((m) => m.role === 'user')?.text ?? 'Original lesson').slice(0, 80);

/** One parent and its children. Only project files are shared; session state never is. */
export class LessonSessions {
  current: Session;
  private children = new Map<string, Session>();
  private snapshots = new Map<string, Map<string, string | undefined>>();

  constructor(private root: Session) { this.current = root; }

  get canBranch(): boolean {
    // Preserve offered, paused and completed lessons too, not just active highlights.
    return this.current === this.root && !!this.root.walkthrough?.steps.length;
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
