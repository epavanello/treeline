import type { FileChange } from '@treeline/shared';

/** A folder of the changed-files tree. */
export interface Dir {
  /** Its row label: one folder, or a chain of folders holding nothing but the next one (`a/b/c`). */
  name: string;
  path: string;
  dirs: Dir[];
  files: FileChange[];
  /** Every file below it, and their lines added and removed (null: none counted, e.g. binaries). */
  count: number;
  additions: number | null;
  deletions: number | null;
}

/** Groups changed files by folder, merging chains of single folders into one row. */
export function fileTree(files: FileChange[]): Dir {
  const root: Dir = {
    name: '',
    path: '',
    dirs: [],
    files: [],
    count: 0,
    additions: null,
    deletions: null
  };
  for (const f of files) {
    let dir = root;
    for (const part of f.path.split('/').slice(0, -1)) {
      const path = dir.path ? `${dir.path}/${part}` : part;
      let next = dir.dirs.find((d) => d.path === path);
      if (!next)
        dir.dirs.push(
          (next = {
            name: part,
            path,
            dirs: [],
            files: [],
            count: 0,
            additions: null,
            deletions: null
          })
        );
      dir = next;
    }
    dir.files.push(f);
  }
  const compact = (dir: Dir): Dir => {
    while (dir.name && dir.dirs.length === 1 && dir.files.length === 0) {
      const [only] = dir.dirs;
      dir = { ...only, name: `${dir.name}/${only.name}` };
    }
    const dirs = dir.dirs.map(compact);
    const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
    let { additions, deletions } = {
      additions: null as number | null,
      deletions: null as number | null
    };
    for (const x of [...dirs, ...dir.files]) {
      additions = add(additions, x.additions);
      deletions = add(deletions, x.deletions);
    }
    const count = dir.files.length + dirs.reduce((n, d) => n + d.count, 0);
    return { ...dir, dirs, count, additions, deletions };
  };
  return compact(root);
}
