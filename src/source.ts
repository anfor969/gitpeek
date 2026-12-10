import * as vscode from 'vscode';
import * as g from './git';
import { bases } from './bases';

export type Source =
  | { kind: 'commit'; repo: string; id: string; label: string }
  | { kind: 'branch'; repo: string; base: string; label: string; custom?: boolean };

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
  // The base is re-resolved every time: it depends on the checked-out branch and on the user's choice.
  const cur = await branchSource(s.repo);
  if (!cur || cur.kind !== 'branch') {
    throw new Error('No base branch found (set gitpeek.baseBranch or pick one)');
  }
  s.base = cur.base;
  s.custom = cur.custom;
  s.label = cur.label;
  const head = (await g.revParse(s.repo, 'HEAD')) ?? 'HEAD';
  const mb = await g.mergeBase(s.repo, s.base, head);
  if (!mb) {
    throw new Error(`No merge base between ${s.base} and HEAD`);
  }
  return { from: mb, to: head, key: 'branch', shortTo: 'HEAD' };
}

export function commitSource(repo: string, c: g.CommitInfo): Source {
  return { kind: 'commit', repo, id: c.id, label: `${c.shortId} ${c.subject}` };
}

export async function branchSource(repo: string): Promise<Source | undefined> {
  const branch = await g.currentBranch(repo);
  const preferred: string[] = [];
  let custom = bases.get(repo, branch);
  if (custom && !(await g.verifyCommit(repo, custom))) {
    await bases.set(repo, branch, undefined);
    vscode.window.setStatusBarMessage(`gitpeek: base "${custom}" no longer exists, using the default`, 5000);
    custom = undefined;
  }
  if (custom) {
    preferred.push(custom);
  }
  const vscodeBase = await g.configMergeBase(repo, branch);
  if (vscodeBase) {
    preferred.push(vscodeBase);
  }
  const setting = vscode.workspace.getConfiguration('gitpeek').get<string>('baseBranch', '');
  if (setting) {
    preferred.push(setting);
  }
  const base = await g.detectBase(repo, preferred);
  if (!base) {
    return undefined;
  }
  return { kind: 'branch', repo, base, label: `${branch} vs ${base}`, custom: !!custom && base === custom };
}

/** Pick the base branch for the current branch. Returns the base, null to reset to default, undefined if cancelled. */
export async function pickBase(repo: string): Promise<string | null | undefined> {
  const branch = await g.currentBranch(repo);
  const [all, currentSource] = await Promise.all([g.listBranches(repo, branch), branchSource(repo)]);
  const current = currentSource?.kind === 'branch' ? currentSource.base : undefined;
  const parents = await g.likelyParents(repo, all.filter((b) => !b.remote).map((b) => b.name));
  type Item = vscode.QuickPickItem & { base?: string | null };
  const mark = (name: string) => (name === current ? '$(check) ' : '$(git-branch) ');
  const items: Item[] = [];
  if (parents.length) {
    items.push({ label: 'Likely parent (closest ancestor)', kind: vscode.QuickPickItemKind.Separator });
    for (const p of parents) {
      items.push({ label: mark(p.name) + p.name, description: `${p.ahead} commit${p.ahead === 1 ? '' : 's'} ahead`, base: p.name });
    }
  }
  items.push({ label: 'Default', kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: '$(discard) Use the default base', description: 'auto-detect (main / origin HEAD)', base: null });
  items.push({ label: 'Branches', kind: vscode.QuickPickItemKind.Separator });
  for (const b of all) {
    items.push({ label: mark(b.name) + b.name, description: `${b.date} \u00b7 ${b.subject}`, base: b.name });
  }
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: `Base branch for ${branch}${current ? ` (now: ${current})` : ''}`,
    matchOnDescription: true,
  });
  return picked?.base;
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
  type Item = vscode.QuickPickItem & { action?: 'branch' | 'hash' | 'base'; commit?: g.CommitInfo };
  const pageSize = vscode.workspace.getConfiguration('gitpeek').get<number>('commits.pageSize', 50);
  const [branch, commits] = await Promise.all([branchSource(repo), g.recentCommits(repo, pageSize)]);
  const items: Item[] = [];
  if (branch) {
    items.push({ label: `$(git-compare) ${branch.label}`, description: 'all changes of the current branch', action: 'branch' });
  }
  items.push({ label: '$(git-branch) Change base branch...', description: 'for the current branch', action: 'base' });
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
  if (picked.action === 'base') {
    await vscode.commands.executeCommand('gitpeek.pickBase');
    return undefined;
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
