<script lang="ts">
  import {
    ChevronDown,
    CloudDownload,
    FileDiff,
    GitGraph,
    LocateFixed,
    PanelLeft,
    RefreshCw,
    Rows2,
    Search,
    X,
    Eye
  } from '@lucide/svelte';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Popover from '$lib/components/ui/popover';
  import { DEFAULT_VIEW } from '@treeline/shared';
  import { app } from '$lib/app.svelte';
  import { host } from '$lib/rpc';
  import { Button } from '$lib/components/ui/button';
  import { Checkbox } from '$lib/components/ui/checkbox';
  import * as Select from '$lib/components/ui/select';
  import BranchPicker from './BranchPicker.svelte';
  import MultiFilter from './MultiFilter.svelte';
  import Segmented from './Segmented.svelte';
  import Tip from './Tip.svelte';

  let {
    findInput = $bindable(),
    onFindEnter
  }: { findInput?: HTMLInputElement; onFindEnter: (back: boolean) => void } = $props();

  /** What the graph shows besides the local branches (see the Include menu). */
  const INCLUDE = [
    {
      label: 'Remote branches',
      on: () => app.showRemotes,
      set: (v: boolean) => app.setShowRemotes(v),
      hint: 'Remote-tracking branches (origin/…) in the graph and in the branch lists. Off: just your local branches.'
    },
    {
      label: 'Tags',
      on: () => app.showTags,
      set: (v: boolean) => app.setShowTags(v),
      hint: 'Tag badges, and the commits only a tag reaches. Off when release or deploy tags crowd the history; the Tags list keeps listing them.'
    },
    {
      label: 'Stashes',
      on: () => app.showStashes,
      set: (v: boolean) => app.setShowStashes(v),
      hint: 'Stash rows, each above the commit it was taken on.'
    },
    {
      label: 'Worktrees',
      on: () => app.showWorktrees,
      set: (v: boolean) => app.setShowWorktrees(v),
      hint: 'Other worktrees in the graph: their uncommitted changes as rows of their own, their folder badges, and the commits only a detached worktree is on. The Worktrees list keeps listing them.'
    }
  ];
  const included = $derived.by(() => {
    const on = INCLUDE.filter((o) => o.on()).map((o) => o.label.toLowerCase());
    return on.length === INCLUDE.length
      ? 'Everything'
      : on.length
        ? on.join(', ').replace(/^./, (c) => c.toUpperCase())
        : 'Local branches only';
  });

  /** The main area's layouts (`ViewSettings.main`). */
  const LAYOUTS = [
    {
      id: 'graph',
      icon: GitGraph,
      hint: {
        title: 'Graph',
        body: 'The graph alone. Selecting a commit keeps it so; opening a pull request, a worktree or the diff with the base brings the details back.'
      }
    },
    {
      id: 'split',
      icon: Rows2,
      hint: {
        title: 'Graph and details',
        body: 'The graph on top, the details of what you selected under it. Drag the divider to share the height.'
      }
    },
    {
      id: 'details',
      icon: FileDiff,
      hint: {
        title: 'Details',
        body: 'What you selected, its files and diffs, on the whole height. ↑↓ still walk the commits.',
        command: 'Esc: back to the graph and details'
      }
    }
  ] as const;
  const COLUMNS = [
    ['date', 'Date'],
    ['author', 'Author'],
    ['commit', 'Commit']
  ] as const;

  const repoName = $derived(app.repos.find((r) => r.path === app.repo)?.name ?? 'No repository');
</script>

<div
  class="flex min-h-9 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-2 py-1.5 text-xs"
