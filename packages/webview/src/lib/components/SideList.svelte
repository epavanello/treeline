<script lang="ts" generics="T extends { [K in keyof T]: string }">
  import { ListFilter, LoaderCircle, Search, X } from '@lucide/svelte';
  import type { Snippet } from 'svelte';
  import { app } from '$lib/app.svelte';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import FilterPills, { type PillGroup } from './FilterPills.svelte';
  import type { Hint } from './Tip.svelte';

  /**
   * A sidebar list (worktrees, branches, pull requests, tags), all built alike: a search field, its
   * filters as pills (shown with the filter button, summed up as removable chips while hidden), a
   * bar for actions on what's shown (`tools`: "Delete N"), then the items (`SideRow`s), scrolling.
   * The search and filters pick which items it lists, never what the graph shows.
   */
  let {
    search,
    filter,
    count,
    shown = count,
    noun,
    empty,
    action,
    tools,
    children
  }: {
    /** The search field: its placeholder, text, and what typing does. */
    search?: { placeholder: string; text: string; onchange: (text: string) => void };
    filter?: {
      groups: PillGroup[];
      value: T;
      defaults: T;
      onchange: (patch: Partial<T>) => void;
      /** "Show everything": may differ from the defaults (open pull requests by default). */
      onreset: () => void;
      /** Its data is still loading, so it may let more through soon. */
      loading?: boolean;
      hint: Hint;
    };
    count: number;
    shown?: number;
    /** What it lists, plural ("worktrees"). */
    noun: string;
    /** Shown instead of the items when there are none (a snippet: a button to get some). */
    empty: string | Snippet;
    /** The list's own button, next to the search field (+). */
    action?: Snippet;
    tools?: Snippet;
    children: Snippet;
  } = $props();

  const text = $derived(search?.text ?? '');
  /** A filter's values by group key. */
  const get = (v: T, key: string) => (v as Record<string, string>)[key];
  const changed = $derived(
    filter
      ? filter.groups.filter((g) => get(filter.value, g.key) !== get(filter.defaults, g.key))
      : []
  );
  const set = (key: string, value: string | undefined) =>
    filter?.onchange({ [key]: value } as Partial<T>);
</script>

<div class="flex h-full min-h-0 flex-col">
  <div class="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1.5">
    {#if search}
      <div class="relative min-w-0 flex-1">
        <Search
          class="pointer-events-none absolute top-1/2 left-1.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <input
          value={text}
          placeholder={search.placeholder}
          spellcheck="false"
          class="h-6 w-full rounded-sm border border-input bg-input-background pr-6 pl-6 text-xs outline-none placeholder:text-muted-foreground focus:border-ring"
          oninput={(e) => search.onchange(e.currentTarget.value)}
          onkeydown={(e) =>
            e.key === 'Escape' && text && (search.onchange(''), e.stopPropagation())}
        />
        {#if text}
          <button
            type="button"
            class="absolute top-1/2 right-1 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:bg-accent"
            aria-label="Clear the search"
            onclick={() => search.onchange('')}
          >
            <X class="size-3" />
          </button>
        {/if}
      </div>
    {:else}
      <span class="flex-1"></span>
    {/if}
    {#if filter}
      <Button
        variant="ghost"
        size="icon-xs"
        class={cn(app.sideFilters && 'bg-accent')}
        aria-pressed={app.sideFilters}
        hint={filter.hint}
        onclick={() => (app.sideFilters = !app.sideFilters)}
      >
        {#if filter.loading && changed.length}
          <LoaderCircle class="size-3 animate-spin" />
        {:else}
          <ListFilter class={cn('size-3', changed.length && 'text-link')} />
        {/if}
      </Button>
    {/if}
    {@render action?.()}
  </div>

  {#if filter && app.sideFilters}
    <div class="shrink-0 space-y-1.5 border-y bg-muted/40 px-2 py-2">
      <FilterPills
        groups={filter.groups}
        value={filter.value as Record<string, string>}
        onpick={set}
      />
      {#if changed.length}
        <button
          type="button"
          class="text-[12px] text-link hover:underline"
          onclick={() => filter.onreset()}>Show everything</button
        >
      {/if}
    </div>
  {:else if changed.length}
    <!-- The filters in use, while hidden: each one a chip that drops it -->
    <div class="flex shrink-0 flex-wrap gap-1 px-2 pb-1.5">
      {#each changed as g (g.key)}
        {@const o = g.options.find((o) => o.value === get(filter!.value, g.key))}
        <button
          type="button"
          class="flex items-center gap-1 rounded-full border border-ring bg-accent px-2 py-px text-[12px] hover:bg-accent/70"
          title="Stop filtering by this"
          onclick={() => set(g.key, get(filter!.defaults, g.key))}
        >
          {o?.label ?? get(filter!.value, g.key)}
          <X class="size-3" />
        </button>
      {/each}
    </div>
  {/if}

  <div
    class="flex shrink-0 items-center gap-2 px-3 pb-1 text-[11px] text-muted-foreground tabular-nums"
  >
    <span>{shown === count ? `${count} ${noun}` : `${shown} of ${count} ${noun}`}</span>
    <span class="ml-auto flex items-center gap-1">{@render tools?.()}</span>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto pb-2">
    {#if shown}
      {@render children()}
    {:else if typeof empty === 'string'}
      <p class="px-3 py-2 text-xs text-muted-foreground">{empty}</p>
    {:else}
      <div class="px-3 py-2">{@render empty()}</div>
    {/if}
  </div>
</div>
