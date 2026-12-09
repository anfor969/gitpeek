import * as vscode from 'vscode';
import * as g from './git';
import { DECO_SCHEME } from './content';
import { Resolved, Source, resolveSource } from './source';

export class HeaderNode {
  readonly type = 'header';
}

export class FolderNode {
  readonly type = 'folder';
  children: (FolderNode | FileNode)[] = [];
  constructor(public name: string, public path: string, public parent?: FolderNode) {}
}

export class FileNode {
  readonly type = 'file';
  constructor(public change: g.FileChange, public parent?: FolderNode) {}
}

export type Node = HeaderNode | FolderNode | FileNode;

const VIEWED_KEY = 'gitpeek.viewed';

export class FilesProvider implements vscode.TreeDataProvider<Node> {
  private emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  source?: Source;
  resolved?: Resolved;
  error?: string;
  roots: (FolderNode | FileNode)[] = [];
  order: FileNode[] = [];
  header = new HeaderNode();
  private files: g.FileChange[] = [];
  private viewed: Record<string, true>;
  view?: vscode.TreeView<Node>;

  constructor(private state: vscode.Memento, private extensionUri: vscode.Uri) {
    this.viewed = state.get<Record<string, true>>(VIEWED_KEY, {});
  }

  private cfg() {
    return vscode.workspace.getConfiguration('gitpeek');
  }
  get viewedEnabled(): boolean {
    return this.cfg().get<boolean>('viewed.enabled', true);
  }

  async setSource(s: Source | undefined): Promise<void> {
    this.source = s;
    await this.load();
  }

  async load(): Promise<void> {
    this.error = undefined;
    this.files = [];
    this.resolved = undefined;
    if (this.source) {
      try {
        this.resolved = await resolveSource(this.source);
        this.files = await g.diffRange(this.source.repo, this.resolved.from, this.resolved.to);
      } catch (e) {
        this.error = (e as Error).message;
      }
    }
    this.rebuild();
    this.emitter.fire(undefined);
    this.updateDescription();
  }

  rerender(): void {
    this.rebuild();
    this.emitter.fire(undefined);
    this.updateDescription();
  }

  private rebuild(): void {
    const mode = this.cfg().get<string>('view.mode', 'tree');
    const sorted = [...this.files].sort((a, b) => a.path.localeCompare(b.path));
    if (mode === 'list') {
      this.roots = sorted.map((c) => new FileNode(c));
    } else {
      const root = new FolderNode('', '');
      for (const c of sorted) {
        const parts = c.path.split('/');
        let cur = root;
        for (let i = 0; i < parts.length - 1; i++) {
          const p = parts.slice(0, i + 1).join('/');
          let next = cur.children.find((x): x is FolderNode => x.type === 'folder' && x.path === p);
          if (!next) {
            next = new FolderNode(parts[i], p, cur);
            cur.children.push(next);
          }
          cur = next;
        }
        cur.children.push(new FileNode(c, cur));
      }
      this.compress(root);
      this.sortFolder(root);
      this.roots = root.children;
      for (const r of this.roots) {
        r.parent = undefined;
      }
    }
    this.order = [];
    const walk = (nodes: (FolderNode | FileNode)[]) => {
      for (const n of nodes) {
        if (n.type === 'file') {
          this.order.push(n);
        } else {
          walk(n.children);
        }
      }
    };
    walk(this.roots);
  }

  private compress(folder: FolderNode): void {
    for (const ch of folder.children) {
      if (ch.type === 'folder') {
        while (ch.children.length === 1 && ch.children[0].type === 'folder') {
          const only = ch.children[0] as FolderNode;
          ch.name = `${ch.name}/${only.name}`;
          ch.path = only.path;
          ch.children = only.children;
          ch.children.forEach((c) => (c.parent = ch));
        }
        this.compress(ch);
      }
    }
  }

