<script lang="ts">
  import { LoaderCircle, X } from '@lucide/svelte';
  import { app } from '$lib/app.svelte';
  import { Button } from '$lib/components/ui/button';
  import CommitList from '$lib/components/CommitList.svelte';
  import CompareBar from '$lib/components/CompareBar.svelte';
  import DetailsPanel from '$lib/components/DetailsPanel.svelte';
  import { ROW } from '$lib/components/GraphSvg.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import Toolbar from '$lib/components/Toolbar.svelte';
  import * as Resizable from '$lib/components/ui/resizable';
  import * as Tooltip from '$lib/components/ui/tooltip';

  let scroller = $state<HTMLElement>();
  let findInput = $state<HTMLInputElement>();
  /** The main area's panes: collapsed rather than removed, so each keeps its scroll and state. */
  let graphPane = $state<ReturnType<typeof Resizable.Pane>>();
  let detailsPane = $state<ReturnType<typeof Resizable.Pane>>();
  /** What the main area shows: the chosen layout, or the graph alone when there are no details. */
  const main = $derived(app.hasDetails ? app.view.main : 'graph');

  $effect(() => {
    if (main === 'details') graphPane?.collapse();
    else graphPane?.expand();
    if (main === 'graph') detailsPane?.collapse();
    else detailsPane?.expand();
  });

  /** In the Panel, wider than tall puts the details beside the graph, not under it. */
  let areaWidth = $state(0);
  let areaHeight = $state(0);
  const side = $derived(document.body.dataset.surface === 'panel' && areaWidth > areaHeight);

  void app.init();
  app.scrollTo = (hash) => scrollTo(hash);

  function scrollTo(hash: string) {
    const i = app.data?.commits.findIndex((c) => c.hash === hash) ?? -1;
    if (i < 0 || !scroller) return;
    const top = (i + 1) * ROW; // +1 for the sticky header
    if (top < scroller.scrollTop + ROW || top > scroller.scrollTop + scroller.clientHeight - ROW)
      scroller.scrollTo({ top: top - scroller.clientHeight / 2 });
  }

  /** Enter in the find box: jump to the next (Shift: previous) match. */
  function nextMatch(back: boolean) {
    const commits = app.data?.commits.filter((c) => app.matches.has(c.hash)) ?? [];
    if (!commits.length) return;
    const at = commits.findIndex((c) => c.hash === app.selected?.hash);
    const next = commits[(at + (back ? -1 : 1) + commits.length) % commits.length];
    void app.select(next);
    scrollTo(next.hash);
  }

  function onkeydown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
      e.preventDefault();
      findInput?.focus();
      findInput?.select();
    } else if (e.key === 'Escape' && document.activeElement !== findInput) {
      // The details alone: back to the graph above them first
      if (main === 'details') app.setView({ main: 'split' });
      else app.closeDetails();
    } else if (
      (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
      app.selected &&
      document.activeElement !== findInput
    ) {
      e.preventDefault();
      const commits = app.data?.commits ?? [];
      const i =
        commits.findIndex((c) => c.hash === app.selected!.hash) + (e.key === 'ArrowDown' ? 1 : -1);
      if (commits[i]) {
        void app.select(commits[i]);
        scrollTo(commits[i].hash);
      }
    }
  }
</script>

<svelte:window {onkeydown} />

<Tooltip.Provider delayDuration={500}>
  <div class="flex h-full flex-col">
    <Toolbar bind:findInput onFindEnter={nextMatch} />
    {#if !app.repo && app.repos.length === 0}
      <div class="p-6 text-sm text-muted-foreground">
        No Git repository found in this workspace.
      </div>
    {:else}
      <div class="flex min-h-0 flex-1">
        {#if !app.view.sidebar}<Sidebar rail />{/if}
        <Resizable.PaneGroup
          direction="horizontal"
          class="min-w-0 flex-1"
          onLayoutChange={(l) => {
            if (l.length === 2) app.setView({ sideSize: Math.round(l[0]) });
          }}
        >
          {#if app.view.sidebar}
            <Resizable.Pane order={1} defaultSize={app.view.sideSize} minSize={10} maxSize={50}>
              <Sidebar />
            </Resizable.Pane>
            <Resizable.Handle />
          {/if}
          <Resizable.Pane order={2}>
            <div class="flex h-full min-w-0 flex-col">
              <CompareBar />
              {#if app.notice}
                {@const n = app.notice}
                <div
                  class="flex items-center gap-2 border-b px-3 py-1 text-xs text-muted-foreground"
                >
                  {#if n.busy}<LoaderCircle class="size-3.5 shrink-0 animate-spin" />{/if}
                  <span>{n.text}</span>
                  {#if n.action}
                    <Button variant="outline" size="xs" class="h-6" onclick={() => n.action!.run()}>
                      {n.action.label}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      class="ml-auto"
                      icon={X}
                      hint="Dismiss"
                      onclick={() => (app.notice = null)}
                    />
                  {/if}
                </div>
              {/if}
              {#if app.error}
                <div class="border-b px-3 py-2 text-xs text-destructive">{app.error}</div>
              {/if}
              <div
                class="min-h-0 flex-1"
                bind:clientWidth={areaWidth}
                bind:clientHeight={areaHeight}
              >
                <Resizable.PaneGroup
                  direction={side ? 'horizontal' : 'vertical'}
                  class="h-full"
                  onLayoutChange={(l) => {
                    if (l.length === 2 && main === 'split' && l[0] > 0 && l[1] > 0)
                      app.setView({ detailsSize: Math.round(l[1]) });
                  }}
                >
                  <Resizable.Pane
                    order={1}
                    bind:this={graphPane}
                    minSize={10}
                    collapsible
                    collapsedSize={0}
                  >
                    <CommitList bind:scroller />
                  </Resizable.Pane>
                  {#if app.hasDetails}
                    <Resizable.Handle class={main === 'split' ? '' : 'hidden'} />
                    <Resizable.Pane
                      order={2}
                      bind:this={detailsPane}
                      defaultSize={app.view.detailsSize}
                      minSize={15}
                      collapsible
                      collapsedSize={0}
                    >
                      <!-- Hidden behind the graph: not loading diffs nobody sees -->
                      {#if main !== 'graph'}<DetailsPanel />{/if}
                    </Resizable.Pane>
                  {/if}
                </Resizable.PaneGroup>
              </div>
            </div>
          </Resizable.Pane>
        </Resizable.PaneGroup>
      </div>
    {/if}
  </div>
</Tooltip.Provider>
