// Right-click → "Ask Groundwork about this" (or Ctrl+Alt+G / Cmd+Alt+G) on selected code.
import * as vscode from 'vscode';
import type { Anchor } from '../shared/types';
import type { Controller } from '../controller';
import { relPath } from '../context/files';

export async function askAboutSelection(controller: Controller): Promise<void> {
  const ed = vscode.window.activeTextEditor;
  if (!ed || ed.selection.isEmpty) {
    void vscode.window.showInformationMessage('Select some code first, then ask Groundwork about it.');
    return;
  }
  const sel = ed.selection;
  // A selection ending at column 0 of a line doesn't really include that line.
  const endLine = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
  const anchor: Anchor = { file: relPath(ed.document.uri), start: sel.start.line + 1, end: endLine };
  const question = await vscode.window.showInputBox({
    title: 'Ask Groundwork about this code',
    prompt: `${anchor.file}, lines ${anchor.start}-${anchor.end}`,
    placeHolder: 'What does this do? Why is it here?',
  });
  if (!question?.trim()) return;
  await vscode.commands.executeCommand('groundwork.guide.focus');
  await controller.handle({ type: 'send', text: question, selection: anchor });
}
