import { execFile } from 'child_process';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export type Status = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';

export interface FileChange {
  path: string;
  oldPath?: string;
  status: Status;
  oldSha: string;
  newSha: string;
  added?: number;
  deleted?: number;
  binary?: boolean;
}

export interface CommitInfo {
  id: string;
  shortId: string;
  subject: string;
  author: string;
  date: string;
}

export function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message).toString().trim()));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return (await git(cwd, args)).trim();
  } catch {
    return undefined;
  }
}

export async function verifyCommit(repo: string, rev: string): Promise<string | undefined> {
  return tryGit(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
}

export async function commitInfo(repo: string, rev: string): Promise<CommitInfo | undefined> {
  const out = await tryGit(repo, ['log', '-n', '1', '--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar', rev, '--']);
  if (!out) {
    return undefined;
  }
  const [id, shortId, subject, author, date] = out.split('\x1f');
  return { id, shortId, subject, author, date };
}

export async function recentCommits(repo: string, count: number): Promise<CommitInfo[]> {
  const out = await tryGit(repo, [
    'log', '-n', String(count), '--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar%x1e',
  ]);
  if (!out) {
    return [];
  }
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [id, shortId, subject, author, date] = r.split('\x1f');
      return { id, shortId, subject, author, date };
    });
}

export async function firstParent(repo: string, id: string): Promise<string | undefined> {
  const out = await tryGit(repo, ['rev-list', '--parents', '-n', '1', id]);
  const parts = (out ?? '').split(' ').filter(Boolean);
  return parts[1];
}

export async function currentBranch(repo: string): Promise<string> {
  return (await tryGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])) ?? 'HEAD';
}

