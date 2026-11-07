// Entry point: wires the editor effects, panels, commands and the controller that runs ./agent.
import * as vscode from 'vscode';
import type { ToExt } from './shared/messages';
import { EditorEffects } from './editor/effects';
import { askAboutSelection } from './editor/askSelection';
import { PanelHub } from './views/PanelHub';
import { GuideViewProvider } from './views/GuideViewProvider';
import { CityPanel } from './views/CityPanel';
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
      await vscode.commands.executeCommand('groundwork.guide.focus');
      await controller.handle({ type: 'send', text });
    }),
    vscode.commands.registerCommand('groundwork.askSelection', () => askAboutSelection(controller)),
    vscode.commands.registerCommand('groundwork.openCity', () => CityPanel.show(ctx, hub, onMessage)),
    vscode.commands.registerCommand('groundwork.newSession', () => controller.handle({ type: 'newSession' })),
    vscode.commands.registerCommand('groundwork.stop', () => controller.handle({ type: 'stop' })),
    vscode.commands.registerCommand('groundwork.exitLesson', () => controller.handle({ type: 'exitLesson' })),
    vscode.commands.registerCommand('groundwork.nextStep', () => controller.handle({ type: 'stepBy', delta: 1 })),
    vscode.commands.registerCommand('groundwork.prevStep', () => controller.handle({ type: 'stepBy', delta: -1 })),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('groundwork')) controller.pushState();
    }),
  );
}

export function deactivate(): void {}
