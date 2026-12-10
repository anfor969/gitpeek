import * as vscode from 'vscode';
import { Model } from './model';

type FromWeb =
  | { type: 'ready' }
  | { type: 'open'; path: string; pin?: boolean }
  | { type: 'openFile'; path: string }
  | { type: 'viewed'; paths: string[]; value: boolean }
  | { type: 'pick' }
  | { type: 'pickBase' }
  | { type: 'refresh' }
  | { type: 'mode'; mode: 'tree' | 'list' }
  | { type: 'markAll'; value: boolean };

export class FilesView implements vscode.WebviewViewProvider {
  static readonly viewType = 'gitpeek.files';
  private view?: vscode.WebviewView;

  constructor(private ctx: vscode.ExtensionContext, private model: Model) {
    ctx.subscriptions.push(model.onDidChange(() => this.push()));
  }

  private push(): void {
    if (this.view) {
      void this.view.webview.postMessage({ type: 'state', state: this.model.state() });
    }
  }

  toggleFolders(): void {
    void this.view?.webview.postMessage({ type: 'toggleFolders' });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m: FromWeb) => this.onMessage(m));
    view.onDidChangeVisibility(() => {
      if (view.visible) {
        this.push();
      }
    });
    view.onDidDispose(() => {
      this.view = undefined;
    });
  }

  private onMessage(m: FromWeb): void {
    const run = (cmd: string, ...args: unknown[]) => vscode.commands.executeCommand(cmd, ...args);
    switch (m.type) {
      case 'ready':
        this.push();
        break;
      case 'open':
        run('gitpeek.openFile', { paths: [m.path], pin: m.pin });
        break;
      case 'openFile':
        run('gitpeek.openWorkingFile', { paths: [m.path] });
        break;
      case 'viewed':
        run(m.value ? 'gitpeek.markViewed' : 'gitpeek.unmarkViewed', { paths: m.paths });
        break;
      case 'pick':
        run('gitpeek.pickSource');
        break;
      case 'pickBase':
        run('gitpeek.pickBase');
        break;
      case 'refresh':
        run('gitpeek.refresh');
        break;
      case 'mode':
        vscode.workspace
          .getConfiguration('gitpeek')
          .update('view.mode', m.mode, vscode.ConfigurationTarget.Global);
        break;
      case 'markAll':
        run(m.value ? 'gitpeek.markAllViewed' : 'gitpeek.unmarkAllViewed');
        break;
    }
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const uri = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(media, ...p));
    const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    // Embed the current state so the first paint needs no round trip.
    const init = JSON.stringify(this.model.state()).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('codicons', 'codicon.css')}">
<link rel="stylesheet" href="${uri('webview.css')}">
</head><body>
<div id="app"></div>
<script nonce="${nonce}" type="application/json" id="init">${init}</script>
<script nonce="${nonce}" src="${uri('webview.js')}"></script>
</body></html>`;
  }
}
