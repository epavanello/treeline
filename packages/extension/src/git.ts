/**
 * Thin, vscode-free layer over the git CLI. Everything here is unit-testable
 * against a real temporary repository.
 */
import { execFile } from 'node:child_process';
import { open, realpath, stat } from 'node:fs/promises';
import { join, resolve as resolvePath } from 'node:path';
import {
  UNCOMMITTED,
  type BranchAuthor,
  type BranchDetails,
  type Commit,
  type CommitDetails,
  type Compare,
  type FileChange,
  type FileStatus,
  type GraphData,
  type GraphQuery,
  type PullRequest,
  type Ref,
  type RefSummary,
  type Side,
  type WorktreeDetails,
  type Worktree,
  type WorktreeStatus
} from '@treeline/shared';

const F = '\x1f'; // field separator
/** How many commits copied onto the base it takes to call a history rewritten (see getCompare). */
const REWRITTEN = 5;
const R = '\x1e'; // record separator
/** `git status` processes at once (measured: 4 beats both 1 and every worktree at once). */
const STATUS_PARALLEL = 4;

/** Runs `work` on every item, at most `n` at a time. */
async function each<T>(items: T[], n: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    })
  );
}

export class GitError extends Error {}

export class Git {
  /** Last worktree comparisons, by worktree path (see worktreeDetails). */
  private readonly worktreeCompares = new Map<string, { key: string; compare: Compare | null }>();
  /** Last statuses, by worktree path: what a quick load shows until the full one (see getGraph). */
  private readonly statuses = new Map<string, WorktreeStatus>();

  constructor(
    private readonly gitPath = 'git',
    /** Told about every command that took a second or more (the extension logs them). */
    private readonly onSlow?: (args: string[], ms: number) => void
  ) {}

  exec(repo: string, args: string[]): Promise<string> {
    const started = Date.now();
    return new Promise<string>((resolve, reject) => {
      execFile(
        this.gitPath,
        ['-c', 'core.quotepath=false', '-c', 'log.showSignature=false', ...args],
        {
          cwd: repo,
          maxBuffer: 256 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
        },
        (err, stdout, stderr) => {
          const ms = Date.now() - started;
          if (ms >= 1000) this.onSlow?.(args, ms);
          if (err) reject(new GitError((stderr || err.message).trim()));
          else resolve(stdout);
        }
      );
    });
  }

  /** Like `exec`, but resolves to `fallback` instead of rejecting. */
  private try<T>(promise: Promise<T>, fallback: T): Promise<T> {
    return promise.catch(() => fallback);
  }

  /**
   * The `.git` directory every worktree of the repository shares: what identifies the repository
   * whichever of its folders is open.
   */
  async commonDir(dir: string): Promise<string | null> {
    const out = await this.try(this.exec(dir, ['rev-parse', '--git-common-dir']), '');
    // Relative from the main folder, absolute and symlinks resolved from a worktree: one spelling
    return out.trim() ? this.try(realpath(resolvePath(dir, out.trim())), null) : null;
  }

  async toplevel(dir: string): Promise<string | null> {
    return this.try(
      this.exec(dir, ['rev-parse', '--show-toplevel']).then((s) => s.trim()),
      null
    );
  }

