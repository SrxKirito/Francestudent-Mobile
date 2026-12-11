<script lang="ts">
  import { onMount } from "svelte";
  import type { ApiClient } from "../lib/services/api-client.ts";
  import { addProjectShare, listProjectShares, removeProjectShare } from "../lib/services/project-shares.ts";
  import type { ProjectShare } from "../lib/services/project-shares.ts";
  import { errorMessage } from "../lib/utils/errors.ts";

  let { api, projectId, onconfirm }: { api: ApiClient; projectId: string; onconfirm: (text: string) => Promise<boolean> } = $props();
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let open = $state(false);
  let shares = $state.raw<ProjectShare[]>([]);
  let status = $state("");
  let email = $state("");
  let busy = $state(false);
  // Une réponse tardive d'une ancienne lecture ne remplace jamais la liste courante.
  let request = 0;

  onMount(() => () => lifetime.abort());

  async function refresh() {
    const current = ++request;
    status = "Chargement des accès…";
    try {
      const list = await listProjectShares(api, projectId, signal);
      if (signal.aborted || current !== request) return;
      shares = list;
      status = list.length ? "" : "Aucun accès partagé.";
    } catch (error) {
      if (!signal.aborted && current === request) status = "Chargement impossible : " + errorMessage(error);
    }
  }

  function toggle() {
    open = !open;
    if (open) void refresh();
  }

  async function share(event: SubmitEvent) {
    event.preventDefault();
    const value = email.trim();
    if (!value || busy) return;
    busy = true;
    status = "Partage en cours…";
    try {
      await addProjectShare(api, projectId, value, signal);
      if (signal.aborted) return;
      email = "";
      await refresh();
    } catch (error) {
      if (!signal.aborted) status = "Partage impossible : " + errorMessage(error);
    } finally {
      busy = false;
    }
  }

  async function remove(share: ProjectShare) {
    if (busy || share.userId === null) return;
    busy = true;
    try {
      if (!await onconfirm("Retirer cet accès au projet ?") || signal.aborted) return;
      await removeProjectShare(api, projectId, share.userId, signal);
      if (signal.aborted) return;
      request++;
      shares = shares.filter(row => row.userId !== share.userId);
      status = "Accès retiré.";
    } catch (error) {
      if (!signal.aborted) status = "Suppression impossible : " + errorMessage(error);
    } finally {
      busy = false;
    }
  }
</script>

<button type="button" class="settings-btn project-share-toggle" aria-expanded={open ? "true" : "false"} onclick={toggle}>Gérer les accès</button>
{#if open}
  <section class="project-share-panel" aria-label="Accès au projet">
    <form class="project-share-form" onsubmit={share}>
      <input type="email" class="settings-input" placeholder="Adresse e-mail" aria-label="Adresse e-mail à partager" bind:value={email} disabled={busy}>
      <button class="settings-btn" disabled={busy || !email.trim()}>Partager</button>
    </form>
    <p class="settings-hint" role="status">{status}</p>
    {#each shares as share, index (share.userId ?? "i" + index)}
      <div class="project-share-row">
 <span>{share.label}</span>
        {#if share.removable}<button type="button" class="settings-btn" disabled={busy} onclick={() => void remove(share)}>Retirer</button>{/if}
      </div>
    {/each}
  </section>
{/if}

<style>
  .project-share-toggle { margin: 10px 0; }
  .project-share-panel { border-top: 1px solid var(--border, #444); padding: 12px 0; }
  .project-share-form { display: flex; gap: 8px; }
  .project-share-form input { flex: 1; min-width: 0; }
  .project-share-row { display: flex; align-items: center; gap: 8px; padding: 7px 0; }
  .project-share-row span { flex: 1; overflow-wrap: anywhere; }
</style>
