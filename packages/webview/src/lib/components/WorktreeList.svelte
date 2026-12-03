<script lang="ts">
  import { since } from '@treeline/shared';
  import {
    FolderGit2,
    GitCommitHorizontal,
    House,
    LoaderCircle,
    Plus,
    Recycle,
    Trash2,
    TriangleAlert
  } from '@lucide/svelte';
  import { mergeProps } from 'svelte-toolbelt';
  import { app } from '$lib/app.svelte';
  import {
    CLEANUP,
    DEFAULT_WORKTREE_FILTER,
    isDisposable,
    lastActive,
    owner,
    pullsOf,
    removable,
    worktreeMatches
  } from '$lib/filters';
  import { visibility, worktreeItems } from '$lib/menus';
  import { host } from '$lib/rpc';
  import { Button } from '$lib/components/ui/button';
  import ActionMenu from './ActionMenu.svelte';
  import AuthorAvatar from './AuthorAvatar.svelte';
  import BranchState from './BranchState.svelte';
  import PullBadge from './PullBadge.svelte';
  import RefCard from './RefCard.svelte';
  import SideList from './SideList.svelte';
  import SideRow from './SideRow.svelte';
  import Tip from './Tip.svelte';
  import WorktreeState from './WorktreeState.svelte';

  /**
   * Every worktree of the repository, one row each, filtered on top: the main one first,
   * then the one this graph shows, then the others by their latest activity, like the branches. (git
   * lists them main first, then by folder name: `data.worktrees` keeps that order, which the
   * actions rely on.)
   */
  const all = $derived(
    [...(app.data?.worktrees ?? [])].sort(
      (a, b) =>
        +b.main - +a.main || +b.current - +a.current || (lastActive(b) ?? 0) - (lastActive(a) ?? 0)
    )
  );
  const f = $derived(app.worktreeFilter);
  const worktrees = $derived(
    all.filter((w) =>
      worktreeMatches(w, f, app.worktreeDetails[w.path] ?? undefined, app.filterContext)
    )
  );
  const cleanup = $derived(CLEANUP.worktrees.includes(f.state) ? worktrees.filter(removable) : []);
  const base = $derived(app.data?.compare?.base ?? 'the base');
  const folder = (path: string) => path.split(/[\\/]/).pop();
  /** Main and current come first: a divider after them sets them apart from the rest. */
  const pinned = (w: { main: boolean; current: boolean }) => w.main || w.current;
</script>