  async getGraph(q: GraphQuery): Promise<GraphData> {
    const remotes = lines(await this.try(this.exec(q.repo, ['remote']), ''));
    const [refs, head, currentBranch, stashes, worktrees, user] = await Promise.all([
      this.getRefs(q.repo, remotes),
      this.try(
        this.exec(q.repo, ['rev-parse', '--verify', '-q', 'HEAD']).then((s) => s.trim() || null),
        null
      ),
      this.try(
        this.exec(q.repo, ['symbolic-ref', '-q', '--short', 'HEAD']).then((s) => s.trim() || null),
        null
      ),
      this.getStashes(q.repo),
      this.getWorktrees(q.repo, q.quick ? 'quick' : 'all'),
      // "Name <email> <timestamp> <zone>": the identity commits are made with
      this.try(
        this.exec(q.repo, ['var', 'GIT_AUTHOR_IDENT']).then((s) => {
          const m = s.trim().match(/^(.*) <(.*)> \d+ [+-]\d+$/);
          return m ? { name: m[1], email: m[2] } : null;
        }),
        null
      )
    ]);

    // Mark branches that are checked out in another worktree
    for (const { ref } of refs) {
      const wt = worktrees.find((w) => !w.current && w.branch === ref.name);
      if (ref.kind === 'head' && wt) ref.worktree = wt.path;
    }

    const compare = head ? await this.getCompare(q.repo, q.base, refs) : null;
    if (compare) {
      const vsBase = await this.aheadBehind(q.repo, compare.base);
      for (const r of refs) {
        const full = `refs/${r.ref.kind === 'head' ? 'heads' : 'remotes'}/${r.ref.name}`;
        if (r.ref.kind !== 'tag') r.vsBase = vsBase.get(full);
      }
    }
    const focus = compare && q.focus.length ? q.focus : null;
    const { revs } = this.revs(q, {
      refs,
      head,
      currentBranch,
      base: focus ? compare!.base : null,
      stashBases: [...new Set(stashes.map((s) => s.stashBase!))],
      detached: worktrees.flatMap((w) => (!w.branch && w.head ? [w.head] : []))
    });
    const log =
      head || refs.length
        ? await this.exec(q.repo, [
            'log',
            `--max-count=${q.maxCommits + 1}`,
            '--date-order',
            `--format=%H${F}%P${F}%aN${F}%aE${F}%at${F}%s${R}`,
            ...revs,
            '--'
          ])
        : '';

    let commits: Commit[] = records(log).map((r) => {
      const [hash, parents, author, email, date, subject] = r.split(F);
      return { hash, parents: words(parents), author, email, date: +date, subject, refs: [] };
    });
    const hasMore = commits.length > q.maxCommits;
    if (hasMore) commits.pop();
    for (const c of commits) c.side = compare?.sides.get(c.hash);
    // Focus: only the chosen sides of the divergence, and the fork point they share
    if (focus)
      commits = commits.filter(
        (c) => (c.side && focus.includes(c.side)) || c.hash === compare!.mergeBase
      );

    // Annotate refs
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    // Branches picked to show: only theirs are named (and their upstreams, with remote branches
    // included), remote ones too; others pointing into their history would look part of the pick
    const picked = q.branches.length ? new Set(q.branches) : null;
    if (picked && q.showRemotes)
      for (const { ref } of refs)
        if (picked.has(ref.name) && ref.upstream) picked.add(ref.upstream.name);
    for (const { hash, ref } of refs) {
      const branch = ref.kind === 'head' || ref.kind === 'remote';
      if (branch && picked ? !picked.has(ref.name) : ref.kind === 'remote' && !q.showRemotes)
        continue;
      if (ref.kind === 'tag' && !q.showTags) continue;
      byHash.get(hash)?.refs.push(ref);
    }

    // Splice stashes in right above their base commit
    for (const stash of q.showStashes ? stashes : []) {
      const at = commits.findIndex((c) => c.hash === stash.stashBase);
      if (at >= 0) commits.splice(at, 0, stash);
    }

    // Other worktrees' uncommitted changes, each right above the commit that worktree is on
    for (const w of q.showWorktrees ? worktrees : []) {
      if (w.current || w.prunable || !w.status?.changes) continue;
      const at = commits.findIndex((c) => c.hash === w.head);
      if (at < 0) continue;
      commits.splice(at, 0, {
        hash: `${UNCOMMITTED}${w.path}`,
        parents: [w.head],
        author: '*',
        email: '',
        date: Math.round(Date.now() / 1000),
        // Its folder shows as a badge on the row
        subject: `Uncommitted Changes (${w.status.changes})`,
        refs: [],
        worktree: w.path
      });
    }

    // Uncommitted changes row, always on top
    if (head && byHash.has(head)) {
      // This folder's worktree status counts them already (the same files git status lists)
      const changes =
        worktrees.find((w) => w.current)?.status?.changes ??
        lines(
          await this.try(this.exec(q.repo, ['status', '--porcelain', '--untracked-files=all']), '')
        ).length;
      if (changes) {
        commits.unshift({
          hash: UNCOMMITTED,
          parents: [head],
          author: '*',
          email: '',
          date: Math.round(Date.now() / 1000),
          subject: `Uncommitted Changes (${changes})`,
          refs: []
        });
      }
    }

    const branches = refs
      .filter((r) => r.ref.kind === 'head' || (q.showRemotes && r.ref.kind === 'remote'))
      .map((r) => r.ref.name);
    return {
      commits,
      head,
      currentBranch,
      branches: [...new Set(branches)],
      remotes,
      worktrees,
      heads: refs.filter((r) => r.ref.kind === 'head'),
      tags: refs.filter((r) => r.ref.kind === 'tag'),
      remoteHeads: refs.filter((r) => r.ref.kind === 'remote'),
      compare: compare && {
        base: compare.base,
        baseHash: compare.baseHash,
        ahead: compare.ahead,
        behind: compare.behind,
        same: compare.same,
        mergeBase: compare.mergeBase,
        mergeBaseDate: compare.mergeBaseDate,
        rewritten: compare.rewritten
      },
      user,
      hasMore,
      // Other worktrees' statuses were last known ones (or none): a full load follows
      partial: !!q.quick && worktrees.some((w) => !w.current && !w.prunable)
    };
  }

  /**
   * What `git log` walks for the graph `q`: the author filter, then the branches shown (or all but the
   * hidden ones, tags and remotes as asked, HEAD), the commits stashes were taken on, and detached
   * worktrees' commits (nothing else reaches those); with `base`, only what diverged from it.
   */
  private revs(
    q: GraphQuery,
    c: {
      refs: RefSummary[];
      head: string | null;
      currentBranch: string | null;
      base: string | null;
      stashBases: string[];
      detached: string[];
    }
  ) {
    // Branches picked to show that were deleted since: git log would fail on them
    const shown = q.branches.filter((b) => c.refs.some((r) => r.ref.name === b));
    const revs = c.base
      ? ['--boundary', `HEAD...${c.base}`]
      : shown.length
        ? shown
        : [
            // --exclude applies to the next --branches / --remotes, with names relative to them
            ...exclude(q.hidden, c.refs, 'head'),
            '--branches',
            ...(q.showTags ? ['--tags'] : []),
            ...(q.showRemotes ? [...exclude(q.hidden, c.refs, 'remote'), '--remotes'] : []),
            // Hiding the current branch hides HEAD too, or nothing would change
            ...(c.head && !(c.currentBranch && q.hidden.includes(c.currentBranch)) ? ['HEAD'] : []),
            ...(q.showStashes ? c.stashBases : []),
            ...(q.showWorktrees ? c.detached : [])
          ];
    return {
      shown,
      revs: [
        // Repeated --author is an OR; anchor on "Name <" so names match exactly
        ...q.authors.map((a) => `--author=^${a.replace(/[\\.[\]*^$]/g, '\\$&')} <`),
        ...revs
      ]
    };
  }

