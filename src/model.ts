import * as vscode from 'vscode';
import * as g from './git';
import { Resolved, Source, resolveSource } from './source';

export interface Row {
  id: string;
  type: 'folder' | 'file';
  depth: number;
  name: string;
  path: string;
  dir?: string;
  status?: string;
  oldPath?: string;
  added?: number;
  deleted?: number;
  binary?: boolean;
  viewed?: boolean;
  vCount?: number;
  vTotal?: number;
}

export interface ViewState {
  hasSource: boolean;
  header: { kind: 'branch' | 'commit' | 'none'; title: string; sub: string; tooltip?: string; hash?: string; message?: string; branch?: string; base?: string; customBase?: boolean; error?: string };
  totals: { files: number; added: number; deleted: number; viewed: number };
  viewedEnabled: boolean;
  mode: 'tree' | 'list';
  indentGuides: 'always' | 'onHover' | 'none';
  rows: Row[];
  currentPath?: string;
}

interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  files: g.FileChange[];
}

const VIEWED_KEY = 'gitpeek.viewed';
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);

export class Model {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  source?: Source;
  resolved?: Resolved;
  currentPath?: string;
  order: string[] = [];
  private files: g.FileChange[] = [];
  private rows: Row[] = [];
  private header: ViewState['header'] = { kind: 'none', title: '', sub: '' };
  private viewed: Record<string, true>;

  constructor(private memento: vscode.Memento) {
    this.viewed = memento.get<Record<string, true>>(VIEWED_KEY, {});
  }

  private cfg() {
    return vscode.workspace.getConfiguration('gitpeek');
  }
  get viewedEnabled(): boolean {
    return this.cfg().get<boolean>('viewed.enabled', true);
  }

  async setSource(s: Source | undefined): Promise<void> {
    this.source = s;
    this.currentPath = undefined;
    await this.load();
  }

  async load(): Promise<void> {
    this.files = [];
    this.resolved = undefined;
    this.header = { kind: 'none', title: '', sub: '' };
    const s = this.source;
    if (s) {
      try {
        this.resolved = await resolveSource(s);
        this.files = await g.diffRange(s.repo, this.resolved.from, this.resolved.to);
        this.header = await this.buildHeader(s, this.resolved);
      } catch (e) {
        this.header = {
          kind: s.kind,
          title: s.label,
          sub: '',
          error: (e as Error).message,
        };
      }
    }
    this.rerender();
  }

  private async buildHeader(s: Source, r: Resolved): Promise<ViewState['header']> {
    if (s.kind === 'commit') {
      const info = await g.commitInfo(s.repo, s.id);
      if (!info) {
        return { kind: 'commit', title: s.label, sub: '' };
      }
      return {
        kind: 'commit',
        title: info.subject,
        sub: [info.shortId, info.author, info.date].join(' \u00b7 '),
        tooltip: await g.commitMessage(s.repo, s.id),
        hash: s.id,
      };
    }
    const branch = await g.currentBranch(s.repo);
    const ahead = await g.countCommits(s.repo, `${r.from}..${r.to}`);
    return {
      kind: 'branch',
      branch,
      base: s.base,
      customBase: !!s.custom,
      title: `${branch} \u2192 ${s.base}`,
      sub: `${ahead} commit${ahead === 1 ? '' : 's'} \u00b7 merge-base ${r.from.slice(0, 7)}${s.custom ? ' \u00b7 custom base' : ''}`,
    };
  }

  // ---- rows ----
  rerender(): void {
    this.rebuild();
    this.emitter.fire();
  }

  select(path: string | undefined): void {
    this.currentPath = path;
    this.emitter.fire();
  }

