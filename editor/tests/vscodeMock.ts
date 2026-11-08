import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const config: Record<string, unknown> = {};
export const commandCalls: unknown[][] = [];
export class Uri {
  constructor(public fsPath: string) {}
  static file(file: string) { return new Uri(file); }
  static joinPath(root: Uri, ...parts: string[]) { return new Uri(path.join(root.fsPath, ...parts)); }
  toString() { return this.fsPath; }
}
export class RelativePattern {}
export const workspace = {
  workspaceFolders: [] as { uri: Uri }[],
  textDocuments: [] as { uri: Uri; getText(): string }[],
  getConfiguration: () => ({ get: (key: string, fallback?: unknown) => config[key] ?? fallback }),
  registerTextDocumentContentProvider: () => ({ dispose() {} }),
  createFileSystemWatcher: () => ({ dispose() {}, onDidChange() {}, onDidCreate() {} }),
  fs: { readFile: (uri: Uri) => fs.readFile(uri.fsPath) },
};
export const commands = { executeCommand: async (...args: unknown[]) => { commandCalls.push(args); } };
export const window = { showWarningMessage: async () => undefined };
