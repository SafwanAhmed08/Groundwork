// Owner: A (wiring) + D (the city UI in webview/city). Opens the city as an editor tab.
import * as vscode from 'vscode';
import type { ToExt } from '../shared/messages';
import type { PanelHub } from './PanelHub';
import { webviewHtml, webviewRoots } from './webviewHtml';

export class CityPanel {
  private static panel: vscode.WebviewPanel | undefined;

  static show(ctx: vscode.ExtensionContext, hub: PanelHub, onMessage: (m: ToExt) => void): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel('groundwork.city', 'Groundwork City', vscode.ViewColumn.Beside, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: webviewRoots(ctx.extensionUri),
    });
    panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.svg');
    panel.webview.html = webviewHtml(panel.webview, ctx.extensionUri, 'city', 'Groundwork City');
    const reg = hub.add(panel.webview);
    const sub = panel.webview.onDidReceiveMessage((m: ToExt) => onMessage(m));
    panel.onDidDispose(() => {
      reg.dispose();
      sub.dispose();
      this.panel = undefined;
    });
    this.panel = panel;
  }
}
