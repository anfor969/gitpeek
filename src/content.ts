import * as vscode from 'vscode';
import * as g from './git';

export const SCHEME = 'gitpeek';

interface Payload {
  repo: string;
  rev: string; // '' => empty document
  path: string;
  binary?: boolean;
  status?: string; // A / M / D / R ... used to color the editor tab
}

export function contentUri(
  repo: string,
  rev: string,
  path: string,
  binary?: boolean,
  tag?: string,
  status?: string,
): vscode.Uri {
  const payload: Payload = { repo, rev, path, binary, status };
  // `tag` is appended to the visible file name ("name.ext @ abc1234"). The language is then set explicitly,
  // because the extension is no longer the last part of the name.
  const shown = tag ? `${path} @ ${tag}` : path;
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + shown, query: JSON.stringify(payload) });
}

function parse(uri: vscode.Uri): Payload | undefined {
  try {
    return JSON.parse(uri.query) as Payload;
  } catch {
    return undefined;
  }
}

/**
 * Read-only file system serving file contents at a git revision. Being a real (read-only) file system
 * makes the editor show the lock icon and refuse edits.
 */
export class GitFileSystem implements vscode.FileSystemProvider {
  private cache = new Map<string, Uint8Array>();
  private emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  private async read(uri: vscode.Uri): Promise<Uint8Array> {
    const key = uri.toString();
    const hit = this.cache.get(key);
    if (hit) {
      return hit;
    }
    const p = parse(uri);
    let text = '';
    if (p?.rev) {
      if (p.binary) {
        text = '(binary file)';
      } else {
        try {
          text = await g.showFile(p.repo, p.rev, p.path);
        } catch (e) {
          text = `Cannot read ${p.path} at ${p.rev}: ${(e as Error).message}`;
        }
      }
    }
    const data = Buffer.from(text, 'utf8');
    if (this.cache.size > 60) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
    this.cache.set(key, data);
    return data;
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const data = await this.read(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: data.length, permissions: vscode.FilePermission.Readonly };
  }

  readFile(uri: vscode.Uri): Promise<Uint8Array> {
    return this.read(uri);
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }

  private denied(): never {
    throw vscode.FileSystemError.NoPermissions('gitpeek documents are read-only');
  }
  createDirectory(): void {
    this.denied();
  }
  writeFile(): void {
    this.denied();
  }
  delete(): void {
    this.denied();
  }
  rename(): void {
    this.denied();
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

/** Colors the editor tab label by change status, like the GitHub Pull Requests extension does. */
export class TabDecorations implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== SCHEME) {
      return undefined;
    }
    const status = parse(uri)?.status;
    if (!status) {
      return undefined;
    }
    return new vscode.FileDecoration(status, status, new vscode.ThemeColor(COLORS[status] ?? COLORS.M));
  }
}
