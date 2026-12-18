<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { app } from '$lib/app.svelte';
  import { cn } from '$lib/utils';

  /**
   * One item of a sidebar list (a worktree, a branch, a pull request, a tag), all laid out alike:
   * its icon, its `name` and, on the right, how old it is; under them, where it stands (`meta`,
   * unless `ViewSettings.listDetails` is off).
   * `current`: what you have checked out (bold, marked on the left); `selected`: what the details
   * panel shows; `faint`: not on this machine. Other attributes (the tooltip's trigger props,
   * handlers) go to the button.
   */
  let {
    icon,
    name,
    meta,
    aside,
    current = false,
    selected = false,
    faint = false,
    class: className,
    ...rest
  }: Omit<HTMLButtonAttributes, 'name'> & {
    icon: Snippet;
    name: Snippet;
    meta?: Snippet;
    aside?: string | null;
    current?: boolean;
    selected?: boolean;
    faint?: boolean;
  } = $props();
</script>

<button
  type="button"
  {...rest}
  class={cn(
    'grid w-full grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-1.5 border-l-2 border-transparent py-1 pr-2 pl-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent focus-visible:outline-none data-menu-open:bg-accent',
    current && 'border-l-ring',
    selected && 'bg-accent',
    className
  )}
>
  <span class="flex justify-center [&>svg]:size-3.5 [&>svg]:shrink-0">{@render icon()}</span>
  <span
    class={cn(
      'flex min-w-0 items-center gap-1.5 truncate text-[13px]',
      current && 'font-semibold',
      faint && 'text-muted-foreground'
    )}
  >
    {@render name()}
  </span>
  <span class="text-[11px] text-muted-foreground tabular-nums">{aside ?? ''}</span>
  {#if meta && app.view.listDetails}
    <span
      class="col-start-2 col-end-4 flex min-w-0 items-center gap-1.5 overflow-hidden text-muted-foreground"
    >
      {@render meta()}
    </span>
  {/if}
</button>
