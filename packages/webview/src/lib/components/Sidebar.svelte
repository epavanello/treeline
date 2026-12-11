<script lang="ts">
  import type { SideTab } from '@treeline/shared';
  import { FolderGit2, GitBranch, GitPullRequest, PanelLeftOpen, Tag } from '@lucide/svelte';
  import type { Component } from 'svelte';
  import { app } from '$lib/app.svelte';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import PullList from './PullList.svelte';
  import RefList from './RefList.svelte';
  import Tip from './Tip.svelte';
  import WorktreeList from './WorktreeList.svelte';

  /**
   * The sidebar: one list at a time (worktrees, branches, pull requests, tags), picked from its tabs
   * and remembered. The open tab always shows its name; the others only their icon and count,
   * unless the sidebar is wide enough for every name: no name is ever cut short. Hidden (`rail`),
   * it folds to a strip of its tabs' icons: one click brings it back on that list.
   */
  let { rail = false }: { rail?: boolean } = $props();
  const github = $derived(!!app.pulls && app.pulls.status !== 'none');
  const tabs = $derived(
    (
      [
        {
          id: 'worktrees',
          label: 'Worktrees',
          icon: FolderGit2,
          count: app.data?.worktrees.length,
          hint: 'Every worktree of this repository: its branch, uncommitted changes and where it stands against the base.'
        },
        {
          id: 'branches',
          label: 'Branches',
          icon: GitBranch,
          count: app.rows.filter((r) => r.local).length,
          hint: 'Your branches with their remote copies, most recently committed first; remote-only ones from the filters.'
        },
        {
          id: 'pulls',
          label: 'Pull requests',
          icon: GitPullRequest,
          count:
            app.pulls?.status === 'ok'
              ? app.pulls.prs.filter((p) => p.state === 'open' || p.state === 'draft').length
              : undefined,
          hint: "The repository's pull requests on GitHub, most recently updated first (the count: open ones).",
          hidden: !github
        },
        {
          id: 'tags',
          label: 'Tags',
          icon: Tag,
          count: app.data?.tags.length,
          hint: 'Tags, most recent first.'
        }
      ] satisfies {
        id: SideTab;
        label: string;
        icon: Component;
        count?: number;
        hint: string;
        hidden?: boolean;
      }[]
    ).filter((t) => !('hidden' in t) || !t.hidden)
  );
  /** The remembered tab, unless it's gone (no GitHub here). */
  const tab = $derived(
    tabs.some((t) => t.id === app.view.sideTab) ? app.view.sideTab : 'worktrees'
  );
</script>

{#if rail}
  <div class="flex h-full w-8 shrink-0 flex-col items-center gap-0.5 border-r py-1">
    <Button
      variant="ghost"
      size="icon-xs"
      icon={PanelLeftOpen}
      hint={{ title: 'Show the sidebar', body: 'Worktrees, branches, pull requests and tags.' }}
      onclick={() => app.setView({ sidebar: true })}
    />
    <div class="my-0.5 w-4 border-t"></div>
    {#each tabs as t (t.id)}
      <Button
        variant="ghost"
        size="icon-xs"
        class={tab === t.id ? 'text-foreground' : 'text-muted-foreground'}
        icon={t.icon}
        hint={{ title: t.label, body: `${t.hint} Opens the sidebar on this list.` }}
        onclick={() => app.setView({ sidebar: true, sideTab: t.id })}
      />
    {/each}
  </div>
{:else}
  <div class="@container flex h-full min-w-0 flex-col bg-background" data-testid="sidebar">
    <div class="flex h-8 shrink-0 items-stretch border-b" role="tablist">
      {#each tabs as t (t.id)}
        <Tip hint={{ title: t.label, body: t.hint }}>
          {#snippet children(trigger)}
            <button
              {...trigger}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onclick={() => app.setView({ sideTab: t.id })}
              class={cn(
                'flex flex-auto items-center justify-center gap-1 border-b-2 px-1.5 text-xs whitespace-nowrap hover:bg-accent',
                // Only the open tab gives way, and only when the sidebar is very narrow
                tab === t.id
                  ? 'min-w-0 border-ring text-foreground'
                  : 'shrink-0 border-transparent text-muted-foreground'
              )}
            >
              <t.icon class="size-3.5 shrink-0" />
              <!-- The open list's name always; the others' only when they all fit -->
              <span class={cn(tab === t.id ? 'min-w-0 truncate' : 'hidden @min-[25rem]:inline')}
                >{t.label}</span
              >
              {#if t.count !== undefined}
                <span
                  class={cn(
                    'tabular-nums',
                    tab === t.id ? '@max-[12rem]:hidden' : '@max-[17rem]:hidden'
                  )}>{t.count}</span
                >
              {/if}
            </button>
          {/snippet}
        </Tip>
      {/each}
    </div>
    <div class="min-h-0 flex-1">
      {#if tab === 'worktrees'}
        <WorktreeList />
      {:else if tab === 'branches'}
        <RefList kind="heads" />
      {:else if tab === 'pulls'}
        <PullList />
      {:else}
        <RefList kind="tags" />
      {/if}
    </div>
  </div>
{/if}
