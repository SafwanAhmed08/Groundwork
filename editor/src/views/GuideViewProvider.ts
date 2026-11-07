// Owner: A. Registers the Guide side panel. The UI itself lives in webview/guide (owner: C).
import * as vscode from 'vscode';
import type { ToExt } from '../shared/messages';
import type { PanelHub } from './PanelHub';
import { webviewHtml, webviewRoots } from './webviewHtml';

export class GuideViewProvider implements vscode.WebviewViewProvider {
  static readonly id = 'groundwork.guide';

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly hub: PanelHub,
    private readonly onMessage: (m: ToExt) => void,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    view.webview.options = { enableScripts: true, localResourceRoots: webviewRoots(this.ctx.extensionUri) };
    view.webview.html = webviewHtml(view.webview, this.ctx.extensionUri, 'guide', 'Groundwork');
    const reg = this.hub.add(view.webview);
    const sub = view.webview.onDidReceiveMessage((m: ToExt) => this.onMessage(m));
    view.onDidDispose(() => {
      reg.dispose();
      sub.dispose();
    });
  }
}