  private rebuild(): void {
    const mode = this.cfg().get<string>('view.mode', 'tree');
    const sorted = [...this.files].sort((a, b) => a.path.localeCompare(b.path));
    const rows: Row[] = [];
    if (mode === 'list') {
      for (const c of sorted) {
        const slash = c.path.lastIndexOf('/');
        rows.push(this.fileRow(c, 0, slash >= 0 ? c.path.slice(0, slash) : ''));
      }
    } else {
      const root: Folder = { name: '', path: '', folders: [], files: [] };
      for (const c of sorted) {
        const parts = c.path.split('/');
        let cur = root;
        for (let i = 0; i < parts.length - 1; i++) {
          const p = parts.slice(0, i + 1).join('/');
          let next = cur.folders.find((f) => f.path === p);
          if (!next) {
            next = { name: parts[i], path: p, folders: [], files: [] };
            cur.folders.push(next);
          }
          cur = next;
        }
        cur.files.push(c);
      }
      this.flatten(root, 0, rows, true);
    }
    this.rows = rows;
    this.order = rows.filter((r) => r.type === 'file').map((r) => r.path);
  }

  private flatten(f: Folder, depth: number, out: Row[], isRoot = false): void {
    f.folders.sort((a, b) => a.name.localeCompare(b.name));
    f.files.sort((a, b) => base(a.path).localeCompare(base(b.path)));
    for (const sub of f.folders) {
      let cur = sub;
      let name = sub.name;
      while (cur.files.length === 0 && cur.folders.length === 1) {
        cur = cur.folders[0];
        name += '/' + cur.name;
      }
      const all = this.collect(cur);
      out.push({
        id: `d:${cur.path}`,
        type: 'folder',
        depth,
        name,
        path: cur.path,
        vCount: all.filter((c) => this.isViewed(c)).length,
        vTotal: all.length,
      });
      this.flatten(cur, depth + 1, out);
    }
    for (const c of f.files) {
      out.push(this.fileRow(c, depth));
    }
    void isRoot;
  }

  private collect(f: Folder): g.FileChange[] {
    return [...f.files, ...f.folders.flatMap((x) => this.collect(x))];
  }

  private fileRow(c: g.FileChange, depth: number, dir?: string): Row {
    return {
      id: `f:${c.path}`,
      type: 'file',
      depth,
      name: base(c.path),
      path: c.path,
      dir,
      status: c.status,
      oldPath: c.oldPath,
      added: c.added,
      deleted: c.deleted,
      binary: c.binary,
      viewed: this.isViewed(c),
    };
  }

  state(): ViewState {
    const total = this.files.reduce(
      (a, c) => ({ added: a.added + (c.added ?? 0), deleted: a.deleted + (c.deleted ?? 0) }),
      { added: 0, deleted: 0 },
    );
    return {
      hasSource: !!this.source,
      header: this.header,
      totals: {
        files: this.files.length,
        added: total.added,
        deleted: total.deleted,
        viewed: this.files.filter((c) => this.isViewed(c)).length,
      },
      viewedEnabled: this.viewedEnabled,
      mode: this.cfg().get<string>('view.mode', 'tree') === 'list' ? 'list' : 'tree',
      indentGuides: (['always', 'onHover', 'none'].includes(this.cfg().get<string>('indentGuides', 'always'))
        ? this.cfg().get<string>('indentGuides', 'always')
        : 'always') as ViewState['indentGuides'],
      rows: this.rows,
      currentPath: this.currentPath,
    };
  }

  // ---- lookup ----
  byPath(path: string): g.FileChange | undefined {
    return this.files.find((c) => c.path === path);
  }
  allPaths(): string[] {
    return this.files.map((c) => c.path);
  }

  // ---- viewed ----
  private key(c: g.FileChange): string {
    return `${this.source?.repo}|${this.resolved?.key}|${c.path}|${c.newSha}`;
  }
  isViewed(c: g.FileChange): boolean {
    return !!this.viewed[this.key(c)];
  }
  async setViewed(paths: string[], value: boolean): Promise<void> {
    for (const p of paths) {
      const c = this.byPath(p);
      if (!c) {
        continue;
      }
      if (value) {
        this.viewed[this.key(c)] = true;
      } else {
        delete this.viewed[this.key(c)];
      }
    }
    await this.memento.update(VIEWED_KEY, this.viewed);
    this.rerender();
  }
}
