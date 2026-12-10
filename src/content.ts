import * as vscode from 'vscode';
import * as g from './git';

export const SCHEME = 'gitpeek';
interface Payload {
  repo: string;
  rev: string; // '' => empty document
  path: string;
  binary?: boolean;
}

export function contentUri(repo: string, rev: string, path: string, binary?: boolean, tag?: string): vscode.Uri {
  const payload: Payload = { repo, rev, path, binary };
  // `tag` is appended to the visible file name ("name.ext @ abc1234"). The language is then set explicitly,
  // because the extension is no longer the last part of the name.
  const shown = tag ? `${path} @ ${tag}` : path;
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + shown, query: JSON.stringify(payload) });
}

export class ContentProvider implements vscode.TextDocumentContentProvider {
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const p = JSON.parse(uri.query) as Payload;
    if (!p.rev) {
      return '';
    }
    if (p.binary) {
      return '(binary file)';
    }
    try {
      return await g.showFile(p.repo, p.rev, p.path);
    } catch (e) {
      return `Cannot read ${p.path} at ${p.rev}: ${(e as Error).message}`;
    }
  }
}

