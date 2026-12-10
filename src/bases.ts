import * as vscode from 'vscode';

const KEY = 'gitpeek.bases';
let memento: vscode.Memento | undefined;

/** Per repository + branch base branch chosen by the user (persisted in the workspace state). */
export const bases = {
  init(m: vscode.Memento): void {
    memento = m;
  },
  get(repo: string, branch: string): string | undefined {
    return memento?.get<Record<string, string>>(KEY, {})[`${repo}|${branch}`];
  },
  async set(repo: string, branch: string, base: string | undefined): Promise<void> {
    const all = { ...(memento?.get<Record<string, string>>(KEY, {}) ?? {}) };
    if (base) {
      all[`${repo}|${branch}`] = base;
    } else {
      delete all[`${repo}|${branch}`];
    }
    await memento?.update(KEY, all);
  },
};
