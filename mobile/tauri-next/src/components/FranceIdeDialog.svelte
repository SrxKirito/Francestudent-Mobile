<script lang="ts">
  import { onMount, tick as nextTick } from "svelte";
  import { renderMarkdown } from "../lib/services/markdown.ts";
  import {
    FRANCE_IDE_PRESETS, REASONING_LABELS, activityTitle, checkAttachments, entryText, ideMemory, messageAuthor, modelButtonLabel, modelGroups, planMark,
    readAttachments, splitEntries
  } from "../lib/services/france-ide.ts";
  import type { FranceIdeClient, IdeCatalog, IdeEntry, IdeSession } from "../lib/services/france-ide.ts";
  import type { IdeScanner } from "../lib/services/france-ide-scanner.ts";
  import { errorMessage } from "../lib/utils/errors.ts";

  let { client, scanner, onclose }: { client: FranceIdeClient; scanner: IdeScanner; onclose: () => void } = $props();

  interface Group { id: string; label: string; description?: string }
  interface Pending { id: string; kind?: string; question?: string; prefix?: string; options?: { id: string; label: string; description?: string }[]; multiple?: boolean; placeholder?: string }
  interface Task { id: string; status: string; prompt: string }
  interface Queue { enabled?: boolean; canSteer?: boolean; busy?: boolean; tasks?: Task[] }
  interface Plan { steps?: { step: string; status: string }[] }
  interface HistoryProject { id: string; name: string }
  interface HistoryItem { id: string; projectId: string; title: string }

  let dialog: HTMLDialogElement;
  let fileInput: HTMLInputElement | undefined = $state();
  let scroller: HTMLElement | undefined = $state();

  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polling = false, reconnecting = false;
  let revision = "", idlePolls = 0, pollFailures = 0, reconnectFailures = 0, reconnectAfter = 0;

  let session = $state.raw<IdeSession | null>(null);
  let savedName = $state<string | null>(null);
  let status = $state("");
  let address = $state("");
  let pin = $state("");
  let manualOpen = $state(false);
  let pairing = $state(false);
  let scanning = $state(false);

  let project = $state("Ton espace de travail, à distance");
  let messages = $state.raw<IdeEntry[]>([]);
  let activity = $state.raw<IdeEntry[]>([]);
  let plan = $state.raw<Plan | null>(null);
  let pending = $state.raw<Pending[]>([]);
  let queue = $state.raw<Queue>({});
  let groups = $state.raw<Group[]>([]);
  let groupsKey = "";
  let tab = $state<"chat" | "activity">("chat");

  let prompt = $state(ideMemory.draft);
  let mode = $state("agent");
  let files = $state.raw<File[]>([]);
  let selected = $state.raw<string[]>([...(ideMemory.selectedGroups ?? FRANCE_IDE_PRESETS.code)]);
  let toolsOpen = $state(false);
  let sending = $state(false);
  let answers = $state<Record<string, { text: string; picked: string[] }>>({});

  let catalog = $state.raw<IdeCatalog | null>(null);
  let modelsOpen = $state(false);
  let modelBusy = $state(false);

  type Browser = { loading: boolean; error: string; projects: HistoryProject[]; items: HistoryItem[]; reading: { id: string; title: string; project: string; entries: { type: string; text: string }[]; confirm: boolean } | null };
  let browser = $state.raw<Browser | null>(null);

  const tabs = ["chat", "activity"] as const;
  const activeCount = $derived(queue.tasks?.filter(task => ["pending", "running", "steering"].includes(task.status)).length ?? 0);
  const canInterrupt = $derived(Boolean(queue.busy || queue.canSteer || queue.tasks?.some(task => task.status === "running")));
  const toolsLabel = $derived(`Outils · ${selected.length}`);

  onMount(() => {
    dialog.showModal();
    session = client.session;
    void (async () => {
      try { await client.links.load(); } catch (error) { status = errorMessage(error); }
      savedName = client.links.current?.name ?? null;
      await refresh();
      arm();
    })();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      if (scanning) void scanner.cancel();
    };
  });

  const now = () => performance.now();
  function visibility() { if (!document.hidden) { reconnectAfter = 0; void refresh(); } }
  function arm() { if (!closed && timer === null && (client.session || client.links.current)) timer = setTimeout(loop, 1500); }
  async function loop() {
    timer = null;
    await refresh();
    if (closed || !(client.session || client.links.current)) return;
    const delay = !client.session ? 15000 : pollFailures ? Math.min(15000, 1500 * 2 ** pollFailures) : idlePolls > 4 ? 5000 : 1500;
    timer = setTimeout(loop, delay);
  }

  function reset() {
    revision = ""; groupsKey = "";
    messages = []; activity = []; plan = null; pending = []; queue = {}; groups = [];
    project = "Ton agent sur l’ordinateur";
    catalog = null; modelsOpen = false; browser = null;
  }
  function expire() { client.expire(); session = null; reset(); savedName = client.links.current?.name ?? null; }

  async function reconnect() {
    if (closed || reconnecting || client.session || !client.links.current || now() < reconnectAfter) return;
    const version = client.version;
    reconnecting = true;
    status = "Recherche de ton ordinateur…";
    try {
      const resumed = await client.reconnect(() => closed);
      if (!closed && version === client.version && resumed) { session = resumed; revision = ""; reconnectFailures = 0; }
    } catch (error) {
      if (!closed && version === client.version) {
        reconnectFailures = Math.min(reconnectFailures + 1, 5);
 reconnectAfter = now() + Math.min(300000, 15000 * 2 ** reconnectFailures);
 savedName = client.links.current?.name ?? null;
 status = errorMessage(error);
      }
    } finally { reconnecting = false; }
  }

  async function refresh() {
    if (closed || polling || document.hidden) return;
    if (!client.session) { await reconnect(); if (!client.session || closed) return; }
    const current = client.session, version = client.version;
    polling = true;
    try {
      const data = await client.call("/api/state" + (revision ? "?since=" + encodeURIComponent(revision) : ""), {}, current);
      if (closed || version !== client.version || current !== client.session) return;
      pollFailures = 0;
      revision = data.revision || "";
      if (!data.unchanged) { await apply(data); idlePolls = 0; } else idlePolls++;
      status = current.rememberWarning || "Connecté à l’ordinateur · conversation en direct";
    } catch (error) {
      if (!closed && version === client.version && current === client.session) {
        pollFailures = Math.min(pollFailures + 1, 4);
        if (current.remembered || [401, 409, 429].includes((error as { status?: number }).status ?? 0)) expire();
 status = errorMessage(error);
      }
    } finally { polling = false; }
  }

  async function apply(data: any) {
    project = data.session?.project || "Ordinateur connecté";
    const follow = scroller ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 70 : true;
    const split = splitEntries(data);
    messages = split.messages;
    activity = split.activity;
    plan = data.plan?.steps?.length ? data.plan : null;
    pending = Array.isArray(data.pending) ? data.pending : [];
    queue = data.queue ?? {};
    const key = JSON.stringify(data.toolGroups || []);
    if (key !== groupsKey) {
      groupsKey = key;
      groups = Array.isArray(data.toolGroups) ? data.toolGroups : [];
      selected = selected.filter(id => groups.some(group => group.id === id));
      ideMemory.selectedGroups = [...selected];
    }
    await nextTick();
    if (follow && scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  async function action(route: string, payload?: unknown): Promise<boolean> {
    if (closed) return false;
    const current = client.session;
    if (!current) return false;
    try {
      await client.call(route, payload, current);
      status = "Action transmise à l’ordinateur.";
      revision = ""; idlePolls = 0;
      await refresh();
      return true;
    } catch (error) {
      const code = (error as { status?: number }).status;
      if (!closed && current === client.session && [401, 429].includes(code ?? 0)) expire();
      status = errorMessage(error) + (code ? "" : " Vérifie l’état dans l’IDE avant de renvoyer une action.");
      return false;
    }
  }

  async function ide(payload: unknown): Promise<any> {
    const current = client.session;
    const result = await client.call("/api/ide", payload, current);
    if (closed || current !== client.session) throw new Error("La connexion a changé.");
    return result.data;
  }

  async function associate(value: string) {
    if (closed) return;
    const opened = await client.pair(value, pin);
    if (closed || !opened) return;
    session = opened; address = ""; pin = ""; reset(); prompt = ""; selected = [...FRANCE_IDE_PRESETS.code];
    savedName = client.links.current?.name ?? null;
    await refresh();
    arm();
    if (opened.rememberWarning) status = opened.rememberWarning;
  }

  async function submitPair(event: SubmitEvent) {
    event.preventDefault();
    pairing = true;
    try { await associate(address); } catch (error) { status = errorMessage(error); } finally { pairing = false; }
  }

  async function scanQr() {
    scanning = true;
    try {
      const value = await scanner.scan();
      if (value && !closed) {
        const withTicket = value.includes("#ide-link=");
        if (withTicket) { scanning = false; await associate(value); }
 else { address = new URL(value).origin; manualOpen = true; status = "QR reconnu. Saisis le PIN affiché sur l’ordinateur."; }
      }
    } catch (error) { status = errorMessage(error); }
    finally { scanning = false; }
  }
  async function cancelScan() { await scanner.cancel(); scanning = false; }

  async function reconnectNow() { reconnectAfter = 0; reconnectFailures = 0; await refresh(); arm(); }
  async function forgetLocal() {
    try { await client.links.forget(); expire(); status = "Association retirée du coffre de ce téléphone."; }
    catch (error) { status = errorMessage(error); }
  }
  async function disconnect() {
    if (!(await action("/api/disconnect"))) return;
    try { await client.links.forget(); } catch (error) { status = errorMessage(error); }
    ideMemory.draft = ""; ideMemory.selectedGroups = null; prompt = "";
    expire();
    status = "Appareil déconnecté. Son accès a été révoqué.";
  }

  // ── Modèle et réflexion ───────────────────────────────────────────────────────────────────────────────────────────
  async function loadCatalog() { catalog = await ide({ action: "catalog" }); }
  async function openModels() { modelsOpen = true; try { await loadCatalog(); } catch (error) { status = errorMessage(error); } }
  async function changeModel(event: Event) {
    const id = Number((event.target as HTMLSelectElement).value);
    modelBusy = true;
    try { await ide({ action: "model", id }); await loadCatalog(); status = "Modèle modifié sur l’ordinateur."; }
    catch (error) { status = errorMessage(error); await loadCatalog().catch(() => {}); }
    finally { modelBusy = false; }
  }
  async function changeReasoning(event: Event) {
    const level = (event.target as HTMLSelectElement).value;
    modelBusy = true;
    try { await ide({ action: "reasoning", modelId: catalog?.modelId, level }); await loadCatalog(); status = "Réflexion enregistrée sur le compte."; }
    catch (error) { status = errorMessage(error); await loadCatalog().catch(() => {}); }
    finally { modelBusy = false; }
  }

  // ── Projets et discussions (lecture seule, reprise possible sur le projet ouvert) ─────────────────────────────────
  async function openBrowser() {
    browser = { loading: true, error: "", projects: [], items: [], reading: null };
    try {
      const data = await ide({ action: "history" });
      browser = { loading: false, error: "", projects: data.projects || [], items: data.discussions || [], reading: null };
    } catch (error) { browser = { loading: false, error: errorMessage(error), projects: [], items: [], reading: null }; }
  }
  async function readDiscussion(item: HistoryItem) {
    if (!browser) return;
    try {
      const result = await ide({ action: "read", id: item.id });
      browser = { ...browser, reading: { id: item.id, title: result.title || "Discussion", project: result.project || "", entries: result.entries || [], confirm: false } };
    } catch (error) { status = errorMessage(error); }
  }
  async function resumeDiscussion() {
    if (!browser?.reading) return;
    try {
      const resumed = await ide({ action: "resume", id: browser.reading.id });
      browser = null; revision = "";
      await refresh();
      status = resumed.message || "Discussion reprise sur le PC et le téléphone.";
    } catch (error) { status = errorMessage(error); }
  }

  // ── Saisie ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  function answer(item: Pending, value: unknown) { return action("/api/prompt", { id: item.id, answer: value }); }
  const EMPTY_ANSWER = { text: "", picked: [] as string[] };
  function answerOf(item: Pending) { return answers[item.id] ?? EMPTY_ANSWER; }
  function setAnswer(item: Pending, patch: Partial<typeof EMPTY_ANSWER>) { answers = { ...answers, [item.id]: { ...answerOf(item), ...patch } }; }
  function togglePick(item: Pending, id: string, single: boolean) {
    const picked = answerOf(item).picked;
    setAnswer(item, { picked: single ? [id] : picked.includes(id) ? picked.filter(value => value !== id) : [...picked, id] });
  }

  function toggleGroup(id: string) {
    selected = selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id];
    ideMemory.selectedGroups = [...selected];
  }
  function preset(name: string) {
    selected = name === "all" ? groups.map(group => group.id) : (FRANCE_IDE_PRESETS[name] ?? []).filter(id => groups.some(group => group.id === id));
    ideMemory.selectedGroups = [...selected];
  }
  function presetActive(name: string) {
    const ids = name === "all" ? groups.map(group => group.id) : FRANCE_IDE_PRESETS[name] ?? [];
    return ids.length === selected.length && ids.every(id => selected.includes(id));
  }

  function addFiles(event: Event) {
    const input = event.target as HTMLInputElement;
    const next = [...files, ...Array.from(input.files ?? [])];
    try { checkAttachments(next); files = next; } catch (error) { status = errorMessage(error); }
    input.value = "";
  }

  async function submitTask(event: SubmitEvent) {
    event.preventDefault();
    if (sending) return;
    sending = true;
    try {
      const submitted = prompt, sent = [...files];
      const attachments = await readAttachments(sent);
      const body = { prompt: submitted, mode, attachments, ...(groups.length ? { toolGroups: [...selected] } : {}) };
      if (await action("/api/tasks", body)) {
        if (prompt === submitted) { prompt = ""; ideMemory.draft = ""; }
        files = files.filter(file => !sent.includes(file));
      }
    } catch (error) { status = errorMessage(error); }
    finally { sending = false; }
  }

  function tabKey(event: KeyboardEvent, current: typeof tabs[number]) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (tabs.indexOf(current) + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tab = tabs[index];
    document.getElementById("ide-tab-" + tab)?.focus();
  }
</script>

<dialog bind:this={dialog} class="france-ide" class:scanning aria-labelledby="ide-title" onclose={() => onclose()}>
  {#if scanning}
    <div class="scan-overlay">
      <p>Place le QR code affiché par FS-CLI dans le cadre.</p>
      <button type="button" class="ide-btn" onclick={cancelScan}>Annuler le scan</button>
    </div>
  {/if}
  <header>
    <span class="computer-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></svg></span>
    <div class="heading"><h2 id="ide-title">France IDE</h2><small>{project}</small></div>
    <button type="button" class="icon-btn" aria-label="Fermer" onclick={() => dialog.close()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button>
  </header>

  {#if !session}
    <section class="connect">
      {#if savedName}
 <div class="remembered">
          <strong>Ordinateur mémorisé</strong>
   <p>Ouvre le même projet dans l’IDE. La reconnexion se fait automatiquement.</p>
   <button type="button" class="ide-btn" onclick={reconnectNow}>Retrouver mon ordinateur</button>
   <button type="button" class="ide-btn" onclick={forgetLocal}>Oublier cet ordinateur</button>
 </div>
      {/if}
      <div class="hero">
        <span class="symbol"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></svg></span>
        <span class="eyebrow">ORDINATEUR + ANDROID</span>
        <h3>Continue là où tu en étais.</h3>
 <p>Retrouve ton agent et ton projet. Envoie une idée, suis les étapes et garde la main sur chaque action.</p>
 {#if scanner.supported}<button type="button" class="ide-btn primary" disabled={scanning || pairing} onclick={scanQr}>Scanner le QR code</button>{/if}
        <small>Sur l’ordinateur : lance <code>/telephone</code> dans FS-CLI.</small>
      </div>
      <details class="manual" bind:open={manualOpen}>
        <summary>Utiliser un lien ou un PIN</summary>
        <form onsubmit={submitPair}>
   <label>Lien d’association ou adresse
     <input type="url" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…trycloudflare.com" bind:value={address}>
          </label>
          <label>PIN, pour une adresse sans QR
     <input inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off" placeholder="6 chiffres" bind:value={pin}>
   </label>
   <button type="submit" class="ide-btn primary" disabled={pairing}>Connecter l’ordinateur</button>
        </form>
      </details>
    </section>
  {:else}
    <section class="control">
      <div class="remote-controls">
        <button type="button" class="ide-btn" onclick={openBrowser}>Projets et discussions</button>
      </div>

      {#if browser}
 <section class="panel" aria-label="Projets et discussions de code">
   <header><strong>Projets et discussions de code</strong><button type="button" class="ide-btn" onclick={() => { browser = null; }}>Retour</button></header>
   {#if browser.loading}<p class="note">Chargement…</p>
          {:else if browser.error}<p class="note">{browser.error}</p>
   {:else if browser.reading}
     <button type="button" class="ide-btn" onclick={openBrowser}>← Projets</button>
     <h3>{browser.reading.title}</h3>
     <p class="note">{browser.reading.project}</p>
     {#if browser.reading.confirm}
       <p class="note">Reprendre cette discussion sur le PC et le téléphone ? Elle doit appartenir au projet actuellement ouvert sur le PC.</p>
       <button type="button" class="ide-btn primary" onclick={resumeDiscussion}>Confirmer la reprise</button>
     {:else}
       <button type="button" class="ide-btn" onclick={() => { if (browser?.reading) browser = { ...browser, reading: { ...browser.reading, confirm: true } }; }}>Reprendre cette discussion</button>
     {/if}
            {#each browser.reading.entries as entry}<p class="history-entry">{entry.type === "user" ? "Vous" : "Assistant"} : {entry.text}</p>{/each}
   {:else}
     <p class="note">Consulte les discussions locales récentes (50 au maximum). Seules celles du projet ouvert sur le PC peuvent être reprises.</p>
            {#each browser.projects as item (item.id)}
       {@const rows = browser.items.filter(row => row.projectId === item.id)}
       <details>
  <summary>{item.name} · {rows.length}</summary>
         {#if !rows.length}<p class="note">Aucune discussion enregistrée.</p>{/if}
         {#each rows as row (row.id)}<button type="button" class="ide-btn" onclick={() => readDiscussion(row)}>{row.title}</button>{/each}
</details>
     {:else}<p>Aucune discussion de code enregistrée.</p>{/each}
          {/if}
        </section>
      {/if}

      {#if modelsOpen}
 <section class="panel" aria-label="Modèle et réflexion">
   <header><strong>Modèle et réflexion</strong><button type="button" class="ide-btn" onclick={() => { modelsOpen = false; }}>Fermer</button></header>
          {#if catalog}
     <label>Modèle
       <select disabled={modelBusy || catalog.busy} value={String(catalog.modelId)} onchange={changeModel}>
         {#each modelGroups(catalog) as group (group.provider)}
    <optgroup label={group.provider}>{#each group.models as model (model.id)}<option value={model.id}>{model.name}</option>{/each}</optgroup>
  {/each}
       </select>
     </label>
            {#if catalog.reasoning?.levels?.length}
       <label>Réflexion
         <select disabled={modelBusy || catalog.busy} value={catalog.reasoning.level ?? ""} onchange={changeReasoning}>
    {#each catalog.reasoning.levels as level}<option value={level}>{REASONING_LABELS[level] ?? level}</option>{/each}
  </select>
       </label>
            {/if}
     <p class="note">La réflexion est enregistrée sur le compte France Student.</p>
          {:else}<p class="note">Chargement…</p>{/if}
        </section>
      {/if}

      <div class="navigation">
        <div role="tablist" aria-label="Vue de la tâche">
          <button type="button" role="tab" id="ide-tab-chat" aria-selected={tab === "chat"} aria-controls="ide-chat-panel" tabindex={tab === "chat" ? 0 : -1} onclick={() => { tab = "chat"; }} onkeydown={event => tabKey(event, "chat")}>Conversation</button>
          <button type="button" role="tab" id="ide-tab-activity" aria-selected={tab === "activity"} aria-controls="ide-activity-panel" tabindex={tab === "activity" ? 0 : -1} onclick={() => { tab = "activity"; }} onkeydown={event => tabKey(event, "activity")}>Activité <span class="count">{activity.length}</span></button>
        </div>
        <button type="button" class="disconnect" onclick={disconnect}>Déconnecter</button>
      </div>

      <div class="scroll" bind:this={scroller}>
        {#if plan?.steps?.length}
   <details class="plan"><summary>Plan de travail</summary><ol>{#each plan.steps as step}<li>{planMark(step.status)} {step.step}</li>{/each}</ol></details>
        {/if}
        <div id="ide-chat-panel" role="tabpanel" aria-labelledby="ide-tab-chat" class="entries" hidden={tab !== "chat"}>
          {#each messages as entry, index (index)}
     <article class="entry entry-{entry.type}">
       <strong>{messageAuthor(entry)}</strong>
<div class="message-content">
  {#if entry.type === "assistant" && entryText(entry).length < 64000}{@html renderMarkdown(entryText(entry), entry.streaming === true)}
         {:else}<pre>{entryText(entry)}</pre>{/if}
</div>
            </article>
   {:else}<p class="empty">Ton agent est prêt. Décris la prochaine étape.</p>{/each}
        </div>
        <div id="ide-activity-panel" role="tabpanel" aria-labelledby="ide-tab-activity" class="entries" hidden={tab !== "activity"}>
   {#each activity as entry, index (index)}
     <details class="entry entry-{entry.type}"><summary>{activityTitle(entry)}</summary><div class="message-content"><pre>{entryText(entry)}</pre></div></details>
          {/each}
        </div>
      </div>

      <div class="pending">
        {#each pending as item (item.id)}
          <form class="question" onsubmit={event => event.preventDefault()}>
     <p>{item.question || item.prefix || "Confirmation demandée"}</p>
            {#if item.question && item.prefix}<pre>{item.prefix}</pre>{/if}
            {#if item.kind === "confirm" || item.kind === "command"}
       <button type="button" class="ide-btn" onclick={() => answer(item, "o")}>Autoriser</button>
       <button type="button" class="ide-btn" onclick={() => answer(item, "n")}>Refuser</button>
     {:else if item.kind === "info"}
       <p class="note">Réponds sur l’ordinateur, ou tape /telephone autoriser dans FS-CLI pour valider depuis ce téléphone.</p>
     {:else}
       {#each item.options ?? [] as option (option.id)}
         <label class="choice"><input type={item.multiple ? "checkbox" : "radio"} name={"choice-" + item.id} checked={answerOf(item).picked.includes(option.id)} onchange={() => togglePick(item, option.id, !item.multiple)}><span>{option.label}{option.description ? " — " + option.description : ""}</span></label>
{/each}
       <textarea maxlength="4000" placeholder={item.placeholder || "Ta réponse"} aria-label="Réponse à la question" value={answerOf(item).text} oninput={event => setAnswer(item, { text: event.currentTarget.value })}></textarea>
       <button type="button" class="ide-btn" onclick={() => answer(item, item.kind === "ask" ? answerOf(item).text : { selected: answerOf(item).picked, text: answerOf(item).text })}>Répondre</button>
       {#if item.kind === "question"}<button type="button" class="ide-btn" onclick={() => answer(item, { skipped: true })}>Passer</button>{/if}
     {/if}
          </form>
 {/each}
      </div>

      <details class="queue">
        <summary>File d’attente <span class="count">{activeCount}</span></summary>
        <div>
   <button type="button" class="ide-btn" onclick={() => action("/api/queue", { action: queue.enabled ? "pause" : "start" })}>{queue.enabled ? "Suspendre la file" : "Reprendre la file"}</button>
   {#each queue.tasks ?? [] as task (task.id)}
     <div class="queue-task">
       <p>{task.status} · {task.prompt}</p>
       {#if task.status === "pending"}
         <button type="button" class="ide-btn" onclick={() => action("/api/queue", { action: "remove", id: task.id })}>Retirer</button>
         {#if queue.canSteer}<button type="button" class="ide-btn" onclick={() => action("/api/queue", { action: "steer", id: task.id })}>Orienter</button>{/if}
       {/if}
       {#if task.status === "failed" || task.status === "interrupted"}<button type="button" class="ide-btn" onclick={() => action("/api/queue", { action: "retry", id: task.id })}>Réessayer</button>{/if}
     </div>
          {/each}
 </div>
      </details>

      {#if groups.length && toolsOpen}
 <details class="tools" open id="ide-tools-options">
          <summary>Outils <span class="count">{selected.length} groupes</span></summary>
          <div class="presets" role="group" aria-label="Préréglages des outils">
     {#each [["code", "Coder"], ["explore", "Explorer"], ["all", "Complet"]] as [name, label]}
       <button type="button" class="ide-btn" aria-pressed={presetActive(name)} onclick={() => preset(name)}>{label}</button>
     {/each}
   </div>
          {#each groups as group (group.id)}
     <label class="choice"><input type="checkbox" checked={selected.includes(group.id)} onchange={() => toggleGroup(group.id)}><span><strong>{group.label}</strong><small>{group.description}</small></span></label>
          {/each}
   <p class="note">Lecture, recherche dans le projet, plan et questions restent disponibles. Le choix s’applique à la prochaine demande et conserve les autorisations de l’IDE.</p>
 </details>
      {/if}

      <form class="compose" onsubmit={submitTask}>
        {#if files.length}
   <div class="attachments">
     {#each files as file (file)}
       <span class="chip"><span>{file.name}</span><button type="button" aria-label={"Retirer " + file.name} onclick={() => { files = files.filter(item => item !== file); }}>×</button></span>
     {/each}
   </div>
        {/if}
        <textarea aria-label="Consigne pour l’agent" placeholder="Que veux-tu construire ?" rows="2" maxlength="30000" required bind:value={prompt} oninput={() => { ideMemory.draft = prompt; }}></textarea>
 <div class="composer-bar">
          <button type="button" class="icon-btn" aria-label="Joindre des fichiers" onclick={() => fileInput?.click()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
          <input type="file" multiple hidden bind:this={fileInput} onchange={addFiles}>
          <select aria-label="Mode de la demande" bind:value={mode}><option value="agent">Agent</option><option value="plan">Plan · lecture seule</option></select>
   <button type="button" class="ide-btn compact" onclick={openModels}>{modelButtonLabel(catalog)}</button>
   {#if groups.length}<button type="button" class="ide-btn compact" aria-controls="ide-tools-options" aria-expanded={toolsOpen} onclick={() => { toolsOpen = !toolsOpen; }}>{toolsLabel}</button>{/if}
          <span class="spacer"></span>
          <button type="button" class="icon-btn" aria-label="Arrêter la tâche" title="Arrêter la tâche" disabled={!canInterrupt} onclick={() => action("/api/queue", { action: "interrupt" })}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1"/></svg></button>
   <button type="submit" class="icon-btn send" aria-label="Envoyer à l’ordinateur" title="Envoyer à l’ordinateur" disabled={sending}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button>
        </div>
      </form>
    </section>
  {/if}
  <p class="status" role="status" aria-live="polite">{status}</p>
</dialog>

<style>
  dialog.france-ide {
    box-sizing: border-box; position: fixed; inset: 0; margin: auto; width: min(960px, 100vw); max-width: 100vw;
    height: var(--ios-viewport-height, 100dvh); max-height: var(--ios-viewport-height, 100dvh); padding: 0;
    background: var(--bg, #111); color: var(--text, #eee); border: 1px solid var(--border, #343436); border-radius: 18px;
    display: flex; flex-direction: column; overflow: hidden;
  }
  dialog.france-ide:not([open]) { display: none; }
  dialog.france-ide::backdrop { background: #0009; }
  dialog.france-ide.scanning { background: transparent; border-color: transparent; }
  dialog.france-ide.scanning::backdrop { background: transparent; }
  dialog.france-ide.scanning > :not(.scan-overlay) { display: none; }
  .scan-overlay { margin-top: auto; padding: 24px 20px calc(24px + env(safe-area-inset-bottom)); text-align: center; background: #000a; color: #fff; display: grid; gap: 12px; justify-items: center; }
  header { display: flex; align-items: center; gap: 12px; padding: 18px 20px; padding-top: max(18px, env(safe-area-inset-top)); border-bottom: 1px solid var(--border, #343436); flex-shrink: 0; }
  h2 { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -.3px; }
  .heading { min-width: 0; flex: 1; }
  .heading small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 3px; }
  small, .note { color: var(--muted, #9a9aa0); font-size: 12px; line-height: 1.6; }
  button, input, select, textarea { box-sizing: border-box; color: var(--text, #eee); font: inherit; }
  :global(dialog.france-ide :focus-visible) { outline: 2px solid var(--muted, #9a9aa0); outline-offset: 3px; }
  .ide-btn { min-height: 44px; border: 1px solid var(--border, #343436); border-radius: 10px; background: var(--surface, #18181a); padding: 9px 12px; cursor: pointer; font-size: 13px; }
  .ide-btn:disabled, .icon-btn:disabled { opacity: .35; cursor: default; }
  .ide-btn.primary { background: var(--text, #eee); color: var(--bg, #111); font-weight: 650; min-height: 46px; }
  .ide-btn.compact { padding: 9px 10px; max-width: 46vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ide-btn[aria-pressed="true"] { background: var(--hover, #2a2a2d); }
  .icon-btn { display: grid; place-items: center; width: 44px; min-height: 44px; flex: 0 0 44px; padding: 8px; border: 0; background: transparent; cursor: pointer; }
  .computer-icon { display: grid; place-items: center; width: 38px; height: 38px; background: var(--surface, #18181a); border: 1px solid var(--border, #343436); border-radius: 12px; }

  .connect { overflow: auto; padding: 36px 24px; flex: 1; }
  .hero { max-width: 400px; margin: 7vh auto 32px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 14px; }
  .symbol { display: grid; place-items: center; width: 64px; height: 64px; border: 1px solid var(--border, #343436); border-radius: 20px; background: var(--surface, #18181a); }
  .eyebrow { font-size: 10px; letter-spacing: 2px; color: var(--muted, #9a9aa0); margin-top: 12px; }
  h3 { font-size: 28px; letter-spacing: -1px; font-weight: 550; margin: 0; line-height: 1.2; }
  .hero p { color: var(--muted, #9a9aa0); font-size: 14px; line-height: 1.7; margin: 0; }
  .remembered { max-width: 400px; margin: 0 auto 20px; padding: 16px; display: grid; gap: 10px; border: 1px solid var(--border, #343436); border-radius: 14px; background: var(--surface, #18181a); }
  .remembered p { margin: 0; font-size: 13px; color: var(--muted, #9a9aa0); }
  .manual { max-width: 400px; margin: 0 auto; border-top: 1px solid var(--border, #343436); padding-top: 16px; color: var(--muted, #9a9aa0); }
  label { display: block; font-size: 12px; margin: 8px 0; }
  .manual input, .panel select, .compose select { display: block; width: 100%; font-size: 16px; margin: 6px 0 14px; padding: 12px; border: 1px solid var(--border, #343436); border-radius: 10px; background: var(--surface, #18181a); }

  .control { display: flex; flex-direction: column; min-height: 0; flex: 1; padding: 0 20px; }
  .remote-controls { display: flex; gap: 8px; padding: 10px 0 0; }
  .panel { max-height: 45vh; overflow: auto; margin-top: 10px; padding: 12px; border: 1px solid var(--border, #343436); border-radius: 12px; background: var(--surface, #18181a); }
  .panel > header { padding: 0 0 8px; border: 0; justify-content: space-between; }
  .panel details { margin: 8px 0; }
  .panel details .ide-btn { display: block; width: 100%; margin: 6px 0; text-align: left; }
  .history-entry { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; }
  .navigation { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-shrink: 0; padding: 8px 0; border-bottom: 1px solid var(--border, #343436); }
  [role="tablist"] { display: flex; gap: 2px; }
  [role="tab"] { border: 0; border-radius: 8px; background: transparent; color: var(--muted, #9a9aa0); padding: 10px; min-height: 44px; }
  [role="tab"][aria-selected="true"] { color: var(--text, #eee); background: var(--surface, #18181a); }
  .count { font-size: 11px; color: var(--muted, #9a9aa0); margin-left: 5px; }
  .disconnect { background: transparent; border: 0; color: var(--muted, #9a9aa0); font-size: 12px; padding: 12px 8px; }
  .scroll { flex: 1; min-height: 60px; overflow: auto; overscroll-behavior: contain; padding: 8px 0 16px; scrollbar-width: thin; }
  .entries { max-width: 720px; margin: 0 auto; }
  .entries[hidden] { display: none; }
  .entry { padding: 20px 0; font-size: 14px; line-height: 1.7; }
  .entry > strong { font-size: 11px; font-weight: 500; color: var(--muted, #9a9aa0); }
  .entry-user { margin: 16px 0 8px auto; padding: 12px 16px; max-width: 85%; width: fit-content; background: var(--surface, #18181a); border: 1px solid var(--border, #343436); border-radius: 18px 18px 4px 18px; }
  pre { font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0; }
  .message-content { overflow-wrap: anywhere; }
  .message-content :global(pre) { font-family: ui-monospace, monospace; font-size: 12px; overflow: auto; }
  .message-content :global(table) { display: block; overflow: auto; max-width: 100%; }
  .message-content :global(img) { max-width: 100%; }
  details.entry { padding: 12px; border: 1px solid var(--border, #343436); border-radius: 10px; margin: 8px 0; background: var(--surface, #18181a); }
  .empty { margin: 12vh auto; text-align: center; color: var(--muted, #9a9aa0); font-size: 14px; }
  .plan { padding: 12px; margin: 8px 0; border: 1px solid var(--border, #343436); border-radius: 12px; font-size: 12px; }
  .plan li { padding: 5px 0; list-style: none; }
  .pending { max-height: 32vh; overflow: auto; flex-shrink: 0; }
  .question { border: 1px solid var(--muted, #9a9aa0); border-radius: 14px; padding: 14px; margin: 8px 0; background: var(--surface, #18181a); font-size: 13px; }
  .choice { display: flex; align-items: center; gap: 8px; }
  .choice input { width: 20px; height: 20px; }
  .choice span { display: grid; }
  .queue, .tools { flex-shrink: 0; margin: 6px 0; font-size: 13px; color: var(--muted, #9a9aa0); }
  .queue summary, .tools summary { min-height: 36px; display: flex; align-items: center; }
  .queue-task p { margin: 6px 0; overflow-wrap: anywhere; }
  .presets { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
  .compose { flex-shrink: 0; padding-bottom: 8px; }
  .compose textarea, .question textarea { display: block; width: 100%; font-size: 16px; padding: 12px; border: 1px solid var(--border, #343436); border-radius: 12px; background: var(--surface, #18181a); resize: none; }
  .composer-bar { display: flex; align-items: center; gap: 4px; margin-top: 6px; flex-wrap: nowrap; overflow-x: auto; }
  .compose select { width: auto; margin: 0; padding: 10px 8px; font-size: 13px; flex: 0 0 auto; }
  .spacer { flex: 1; }
  .send { background: var(--text, #eee); color: var(--bg, #111); border-radius: 50%; }
  .attachments { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; }
  .chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 10px; border: 1px solid var(--border, #343436); border-radius: 999px; font-size: 12px; }
  .chip button { min-height: 32px; min-width: 32px; border: 0; background: transparent; }
  .status { margin: 0; padding: 8px 20px; padding-bottom: max(8px, env(safe-area-inset-bottom)); min-height: 1.4em; font-size: 12px; color: var(--muted, #9a9aa0); flex-shrink: 0; }
</style>
