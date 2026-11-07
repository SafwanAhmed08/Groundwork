// Watches what the user does in the editor between messages: which files they look at and for how long,
// debug sessions, and code they select. Sent to the agent before each message (so the persona reader and the
// Fixer know where they've been) and to the game (exploring on your own earns points).
import * as vscode from 'vscode';
import type { Anchor, EditorEvent } from '../shared/types';
import { relPath, workspaceRoot } from '../context/files';

export class ActivityTracker implements vscode.Disposable {
  private readonly subs: vscode.Disposable[] = [];
  private seconds = new Map<string, number>();
  private current?: { file: string; since: number };
  private debugCount = 0;
  private debugSeconds = 0;
  private debugStarted?: number;
  private selections: Anchor[] = [];
  /** Set while the agent is moving the editor around, so its jumps don't count as the user's. */
  paused = false;

  constructor() {
    this.subs.push(
      vscode.window.onDidChangeActiveTextEditor((ed) => this.focus(ed)),
      vscode.window.onDidChangeWindowState((s) => (s.focused ? this.focus(vscode.window.activeTextEditor) : this.stop())),
      vscode.debug.onDidStartDebugSession(() => {
        this.debugCount += 1;
        this.debugStarted ??= Date.now();
      }),
      vscode.debug.onDidTerminateDebugSession(() => {
        if (this.debugStarted && !vscode.debug.activeDebugSession) {
          this.debugSeconds += (Date.now() - this.debugStarted) / 1000;
          this.debugStarted = undefined;
        }
      }),
      vscode.window.onDidChangeTextEditorSelection((e) => {
        const sel = e.selections[0];
        if (this.paused || !sel || sel.isEmpty || sel.end.line - sel.start.line < 1) return;
        const file = this.workspaceFile(e.textEditor.document.uri);
        if (!file) return;
        const a: Anchor = { file, start: sel.start.line + 1, end: sel.end.line + 1 };
        const last = this.selections[this.selections.length - 1];
        if (last && last.file === a.file && last.start === a.start) this.selections[this.selections.length - 1] = a;
        else this.selections.push(a);
      }),
    );
    this.focus(vscode.window.activeTextEditor);
  }

  private workspaceFile(uri: vscode.Uri): string | undefined {
    const root = workspaceRoot();
    if (uri.scheme !== 'file' || !root || !uri.fsPath.startsWith(root.fsPath)) return undefined;
    return relPath(uri);
  }

  private stop(): void {
    if (this.current && !this.paused) {
      const add = (Date.now() - this.current.since) / 1000;
      this.seconds.set(this.current.file, (this.seconds.get(this.current.file) ?? 0) + add);
    }
    this.current = undefined;
  }

  private focus(ed: vscode.TextEditor | undefined): void {
    this.stop();
    const file = ed && this.workspaceFile(ed.document.uri);
    if (file) this.current = { file, since: Date.now() };
  }

  /** Seconds in the current file so far, and the file (for "stuck?" nudges). */
  dwelling(): { file: string; seconds: number } | undefined {
    if (!this.current || this.paused) return undefined;
    const seconds = (this.seconds.get(this.current.file) ?? 0) + (Date.now() - this.current.since) / 1000;
    return { file: this.current.file, seconds };
  }

  debuggingFor(): number {
    return this.debugSeconds + (this.debugStarted ? (Date.now() - this.debugStarted) / 1000 : 0);
  }

  /** Everything since the last message, then start counting again. */
  takeSnapshot(turn: number): EditorEvent {
    const ed = vscode.window.activeTextEditor;
    this.stop();
    const event: EditorEvent = {
      turn,
      files: [...this.seconds].map(([file, seconds]) => ({ file, seconds: Math.round(seconds) })).sort((a, b) => b.seconds - a.seconds),
      debug_sessions: this.debugCount,
      debug_seconds: Math.round(this.debuggingFor()),
      selections: this.selections.slice(-5),
    };
    this.seconds = new Map();
    this.debugCount = 0;
    this.debugSeconds = 0;
    this.debugStarted = vscode.debug.activeDebugSession ? Date.now() : undefined;
    this.selections = [];
    this.focus(ed);
    return event;
  }

  dispose(): void {
    for (const s of this.subs) s.dispose();
  }
}
