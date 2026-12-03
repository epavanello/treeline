<script lang="ts" generics="T extends string">
  import type { Component } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import type { Hint } from './Tip.svelte';

  /**
   * One choice out of a few, as icon buttons in a frame (the details panel's file views, the main
   * area's layout). With a `label`, an option shows it next to its icon.
   */
  let {
    options,
    value,
    onchange
  }: {
    options: readonly { id: T; icon: Component; label?: string; hint: Hint }[];
    value: T;
    onchange: (id: T) => void;
  } = $props();
</script>

<div class="flex shrink-0 items-center rounded-sm border p-px" role="radiogroup">
  {#each options as o (o.id)}
    <Button
      variant="ghost"
      size={o.label ? 'xs' : 'icon-xs'}
      role="radio"
      aria-checked={value === o.id}
      class={cn(
        'rounded-[3px] font-normal',
        o.label ? 'h-5 px-1.5' : 'size-5',
        value === o.id ? 'bg-accent text-foreground' : 'text-muted-foreground'
      )}
      icon={o.icon}
      hint={o.hint}
      onclick={() => onchange(o.id)}
    >
      {o.label}
    </Button>
  {/each}
</div>
