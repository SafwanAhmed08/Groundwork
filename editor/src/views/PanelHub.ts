// Owner: A. Sends one message to every open Groundwork webview (guide panel + city tab).
import type * as vscode from 'vscode';
import type { ToPanel } from '../shared/messages';

export class PanelHub {
  private readonly webviews = new Set<vscode.Webview>();

  add(webview: vscode.Webview): { dispose(): void } {
    this.webviews.add(webview);
    return { dispose: () => this.webviews.delete(webview) };
  }

  post(msg: ToPanel): void {
    for (const w of this.webviews) void w.postMessage(msg);
  }
}