  /** What `git log` walks for the graph `q` draws, with what `locate` needs to explain a miss. */
  private async graphRevs(q: GraphQuery) {
    const remotes = lines(await this.try(this.exec(q.repo, ['remote']), ''));
    const [refs, head, currentBranch, stashes, worktrees] = await Promise.all([
      this.getRefs(q.repo, remotes),
      this.try(
        this.exec(q.repo, ['rev-parse', '--verify', '-q', 'HEAD']).then((s) => s.trim() || null),
        null
      ),
      this.try(
        this.exec(q.repo, ['symbolic-ref', '-q', '--short', 'HEAD']).then((s) => s.trim() || null),
        null
      ),
      this.getStashes(q.repo),
      this.try(this.exec(q.repo, ['worktree', 'list', '--porcelain']), '')
    ]);
    // Detached worktrees: a "HEAD <hash>" line followed by "detached"
    const detached = [...worktrees.matchAll(/^HEAD (\w+)\ndetached$/gm)].map((m) => m[1]);
    // As getGraph does: the ↑↓ filter keeps the chosen sides of the divergence and the fork point
    const compare = q.focus.length && head ? await this.getCompare(q.repo, q.base, refs) : null;
    const focus = compare ? q.focus : null;
    const { revs } = this.revs(q, {
      refs,
      head,
      currentBranch,
      base: focus ? compare!.base : null,
      stashBases: [...new Set(stashes.map((s) => s.stashBase!))],
      detached
    });
    const shown = (hash: string) =>
      !focus || hash === compare!.mergeBase || focus.includes(compare!.sides.get(hash) as Side);
    return { revs, head, detached, shown };
  }

  /**
   * Commits of the graph `q` draws whose message contains `text` (or whose hash starts with it),
   * newest first, at most 500: the find box only sees the commits loaded so far.
   */
  async search(q: GraphQuery, text: string): Promise<string[]> {
    const { revs, shown } = await this.graphRevs(q);
    // A regex, not --fixed-strings: that would turn the author filter's `^Name <` literal too.
    // Without --boundary: boundary rows come out whether or not they match
    const found = lines(
      await this.try(
        this.exec(q.repo, [
          'rev-list',
          '--date-order',
          '--max-count=500',
          '--regexp-ignore-case',
          `--grep=${text.replace(/[\\.[*^$]/g, '\\$&')}`,
          ...revs.filter((r) => r !== '--boundary'),
          '--'
        ]),
        ''
      )
    ).filter(shown);
    if (!/^[0-9a-f]{4,40}$/i.test(text)) return found;
    // A hash prefix: the commit it names, when the graph draws it
    const full = await this.try(
      this.exec(q.repo, ['rev-parse', '--verify', '-q', `${text}^{commit}`]).then((h) => h.trim()),
      ''
    );
    if (!full || found.includes(full) || !shown(full)) return found;
    const drawn = lines(
      await this.try(this.exec(q.repo, ['rev-list', '--date-order', ...revs, '--']), '')
    ).map((l) => l.replace(/^-/, ''));
    return drawn.includes(full) ? [full, ...found] : found;
  }

  /**
   * Where `hash` comes in the graph `q` draws: its row among the commits, so a load can be sized to
   * reach it at once; or, when it isn't there, whether the filters hide it (`hidden`) or no branch,
   * tag or worktree has it at all.
   */
  async locate(q: GraphQuery, hash: string): Promise<{ at: number } | { hidden: boolean }> {
    const { revs, head, detached } = await this.graphRevs(q);
    const order = lines(
      await this.try(this.exec(q.repo, ['rev-list', '--date-order', ...revs, '--']), '')
    ).map((l) => l.replace(/^-/, ''));
    const at = order.indexOf(hash);
    if (at >= 0) return { at };
    const kept = await this.try(
      this.exec(q.repo, [
        'for-each-ref',
        '--count=1',
        '--contains',
        hash,
        'refs/heads',
        'refs/remotes',
        'refs/tags'
      ]).then((s) => !!s.trim()),
      false
    );
    const inHead = head
      ? await this.exec(q.repo, ['merge-base', '--is-ancestor', hash, 'HEAD']).then(
          () => true,
          () => false
        )
      : false;
    return { hidden: kept || inHead || detached.includes(hash) };
  }