{#if app.data}
  <ActionMenu>
    {#snippet children(open)}
      <SideList
        search={{
          placeholder: 'Folder or branch…',
          text: f.text,
          onchange: (text) => app.setWorktreeFilter({ text })
        }}
        noun="worktrees"
        count={all.length}
        shown={worktrees.length}
        empty={all.length ? 'No worktrees match the filters' : 'No worktrees'}
        filter={{
          value: f,
          defaults: DEFAULT_WORKTREE_FILTER,
          onchange: (patch) => app.setWorktreeFilter(patch),
          onreset: () => app.setWorktreeFilter(DEFAULT_WORKTREE_FILTER),
          loading: f.owner === 'mine' ? app.loadingBranchDetails : false,
          hint: {
            title: 'Filter the worktrees',
            body: 'Yours, ones with work in progress, clean ones, merged ones or ones left alone for a month: and, for the last three, a button to remove them all.'
          },
          groups: [
            {
              key: 'owner',
              label: 'Whose',
              options: [
                { value: 'anyone', label: 'Anyone' },
                {
                  value: 'mine',
                  label: 'Mine',
                  hint: 'Worktrees whose branch is yours: you wrote most of what it has that the base lacks.',
                  disabled: !app.data?.user
                }
              ]
            },
            {
              key: 'state',
              label: 'State',
              options: [
                { value: 'any', label: 'Any' },
                {
                  value: 'changes',
                  label: 'Uncommitted changes',
                  hint: 'Work in progress: files changed, staged or new.'
                },
                {
                  value: 'clean',
                  label: 'Clean',
                  hint: 'Nothing uncommitted: removing the folder loses nothing, its branch stays. Lists them with a button to remove them all.'
                },
                {
                  value: 'disposable',
                  label: 'Nothing to lose',
                  hint: 'Clean, and either detached on a commit a branch or tag already has (temporary checkouts), or on a merged branch: removing them loses no work. Lists them with a button to remove them all.'
                },
                {
                  value: 'merged',
                  label: `Merged into ${base}`,
                  hint: `Every commit it has is on ${base}, merged or rebased in. Lists them with a button to remove them all (and their branches, if you like).`
                },
                {
                  value: 'stale',
                  label: 'No commits for 30 days',
                  hint: 'Lists them with a button to remove them all.'
                }
              ]
            }
          ]
        }}
      >
        {#snippet action()}
          <Button
            variant="ghost"
            size="icon-xs"
            icon={Plus}
            hint={{
              title: 'New worktree',
              body: `Pick a free local branch or a remote one to check out in a new folder, or start a new branch from ${app.data?.compare?.base ?? 'the default branch'} (fetched first) or from any other branch. The folder goes next to this repository; you can open it right after.`,
              command: 'git worktree add ../<repo>-<branch> <branch>'
            }}
            onclick={() => app.run({ type: 'newWorktree', base: app.data?.compare?.base })}
          />
        {/snippet}
        {#snippet tools()}
          {#if cleanup.length}
            <Button
              variant="outline"
              size="xs"
              class="h-5 gap-1 border-destructive/50 px-1.5 text-[11px] font-normal text-destructive hover:text-destructive"
              icon={Trash2}
              loading={app.isRunning('removeWorktrees')}
              hint={{
                title: `Remove these ${cleanup.length} worktrees`,
                body: 'Asks once, saying what would be lost (uncommitted changes), and offers to delete their branches too: here only, or on the remote as well.',
                note:
                  worktrees.length > cleanup.length
                    ? 'The main worktree and the one this graph shows stay.'
                    : undefined,
                command: 'git worktree remove <folder>'
              }}
              onclick={() =>
                app.run({ type: 'removeWorktrees', paths: cleanup.map((w) => w.path) })}
            >
              Remove {cleanup.length}
            </Button>
          {/if}
        {/snippet}
        {#each worktrees as w, i (w.path)}
          {#if i > 0 && pinned(worktrees[i - 1]) && !pinned(w)}
            <div class="mx-2 my-1 border-t" aria-hidden="true"></div>
          {/if}
          {@const r = app.worktreeSummary(w)}
          {@const wd = app.worktreeDetails[w.path] ?? undefined}
          {@const pr =
            w.branch && app.rowOf.get(w.branch)
              ? pullsOf(app.rowOf.get(w.branch)!, app.filterContext.pulls)[0]
              : undefined}
          {@const o = w.branch ? owner(app.branchDetails[w.branch]) : null}
          <!-- The card shown on hover: its branch's card, plus its folder and uncommitted files -->
          {#snippet details()}
            <RefCard
              {r}
              worktree={w}
              footer="Click: show it in the graph, with its uncommitted changes and their diffs · Double-click: open in a new window · Right-click: more"
            />
          {/snippet}
          <Tip content={details} side="right">
            {#snippet children(trigger)}
              <SideRow
                {...mergeProps(trigger, {
                  // The card's comparison and file list load as soon as the pointer arrives
                  onpointerenter: () => !w.prunable && app.loadWorktreeDetails(w.path),
                  onfocus: () => !w.prunable && app.loadWorktreeDetails(w.path),
                  onclick: () => app.openWorktree(w),
                  ondblclick: () => !w.current && !w.prunable && host.openFolder(w.path),
                  // A worktree on a branch: that branch's graph filters too
                  oncontextmenu: (e: MouseEvent) =>
                    open(e, [
                      ...worktreeItems(w),
                      ...(w.branch ? (['separator', visibility(w.branch)] as const) : [])
                    ])
                })}
                current={w.current}
                selected={app.selected?.worktree === w.path ||
                  app.worktreePanel?.worktree.path === w.path}
                aside={lastActive(w) ? since(lastActive(w)!) : null}
              >
                {#snippet icon()}
                  {#if app.isRunning(w.path, w.branch, w.prunable ? 'pruneWorktrees' : null)}
                    <LoaderCircle class="animate-spin" />
                  {:else if wd?.compare?.rewritten}
                    <TriangleAlert class="text-dirty" />
                  {:else if w.prunable}
                    <TriangleAlert class="text-destructive" />
                  {:else if w.main}
                    <!-- The main worktree, the one owning .git: a house, so it's told apart at a glance -->
                    <House />
                  {:else}
                    <FolderGit2 />
                  {/if}
                {/snippet}
                {#snippet name()}
                  <span class="truncate">{folder(w.path)}</span>
                  {#if w.prunable}
                    <span class="shrink-0 text-xs font-normal text-destructive">missing</span>
                  {:else if w.status}
                    <WorktreeState status={w.status} sync={false} />
                  {/if}
                {/snippet}
                {#snippet meta()}
                  {#if w.branch}
                    <span class="min-w-0 truncate">{w.branch}</span>
                  {:else}
                    <!-- Detached: on a commit, not a branch (the card has the hash, to copy) -->
                    <GitCommitHorizontal class="size-3.5 shrink-0" />
                    <span class="shrink-0 font-mono">{w.head.slice(0, 8)}</span>
                  {/if}
                  <!-- What its branch's row shows: ↑↓ vs the base, the cloud, its pull request -->
                  <BranchState {r} vs={wd?.compare} cloud={!!w.branch && r.ref.name === w.branch} />
                  {#if pr && (pr.state === 'open' || pr.state === 'draft')}<PullBadge {pr} />{/if}
                  {#if o}<AuthorAvatar name={o.name} email={o.email} />{/if}
                  {#if isDisposable(w, wd, app.filterContext)}
                    <Recycle class="size-3.5 shrink-0" />
                  {/if}
                {/snippet}
              </SideRow>
            {/snippet}
          </Tip>
        {/each}
      </SideList>
    {/snippet}
  </ActionMenu>
{/if}