export async function detectBase(repo: string, preferred: string[]): Promise<string | undefined> {
  const candidates: string[] = preferred.filter(Boolean);
  const head = await tryGit(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (head) {
    candidates.push(head);
  }
  candidates.push('origin/main', 'main', 'origin/master', 'master');
  for (const c of candidates) {
    if (await verifyCommit(repo, c)) {
      return c;
    }
  }
  return undefined;
}

export async function mergeBase(repo: string, a: string, b: string): Promise<string | undefined> {
  return tryGit(repo, ['merge-base', a, b]);
}

export async function revParse(repo: string, rev: string): Promise<string | undefined> {
  return tryGit(repo, ['rev-parse', rev]);
}

export async function diffRange(repo: string, from: string, to: string): Promise<FileChange[]> {
  const [raw, numstat] = await Promise.all([
    git(repo, ['diff', '--raw', '-z', '-M', '--no-abbrev', from, to, '--']),
    git(repo, ['diff', '--numstat', '-z', '-M', from, to, '--']),
  ]);

  const stats = new Map<string, { a?: number; d?: number; binary: boolean }>();
  const nt = numstat.split('\0');
  for (let i = 0; i < nt.length; i++) {
    const m = /^(\S+)\t(\S+)\t([\s\S]*)$/.exec(nt[i]);
    if (!m) {
      continue;
    }
    let path = m[3];
    if (path === '') {
      path = nt[i + 2]; // rename: old, new follow
      i += 2;
    }
    const binary = m[1] === '-';
    stats.set(path, { a: binary ? undefined : Number(m[1]), d: binary ? undefined : Number(m[2]), binary });
  }

  const changes: FileChange[] = [];
  const rt = raw.split('\0');
  for (let i = 0; i < rt.length; i++) {
    const tok = rt[i];
    if (!tok.startsWith(':')) {
      continue;
    }
    const [, , oldSha, newSha, st] = tok.slice(1).split(' ');
    const status = st[0] as Status;
    let path: string;
    let oldPath: string | undefined;
    if (status === 'R' || status === 'C') {
      oldPath = rt[i + 1];
      path = rt[i + 2];
      i += 2;
    } else {
      path = rt[i + 1];
      i += 1;
    }
    const s = stats.get(path);
    changes.push({
      path, oldPath, status, oldSha, newSha,
      added: s?.a, deleted: s?.d, binary: s?.binary,
    });
  }
  return changes;
}

export function showFile(repo: string, rev: string, path: string): Promise<string> {
  return git(repo, ['show', `${rev}:${path}`]);
}

export async function countCommits(repo: string, range: string): Promise<number> {
  const out = await tryGit(repo, ['rev-list', '--count', range]);
  return Number(out ?? 0) || 0;
}

export async function commitMessage(repo: string, rev: string): Promise<string> {
  return (await tryGit(repo, ['log', '-n', '1', '--format=%B', rev, '--'])) ?? '';
}

/** True if some ref (branch, remote branch, tag) still contains this commit. */
export async function isReachable(repo: string, id: string): Promise<boolean> {
  const out = await tryGit(repo, ['for-each-ref', '--count=1', '--contains', id, '--format=%(refname)']);
  return !!out;
}

/**
 * After a history rewrite (rebase, amend, force push) try to find the replacement of a commit:
 * same author date and e-mail within the recent history of HEAD.
 */
export async function findRewritten(repo: string, id: string): Promise<CommitInfo | undefined> {
  const meta = await tryGit(repo, ['log', '-n', '1', '--format=%at%x1f%ae%x1f%s', id, '--']);
  if (!meta) {
    return undefined;
  }
  const [at, email, subject] = meta.split('\x1f');
  const out = await tryGit(repo, ['log', 'HEAD', '-n', '2000', '--format=%H%x1f%at%x1f%ae%x1f%s']);
  if (!out) {
    return undefined;
  }
  const hits = out
    .split('\n')
    .map((l) => l.split('\x1f'))
    .filter((p) => p[1] === at && p[2] === email);
  const best = hits.find((p) => p[3] === subject) ?? (hits.length === 1 ? hits[0] : undefined);
  return best ? commitInfo(repo, best[0]) : undefined;
}

export async function configMergeBase(repo: string, branch: string): Promise<string | undefined> {
  const out = await tryGit(repo, ['config', '--get', `branch.${branch}.vscode-merge-base`]);
  return out || undefined;
}

export interface BranchInfo {
  name: string;
  remote: boolean;
  date: string;
  subject: string;
}

/** Local and remote branches, most recently updated first (remote duplicates of local branches are skipped). */
export async function listBranches(repo: string, exclude?: string): Promise<BranchInfo[]> {
  const out = await tryGit(repo, [
    'for-each-ref', '--sort=-committerdate',
    '--format=%(refname)%1f%(refname:short)%1f%(committerdate:relative)%1f%(subject)',
    'refs/heads', 'refs/remotes',
  ]);
  if (!out) {
    return [];
  }
  const rows = out.split('\n').map((l) => l.split('\x1f'));
  const locals = new Set(rows.filter((r) => r[0].startsWith('refs/heads/')).map((r) => r[1]));
  const result: BranchInfo[] = [];
  for (const [ref, name, date, subject] of rows) {
    const remote = ref.startsWith('refs/remotes/');
    if (remote && (ref.endsWith('/HEAD') || locals.has(name.slice(name.indexOf('/') + 1)))) {
      continue;
    }
    if (name === exclude) {
      continue;
    }
    result.push({ name, remote, date, subject });
  }
  return result;
}

/** Branches that are ancestors of HEAD, the closest ones first: the likely parents in a stack. */
export async function likelyParents(repo: string, names: string[]): Promise<{ name: string; ahead: number }[]> {
  const checked = await Promise.all(
    names.slice(0, 40).map(async (name) => {
      const isAncestor = (await tryGit(repo, ['merge-base', '--is-ancestor', name, 'HEAD'])) !== undefined;
      return isAncestor ? { name, ahead: await countCommits(repo, `${name}..HEAD`) } : undefined;
    }),
  );
  return checked
    .filter((x): x is { name: string; ahead: number } => !!x && x.ahead > 0)
    .sort((a, b) => a.ahead - b.ahead)
    .slice(0, 3);
}
