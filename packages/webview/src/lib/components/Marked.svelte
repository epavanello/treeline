<script lang="ts">
  /** `text` with every occurrence of `find` (case aside) marked, like the editor's find matches. */
  let { text, find }: { text: string; find: string } = $props();

  const parts = $derived.by(() => {
    const q = find.trim().toLowerCase();
    if (!q) return [{ s: text, hit: false }];
    const out: { s: string; hit: boolean }[] = [];
    const lower = text.toLowerCase();
    let from = 0;
    for (let at = lower.indexOf(q); at >= 0; at = lower.indexOf(q, from)) {
      if (at > from) out.push({ s: text.slice(from, at), hit: false });
      out.push({ s: text.slice(at, at + q.length), hit: true });
      from = at + q.length;
    }
    if (from < text.length) out.push({ s: text.slice(from), hit: false });
    return out;
  });
</script>

{#each parts as p, i (i)}{#if p.hit}<mark
      class="rounded-[2px] bg-[var(--vscode-editor-findMatchHighlightBackground,#ea5c0055)] text-inherit"
      >{p.s}</mark
    >{:else}{p.s}{/if}{/each}