  /** Ahead/behind `base` for every branch, by full ref name, in one call (empty before git 2.41). */
  private async aheadBehind(repo: string, base: string) {
    const out = await this.try(
      this.exec(repo, [
        'for-each-ref',
        `--format=%(refname)${F}%(ahead-behind:${base})`,
        'refs/heads',
        'refs/remotes'
      ]),
      ''
    );
    return new Map(
      lines(out).map((l) => {
        const [ref, counts] = l.split(F);
        const [ahead, behind] = counts.split(' ').map(Number);
        return [ref, { ahead, behind }] as const;
      })
    );
  }

  /** Branches (local and remote) and tags, most recent first. */
  async listRefs(repo: string): Promise<RefSummary[]> {
    return this.getRefs(repo, lines(await this.try(this.exec(repo, ['remote']), '')));
  }

  /** The branch work usually starts from: origin/HEAD, then origin/main, origin/master, main, master. */
  async defaultBase(repo: string): Promise<string | null> {
    return this.resolveBase(repo, await this.listRefs(repo));
  }

  private async resolveBase(repo: string, refs: { ref: Ref }[]) {
    const names = new Set(refs.map((r) => r.ref.name));
    return (
      (await this.try(
        this.exec(repo, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']),
        ''
      ).then((s) => s.trim())) ||
      ['origin/main', 'origin/master', 'main', 'master'].find((n) => names.has(n)) ||
      null
    );
  }

  /** HEAD vs `base` (or the default base), with the side of every diverging commit. */
  private async getCompare(
    repo: string,
    base: string | null,
    refs: { ref: Ref }[]
  ): Promise<(Compare & { sides: Map<string, Side> }) | null> {
    base ??= await this.resolveBase(repo, refs);
    if (!base) return null;
    // --cherry-mark tells the commits whose changes are on both sides (rebased, cherry-picked) with '=';
    // --parents tells the merges
    const side = (only: string) =>
      this.try(
        this.exec(repo, ['rev-list', '--cherry-mark', '--parents', only, `HEAD...${base}`, '--']),
        null
      );
    const [mine, theirs, mergeBase, baseHash] = await Promise.all([
      side('--left-only'),
      side('--right-only'),
      this.try(
        this.exec(repo, ['merge-base', 'HEAD', base]).then((s) => s.trim() || null),
        null
      ),
      this.try(
        this.exec(repo, ['rev-parse', base]).then((s) => s.trim()),
        ''
      )
    ]);
    if (mine === null || theirs === null) return null; // the base doesn't exist (any more)
    const sides = new Map<string, Side>();
    const count = { ahead: 0, behind: 0, same: 0 };
    for (const [list, unique] of [
      [mine, 'ahead'],
      [theirs, 'behind']
    ] as const)
      for (const l of lines(list)) {
        const [hash, ...parents] = l.slice(1).split(' ');
        const s = l[0] === '=' ? 'same' : unique;
        sides.set(hash, s);
        // A merge is never marked as a copy, even when all it brings is: counting merges made a
        // branch merged as rebased copies look ahead, and behind by the base's own merges
        if (parents.length > 1) continue;
        if (s !== 'same' || unique === 'ahead') count[s]++;
      }
    const mergeBaseDate = mergeBase
      ? await this.try(
          this.exec(repo, ['show', '-s', '--format=%ct', mergeBase]).then(Number),
          null
        )
      : null;
    // Copies dominate HEAD's side: not a rebase-and-merge of a few commits but a rewritten history
    const rewritten = count.same >= REWRITTEN && count.same > count.ahead;
    return { base, baseHash, ...count, mergeBase, mergeBaseDate, rewritten, sides };
  }

  /**
   * Who wrote a branch's own commits, and how many of them aren't on `base`, not even as copies
   * (rebased, cherry-picked): none means merged. Its own commits are the ones `base` doesn't have;
   * once it was merged with a merge commit, the ones that merge brought in.
   */
  async branchDetails(repo: string, ref: string, base: string): Promise<BranchDetails> {
    const authorsOf = async (range: string) => {
      const log = await this.exec(repo, ['log', '--no-merges', `--format=%aN${F}%aE`, range, '--']);
      // By name: one person often commits with several emails (work, personal, GitHub's noreply)
      const authors = new Map<string, BranchAuthor>();
      for (const l of lines(log)) {
        const [name, email] = l.split(F);
        const author = authors.get(name.toLowerCase()) ?? { name, email, commits: 0 };
        author.commits++;
        authors.set(name.toLowerCase(), author);
      }
      return [...authors.values()].sort((a, b) => b.commits - a.commits);
    };
    const ahead = await authorsOf(`${base}..${ref}`);
    if (ahead.length) {
      // --cherry-pick compares patches, which costs: only when there is something to look for
      const unique = await this.exec(repo, [
        'rev-list',
        '--count',
        '--no-merges',
        '--cherry-pick',
        '--right-only',
        `${base}...${ref}`,
        '--'
      ]);
      return { authors: ahead, unique: +unique };
    }
    const merge = await this.mergedBy(repo, ref, base);
    if (!merge) return { authors: [], unique: 0 };
    return { authors: await authorsOf(`${merge}^1..${ref}`), mergedBy: merge, unique: 0 };
  }

  /**
   * For a branch the base has all of: the merge commit that brought it in. The oldest commit of the
   * base's mainline that contains the branch, unless the branch sits on that mainline itself (it
   * never had commits of its own, or was fast-forwarded): then nothing tells its commits from the
   * base's, and there is none.
   */
  private async mergedBy(repo: string, ref: string, base: string) {
    const merge = lines(
      await this.try(
        this.exec(repo, ['rev-list', '--first-parent', '--ancestry-path', `${ref}..${base}`, '--']),
        ''
      )
    ).pop();
    if (!merge) return undefined;
    const [tip, before] = lines(await this.exec(repo, ['rev-parse', ref, `${merge}^1`]));
    return tip === before ? undefined : merge;
  }

  /**
   * A branch's whole diff against `base`, as a pull request would show it: from where it forked to
   * its tip. Once merged, from the base as it was before the merge that brought it in (`mergedBy`).
   * `from` equals `to` when nothing tells its changes from the base's.
   */
  async branchRange(
    repo: string,
    ref: string,
    base: string
  ): Promise<{ from: string; to: string; mergedBy?: string }> {
    const to = (await this.exec(repo, ['rev-parse', `${ref}^{commit}`])).trim();
    const ahead = await this.exec(repo, ['rev-list', '--count', `${base}..${to}`, '--']);
    if (+ahead) {
      const from = (await this.exec(repo, ['merge-base', base, to])).trim();
      return { from, to };
    }
    const merge = await this.mergedBy(repo, to, base);
    if (!merge) return { from: to, to };
    const from = (await this.exec(repo, ['merge-base', `${merge}^1`, to])).trim();
    return { from, to, mergedBy: merge };
  }

  /** A worktree (any folder of this repository) compared with `base`, and what it hasn't committed. */
  async worktreeDetails(path: string, base: string | null): Promise<WorktreeDetails> {
    base ??= await this.defaultBase(path);
    const [head, baseHash, files] = await Promise.all([
      this.try(
        this.exec(path, ['rev-parse', 'HEAD']).then((s) => s.trim()),
        ''
      ),
      base
        ? this.try(
            this.exec(path, ['rev-parse', base]).then((s) => s.trim()),
            ''
          )
        : '',
      this.try(this.compare(path, 'HEAD', UNCOMMITTED), [] as FileChange[])
    ]);
    const kept = head ? await this.keptElsewhere(path, head) : false;
    // The comparison can take seconds on diverged histories: reuse it until either side moves
    const key = `${head} ${base} ${baseHash}`;
    const cached = this.worktreeCompares.get(path);
    if (cached?.key === key) return { compare: cached.compare, files, kept };
    const full = base ? await this.getCompare(path, base, []) : null;
    let compare: Compare | null = null;
    if (full) {
      const { sides: _, ...withoutSides } = full;
      compare = withoutSides;
    }
    this.worktreeCompares.set(path, { key, compare });
    return { compare, files, kept };
  }

  /** Whether a ref other than the branch checked out at `path` contains `commit`. */
  private async keptElsewhere(path: string, commit: string) {
    const [own, refs] = await Promise.all([
      this.try(
        this.exec(path, ['symbolic-ref', '-q', 'HEAD']).then((s) => s.trim()),
        ''
      ),
      this.try(
        this.exec(path, [
          'for-each-ref',
          '--count=20',
          '--contains',
          commit,
          '--format=%(refname)',
          'refs/heads',
          'refs/remotes',
          'refs/tags'
        ]),
        ''
      )
    ]);
    return lines(refs).some((r) => r !== own && !r.endsWith('/HEAD'));
  }

  /**
   * Every worktree of the repository. `statuses`: none (what actions need), every one's (`all`: one
   * `git status` per worktree, the slow part of a graph load with many), or `quick`: this folder's,
   * and the others' last known ones.
   */
  async getWorktrees(
    repo: string,
    statuses: 'none' | 'quick' | 'all' = 'none'
  ): Promise<Worktree[]> {
    const [out, top] = await Promise.all([
      this.try(this.exec(repo, ['worktree', 'list', '--porcelain']), ''),
      this.toplevel(repo)
    ]);
    // Records are blank-line separated; each line is `key[ value]`.
    const worktrees = out
      .split(/\r?\n\r?\n/)
      .map(
        (record) =>
          new Map(lines(record).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]))
      )
      .filter((f) => f.has('worktree') && !f.has('bare'))
      .map((f, i): Worktree => ({
        path: f.get('worktree')!,
        branch: f.get('branch')?.replace(/^refs\/heads\//, '') ?? null,
        head: f.get('HEAD') ?? '',
        main: i === 0,
        current: f.get('worktree') === top,
        locked: f.has('locked'),
        prunable: f.has('prunable'),
        headDate: null,
        headSubject: null,
        created: null,
        status: null
      }));
    // Every worktree shares the object database: one call dates all their commits
    const heads = [...new Set(worktrees.map((w) => w.head).filter(Boolean))];
    const shown = heads.length
      ? await this.try(
          this.exec(repo, ['show', '-s', `--format=%H${F}%ct${F}%s`, ...heads, '--']),
          ''
        )
      : '';
    const info = new Map(lines(shown).map((l) => [l.split(F)[0], l.split(F)]));
    for (const w of worktrees) {
      const [, date, subject] = info.get(w.head) ?? [];
      w.headDate = date ? +date : null;
      w.headSubject = subject ?? null;
    }
    const live = worktrees.filter((w) => !w.prunable);
    if (statuses === 'quick')
      for (const w of live) if (!w.current) w.status = this.statuses.get(w.path) ?? null;
    // A few at a time: all at once they contend for the disk and take longer together
    if (statuses !== 'none')
      await each(
        live.filter((w) => statuses === 'all' || w.current),
        STATUS_PARALLEL,
        async (w) => {
          w.status = await this.try(this.worktreeStatus(w.path), null);
          if (w.status) this.statuses.set(w.path, w.status);
          else this.statuses.delete(w.path);
        }
      );
    // A linked worktree's `.git` is a file `git worktree add` writes once: its birth time is when the
    // worktree was made (where the file system keeps none, its last change: written only by repairs)
    await Promise.all(
      worktrees
        .filter((w) => !w.main && !w.prunable)
        .map(async (w) => {
          const s = await this.try(stat(join(w.path, '.git')), null);
          if (s) w.created = Math.floor((s.birthtimeMs || s.mtimeMs) / 1000);
        })
    );
    return worktrees;
  }

