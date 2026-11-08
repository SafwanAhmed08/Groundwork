// Entry point: wires the editor effects, panels, commands and the controller that runs ./agent.
import * as vscode from 'vscode';
import type { ToExt } from './shared/messages';
import { EditorEffects } from './editor/effects';
import { askAboutSelection } from './editor/askSelection';
import { PanelHub } from './views/PanelHub';
import { GuideViewProvider } from './views/GuideViewProvider';
import { CityPanel } from './views/CityPanel';
import { GuidePanel } from './views/GuidePanel';
import { MapPanel } from './views/MapPanel';
import { ActivityTracker } from './editor/tracker';
import { Controller } from './controller';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const hub = new PanelHub();
  const effects = new EditorEffects(ctx);
  await effects.init();
  const tracker = new ActivityTracker();
  const controller = new Controller(ctx, effects, hub, tracker);
  const onMessage = (m: ToExt) => void controller.handle(m);
  /** Bring the Guide forward: the tab if you opened one, otherwise the side panel. */
  const showGuide = async () => {
    if (GuidePanel.isOpen) GuidePanel.show(ctx, hub, onMessage);
    else await vscode.commands.executeCommand('groundwork.guide.focus');
  };

  ctx.subscriptions.push(
    effects,
    tracker,
    vscode.commands.registerCommand('groundwork.openMap', () => MapPanel.show(ctx, hub, onMessage)),
    vscode.window.registerWebviewViewProvider(GuideViewProvider.id, new GuideViewProvider(ctx, hub, onMessage), {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('groundwork.ask', async () => {
      const text = await vscode.window.showInputBox({ title: 'Ask Groundwork', placeHolder: 'Why does Place order show a blank page?' });
      if (!text?.trim()) return;
      await showGuide();
      await controller.handle({ type: 'send', text });
    }),
    vscode.commands.registerCommand('groundwork.showGuide', showGuide),
    vscode.commands.registerCommand('groundwork.openGuideTab', () => GuidePanel.show(ctx, hub, onMessage)),
    // Buttons on the diff editor "View diff" opens
    vscode.commands.registerCommand('groundwork.closeDiff', () => vscode.commands.executeCommand('workbench.action.closeActiveEditor')),
    vscode.commands.registerCommand('groundwork.openChangedFile', (uri?: vscode.Uri) => {
      const file = uri?.path.replace(/^\//, '');
      if (file) return controller.openFile(file);
    }),
    vscode.commands.registerCommand('groundwork.askSelection', () => askAboutSelection(controller)),
    vscode.commands.registerCommand('groundwork.openCity', () => CityPanel.show(ctx, hub, onMessage)),
    vscode.commands.registerCommand('groundwork.newSession', () => controller.handle({ type: 'newSession' })),
    vscode.commands.registerCommand('groundwork.stop', () => controller.handle({ type: 'stop' })),
    vscode.commands.registerCommand('groundwork.exitLesson', () => controller.handle({ type: 'exitLesson' })),
    vscode.commands.registerCommand('groundwork.returnToParent', () => controller.handle({ type: 'returnToParent' })),
    vscode.commands.registerCommand('groundwork.nextStep', () => controller.handle({ type: 'stepBy', delta: 1 })),
    vscode.commands.registerCommand('groundwork.prevStep', () => controller.handle({ type: 'stepBy', delta: -1 })),
    vscode.workspace.onDidChangeTextDocument((e) => controller.watchTrailEdits(e)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('groundwork')) controller.pushState();
    }),
  );
}

export function deactivate(): void {}
