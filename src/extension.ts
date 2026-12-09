import * as vscode from 'vscode';
import * as path from 'path';
import * as g from './git';
import { ContentProvider, SCHEME, contentUri } from './content';
import { Model } from './model';
import { Source, commitSource, pickRepo, pickSource } from './source';
import { FilesView } from './view';

const SOURCE_KEY = 'gitpeek.source';

/** Argument shape passed by the webview context menu / our own webview messages. */
interface PathsArg {
  paths?: string[];
}

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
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

  async function openDiff(p: string, markViewed = true): Promise<void> {
    const r = model.resolved;
    const s = model.source;
    const c = model.byPath(p);
    if (!r || !s || !c) {
      return;
    }
    model.select(p);
    const left =
      c.status === 'A' ? contentUri(s.repo, '', c.path) : contentUri(s.repo, r.from, c.oldPath ?? c.path, c.binary);
    const right = c.status === 'D' ? contentUri(s.repo, '', c.path) : contentUri(s.repo, r.to, c.path, c.binary);
    const cfg = vscode.workspace.getConfiguration('gitpeek');
    const title = `${c.path.split('/').pop()} (${r.from.slice(0, 7)} \u2194 ${r.shortTo})`;
    await vscode.commands.executeCommand('vscode.diff', left, right, title, {
      preview: !cfg.get<boolean>('openInNewTab', false),
      preserveFocus: true,
    });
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
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, new ContentProvider()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gitpeek')) {
        model.rerender();
      }
    }),
    vscode.commands.registerCommand('gitpeek.openFile', (arg?: PathsArg) => {
      const p = pathsOf(arg)[0];
      return p ? openDiff(p) : undefined;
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
        const uri =
          c.status === 'D'
            ? contentUri(s.repo, r.from, c.oldPath ?? c.path, c.binary)
            : contentUri(s.repo, r.to, c.path, c.binary);
        await vscode.commands.executeCommand('vscode.open', uri);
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
    vscode.commands.registerCommand('gitpeek.nextFile', () => step(1)),
    vscode.commands.registerCommand('gitpeek.prevFile', () => step(-1)),
    vscode.commands.registerCommand('gitpeek.refresh', () => model.load()),
    vscode.commands.registerCommand('gitpeek.viewAsList', () =>
      vscode.workspace.getConfiguration('gitpeek').update('view.mode', 'list', vscode.ConfigurationTarget.Global),
    ),
    vscode.commands.registerCommand('gitpeek.viewAsTree', () =>
      vscode.workspace.getConfiguration('gitpeek').update('view.mode', 'tree', vscode.ConfigurationTarget.Global),
    ),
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