  private async worktreeStatus(path: string): Promise<WorktreeStatus> {
    const status: WorktreeStatus = { changes: 0, ahead: 0, behind: 0, upstream: null };
    // Every untracked file, not their folders: the count the file list and the graph's rows show
    // --no-optional-locks: only read, never refresh the index (which takes its lock, and makes the
    // editor's git see a change: another reload)
    const out = await this.exec(path, [
      '--no-optional-locks',
      'status',
      '--porcelain=v2',
      '--branch',
      '--untracked-files=all'
    ]);
    for (const l of lines(out)) {
      if (l.startsWith('# branch.upstream ')) status.upstream = l.slice(18);
      else if (l.startsWith('# branch.ab '))
        [status.ahead, status.behind] = l
          .slice(12)
          .split(' ')
          .map((n) => Math.abs(+n));
      else if (!l.startsWith('#')) status.changes++;
    }
    return status;
  }

  private async getRefs(repo: string, remotes: string[]): Promise<RefSummary[]> {
    const out = await this.try(
      this.exec(repo, [
        'for-each-ref',
        '--sort=-creatordate',
        `--format=%(objectname)${F}%(*objectname)${F}%(refname)${F}%(refname:short)${F}%(creatordate:unix)${F}%(*subject)${F}%(subject)${F}%(upstream:short)${F}%(upstream:track,nobracket)`,
        'refs/heads',
        'refs/remotes',
        'refs/tags'
      ]),
      ''
    );
    return lines(out).flatMap((line): RefSummary[] => {
      const [obj, deref, full, name, date, derefSubject, subject, upstream, track] = line.split(F);
      // Annotated tags point to a tag object: the commit (and its subject) is the dereferenced one
      const base = { hash: deref || obj, date: +date, subject: deref ? derefSubject : subject };
      if (full.startsWith('refs/heads/')) {
        const ref: Ref = { kind: 'head', name };
        // `track` reads "ahead 1, behind 2", "gone" or nothing when in sync
        const count = (word: string) => +(track.match(new RegExp(`${word} (\\d+)`))?.[1] ?? 0);
        if (upstream)
          ref.upstream = {
            name: upstream,
            ahead: count('ahead'),
            behind: count('behind'),
            gone: track === 'gone'
          };
        return [{ ...base, ref }];
      }
      if (full.startsWith('refs/tags/'))
        return [{ ...base, ref: { kind: 'tag', name, annotated: !!deref } }];
      if (full.endsWith('/HEAD')) return [];
      const remote = remotes.find((r) => full.startsWith(`refs/remotes/${r}/`));
      return [{ ...base, ref: { kind: 'remote', name: full.slice(13), remote } }];
    });
  }

