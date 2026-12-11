<!-- Travail de l'agent dans France IDE : étapes en cours, modifications (diff), durée et tokens estimés. -->
<script lang="ts">
  import { tick } from "svelte";
  import { diffClass } from "../lib/services/ide-work.ts";
  import type { WorkItem } from "../lib/services/ide-work.ts";

  let { items, headline, meta, active }: { items: WorkItem[]; headline: string; meta: string; active: boolean } = $props();

  let open = $state(true);
  let list: HTMLOListElement | undefined = $state();
  const MARKS = { running: "◉", done: "✓", error: "!" } as const;

  // Pendant le travail, la liste suit la dernière étape.
  $effect(() => {
    void items.length;
    void tick().then(() => { if (list && active) list.scrollTop = list.scrollHeight; });
  });
</script>

<details class="work" bind:open aria-label="Travail de l’agent">
  <summary>
    <span class="dot" class:live={active} aria-hidden="true"></span>
    <span class="headline" role="status" aria-live="off">{headline}</span>
  </summary>
  <div class="body">
    {#if meta}<p class="meta" title="La durée est mesurée par le téléphone ; les tokens sont estimés d’après le texte reçu.">{meta}</p>{/if}
    <ol class="items" bind:this={list}>
      {#each items as item (item.id)}
        <li class="item {item.kind}" data-status={item.status}>
          <span class="mark" aria-hidden="true">{MARKS[item.status]}</span>
   <div class="content">
     <span class="label">{item.label}</span>
     {#if item.detail.length}
<details class="detail" open={item.kind === "change"}>
         <summary>{item.kind === "change" ? "Modification" : item.kind === "think" ? "Voir la réflexion" : "Détails"}</summary>
         <pre class="lines">{#each item.detail as line}<span class="ln {item.kind === "change" ? diffClass(line) : 'ctx'}">{line}</span>{/each}</pre>
       </details>
     {/if}
          </div>
 </li>
      {/each}
    </ol>
  </div>
</details>

<style>
  .work { flex-shrink: 0; margin: 6px 20px; padding: 0 12px; border: 1px solid var(--border, #343436); border-radius: 12px; background: var(--surface, #18181a); font-size: 13px; }
  .work > summary { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; list-style: none; }
  .work > summary::-webkit-details-marker { display: none; }
  .dot { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 50%; background: var(--muted, #9a9aa0); }
  .dot.live { background: #4ade80; animation: work-pulse 1.4s ease-in-out infinite; }
  .headline { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { margin: 0 0 8px; color: var(--muted, #9a9aa0); font-size: 12px; line-height: 1.5; }
  .items { list-style: none; margin: 0 0 10px; padding: 0; max-height: 28vh; overflow: auto; overscroll-behavior: contain; }
  .item { display: flex; gap: 8px; padding: 5px 0; }
  .mark { flex: 0 0 16px; color: var(--muted, #9a9aa0); text-align: center; }
  .item[data-status="running"] .mark { color: #4ade80; }
  .item[data-status="error"] .mark, .item[data-status="error"] .label { color: #f87171; }
  .content { min-width: 0; flex: 1; }
  .label { display: block; overflow-wrap: anywhere; }
  .detail { margin-top: 4px; color: var(--muted, #9a9aa0); }
  .detail > summary { min-height: 28px; display: flex; align-items: center; cursor: pointer; font-size: 12px; }
  .lines { margin: 4px 0 0; padding: 8px; max-height: 24vh; overflow: auto; border-radius: 8px; background: var(--bg, #111); font: 12px/1.5 ui-monospace, monospace; white-space: pre; }
  .ln { display: block; }
  .ln.add { color: #4ade80; background: #4ade8018; }
  .ln.del { color: #f87171; background: #f8717118; }
  .ln.hunk { color: #60a5fa; }
  .ln.meta { color: var(--muted, #9a9aa0); }
  /* Clavier ouvert : seule la ligne de résumé reste visible, pour laisser la place à la saisie. */
  :global(:root.ios-keyboard-open) .work .body { display: none; }
  @keyframes work-pulse { 50% { opacity: .35; } }
  @media (prefers-reduced-motion: reduce) { .dot.live { animation: none; } }
</style>
