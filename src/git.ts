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

export async function detectBase(repo: string, configured: string): Promise<string | undefined> {
  const candidates: string[] = [];
  if (configured) {
    candidates.push(configured);
  }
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