  private async getStashes(repo: string): Promise<Commit[]> {
    const out = await this.try(
      this.exec(repo, [
        'reflog',
        `--format=%H${F}%P${F}%gd${F}%aN${F}%aE${F}%at${F}%s${R}`,
        'refs/stash',
        '--'
      ]),
      ''
    );
    return records(out).map((r) => {
      const [hash, parents, selector, author, email, date, subject] = r.split(F);
      const base = words(parents)[0];
      return {
        hash,
        parents: [base],
        author,
        email,
        date: +date,
        subject,
        stashBase: base,
        refs: [{ kind: 'stash', name: selector }]
      };
    });
  }

  async getDetails(repo: string, commit: Commit): Promise<CommitDetails> {
    if (commit.hash === UNCOMMITTED) {
      return {
        hash: UNCOMMITTED,
        parents: [],
        author: '',
        authorEmail: '',
        authorDate: 0,
        committer: '',
        committerEmail: '',
        committerDate: 0,
        body: '',
        files: await this.compare(repo, 'HEAD', UNCOMMITTED)
      };
    }
    const out = await this.exec(repo, [
      'show',
      '--quiet',
      `--format=%H${F}%P${F}%aN${F}%aE${F}%at${F}%cN${F}%cE${F}%ct${F}%B`,
      commit.hash
    ]);
    const [
      hash,
      parents,
      author,
      authorEmail,
      authorDate,
      committer,
      committerEmail,
      committerDate,
      ...body
    ] = out.split(F);
    const parentList = words(parents);

    let files: FileChange[];
    if (commit.stashBase) {
      files = await this.diff(repo, commit.stashBase, hash);
      const untracked = parentList[2];
      if (untracked) {
        const extra = await this.diff(repo, untracked, untracked);
        files.push(...extra.map((f) => ({ ...f, status: 'U' as const })));
      }
    } else {
      files = await this.diff(repo, parentList.length ? `${hash}^` : hash, hash);
    }

    return {
      hash,
      parents: parentList,
      author,
      authorEmail,
      authorDate: +authorDate,
      committer,
      committerEmail,
      committerDate: +committerDate,
      body: body.join(F).trim(),
      files
    };
  }

