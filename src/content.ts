import * as vscode from 'vscode';
import * as g from './git';

export const SCHEME = 'gitpeek';
export const DECO_SCHEME = 'gitpeek-file';

interface Payload {
  repo: string;
  rev: string; // '' => empty document
  path: string;
  binary?: boolean;
}

export function contentUri(repo: string, rev: string, path: string, binary?: boolean): vscode.Uri {
  const payload: Payload = { repo, rev, path, binary };
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + path, query: JSON.stringify(payload) });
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

const COLORS: Record<string, string> = {
  A: 'gitDecoration.addedResourceForeground',
  M: 'gitDecoration.modifiedResourceForeground',
  D: 'gitDecoration.deletedResourceForeground',
  R: 'gitDecoration.renamedResourceForeground',
  C: 'gitDecoration.renamedResourceForeground',
  T: 'gitDecoration.modifiedResourceForeground',
  U: 'gitDecoration.conflictingResourceForeground',
};

export class StatusDecorations implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== DECO_SCHEME || !uri.query) {
      return undefined;
    }
    const status = uri.query;
    return new vscode.FileDecoration(status, status, new vscode.ThemeColor(COLORS[status] ?? COLORS.M));
  }
}