>
  <Button
    variant="ghost"
    size="icon-xs"
    class={app.view.sidebar ? 'bg-accent' : ''}
    icon={PanelLeft}
    aria-pressed={app.view.sidebar}
    hint={{
      title: app.view.sidebar ? 'Hide the sidebar' : 'Show the sidebar',
      body: 'Worktrees, branches, pull requests and tags, one list at a time. Drag its edge to resize it.'
    }}
    onclick={() => app.setView({ sidebar: !app.view.sidebar })}
  />
  <label class="flex items-center gap-1.5">
    <span class="text-muted-foreground">Repo</span>
    {#if app.repos.length > 1}
      <Select.Root
        type="single"
        value={app.repo ?? undefined}
        onValueChange={(v) => app.setRepo(v)}
      >
        <Tip
          hint="Which repository of this window the graph shows. The one containing the active editor comes first."
        >
          {#snippet children(trigger)}
            <Select.Trigger {...trigger} size="sm" class="h-6 max-w-56 px-2 text-xs">
              {repoName}
            </Select.Trigger>
          {/snippet}
        </Tip>
        <Select.Content>
          {#each app.repos as r (r.path)}
            <Select.Item value={r.path} label={r.name}>{r.name}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    {:else}
      <span class="font-semibold">{repoName}</span>
    {/if}
  </label>

  <div class="flex items-center gap-1.5">
    <span class="text-muted-foreground">Branches</span>
    <BranchPicker />
  </div>

  <div class="flex items-center gap-1.5">
    <span class="text-muted-foreground">Authors</span>
    <MultiFilter
      items={app.knownAuthors}
      selected={app.authors}
      noun="authors"
      hint={{
        title: 'Authors',
        body: 'Show only commits by the people you pick; picking several shows commits by any of them. The list grows as more history loads.',
        command: 'git log --author=…'
      }}
      onchange={(v) => app.setAuthors(v)}
    />
  </div>

  <div class="flex items-center gap-1.5">
    <span class="text-muted-foreground">Include</span>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="outline"
            size="xs"
            class="max-w-56 justify-between"
            hint={{
              title: 'What the graph includes',
              body: 'Besides your local branches: remote branches, tags and stashes, each on or off. Remembered for this repository.'
            }}
          >
            <span class="truncate">{included}</span>
            <ChevronDown class="size-3 opacity-60" />
          </Button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" class="w-60">
        {#each INCLUDE as o (o.label)}
          <Tip hint={o.hint} side="right">
            {#snippet children(trigger)}
              <DropdownMenu.CheckboxItem
                {...trigger}
                bind:checked={o.on, o.set}
                closeOnSelect={false}
                class="py-1 text-[13px]"
              >
                {o.label}
              </DropdownMenu.CheckboxItem>
            {/snippet}
          </Tip>
        {/each}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  </div>

  <div class="ml-auto flex items-center gap-1">
    <Segmented options={LAYOUTS} value={app.view.main} onchange={(main) => app.setView({ main })} />
    <div class="relative">
      <Search
        class="pointer-events-none absolute top-1.5 left-1.5 size-3.5 text-muted-foreground"
      />
      <Tip
        hint={{
          title: 'Find',
          body: 'Searches the whole history by message or hash, and the loaded commits by author or branch/tag. Matching rows stay bright, the rest dim.',
          command: '⌘/Ctrl+F: focus · Enter: next match · Shift+Enter: previous · Esc: clear'
        }}
      >
        {#snippet children(trigger)}
          <input
            {...trigger}
            type="text"
            bind:this={findInput}
            bind:value={app.find}
            placeholder="Find (⌘F)"
            class="h-6 w-48 rounded-sm border border-input bg-input-background pr-6 pl-6 text-xs outline-none focus:border-ring"
            onkeydown={(e) => {
              if (e.key === 'Enter') onFindEnter(e.shiftKey);
              if (e.key === 'Escape') app.find = '';
            }}
          />
        {/snippet}
      </Tip>
      {#if app.find}
        <button
          type="button"
          aria-label="Clear find"
          class="absolute top-1.5 right-1.5 text-muted-foreground hover:text-foreground"
          onclick={() => {
            app.find = '';
            findInput?.focus();
          }}
        >
          <X class="size-3.5" />
        </button>
      {/if}
    </div>
    {#if app.find}
      <span class="w-16 text-muted-foreground"
        >{app.findList.length}{app.findHits.length >= 500 ? '+' : ''} found</span
      >
    {/if}
    <Popover.Root>
      <Popover.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon-xs"
            icon={Eye}
            aria-label="View"
            hint="Choose what the graph shows: columns, avatars and more. Remembered across windows."
          />
        {/snippet}
      </Popover.Trigger>
      <Popover.Content class="w-60 p-1.5 text-xs" align="end">
        <p class="px-1.5 py-1 font-semibold">View</p>
        <p class="px-1.5 pt-1 text-muted-foreground">Columns</p>
        <div class="flex flex-wrap gap-x-3 px-1.5 py-1">
          {#each COLUMNS as [key, label] (key)}
            <label class="flex items-center gap-1.5">
              <Checkbox
                checked={app.view.columns[key]}
                onCheckedChange={(v) =>
                  app.setView({ columns: { ...app.view.columns, [key]: !!v } })}
              />
              {label}
            </label>
          {/each}
        </div>
        <button
          class="w-full rounded-sm px-1.5 py-1 text-left text-muted-foreground hover:bg-accent"
          onclick={() => app.setView({ widths: { ...DEFAULT_VIEW.widths } })}
        >
          Reset column widths
          <span class="block text-[11px]"
            >Or drag a column edge; double-click it to reset just that one</span
          >
        </button>
        <p class="px-1.5 pt-1 text-muted-foreground">Show</p>
        <div class="flex flex-col gap-1 px-1.5 py-1">
          <label class="flex items-center gap-1.5">
            <Checkbox
              checked={app.view.avatars}
              onCheckedChange={(v) => app.setView({ avatars: !!v })}
            />
            Author avatars
          </label>
          <label class="flex items-start gap-1.5">
            <Checkbox
              class="mt-px"
              checked={app.view.listDetails}
              onCheckedChange={(v) => app.setView({ listDetails: !!v })}
            />
            <span>
              Details under each list item
              <span class="block text-[11px] text-muted-foreground"
                >Status, pull request, owner, last commit. Hover an item to see them anyway</span
              >
            </span>
          </label>
        </div>
        <hr class="my-1 border-border" />
        <button
          class="w-full rounded-sm px-1.5 py-1 text-left hover:bg-accent"
          onclick={() => host.openSettings()}
        >
          Open Settings…
        </button>
      </Popover.Content>
    </Popover.Root>
    <Button
      variant="ghost"
      size="icon-xs"
      hint={{
        title: 'Go to HEAD',
        body: `Selects the commit you're on${app.data?.currentBranch ? ` (${app.data.currentBranch})` : ''} and scrolls to it.`
      }}
      icon={LocateFixed}
      disabled={!app.data?.head}
      onclick={() => app.data?.head && app.reveal(app.data.head)}
    />
    <Button
      variant="ghost"
      size="icon-xs"
      hint={{
        title: 'Fetch',
        body: "Downloads new commits, branches and tags from every remote and forgets remote branches deleted there. Your branches and files don't change.",
        command: 'git fetch --all --prune'
      }}
      icon={CloudDownload}
      onclick={() => app.run({ type: 'fetch' })}
    />
    <Button
      variant="ghost"
      size="icon-xs"
      hint={app.running.length
        ? 'A git operation is running: the graph reloads when it finishes.'
        : 'Reload the graph. It also reloads by itself whenever the repository changes.'}
      icon={RefreshCw}
      loading={app.running.length > 0}
      onclick={() => app.refresh()}
    />
  </div>
</div>