  /** Files changed between two revisions; `to` may be `UNCOMMITTED` (working tree). */
  async compare(repo: string, from: string, to: string): Promise<FileChange[]> {
    if (to !== UNCOMMITTED) return this.diff(repo, from, to);
    const [files, status] = await Promise.all([
      this.diff(repo, from, ''),
      this.exec(repo, ['status', '--porcelain', '-z', '--untracked-files=all'])
    ]);
    const tokens = status.split('\0');
    for (const entry of tokens) {
      if (entry.startsWith('?? ')) {
        const path = entry.slice(3);
        files.push({ status: 'U', oldPath: path, path, additions: null, deletions: null });
      }
    }
    return files;
  }

  /** `from === to` means "the changes introduced by this root commit". `to === ''` = working tree. */
  private async diff(repo: string, from: string, to: string): Promise<FileChange[]> {
    const base =
      from === to
        ? ['diff-tree', '-r', '--root', '--find-renames', '-z', from]
        : ['diff', '--find-renames', '-z', from, ...(to ? [to] : [])];
    const [nameStatus, numstat] = await Promise.all([
      this.exec(repo, [...base.slice(0, 1), '--name-status', ...base.slice(1)]),
      this.exec(repo, [...base.slice(0, 1), '--numstat', ...base.slice(1)])
    ]);
    return mergeDiff(nameStatus, numstat, from === to ? from : null);
  }

  /** What a commit message is written from: the staged diff, or all changes if nothing is staged. */
  async commitContext(repo: string) {
    const [staged, recent] = await Promise.all([
      this.exec(repo, ['diff', '--cached']),
      this.try(this.exec(repo, ['log', '-15', '--format=%s']).then(lines), [] as string[])
    ]);
    let diff = staged;
    if (!staged.trim()) {
      const [tracked, untracked] = await Promise.all([
        this.try(this.exec(repo, ['diff', 'HEAD']), ''),
        this.exec(repo, ['ls-files', '--others', '--exclude-standard']).then(lines)
      ]);
      diff = tracked + (untracked.length ? `\nNew files:\n${untracked.join('\n')}\n` : '');
    }
    // Keep the prompt small; the start of a huge diff says enough
    return { staged: !!staged.trim(), diff: diff.slice(0, 60_000), recent };
  }

  /**
   * The branches stacked with `branch` on `base` (stacked pull requests), `branch` left out:
   * `above`, those built on it (they contain its tip); `stack`, every branch sharing a commit with it
   * that `base` doesn't have: those below it, above it, and side branches of either. Local and remote.
   */
  async stack(repo: string, branch: string, base: string) {
    const containing = (rev: string) =>
      this.exec(repo, [
        'for-each-ref',
        '--format=%(refname:short)',
        '--contains',
        rev,
        'refs/heads',
        'refs/remotes'
      ]).then((out) => lines(out).filter((n) => n !== branch));
    // Its oldest commit of its own: every branch with any of its commits has this one too
    const [own] = lines(
      await this.exec(repo, ['rev-list', '--first-parent', '--reverse', `${base}..${branch}`])
    );
    const [above, stack] = await Promise.all([
      containing(branch),
      own ? containing(own) : Promise.resolve([] as string[])
    ]);
    return { above, stack };
  }

  /**
   * A pull request's diff, as GitHub shows it: from where its head forked from its base to its head.
   * A head that isn't here (never fetched, its branch deleted) is fetched as GitHub keeps it,
   * `refs/pull/<n>/head`, creating no ref. A merged one is compared with the base as it was before
   * its merge (`<merge>^1`): the base has it all since.
   */
  async pullRange(
    repo: string,
    remote: string,
    pr: Pick<PullRequest, 'number' | 'headOid' | 'base' | 'mergeOid'>
  ) {
    const have = (rev: string) =>
      this.exec(repo, ['cat-file', '-e', `${rev}^{commit}`]).then(
        () => true,
        () => false
      );
    if (!(await have(pr.headOid)))
      await this.exec(repo, ['fetch', '--no-tags', remote, `refs/pull/${pr.number}/head`]);
    let base = `refs/remotes/${remote}/${pr.base}`;
    if (pr.mergeOid) {
      // On the base, so usually here already; else GitHub hands out a commit by its hash
      if (!(await have(pr.mergeOid)))
        await this.try(this.exec(repo, ['fetch', '--no-tags', remote, pr.mergeOid]), '');
      if (await have(pr.mergeOid)) base = `${pr.mergeOid}^1`;
    }
    if (!(await have(base))) base = pr.base;
    const from = (await this.exec(repo, ['merge-base', base, pr.headOid])).trim();
    return { from, to: pr.headOid };
  }

