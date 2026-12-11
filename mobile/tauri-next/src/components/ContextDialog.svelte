<script lang="ts">
  import { onMount } from "svelte";
  import type { ApiClient } from "../lib/services/api-client.ts";
  import { contextBlockedReason, contextRows, describeContextError, ESTIMATE_NOTE, requestContext } from "../lib/services/chat-context.ts";
  import type { ContextUsage } from "../lib/services/chat-context.ts";

  let { api, chatId, busy, onclose, ontoast }: {
    api: ApiClient; chatId: string; busy: () => boolean; onclose: () => void; ontoast: (text: string, error?: boolean) => void;
  } = $props();
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let dialog: HTMLDialogElement;
  let usage = $state.raw<ContextUsage | null>(null);
  let status = $state("");
  let failed = $state(false);
  let loading = $state(false);
  let compacting = $state(false);
  let confirming = $state(false);
  const rows = $derived(usage ? contextRows(usage) : []);
  const blocked = $derived(contextBlockedReason(chatId, true, busy()) !== "");

  onMount(() => {
    dialog.showModal();
    void load();
    return () => lifetime.abort();
  });

  function say(text: string, error = false) { status = text; failed = error; }
  function close() { if (!compacting) onclose(); }

  async function load() {
    if (loading || compacting) return;
    const reason = contextBlockedReason(chatId, false);
    if (reason) { say(reason, true); return; }
    loading = true;
    say("Chargement du contexte…");
    try {
      const next = await requestContext(api, chatId, "GET", signal);
      if (signal.aborted) return;
      usage = next;
      say("");
    } catch (error) {
      if (!signal.aborted) say(describeContextError(error, false), true);
    } finally {
      loading = false;
    }
  }

  // Une seule compaction à la fois : une deuxième confirmation ne peut pas lancer un autre POST.
  async function compact() {
    if (compacting) return;
    confirming = false;
    const reason = contextBlockedReason(chatId, true, busy());
    if (reason) { say(reason, true); return; }
    compacting = true;
    say("Compaction en cours…");
    try {
      const next = await requestContext(api, chatId, "POST", signal);
      if (signal.aborted) return;
      usage = next;
      say("Contexte compacté.");
      ontoast("Contexte compacté.");
    } catch (error) {
      if (!signal.aborted) say(describeContextError(error, true), true);
    } finally {
      compacting = false;
    }
  }
</script>

<dialog class="project-editor context-dialog" aria-label="Contexte de la conversation" bind:this={dialog} oncancel={event => { event.preventDefault(); close(); }}>
  <div class="context-body">
    <h2>Contexte de la conversation</h2>
    {#if usage && usage.percent !== null}
      <div class="context-bar" role="progressbar" aria-label="Occupation du contexte" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(usage.percent)}>
        <span style:width={usage.percent.toFixed(1) + "%"}></span>
      </div>
    {/if}
    <div class="context-details">
      {#each rows as row (row.label)}
 <div class="context-row"><span>{row.label}</span><strong>{row.value}</strong></div>
      {/each}
    </div>
    {#if usage && !usage.measured}<p class="settings-hint">{ESTIMATE_NOTE}</p>{/if}
    <p class="settings-hint context-status" class:is-error={failed} role="status">{status}</p>
    {#if confirming}
      <div class="context-confirm">
 <p>Compacter réduit le contexte conservé par le serveur pour cette conversation. Cette action ne peut pas être annulée depuis l’application. Les messages affichés ici ne sont pas modifiés.</p>
        <button type="button" class="settings-btn primary" disabled={loading || compacting || blocked} onclick={() => void compact()}>Confirmer la compaction</button>
        <button type="button" class="settings-btn" disabled={compacting} onclick={() => { confirming = false; }}>Annuler</button>
      </div>
    {/if}
    <div class="context-actions">
      <button type="button" class="settings-btn" disabled={loading || compacting} onclick={() => { confirming = false; void load(); }}>Actualiser</button>
      {#if !confirming}
 <button type="button" class="settings-btn" disabled={loading || compacting || blocked || !usage} onclick={() => { confirming = true; }}>Compacter…</button>
      {/if}
      <button type="button" class="settings-btn" disabled={compacting} onclick={close}>Fermer</button>
    </div>
  </div>
</dialog>

<style>
  .context-dialog {
    position: fixed;
    inset: 0;
    margin: auto;
    box-sizing: border-box;
    width: min(480px, calc(100% - max(24px, env(safe-area-inset-left) + env(safe-area-inset-right))));
    max-height: calc(var(--ios-viewport-height, 100dvh) - var(--fs-safe-top, 0px) - var(--fs-safe-bottom, 0px) - 24px);
    padding: 0;
    border: 1px solid var(--border, #343436);
    border-radius: 18px;
    color: var(--text, #eee);
    background: var(--surface, #18181a);
    overflow: auto;
    overscroll-behavior: contain;
  }
  .context-dialog::backdrop { background: #0009; }
  :global(.ios-viewport) .context-dialog {
    top: calc(var(--ios-viewport-top, 0px) + var(--fs-safe-top, 0px) + 12px);
    bottom: auto;
    margin-block: 0;
  }
  .context-body { padding: 20px; display: flex; flex-direction: column; gap: 10px; }
  .context-body h2 { margin: 0; }
  .context-bar { height: 8px; border-radius: 999px; background: var(--border, #444); overflow: hidden; }
  .context-bar span { display: block; height: 100%; border-radius: 999px; background: var(--brand, var(--accent, #fff)); }
  .context-row { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; font-size: 14px; }
  .context-row span { color: var(--muted, #aaa); }
  .context-row strong { font-weight: 500; text-align: right; overflow-wrap: anywhere; }
  .context-status { margin: 0; }
  .context-status.is-error { color: #ff8a80; }
  .context-confirm { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px; border: 1px solid var(--border, #444); border-radius: 10px; }
  .context-confirm p { width: 100%; margin: 0; font-size: 13px; }
  .context-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
</style>
