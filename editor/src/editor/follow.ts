// Follows the agent while it edits, like watching it type: when a file in the workspace changes during a run,
// work out which lines changed (compared with the commit before the message) and tell the controller, which opens
// the file and marks those lines in green. Also provides the "before" side of the diff view.
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { fileAt } from '../agent/runner';

const IGNORED = /(^|\/)(\.git|\.groundwork|node_modules|__pycache__|\.pytest_cache|\.venv|venv|dist)(\/|$)/;

/** The block of lines that differs between two versions (1-based, in the new version). */
export function changedBlock(before: string, after: string): { start: number; end: number } | undefined {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  if (p === a.length && p === b.length) return undefined;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const start = p + 1;
  const end = Math.max(start, b.length - s);
  return { start: Math.min(start, b.length), end: Math.min(end, b.length) };
}

export class EditFollower implements vscode.Disposable {
  private watcher?: vscode.FileSystemWatcher;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly onEdit: (file: string, start: number, end: number) => void) {}

  start(root: vscode.Uri, beforeSha: string): void {
    this.stop();
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*'));
    const seen = (uri: vscode.Uri) => {
      const rel = path.relative(root.fsPath, uri.fsPath).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..') || IGNORED.test(rel)) return;
      clearTimeout(this.timers.get(rel));
      this.timers.set(
        rel,
        setTimeout(async () => {
          let after: string;
          try {
            after = fs.readFileSync(uri.fsPath, 'utf8');
          } catch {
            return; // deleted
          }
          const block = changedBlock(beforeSha ? await fileAt(root.fsPath, beforeSha, rel) : '', after);
          if (block) this.onEdit(rel, block.start, block.end);
        }, 250),
      );
    };
    this.watcher.onDidChange(seen);
    this.watcher.onDidCreate(seen);
  }

  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.watcher?.dispose();
    this.watcher = undefined;
  }

  dispose(): void {
    this.stop();
  }
}

/** groundwork-rev:/<file>?<sha> → the file's content at that commit; the left side of "View diff". */
export class RevisionProvider implements vscode.TextDocumentContentProvider {
  static readonly scheme = 'groundwork-rev';
  provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    return fileAt(root, uri.query, uri.path.replace(/^\//, ''));
  }
}