  private sortFolder(folder: FolderNode): void {
    folder.children.sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === 'folder' ? -1 : 1;
      }
      const an = a.type === 'folder' ? a.name : a.change.path;
      const bn = b.type === 'folder' ? b.name : b.change.path;
      return an.localeCompare(bn);
    });
    folder.children.forEach((c) => c.type === 'folder' && this.sortFolder(c));
  }

  // viewed state
  private key(c: g.FileChange): string {
    return `${this.source?.repo}|${this.resolved?.key}|${c.path}|${c.newSha}`;
  }
  isViewed(c: g.FileChange): boolean {
    return !!this.viewed[this.key(c)];
  }
  async setViewed(c: g.FileChange, value: boolean): Promise<void> {
    const k = this.key(c);
    if (value) {
      this.viewed[k] = true;
    } else {
      delete this.viewed[k];
    }
    await this.state.update(VIEWED_KEY, this.viewed);
  }
  viewedCount(): number {
    return this.files.filter((c) => this.isViewed(c)).length;
  }

  updateDescription(): void {
    if (!this.view) {
      return;
    }
    if (!this.source) {
      this.view.description = undefined;
      return;
    }
    const n = this.files.length;
    this.view.description = this.viewedEnabled ? `${this.viewedCount()}/${n} viewed` : `${n} files`;
  }

  filesOf(el: Node): g.FileChange[] {
    if (el.type === 'file') {
      return [el.change];
    }
    if (el.type === 'folder') {
      return el.children.flatMap((c) => this.filesOf(c));
    }
    return [];
  }

  allFiles(): g.FileChange[] {
    return this.files;
  }

  async setViewedMany(changes: g.FileChange[], value: boolean): Promise<void> {
    for (const c of changes) {
      const k = this.key(c);
      if (value) {
        this.viewed[k] = true;
      } else {
        delete this.viewed[k];
      }
    }
    await this.state.update(VIEWED_KEY, this.viewed);
  }

  getParent(el: Node): Node | undefined {
    return el.type === 'header' ? undefined : el.parent;
  }

  getChildren(el?: Node): Node[] {
    if (!this.source) {
      return [];
    }
    if (!el) {
      return [this.header, ...this.roots];
    }
    return el.type === 'folder' ? el.children : [];
  }

  getTreeItem(el: Node): vscode.TreeItem {
    if (el.type === 'header') {
      const s = this.source!;
      const item = new vscode.TreeItem(s.label, vscode.TreeItemCollapsibleState.None);
      item.id = 'header';
      item.iconPath = new vscode.ThemeIcon(s.kind === 'branch' ? 'git-compare' : 'git-commit');
      item.description = this.error ? `error: ${this.error}` : `${this.files.length} files - click to change`;
      item.tooltip = this.error ?? `${s.label}\nClick to pick another source`;
      item.command = { command: 'gitpeek.pickSource', title: 'Pick source' };
      return item;
    }
    if (el.type === 'folder') {
      const item = new vscode.TreeItem(el.name, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `d:${el.path}`;
      item.contextValue = 'folder';
      item.iconPath = vscode.ThemeIcon.Folder;
      return item;
    }
    const c = el.change;
    const list = this.cfg().get<string>('view.mode', 'tree') === 'list';
    const base = c.path.split('/').pop()!;
    const item = new vscode.TreeItem(base, vscode.TreeItemCollapsibleState.None);
    item.id = `f:${c.path}`;
    item.contextValue = 'file';
    if (this.cfg().get<string>('icons', 'file') === 'status') {
      const st = ['A', 'M', 'D', 'R', 'C', 'T', 'U'].includes(c.status) ? c.status : 'M';
      item.iconPath = {
        dark: vscode.Uri.joinPath(this.extensionUri, 'media', `${st}-dark.svg`),
        light: vscode.Uri.joinPath(this.extensionUri, 'media', `${st}-light.svg`),
      };
    } else {
      item.resourceUri = vscode.Uri.from({ scheme: DECO_SCHEME, path: '/' + c.path, query: c.status });
    }
    const dir = c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/')) : '';
    const stats = c.binary ? 'binary' : c.added !== undefined ? `+${c.added} -${c.deleted}` : '';
    const rename = c.oldPath ? `from ${c.oldPath}` : '';
    item.description = [list ? dir : '', rename, stats].filter(Boolean).join('  ');
    item.tooltip = `${c.path}\n${c.status}${c.oldPath ? ` (renamed from ${c.oldPath})` : ''} ${stats}`;
    item.command = { command: 'gitpeek.openFile', title: 'Open diff', arguments: [el] };
    if (this.viewedEnabled) {
      item.checkboxState = this.isViewed(c)
        ? vscode.TreeItemCheckboxState.Checked
        : vscode.TreeItemCheckboxState.Unchecked;
    }
    return item;
  }
}

