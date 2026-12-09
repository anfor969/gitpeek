import * as vscode from 'vscode';
import * as g from './git';
import * as path from 'path';
import { ContentProvider, SCHEME, StatusDecorations, contentUri } from './content';
import { Source, commitSource, pickRepo, pickSource } from './source';
import { FileNode, FilesProvider, Node } from './tree';

const SOURCE_KEY = 'gitpeek.source';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const provider = new FilesProvider(ctx.workspaceState, ctx.extensionUri);
  const view = vscode.window.createTreeView('gitpeek.files', {
    treeDataProvider: provider,
    showCollapseAll: true,
    canSelectMany: true,
  });
  provider.view = view;
  let current: FileNode | undefined;

  const setContext = (has: boolean) => vscode.commands.executeCommand('setContext', 'gitpeek.hasSource', has);

  async function activateSource(s: Source | undefined, focus = false): Promise<void> {
    current = undefined;
    await ctx.workspaceState.update(SOURCE_KEY, s);
    await provider.setSource(s);
    await setContext(!!s);
    if (s && focus) {
      await vscode.commands.executeCommand('gitpeek.files.focus');
    }
  }

  async function openFile(node: FileNode, markViewed = true): Promise<void> {
    const r = provider.resolved;
    const s = provider.source;
    if (!r || !s) {
      return;
    }
    current = node;
    const c = node.change;
    const left =
      c.status === 'A' ? contentUri(s.repo, '', c.path) : contentUri(s.repo, r.from, c.oldPath ?? c.path, c.binary);
    const right = c.status === 'D' ? contentUri(s.repo, '', c.path) : contentUri(s.repo, r.to, c.path, c.binary);
    const cfg = vscode.workspace.getConfiguration('gitpeek');
    const title = `${c.path.split('/').pop()} (${r.from.slice(0, 7)} \u2194 ${r.shortTo})`;
    await vscode.commands.executeCommand('vscode.diff', left, right, title, {
      preview: !cfg.get<boolean>('openInNewTab', false),
      preserveFocus: true,
    });
    if (markViewed && provider.viewedEnabled && cfg.get<boolean>('viewed.markOnOpen', false) && !provider.isViewed(c)) {
      await provider.setViewed(c, true);
      provider.rerender();
    }
  }

  // Context-menu commands receive (clickedNode, selectedNodes).
  function targets(node: Node, nodes?: Node[]): Node[] {
    return nodes && nodes.length > 1 && nodes.includes(node) ? nodes : [node];
  }

  async function setViewed(nodes: Node[] | undefined, value: boolean): Promise<void> {
    const changes = nodes ? nodes.flatMap((n) => provider.filesOf(n)) : provider.allFiles();
    await provider.setViewedMany(changes, value);
    provider.rerender();
  }

  async function step(delta: 1 | -1): Promise<void> {
    const order = provider.order;
    if (order.length === 0) {
      return;
    }
    let idx = current ? order.indexOf(current) : -1;
    if (idx === -1 && current) {
      idx = order.findIndex((n) => n.change.path === current!.change.path);
    }
    const next = idx === -1 ? (delta === 1 ? 0 : order.length - 1) : idx + delta;
    if (next < 0 || next >= order.length) {
      return;
    }
    const node = order[next];
    try {
      await view.reveal(node, { select: true, focus: false });
    } catch {
      /* node may not be revealable yet */
    }
    await openFile(node);
  }

  ctx.subscriptions.push(
    view,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, new ContentProvider()),
    vscode.window.registerFileDecorationProvider(new StatusDecorations()),
    view.onDidChangeCheckboxState(async (e) => {
      for (const [node, state] of e.items) {
        if (node.type === 'file') {
          await provider.setViewed(node.change, state === vscode.TreeItemCheckboxState.Checked);
        }
      }
      provider.updateDescription();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gitpeek')) {
        provider.rerender();
      }
    }),
    vscode.commands.registerCommand('gitpeek.openFile', (node: FileNode) => openFile(node)),
    vscode.commands.registerCommand('gitpeek.openWorkingFile', async (node: FileNode, nodes?: Node[]) => {
      const repo = provider.source?.repo;
      if (!repo) {
        return;
      }
      for (const n of targets(node, nodes)) {
        if (n.type !== 'file') {
          continue;
        }
        if (n.change.status === 'D') {
          vscode.window.showInformationMessage(`${n.change.path} does not exist in the working tree.`);
          continue;
        }
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(repo, n.change.path)));
      }
    }),
    vscode.commands.registerCommand('gitpeek.openAtRevision', async (node: FileNode) => {
      const r = provider.resolved;
      const s = provider.source;
      if (!r || !s || node.type !== 'file') {
        return;
      }
      const c = node.change;
      const uri =
        c.status === 'D' ? contentUri(s.repo, r.from, c.oldPath ?? c.path, c.binary) : contentUri(s.repo, r.to, c.path, c.binary);
      await vscode.commands.executeCommand('vscode.open', uri);
    }),
    vscode.commands.registerCommand('gitpeek.markViewed', (node: Node, nodes?: Node[]) => setViewed(targets(node, nodes), true)),
    vscode.commands.registerCommand('gitpeek.unmarkViewed', (node: Node, nodes?: Node[]) => setViewed(targets(node, nodes), false)),
    vscode.commands.registerCommand('gitpeek.markAllViewed', () => setViewed(undefined, true)),
    vscode.commands.registerCommand('gitpeek.unmarkAllViewed', () => setViewed(undefined, false)),
    vscode.commands.registerCommand('gitpeek.copyPath', async (node: Node, nodes?: Node[]) => {
      const repo = provider.source?.repo ?? '';
      const files = targets(node, nodes).flatMap((n) => provider.filesOf(n));
      await vscode.env.clipboard.writeText(files.map((f) => path.join(repo, f.path)).join('\n'));
    }),
    vscode.commands.registerCommand('gitpeek.copyRelativePath', async (node: Node, nodes?: Node[]) => {
      const files = targets(node, nodes).flatMap((n) => provider.filesOf(n));
      await vscode.env.clipboard.writeText(files.map((f) => f.path).join('\n'));
    }),
    vscode.commands.registerCommand('gitpeek.revealInOS', async (node: FileNode) => {
      const repo = provider.source?.repo;
      if (repo && node.type === 'file') {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(repo, node.change.path)));
      }
    }),
    vscode.commands.registerCommand('gitpeek.nextFile', () => step(1)),
    vscode.commands.registerCommand('gitpeek.prevFile', () => step(-1)),
    vscode.commands.registerCommand('gitpeek.refresh', () => provider.load()),
    vscode.commands.registerCommand('gitpeek.viewAsList', () =>
      vscode.workspace.getConfiguration('gitpeek').update('view.mode', 'list', vscode.ConfigurationTarget.Global),
    ),
    vscode.commands.registerCommand('gitpeek.viewAsTree', () =>
      vscode.workspace.getConfiguration('gitpeek').update('view.mode', 'tree', vscode.ConfigurationTarget.Global),
    ),
    vscode.commands.registerCommand('gitpeek.pickSource', async () => {
      const s = await pickSource(provider.source);
      if (s) {
        await activateSource(s);
      }
    }),
    // Invoked from the SCM Graph context menu: (repository, historyItem)
    vscode.commands.registerCommand('gitpeek.showCommit', async (repoArg: any, item: { id: string }) => {
      const root: string | undefined =
        repoArg?.rootUri?.fsPath ?? repoArg?.repository?.root ?? repoArg?.root ?? undefined;
      const repo = await pickRepo(root ?? provider.source?.repo);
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
    const ok = saved.kind === 'commit' ? await g.verifyCommit(saved.repo, saved.id) : await g.verifyCommit(saved.repo, saved.base);
    await activateSource(ok ? saved : undefined);
  } else {
    await setContext(false);
  }
}

export function deactivate(): void {}
