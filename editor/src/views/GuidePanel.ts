// The Guide as an editor tab: drag it to the left, right or bottom of the window, or into its own window.
// It is the same UI as the side panel, fed by the same hub, so both can stay open.
import * as vscode from 'vscode';
import type { ToExt } from '../shared/messages';
import type { PanelHub } from './PanelHub';
import { webviewHtml, webviewRoots } from './webviewHtml';

export class GuidePanel {
  private static panel: vscode.WebviewPanel | undefined;

  /** Open the tab beside the current editor (or bring it forward if it is already open). */
  static show(ctx: vscode.ExtensionContext, hub: PanelHub, onMessage: (m: ToExt) => void): void {
    if (this.panel) {
      this.panel.reveal(undefined, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel('groundwork.guideTab', 'Groundwork', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: webviewRoots(ctx.extensionUri),
    });
    panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.svg');
    panel.webview.html = webviewHtml(panel.webview, ctx.extensionUri, 'guide', 'Groundwork', 'tab');
    const reg = hub.add(panel.webview);
    const sub = panel.webview.onDidReceiveMessage((m: ToExt) => onMessage(m));
    panel.onDidDispose(() => {
      reg.dispose();
      sub.dispose();
      this.panel = undefined;
    });
    this.panel = panel;
  }

  static get isOpen(): boolean {
    return !!this.panel;
  }
}
