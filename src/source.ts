import * as vscode from 'vscode';
import * as g from './git';

export type Source =
  | { kind: 'commit'; repo: string; id: string; label: string }
  | { kind: 'branch'; repo: string; base: string; label: string };

export interface Resolved {
  from: string;
  to: string;
  key: string;
  shortTo: string;
}

export async function resolveSource(s: Source): Promise<Resolved> {
  if (s.kind === 'commit') {
    const parent = await g.firstParent(s.repo, s.id);
    return { from: parent ?? g.EMPTY_TREE, to: s.id, key: s.id, shortTo: s.id.slice(0, 7) };
  }
  const head = (await g.revParse(s.repo, 'HEAD')) ?? 'HEAD';
  const mb = await g.mergeBase(s.repo, s.base, head);
  if (!mb) {
    throw new Error(`No merge base between ${s.base} and HEAD`);
  }
  return { from: mb, to: head, key: `branch:${s.base}`, shortTo: 'HEAD' };
}

export function commitSource(repo: string, c: g.CommitInfo): Source {
  return { kind: 'commit', repo, id: c.id, label: `${c.shortId} ${c.subject}` };
}

export async function branchSource(repo: string): Promise<Source | undefined> {
  const cfg = vscode.workspace.getConfiguration('gitpeek').get<string>('baseBranch', '');
  const base = await g.detectBase(repo, cfg);
  if (!base) {
    return undefined;
  }
  const branch = await g.currentBranch(repo);
  return { kind: 'branch', repo, base, label: `${branch} vs ${base}` };
}

export async function listRepos(): Promise<string[]> {
  const ext = vscode.extensions.getExtension('vscode.git');
  if (!ext) {
    return [];
  }
  const exports = ext.isActive ? ext.exports : await ext.activate();
  const api = exports?.getAPI?.(1);
  return (api?.repositories ?? []).map((r: { rootUri: vscode.Uri }) => r.rootUri.fsPath);
}

export async function pickRepo(preferred?: string): Promise<string | undefined> {
  if (preferred) {
    return preferred;
  }
  const repos = await listRepos();
  if (repos.length === 0) {
    vscode.window.showWarningMessage('gitpeek: no git repository found.');
    return undefined;
  }
  if (repos.length === 1) {
    return repos[0];
  }
  return vscode.window.showQuickPick(repos, { placeHolder: 'Select repository' });
}

export async function pickSource(current?: Source): Promise<Source | undefined> {
  const repo = await pickRepo(current?.repo);
  if (!repo) {
    return undefined;
  }
  type Item = vscode.QuickPickItem & { action?: 'branch' | 'hash'; commit?: g.CommitInfo };
  const pageSize = vscode.workspace.getConfiguration('gitpeek').get<number>('commits.pageSize', 50);
  const [branch, commits] = await Promise.all([branchSource(repo), g.recentCommits(repo, pageSize)]);
  const items: Item[] = [];
  if (branch) {
    items.push({ label: `$(git-compare) ${branch.label}`, description: 'all changes of the current branch', action: 'branch' });
  }
  items.push({ label: '$(search) Commit by hash or ref...', action: 'hash' });
  items.push({ label: 'Recent commits', kind: vscode.QuickPickItemKind.Separator });
  for (const c of commits) {
    items.push({ label: `$(git-commit) ${c.shortId}  ${c.subject}`, description: `${c.author}, ${c.date}`, commit: c });
  }
  const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Pick what to show', matchOnDescription: true });
  if (!picked) {
    return undefined;
  }
  if (picked.action === 'branch') {
    return branch;
  }
  if (picked.commit) {
    return commitSource(repo, picked.commit);
  }
  const rev = await vscode.window.showInputBox({ prompt: 'Commit hash, branch or tag' });
  if (!rev) {
    return undefined;
  }
  const info = await g.commitInfo(repo, rev.trim());
  if (!info) {
    vscode.window.showErrorMessage(`gitpeek: cannot resolve "${rev}".`);
    return undefined;
  }
  return commitSource(repo, info);
}
