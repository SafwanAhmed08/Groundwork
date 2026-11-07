// Owner: B. Reading workspace files by relative path.
import * as vscode from 'vscode';

export function workspaceRoot(): vscode.Uri | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

export function toUri(rel: string): vscode.Uri {
  const root = workspaceRoot();
  if (!root) throw new Error('Open a folder first.');
  return vscode.Uri.joinPath(root, ...rel.split('/'));
}

export function relPath(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
}

/** Current text of a file, including unsaved edits if it is open. */
export async function readText(rel: string): Promise<string | undefined> {
  try {
    const uri = toUri(rel);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (open) return open.getText();
    const bytes = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}
