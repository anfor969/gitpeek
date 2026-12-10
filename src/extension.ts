import * as vscode from 'vscode';
import * as path from 'path';
import * as g from './git';
import { GitFileSystem, SCHEME, TabDecorations, contentUri } from './content';
import { Model } from './model';
import { bases } from './bases';
import { Source, branchSource, commitSource, pickBase, pickRepo, pickSource } from './source';
import { FilesView } from './view';

const SOURCE_KEY = 'gitpeek.source';

/** Argument shape passed by the webview context menu / our own webview messages. */
interface PathsArg {
  paths?: string[];
  pin?: boolean;
}

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  bases.init(ctx.workspaceState);
  const model = new Model(ctx.workspaceState);
  const view = new FilesView(ctx, model);

  const setContext = (has: boolean) => vscode.commands.executeCommand('setContext', 'gitpeek.hasSource', has);

  async function activateSource(s: Source | undefined, focus = false): Promise<void> {
    await ctx.workspaceState.update(SOURCE_KEY, s);
    await model.setSource(s);
    await setContext(!!s);
    if (s && focus) {
      await vscode.commands.executeCommand('gitpeek.files.focus');
    }
  }

  const pathsOf = (arg?: PathsArg): string[] => arg?.paths ?? [];

  /**
   * Reload the active source. If a shown commit was rewritten (rebase / amend / force push),
   * the old hash still exists locally, so a plain reload would show stale files: follow it
   * to its replacement instead.
   */
  async function refresh(silent = false): Promise<void> {
    const s = model.source;
    if (s?.kind === 'commit' && !(await g.isReachable(s.repo, s.id))) {
      const next = await g.findRewritten(s.repo, s.id);
      if (next && next.id !== s.id) {
        await activateSource(commitSource(s.repo, next));
        vscode.window.setStatusBarMessage(`gitpeek: commit was rewritten, now showing ${next.shortId}`, 5000);
        return;
      }
    }
    if (!silent || s) {
      await model.load();
    }
  }

  // Auto-refresh when HEAD moves (commit, amend, rebase, checkout, pull).
  const lastHead = new Map<string, string | undefined>();
  let refreshTimer: NodeJS.Timeout | undefined;
  const watchRepo = (repo: any) => {
    const root: string = repo.rootUri.fsPath;
    lastHead.set(root, repo.state.HEAD?.commit);
    ctx.subscriptions.push(
      repo.state.onDidChange(() => {
        const head = repo.state.HEAD?.commit;
        if (head === lastHead.get(root) || model.source?.repo !== root) {
          lastHead.set(root, head);
          return;
        }
        lastHead.set(root, head);
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => void refresh(true), 400);
      }),
    );
  };
  const gitExt = vscode.extensions.getExtension('vscode.git');
  void (async () => {
    const exports = gitExt && (gitExt.isActive ? gitExt.exports : await gitExt.activate());
    const api = exports?.getAPI?.(1);
    if (api) {
      api.repositories.forEach(watchRepo);
      ctx.subscriptions.push(api.onDidOpenRepository(watchRepo));
    }
  })();

  /** Show a file as it is in the compared revision (before the change for deleted files), read-only. */
  async function showSnapshot(
    c: g.FileChange,
    opts: { preview: boolean; preserveFocus: boolean; colorTab: boolean },
  ): Promise<void> {
    const r = model.resolved;
    const s = model.source;
    if (!r || !s) {
      return;
    }
    const deleted = c.status === 'D';
    const rev = deleted ? r.from : r.to;
    const real = deleted ? c.oldPath ?? c.path : c.path;
    // The revision is part of the virtual file name, so the tab reads "name.ext @ abc1234".
    // That name has no usable extension, so copy the language from an untagged twin document.
    const plain = await vscode.workspace.openTextDocument(contentUri(s.repo, rev, real, c.binary));
    let doc = await vscode.workspace.openTextDocument(
      contentUri(s.repo, rev, real, c.binary, rev.slice(0, 7), opts.colorTab ? c.status : undefined),
    );
    if (doc.languageId !== plain.languageId) {
      doc = await vscode.languages.setTextDocumentLanguage(doc, plain.languageId);
    }
    await vscode.window.showTextDocument(doc, { preview: opts.preview, preserveFocus: opts.preserveFocus });
  }

  async function openDiff(p: string, markViewed = true, pin = false): Promise<void> {
    const r = model.resolved;
    const s = model.source;
    const c = model.byPath(p);
    if (!r || !s || !c) {
      return;
    }
    model.select(p);
    const cfg = vscode.workspace.getConfiguration('gitpeek');
    const preview = !pin && !cfg.get<boolean>('openInNewTab', false);
    if (c.status === 'A' || c.status === 'D') {
      // One side would be empty: show just the existing version.
      await showSnapshot(c, { preview, preserveFocus: true, colorTab: true });
    } else {
      const left = contentUri(s.repo, r.from, c.oldPath ?? c.path, c.binary, undefined, c.status);
      const right = contentUri(s.repo, r.to, c.path, c.binary, undefined, c.status);
      // Short and meaningful: the commit for a commit source, the base branch for a branch comparison.
      const where = s.kind === 'commit' ? r.shortTo : `vs ${s.base}`;
      const title = `${c.path.split('/').pop()} (${where})`;
      await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview, preserveFocus: true });
    }
    if (markViewed && model.viewedEnabled && cfg.get<boolean>('viewed.markOnOpen', false) && !model.isViewed(c)) {
      await model.setViewed([p], true);
    }
  }

  async function step(delta: 1 | -1): Promise<void> {
    const order = model.order;
    if (order.length === 0) {
      return;
    }
    const idx = model.currentPath ? order.indexOf(model.currentPath) : -1;
    const next = idx === -1 ? (delta === 1 ? 0 : order.length - 1) : idx + delta;
    if (next < 0 || next >= order.length) {
      return;
    }
    await openDiff(order[next]);
  }

  ctx.subscriptions.push(
    // Keep the (lightweight) page alive while hidden: switching sidebars is then instant.
    vscode.window.registerWebviewViewProvider(FilesView.viewType, view, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('gitpeek.toggleFolders', () => view.toggleFolders()),
    vscode.workspace.registerFileSystemProvider(SCHEME, new GitFileSystem(), { isReadonly: true, isCaseSensitive: true }),
    vscode.window.registerFileDecorationProvider(new TabDecorations()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gitpeek')) {
        model.rerender();
      }
    }),
    vscode.commands.registerCommand('gitpeek.openFile', (arg?: PathsArg) => {
      const p = pathsOf(arg)[0];
      return p ? openDiff(p, true, arg?.pin) : undefined;
    }),
    vscode.commands.registerCommand('gitpeek.openWorkingFile', async (arg?: PathsArg) => {
      const repo = model.source?.repo;
      if (!repo) {
        return;
      }
      for (const p of pathsOf(arg)) {
        if (model.byPath(p)?.status === 'D') {
          vscode.window.showInformationMessage(`${p} does not exist in the working tree.`);
          continue;
        }
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(repo, p)));
      }
    }),
    vscode.commands.registerCommand('gitpeek.openAtRevision', async (arg?: PathsArg) => {
      const r = model.resolved;
      const s = model.source;
      if (!r || !s) {
        return;
      }
      for (const p of pathsOf(arg)) {
        const c = model.byPath(p);
        if (!c) {
          continue;
        }
        await showSnapshot(c, { preview: true, preserveFocus: false, colorTab: false });
      }
    }),
    vscode.commands.registerCommand('gitpeek.markViewed', (arg?: PathsArg) => model.setViewed(pathsOf(arg), true)),
    vscode.commands.registerCommand('gitpeek.unmarkViewed', (arg?: PathsArg) => model.setViewed(pathsOf(arg), false)),
    vscode.commands.registerCommand('gitpeek.markAllViewed', () => model.setViewed(model.allPaths(), true)),
    vscode.commands.registerCommand('gitpeek.unmarkAllViewed', () => model.setViewed(model.allPaths(), false)),
    vscode.commands.registerCommand('gitpeek.copyPath', async (arg?: PathsArg) => {
      const repo = model.source?.repo ?? '';
      await vscode.env.clipboard.writeText(pathsOf(arg).map((p) => path.join(repo, p)).join('\n'));
    }),
    vscode.commands.registerCommand('gitpeek.copyRelativePath', async (arg?: PathsArg) => {
      await vscode.env.clipboard.writeText(pathsOf(arg).join('\n'));
    }),
    vscode.commands.registerCommand('gitpeek.revealInOS', async (arg?: PathsArg) => {
      const repo = model.source?.repo;
      const p = pathsOf(arg)[0];
      if (repo && p) {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(repo, p)));
      }
    }),
    vscode.commands.registerCommand('gitpeek.copyCommitHash', (arg?: { hash?: string }) =>
      arg?.hash ? vscode.env.clipboard.writeText(arg.hash) : undefined,
    ),
    vscode.commands.registerCommand('gitpeek.copyCommitMessage', (arg?: { message?: string }) =>
      arg?.message ? vscode.env.clipboard.writeText(arg.message) : undefined,
    ),
    vscode.commands.registerCommand('gitpeek.copyBranchName', (arg?: { branch?: string }) =>
      arg?.branch ? vscode.env.clipboard.writeText(arg.branch) : undefined,
    ),
    vscode.commands.registerCommand('gitpeek.nextFile', () => step(1)),
    vscode.commands.registerCommand('gitpeek.prevFile', () => step(-1)),
    vscode.commands.registerCommand('gitpeek.refresh', () => refresh()),
    vscode.commands.registerCommand('gitpeek.viewAsList', () =>
      vscode.workspace.getConfiguration('gitpeek').update('view.mode', 'list', vscode.ConfigurationTarget.Global),
    ),
    vscode.commands.registerCommand('gitpeek.viewAsTree', () =>
      vscode.workspace.getConfiguration('gitpeek').update('view.mode', 'tree', vscode.ConfigurationTarget.Global),
    ),
    vscode.commands.registerCommand('gitpeek.pickBase', async () => {
      const repo = await pickRepo(model.source?.repo);
      if (!repo) {
        return;
      }
      const branch = await g.currentBranch(repo);
      if (branch === 'HEAD') {
        vscode.window.showWarningMessage('gitpeek: HEAD is detached, there is no branch to choose a base for.');
        return;
      }
      const picked = await pickBase(repo);
      if (picked === undefined) {
        return;
      }
      await bases.set(repo, branch, picked ?? undefined);
      const s = await branchSource(repo);
      if (s) {
        await activateSource(s);
      }
    }),
    vscode.commands.registerCommand('gitpeek.resetBase', async () => {
      const repo = model.source?.repo;
      if (!repo) {
        return;
      }
      await bases.set(repo, await g.currentBranch(repo), undefined);
      const s = await branchSource(repo);
      if (s && model.source?.kind === 'branch') {
        await activateSource(s);
      }
    }),
    vscode.commands.registerCommand('gitpeek.pickSource', async () => {
      const s = await pickSource(model.source);
      if (s) {
        await activateSource(s);
      }
    }),
    // Invoked from the SCM Graph context menu: (repository, historyItem)
    vscode.commands.registerCommand('gitpeek.showCommit', async (repoArg: any, item: { id: string }) => {
      const root: string | undefined =
        repoArg?.rootUri?.fsPath ?? repoArg?.repository?.root ?? repoArg?.root ?? undefined;
      const repo = await pickRepo(root ?? model.source?.repo);
      if (!repo || !item?.id) {
        return;
      }
      const info = await g.commitInfo(repo, item.id);
      if (!info) {
        vscode.window.showErrorMessage('gitpeek: cannot read commit.');
        return;
      }
      await activateSource(commitSource(repo, info), true);
    }),
  );

  // Restore previous source if it is still valid.
  const saved = ctx.workspaceState.get<Source>(SOURCE_KEY);
  if (saved) {
    const ok =
      saved.kind === 'commit' ? await g.verifyCommit(saved.repo, saved.id) : await g.verifyCommit(saved.repo, saved.base);
    await activateSource(ok ? saved : undefined);
  } else {
    await setContext(false);
  }
}

export function deactivate(): void {}
