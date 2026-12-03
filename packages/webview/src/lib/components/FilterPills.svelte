<script lang="ts" module>
  import type { Hint } from './Tip.svelte';

  export interface PillOption {
    /** Undefined: the group's "any" (nothing set). */
    value?: string;
    label: string;
    hint?: Hint;
    disabled?: boolean;
  }
  export interface PillGroup {
    key: string;
    label: string;
    options: PillOption[];
  }
</script>

<script lang="ts">
  import { cn } from '$lib/utils';
  import Tip from './Tip.svelte';

  /**
   * Filters as groups of pills, one choice per group, all in sight: the sidebar lists' filters and
   * the branch picker's rule. `value[group.key]` is the picked option's value.
   */
  let {
    groups,
    value,
    onpick
  }: {
    groups: PillGroup[];
    value: Record<string, unknown>;
    onpick: (key: string, value: string | undefined) => void;
  } = $props();
</script>

<div class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5">
  {#each groups as g (g.key)}
    <span class="pt-px text-[12px] leading-5 text-muted-foreground">{g.label}</span>
    <div class="flex flex-wrap gap-1">
      {#each g.options as o (o.label)}
        {@const on = value[g.key] === o.value}
        <Tip hint={o.hint} side="bottom">
          {#snippet children(trigger)}
            <button
              {...trigger}
              type="button"
              disabled={o.disabled}
              aria-pressed={on}
              onclick={() => onpick(g.key, o.value)}
              class={cn(
                'rounded-full border px-2 py-px text-[12px] leading-[18px] whitespace-nowrap hover:bg-accent disabled:pointer-events-none disabled:opacity-50',
                on ? 'border-ring bg-accent font-medium' : 'border-input text-muted-foreground'
              )}
            >
              {o.label}
            </button>
          {/snippet}
        </Tip>
      {/each}
    </div>
  {/each}
</div>