  /** What a summary is written from: commit `rev`'s diff, or `repo`'s uncommitted changes (`rev` null). */
  changes(repo: string, rev: string | null, max = 60_000): Promise<string> {
    return rev ? this.patch(repo, '', rev, max) : this.patch(repo, 'HEAD', UNCOMMITTED, max);
  }

  /**
   * The unified diff between two revisions, cut to `max` characters. `from` empty: the changes `to`
   * made (a merge's against its first parent). `to` UNCOMMITTED: the working tree, new files included.
   * `paths`: only these files (a renamed one by both its names).
   */
  async patch(
    repo: string,
    from: string,
    to: string,
    max = 2_000_000,
    paths: string[] = []
  ): Promise<string> {
    const flags = ['--no-ext-diff', '--no-color', '--find-renames'];
    const only = paths.length ? ['--', ...paths] : [];
    if (to !== UNCOMMITTED) {
      const args = from
        ? ['diff', ...flags, from, to, ...only]
        : ['show', '--format=', ...flags, '--diff-merges=first-parent', to, ...only];
      return (await this.exec(repo, args)).slice(0, max);
    }
    const [tracked, untracked] = await Promise.all([
      this.try(this.exec(repo, ['diff', ...flags, from, ...only]), ''),
      this.exec(repo, ['ls-files', '--others', '--exclude-standard', ...only]).then(lines)
    ]);
    let out = tracked;
    for (const file of untracked) {
      if (out.length >= max) break;
      const text = await this.try(head(resolvePath(repo, file), max - out.length), '\0');
      out += `diff --git a/${file} b/${file}\nnew file mode 100644\n`;
      if (text.includes('\0')) out += `Binary files /dev/null and b/${file} differ\n`;
      else if (text) {
        const added = text.replace(/\n$/, '').split('\n');
        out += `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${added.length} @@\n`;
        out += added.map((l) => `+${l}\n`).join('');
      }
    }
    return out.slice(0, max);
  }

  /** Whether `path` at `rev` is identical to the file in the working tree. */
  sameAsWorkingTree(repo: string, rev: string, path: string): Promise<boolean> {
    return this.exec(repo, ['diff', '--quiet', rev, '--', path]).then(
      () => true,
      () => false
    );
  }

  showFile(repo: string, rev: string, path: string): Promise<string> {
    return this.exec(repo, ['show', `${rev}:${path}`]);
  }
}

/** Parse `--name-status -z` + `--numstat -z` output into one list. Exported for tests. */
export function mergeDiff(
  nameStatus: string,
  numstat: string,
  rootHash: string | null
): FileChange[] {
  const t = nameStatus.split('\0');
  // diff-tree prints the commit hash as the first token
  let i = rootHash && t[0] === rootHash ? 1 : 0;
  const files: FileChange[] = [];
  while (i < t.length && t[i]) {
    const code = t[i][0] as FileStatus | 'C';
    if (code === 'R' || code === 'C') {
      files.push({
        status: 'R',
        oldPath: t[i + 1],
        path: t[i + 2],
        additions: null,
        deletions: null
      });
      i += 3;
    } else {
      files.push({
        status: code as FileStatus,
        oldPath: t[i + 1],
        path: t[i + 1],
        additions: null,
        deletions: null
      });
      i += 2;
    }
  }

  const n = numstat.split('\0');
  i = rootHash && n[0] === rootHash ? 1 : 0;
  const counts = new Map<string, [number | null, number | null]>();
  while (i < n.length && n[i]) {
    const [add, del, path] = n[i].split('\t');
    const parse = (s: string) => (s === '-' ? null : +s);
    // Renames: path is empty and the next two tokens are old/new
    if (path === '') {
      counts.set(n[i + 2], [parse(add), parse(del)]);
      i += 3;
    } else {
      counts.set(path, [parse(add), parse(del)]);
      i += 1;
    }
  }
  for (const f of files) [f.additions, f.deletions] = counts.get(f.path) ?? [null, null];
  return files;
}

/** `--exclude=<name>` for the hidden refs of one kind, glob characters escaped. */
const exclude = (hidden: string[], refs: RefSummary[], kind: 'head' | 'remote') =>
  refs
    .filter((r) => r.ref.kind === kind && hidden.includes(r.ref.name))
    .map((r) => `--exclude=${r.ref.name.replace(/[*?[\\]/g, '\\$&')}`);

const lines = (s: string) => s.split(/\r?\n/).filter(Boolean);

/** The first `bytes` of a file, as text. */
async function head(path: string, bytes: number) {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}
const words = (s: string) => s.split(' ').filter(Boolean);
const records = (s: string) =>
  s
    .split(R)
    .map((r) => r.replace(/^\r?\n/, ''))
    .filter(Boolean);
