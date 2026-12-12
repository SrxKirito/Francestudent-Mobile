<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import ChatPane from "./ChatPane.svelte";
  import IdeWorkFeed from "./IdeWorkFeed.svelte";
  import { advanceClock, describeWork, lastTurn, startClock, workItems } from "../lib/services/ide-work.ts";
  import type { ServerWork, WorkClock } from "../lib/services/ide-work.ts";
  import { ChatStore } from "../lib/stores/chat.svelte.ts";
  import type { ChatShell } from "../lib/stores/chat.svelte.ts";
  import { createIdeChatEngine, ideAgents } from "../lib/services/ide-chat-engine.ts";
  import { renderMarkdown } from "../lib/services/markdown.ts";
  import {
    FRANCE_IDE_PRESETS, REASONING_LABELS, activityTitle, checkAttachments, currentTask, entryText, ideMemory, messageAuthor, modelButtonLabel, modelGroups, planMark,
    readAttachments, splitEntries
  } from "../lib/services/france-ide.ts";
  import type { FranceIdeClient, IdeCatalog, IdeEntry, IdeSession } from "../lib/services/france-ide.ts";
  import type { IdeScanner } from "../lib/services/france-ide-scanner.ts";
  import { parseCommands } from "../lib/services/ide-commands.ts";
  import type { IdeCommand } from "../lib/services/ide-commands.ts";
  import { errorMessage } from "../lib/utils/errors.ts";
  import { PROVIDER_LOGOS } from "../lib/data/provider-logos.ts";
  import { agentLabel, providerMark } from "../lib/utils/agents.ts";

  let { client, scanner, onclose }: { client: FranceIdeClient; scanner: IdeScanner; onclose: () => void } = $props();

  interface Group { id: string; label: string; description?: string }
  interface Pending { id: string; kind?: string; question?: string; prefix?: string; options?: { id: string; label: string; description?: string }[]; multiple?: boolean; placeholder?: string }
  interface Task { id: string; status: string; prompt: string }
  interface Queue { enabled?: boolean; canSteer?: boolean; busy?: boolean; tasks?: Task[] }
  interface Plan { steps?: { step: string; status: string }[] }

  let dialog: HTMLDialogElement;

  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polling = false, reconnecting = false;
  let catalogAsked = false;
  let revision = "", idlePolls = 0, pollFailures = 0, reconnectFailures = 0, reconnectAfter = 0;

  let session = $state.raw<IdeSession | null>(null);
  let savedName = $state<string | null>(null);
  let status = $state("");
  let address = $state("");
  let pin = $state("");
  let manualOpen = $state(false);
  let pairing = $state(false);
  let scanning = $state(false);
  let scanButton: HTMLButtonElement | undefined = $state();
  let project = $state("Ton espace de travail, à distance");
  let messages = $state.raw<IdeEntry[]>([]);
  let activity = $state.raw<IdeEntry[]>([]);
  let plan = $state.raw<Plan | null>(null);
  let pending = $state.raw<Pending[]>([]);
  let queue = $state.raw<Queue>({});
  let commands = $state.raw<IdeCommand[]>([]);
  let groups = $state.raw<Group[]>([]);
  let groupsKey = "";
  let tab = $state<"chat" | "activity" | "settings">("chat");
  let menuOpen = $state(false);
  let menuButton: HTMLButtonElement | undefined = $state();
  // Travail de l'agent : entrées de la dernière demande et chronomètre mesuré par le téléphone.
  let turn = $state.raw<IdeEntry[]>([]);
  let clock = $state.raw<WorkClock | null>(null);
  let clockNow = $state(performance.now());
  let previousClock: WorkClock | null = null;
  let serverWork = $state.raw<ServerWork | null>(null);

  let mode = $state("agent");
  let selected = $state.raw<string[]>([...(ideMemory.selectedGroups ?? FRANCE_IDE_PRESETS.code)]);
  let answers = $state<Record<string, { text: string; picked: string[] }>>({});

  let catalog = $state.raw<IdeCatalog | null>(null);
  let modelBusy = $state(false);


  const tabs = ["chat", "activity", "settings"] as const;
  const TAB_LABELS = { chat: "Conversation", activity: "Activité", settings: "Réglages" } as const;
  const activeCount = $derived(queue.tasks?.filter(task => ["pending", "running", "steering"].includes(task.status)).length ?? 0);
  const canInterrupt = $derived(Boolean(queue.busy || queue.canSteer || queue.tasks?.some(task => task.status === "running")));
  const toolsLabel = $derived(`Outils · ${selected.length}`);
  // Messages envoyés depuis le téléphone pendant que l'agent travaille : ils attendent leur tour dans la file de l'ordinateur.
  const queuedTasks = $derived((queue.tasks ?? []).filter(task => task.status === "pending"));
  const currentStep = $derived(plan?.steps?.find(step => step.status === "in_progress")?.step ?? currentTask(messages));
  const workActive = $derived(serverWork ? Boolean(serverWork.work.active) || canInterrupt : canInterrupt || (clock !== null && clock.endedAt === null));
  const workList = $derived(workItems(turn, workActive));
  const work = $derived(describeWork({ clock, now: clockNow, active: workActive, turn, items: workList, server: serverWork }));

  // Conversation : mêmes composants que le chat France Student (ChatPane), alimentés par l'agent de l'ordinateur.
  const engine = createIdeChatEngine({
    submit: sendToComputer,
    interrupt: async () => { await action("/api/queue", { action: "interrupt" }); },
    selectModel: id => pickModel(id)
  }, () => { chat.live = engine.live(); });
  const shell: ChatShell = {
    ready: true,
    get agents() { return ideAgents(catalog); },
    menuToggle: () => { void toggleMenu(!menuOpen); },
    open: () => {},
    conversations: { projectId: null, currentId: null }
  };
  const chat = new ChatStore(shell);
  chat.variant = "ide";
  chat.connect(engine);
  $effect(() => {
    const next = { title: project, entries: messages, busy: canInterrupt, agentId: catalog?.modelId ?? null };
    untrack(() => engine.update(next));
  });
  // Chronomètre : démarre à l'envoi (ou dès que l'ordinateur est vu au travail), s'arrête quand il est libre.
  $effect(() => {
    const busy = canInterrupt, current = clockNow;
    untrack(() => {
      if (busy && (!clock || clock.endedAt !== null)) clock = startClock(performance.now());
      else if (!busy && clock && clock.endedAt === null && current - clock.startedAt > 4000) clock = { ...clock, endedAt: current };
    });
  });
  $effect(() => {
    if (!workActive) return;
    const id = setInterval(() => { clockNow = performance.now(); }, 1000);
    return () => clearInterval(id);
  });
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
      chat.disconnect();
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      if (scanning) void scanner.cancel();
    };
  });

  // Pendant le scan, la caméra est dessinée DERRIÈRE la fenêtre : toute la page (pas seulement la boîte) doit être transparente.
  $effect(() => {
    const on = scanning;
    document.documentElement.classList.toggle("ide-scanning", on);
    return () => document.documentElement.classList.remove("ide-scanning");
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
    messages = []; activity = []; plan = null; pending = []; queue = {}; commands = []; groups = []; turn = []; clock = null; serverWork = null;
    project = "Ton agent sur l’ordinateur";
    catalog = null; catalogAsked = false; settingsMenu = null;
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

    const split = splitEntries(data);
    messages = split.messages;
    activity = split.activity;
    turn = lastTurn(data);
    serverWork = data.work && typeof data.work === "object" ? { work: data.work, at: performance.now() } : null;
    if (clock) clock = advanceClock(clock, turn, performance.now());
    plan = data.plan?.steps?.length ? data.plan : null;
    pending = Array.isArray(data.pending) ? data.pending : [];
    queue = data.queue ?? {};
    commands = parseCommands(data.commands);
    const key = JSON.stringify(data.toolGroups || []);
    if (key !== groupsKey) {
      groupsKey = key;
      groups = Array.isArray(data.toolGroups) ? data.toolGroups : [];
      selected = selected.filter(id => groups.some(group => group.id === id));
      ideMemory.selectedGroups = [...selected];
    }
    if (!catalogAsked) { catalogAsked = true; void loadCatalog().catch(() => { catalogAsked = false; }); }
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
    session = opened; address = ""; pin = ""; reset(); selected = [...FRANCE_IDE_PRESETS.code];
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
    } catch (error) {
      // Échec après un scan (« Connexion à l’ordinateur impossible », caméra refusée…) : retour sur l’écran du scanner, prêt à rescanner.
      status = errorMessage(error);
      manualOpen = false; address = ""; pin = "";
      void tick().then(() => scanButton?.focus());
    }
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
    ideMemory.draft = ""; ideMemory.selectedGroups = null;
    expire();
    status = "Appareil déconnecté. Son accès a été révoqué.";
  }

  // ── Modèle et réflexion ───────────────────────────────────────────────────────────────────────────────────────────
  async function loadCatalog() { catalog = await ide({ action: "catalog" }); }

  async function pickModel(id: number | string) {
    modelBusy = true;
    try { await ide({ action: "model", id }); await loadCatalog(); status = "Modèle modifié sur l’ordinateur."; }
    catch (error) { status = errorMessage(error); chat.toast(status, true); await loadCatalog().catch(() => {}); }
    finally { modelBusy = false; }
  }
  // Sélecteurs des réglages : même présentation que l'onglet Paramètres (bouton avec logo + liste qui se déplie).
  type SettingsMenu = "model" | "reasoning" | "mode";
  const MODES = [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan · lecture seule" }] as const;
  const REASONING_ORDER = Object.keys(REASONING_LABELS);
  let settingsMenu = $state<SettingsMenu | null>(null);
  const withProvider = (model: NonNullable<IdeCatalog["models"]>[number]) => ({ id: model.id, name: model.name, provider: model.provider ?? "" });
  const currentModel = $derived.by(() => {
    const found = (catalog?.models ?? []).find(model => String(model.id) === String(catalog?.modelId));
    return found ? withProvider(found) : null;
  });
  const modelProviders = $derived.by(() => {
    const groups = new Map<string, ReturnType<typeof withProvider>[]>();
    for (const model of catalog?.models ?? []) {
      const key = String(model.provider || "Autres");
      groups.set(key, [...(groups.get(key) ?? []), withProvider(model)]);
    }
    return [...groups];
  });
  const reasoningLevel = $derived(catalog?.reasoning?.level ?? "");
  const modeLabel = $derived(MODES.find(option => option.value === mode)?.label ?? "Agent");
  const reasoningStrength = (level: string) => Math.max(0, REASONING_ORDER.indexOf(level));
  const focusSetting = (id: SettingsMenu) => document.getElementById("ide-" + id + "-button")?.focus();

  async function toggleSettingsMenu(id: SettingsMenu) {
    if (settingsMenu === id) { settingsMenu = null; return; }
    settingsMenu = id;
    await tick();
    const list = document.getElementById("ide-" + id + "-menu");
    (list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>(".model-option"))?.focus();
  }
  function onDocumentClick(event: MouseEvent) {
    if (settingsMenu && !(event.target as Element | null)?.closest(".default-model-field")) settingsMenu = null;
  }
  async function changeModel(id: number | string) { settingsMenu = null; focusSetting("model"); await pickModel(id); }
  function changeMode(value: string) { mode = value; settingsMenu = null; focusSetting("mode"); }
  async function changeReasoning(level: string) {
    settingsMenu = null; focusSetting("reasoning");
    modelBusy = true;
    try { await ide({ action: "reasoning", modelId: catalog?.modelId, level }); await loadCatalog(); status = "Réflexion enregistrée sur le compte."; }
    catch (error) { status = errorMessage(error); await loadCatalog().catch(() => {}); }
    finally { modelBusy = false; }
  }

  // ── Saisie ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  function answer(item: Pending, value: unknown) { return action("/api/prompt", { id: item.id, answer: value }); }
  /** Valider / Refuser : les deux boutons sont bloqués pendant l'envoi, pour ne répondre qu'une fois. */
  let answering = $state<string | null>(null);
  async function decide(item: Pending, value: unknown) {
    if (answering) return;
    answering = item.id;
    try { await answer(item, value); } finally { answering = null; }
  }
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

  async function sendToComputer(text: string, sent: File[]): Promise<boolean> {
    try {
      previousClock = clock;
      const attachments = await readAttachments(sent);
      if (!workActive) clock = startClock(performance.now());
      const ok = await action("/api/tasks", { prompt: text, mode, attachments, ...(groups.length ? { toolGroups: [...selected] } : {}) });
      if (!ok) { chat.toast(status, true); clock = previousClock; }
      return ok;
    } catch (error) { status = errorMessage(error); chat.toast(status, true); clock = previousClock; return false; }
  }

  // Menu latéral (les 3 barres) : Conversation, Activité, Réglages.
  async function toggleMenu(open: boolean) {
    menuOpen = open;
    await tick();
    if (open) document.querySelector<HTMLElement>("#ide-menu .drawer-item")?.focus();
    else menuButton?.focus();
  }
  function openTab(name: typeof tabs[number]) { tab = name; void toggleMenu(false); }
  // Échap ferme d'abord le menu, puis la fenêtre.
  function cancel(event: Event) {
    if (settingsMenu) { event.preventDefault(); settingsMenu = null; return; }
    if (menuOpen) { event.preventDefault(); void toggleMenu(false); }
  }
</script>

<svelte:document onclick={onDocumentClick} />

{#snippet caret()}
  <span class="model-caret" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></span>
{/snippet}

{#snippet check()}
  <span class="model-check" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg></span>
{/snippet}

{#snippet reasoningIcon(level: number)}
  <span class="reasoning-icon" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      {#if level === 0}
        <path d="M5 10h10" />
      {:else}
        {#each [4, 6, 8, 11, 14] as height, index (height)}
   <path d={"M" + (4 + index * 3) + " 17v-" + height} opacity={index < level ? 1 : 0.28} />
        {/each}
      {/if}
    </svg>
  </span>
{/snippet}

<dialog bind:this={dialog} class="france-ide" class:scanning aria-labelledby="ide-title" oncancel={cancel} onclose={() => onclose()}>
  {#if scanning}
    <div class="scan-overlay">
      <p>Place le QR code affiché par FS-CLI dans le cadre.</p>
      <button type="button" class="ide-btn" onclick={cancelScan}>Annuler le scan</button>
    </div>
  {/if}
  <header>
    {#if session}
      <button type="button" class="icon-btn" bind:this={menuButton} aria-label="Menu France IDE" aria-controls="ide-menu" aria-expanded={menuOpen} onclick={() => toggleMenu(!menuOpen)}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
    {:else}
    <span class="computer-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></svg></span>
    {/if}
    <div class="heading"><h2 id="ide-title">France IDE</h2><small>{project}</small></div>
    <button type="button" class="icon-btn" aria-label="Fermer" onclick={() => dialog.close()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button>
  </header>

  {#if session}
    <div class="drawer-layer" class:open={menuOpen} inert={!menuOpen}>
      <button type="button" class="drawer-scrim" tabindex="-1" aria-label="Fermer le menu" onclick={() => toggleMenu(false)}></button>
      <nav id="ide-menu" class="drawer" aria-label="Menu France IDE">
        <div class="drawer-head"><strong>France IDE</strong><small>{project}</small></div>
        {#each tabs as name (name)}
   <button type="button" class="drawer-item" aria-current={tab === name ? "page" : undefined} onclick={() => openTab(name)}>{TAB_LABELS[name]}{#if name === "settings" && activeCount}<span class="count">{activeCount}</span>{/if}</button>
        {/each}
        <button type="button" class="drawer-item drawer-close" onclick={() => dialog.close()}>Fermer France IDE</button>
      </nav>
    </div>
  {/if}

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
 {#if scanner.supported}<button type="button" class="ide-btn primary" bind:this={scanButton} disabled={scanning || pairing} onclick={scanQr}>Scanner le QR code</button>{/if}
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


      <div id="ide-chat-panel" role="region" aria-label="Conversation" class="chat-tab" hidden={tab !== "chat"}>
   {#if currentStep && workActive}
     <p class="current-step" role="status">{planMark("in_progress")} {currentStep}</p>
   {/if}
        {#snippet pendingPopup()}{#if pending.length}
 <div class="pending popup" role="alert" aria-live="assertive">
          {#each pending as item (item.id)}
            <form class="question" onsubmit={event => event.preventDefault()}>
       <p>{item.question || item.prefix || "Confirmation demandée"}</p>
              {#if item.question && item.prefix}<pre>{item.prefix}</pre>{/if}
              {#if item.kind === "confirm" || item.kind === "command"}
         <button type="button" class="ide-btn" disabled={answering === item.id} onclick={() => void decide(item, "o")}>Valider</button>
         <button type="button" class="ide-btn" disabled={answering === item.id} onclick={() => void decide(item, "n")}>Refuser</button>
       {:else if item.kind === "info"}
         <p class="note">Réponds sur l’ordinateur, ou tape /telephone autoriser dans FS-CLI pour valider depuis ce téléphone (/telephone autoriser tout pour les actions dangereuses).</p>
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
  
 {/if}{/snippet}
 {#if workList.length || workActive}<IdeWorkFeed items={workList} headline={work.headline} meta={work.meta} active={workActive} />{/if}
        {#if queuedTasks.length}
          <ul class="queued" aria-label="Messages en file d’attente">
     {#each queuedTasks as task (task.id)}
       <li><span title={task.prompt}>En file d’attente · {task.prompt}</span><button type="button" aria-label="Retirer de la file d’attente" onclick={() => action("/api/queue", { action: "remove", id: task.id })}>×</button></li>
     {/each}
          </ul>
        {/if}
        <div class="ide-chat"><ChatPane {chat} {commands} aboveComposer={pendingPopup} /></div>
      </div>

      <div id="ide-activity-panel" role="region" aria-label="Activité" class="scroll" hidden={tab !== "activity"}>
        <div class="entries">
     {#each activity as entry, index (index)}
       <details class="entry entry-{entry.type}"><summary>{activityTitle(entry)}</summary><div class="message-content"><pre>{entryText(entry)}</pre></div></details>
            {/each}
        </div>
      </div>

      <div id="ide-settings-panel" role="region" aria-label="Réglages" class="scroll settings" hidden={tab !== "settings"}>
 <section class="settings-block" aria-labelledby="ide-model-title">
          <h3 class="settings-section-title" id="ide-model-title">Modèle et réflexion</h3>
          {#if catalog}
     <p class="note">Modèle utilisé par l’agent sur l’ordinateur.</p>
            <div class="settings-field default-model-field">
       <button id="ide-model-button" class="model-button default-model-button" type="button" aria-haspopup="listbox" aria-controls="ide-model-menu" aria-expanded={settingsMenu === "model" ? "true" : "false"} aria-labelledby="ide-model-title ide-model-label" disabled={modelBusy || catalog.busy} onclick={() => void toggleSettingsMenu("model")}>
         <span class="model-logo" aria-hidden="true">{@html providerMark(currentModel, PROVIDER_LOGOS)}</span>
         <span class="model-name"><span id="ide-model-label" class="model-title">{currentModel ? agentLabel(currentModel) : "Modèle"}</span></span>
         {@render caret()}
       </button>
       <div id="ide-model-menu" class="popover model-menu default-model-menu" class:hidden={settingsMenu !== "model"} role="listbox" aria-labelledby="ide-model-title">
  {#each modelProviders as [provider, list] (provider)}
    <div class="menu-label">{provider}</div>
    {#each list as model (model.id)}
      {@const picked = String(model.id) === String(catalog.modelId)}
      <button type="button" class="model-option" role="option" data-id={String(model.id)} aria-selected={picked ? "true" : "false"} onclick={() => void changeModel(model.id)}>
 <span class="model-logo" aria-hidden="true">{@html providerMark(model, PROVIDER_LOGOS)}</span>
        <span class="model-option-text"><span class="model-option-name">{agentLabel(model)}</span></span>
        {#if picked}{@render check()}{/if}
      </button>
    {/each}
  {/each}
       </div>
     </div>
     {#if catalog.reasoning?.levels?.length}
       <div class="setting-row">
  <div><span id="ide-reasoning-title"><strong>Niveau de réflexion</strong></span><p class="note">Enregistré sur le compte France Student.</p></div>
  <div class="settings-field default-model-field">
    <button id="ide-reasoning-button" class="model-button default-model-button" type="button" aria-haspopup="listbox" aria-controls="ide-reasoning-menu" aria-expanded={settingsMenu === "reasoning" ? "true" : "false"} aria-labelledby="ide-reasoning-title ide-reasoning-label" disabled={modelBusy || catalog.busy} onclick={() => void toggleSettingsMenu("reasoning")}>
      {@render reasoningIcon(reasoningStrength(reasoningLevel))}<span class="model-name"><span id="ide-reasoning-label" class="model-title">{REASONING_LABELS[reasoningLevel] ?? (reasoningLevel || "Réflexion")}</span></span>{@render caret()}
    </button>
    <div id="ide-reasoning-menu" class="popover model-menu default-model-menu" class:hidden={settingsMenu !== "reasoning"} role="listbox" aria-labelledby="ide-reasoning-title">
      {#each catalog.reasoning.levels as level (level)}
        <button type="button" class="model-option" role="option" data-reasoning={level} aria-selected={level === reasoningLevel ? "true" : "false"} onclick={() => void changeReasoning(level)}>{@render reasoningIcon(reasoningStrength(level))}<span>{REASONING_LABELS[level] ?? level}</span>{#if level === reasoningLevel}{@render check()}{/if}</button>
      {/each}
    </div>
         </div>
       </div>
     {/if}
          {:else}<p class="note">Chargement…</p>{/if}
        </section>
        <section class="settings-block" aria-labelledby="ide-mode-title">
   <div class="setting-row">
     <div><span id="ide-mode-title"><strong>Mode de la demande</strong></span><p class="note">Plan : l’agent lit et propose, sans rien modifier.</p></div>
            <div class="settings-field default-model-field">
       <button id="ide-mode-button" class="model-button default-model-button" type="button" aria-haspopup="listbox" aria-controls="ide-mode-menu" aria-expanded={settingsMenu === "mode" ? "true" : "false"} aria-labelledby="ide-mode-title ide-mode-label" onclick={() => void toggleSettingsMenu("mode")}>
         <span class="model-name"><span id="ide-mode-label" class="model-title">{modeLabel}</span></span>{@render caret()}
</button>
       <div id="ide-mode-menu" class="popover model-menu default-model-menu" class:hidden={settingsMenu !== "mode"} role="listbox" aria-labelledby="ide-mode-title">
  {#each MODES as option (option.value)}
    <button type="button" class="model-option" role="option" data-value={option.value} aria-selected={option.value === mode ? "true" : "false"} onclick={() => changeMode(option.value)}><span>{option.label}</span>{#if option.value === mode}{@render check()}{/if}</button>
  {/each}
       </div>
     </div>
   </div>
        </section>
        {#if groups.length}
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
  
 <section class="danger-zone" aria-label="Connexion à l’ordinateur">
   <p class="note">Retire l’accès de ce téléphone sur l’ordinateur. Pour revenir, il faudra scanner un nouveau QR code.</p>
   <button type="button" class="disconnect" onclick={disconnect}>Déconnecter cet ordinateur</button>
 </section>
      </div>
    </section>
  {/if}
  <p class="status" role="status" aria-live="polite">{status}</p>
</dialog>

<style>
  dialog.france-ide {
    box-sizing: border-box; position: fixed; inset: var(--ios-viewport-top, 0px) 0 auto 0; margin: 0 auto; width: min(960px, 100vw); max-width: 100vw;
    height: var(--ios-viewport-height, 100dvh); max-height: var(--ios-viewport-height, 100dvh); padding: 0;
    background: var(--bg, #111); color: var(--text, #eee); border: 0; border-radius: 0;
    display: flex; flex-direction: column; overflow: hidden;
  }
  dialog.france-ide:not([open]) { display: none; }
  @media (min-width: 961px) { dialog.france-ide { border-inline: 1px solid var(--border, #343436); } }
  dialog.france-ide::backdrop { background: #0009; }
  dialog.france-ide.scanning { background: transparent; border-color: transparent; }
  dialog.france-ide.scanning::backdrop { background: transparent; }
  dialog.france-ide.scanning > :not(.scan-overlay) { display: none; }
  :global(html.ide-scanning), :global(html.ide-scanning body), :global(html.ide-scanning #app) { background: transparent !important; }
  :global(html.ide-scanning body) { visibility: hidden; }
  dialog.france-ide.scanning { visibility: visible; }
  .scan-overlay { margin-top: auto; padding: 24px 20px calc(24px + env(safe-area-inset-bottom)); text-align: center; background: #000a; color: #fff; display: grid; gap: 12px; justify-items: center; }
  header { display: flex; align-items: center; gap: 12px; padding: 10px 12px; padding-top: max(10px, env(safe-area-inset-top)); border-bottom: 1px solid var(--border, #343436); flex-shrink: 0; }
  h2 { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -.3px; }
  .heading { min-width: 0; flex: 1; }
  .heading small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 3px; }
  small, .note { color: var(--muted, #9a9aa0); font-size: 12px; line-height: 1.6; }
  button, input, textarea { box-sizing: border-box; color: var(--text, #eee); font: inherit; }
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
  .manual input { display: block; width: 100%; font-size: 16px; margin: 6px 0 14px; padding: 12px; border: 1px solid var(--border, #343436); border-radius: 10px; background: var(--surface, #18181a); }

  .control { display: flex; flex-direction: column; min-height: 0; flex: 1; padding: 0; }
  .count { font-size: 11px; color: var(--muted, #9a9aa0); margin-left: 5px; }
  .danger-zone { margin-top: 8px; padding-top: 16px; border-top: 1px solid var(--border, #343436); display: grid; gap: 10px; }
  .danger-zone .note { margin: 0; }
  .disconnect { display: block; width: 100%; min-height: 50px; padding: 12px 16px; border: 1px solid #e5484d; border-radius: 12px; background: color-mix(in srgb, #e5484d 16%, transparent); color: #ff6369; font-size: 15px; font-weight: 650; cursor: pointer; }
  .disconnect:active { background: color-mix(in srgb, #e5484d 28%, transparent); }
  .scroll { flex: 1; min-height: 60px; overflow: auto; overscroll-behavior: contain; padding: 8px 20px 16px; scrollbar-width: thin; }
  .entries { max-width: 720px; margin: 0 auto; }
  .chat-tab { display: flex; flex-direction: column; flex: 1; min-height: 0; }
  .chat-tab[hidden], .scroll[hidden] { display: none; }
  /* Popup de validation : collée juste au-dessus de la barre de saisie, jamais derrière elle. */
  .pending.popup { margin: 0 12px 8px; max-height: 40vh; animation: popup-in .18s ease-out; }
  .pending.popup .question { margin: 0; border-color: var(--brand, #4c8dff); box-shadow: 0 -8px 24px #0006; }
  .pending.popup .question > p:first-child { margin-top: 0; font-weight: 650; }
  .pending.popup .question .ide-btn { min-height: 44px; min-width: 112px; margin: 6px 8px 0 0; }
  @keyframes popup-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .pending.popup { animation: none; } }
  .ide-chat { position: relative; flex: 1; min-height: 0; }
  /* La marge basse de l'écran est gérée par la ligne d'état : pas de double espace sous la saisie. */
  .ide-chat :global(.composer) { padding-bottom: 4px; }
  /* Le sélecteur de modèles se place juste sous « Ordinateur connecté » : la marge de l'encoche est déjà comptée par l'en-tête de la fenêtre. */
  .ide-chat :global(.chat-pane > .topbar) { padding-top: 6px !important; padding-bottom: 2px; }

  /* Menu latéral des vues (Conversation, Activité, Réglages). */
  .drawer-layer { position: absolute; inset: 0; z-index: 40; pointer-events: none; }
  .drawer-layer.open { pointer-events: auto; }
  .drawer-scrim { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; border: 0; background: #0008; opacity: 0; transition: opacity .2s ease; }
  .drawer-layer.open .drawer-scrim { opacity: 1; }
  .drawer {
    position: absolute; inset: 0 auto 0 0; box-sizing: border-box; width: min(300px, 82vw); display: flex; flex-direction: column; gap: 4px; overflow-y: auto;
    padding: max(16px, env(safe-area-inset-top)) 12px max(14px, var(--fs-safe-bottom, 0px)); background: var(--bg, #111); border-right: 1px solid var(--border, #343436);
    transform: translateX(-100%); transition: transform .22s ease;
  }
  .drawer-layer.open .drawer { transform: none; }
  .drawer-head { display: grid; gap: 3px; min-width: 0; padding: 4px 10px 14px; }
  .drawer-head small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .drawer-item { display: flex; align-items: center; justify-content: space-between; min-height: 48px; padding: 0 12px; border: 0; border-radius: 10px; background: transparent; text-align: left; font-size: 15px; cursor: pointer; }
  .drawer-item[aria-current="page"] { background: var(--surface, #18181a); }
  .drawer-close { margin-top: auto; color: var(--muted, #9a9aa0); }
  @media (prefers-reduced-motion: reduce) { .drawer, .drawer-scrim { transition: none; } }
  .settings { display: grid; gap: 8px; align-content: start; }
  .settings h3.settings-section-title { margin: 8px 0 2px; font-size: 16px; font-weight: 650; letter-spacing: -.2px; line-height: 1.3; }
  .settings-block .note { margin: 4px 0 8px; }
  .settings-field { position: relative; }
  .setting-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin: 16px 0 8px; }
  .setting-row .note { margin: 4px 0 0; }
  .setting-row .settings-field { width: min(48%, 260px); min-width: 0; flex: none; }
  @media (max-width: 480px) { .setting-row { align-items: stretch; flex-direction: column; gap: 8px; } .setting-row .settings-field { width: 100%; max-width: none; } }
  .reasoning-icon { display: inline-grid; flex: none; place-items: center; color: var(--brand, currentColor); }
  :global(#ide-reasoning-menu [aria-selected="true"]::after) { content: none; }
  .entry { padding: 20px 0; font-size: 14px; line-height: 1.7; }
  .entry-user { margin: 16px 0 8px auto; padding: 12px 16px; max-width: 85%; width: fit-content; background: var(--surface, #18181a); border: 1px solid var(--border, #343436); border-radius: 18px 18px 4px 18px; }
  pre { font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0; }
  .message-content { overflow-wrap: anywhere; }
  .message-content :global(pre) { font-family: ui-monospace, monospace; font-size: 12px; overflow: auto; }
  .message-content :global(table) { display: block; overflow: auto; max-width: 100%; }
  .message-content :global(img) { max-width: 100%; }
  details.entry { padding: 12px; border: 1px solid var(--border, #343436); border-radius: 10px; margin: 8px 0; background: var(--surface, #18181a); }
  .empty { margin: 12vh auto; text-align: center; color: var(--muted, #9a9aa0); font-size: 14px; }
  .current-step { flex-shrink: 0; margin: 8px 20px 0; padding: 8px 12px; border: 1px solid var(--border, #343436); border-radius: 12px; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
  .queued { flex-shrink: 0; list-style: none; margin: 6px 20px 0; padding: 0; display: grid; gap: 6px; max-height: 22vh; overflow: auto; }
  .queued li { display: flex; align-items: center; gap: 8px; padding: 2px 4px 2px 12px; border: 1px dashed var(--border, #343436); border-radius: 12px; font-size: 13px; color: var(--muted, #9a9aa0); }
  .queued span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .queued button { flex: 0 0 40px; min-height: 40px; border: 0; background: transparent; font-size: 20px; cursor: pointer; }
  .pending { max-height: 32vh; overflow: auto; flex-shrink: 0; }
  .question { border: 1px solid var(--muted, #9a9aa0); border-radius: 14px; padding: 14px; margin: 8px 0; background: var(--surface, #18181a); font-size: 13px; }
  .choice { display: flex; align-items: center; gap: 8px; }
  .choice input { width: 20px; height: 20px; }
  .choice span { display: grid; }
  .queue, .tools { flex-shrink: 0; margin: 6px 0; font-size: 13px; color: var(--muted, #9a9aa0); }
  .queue summary, .tools summary { min-height: 36px; display: flex; align-items: center; }
  .queue-task p { margin: 6px 0; overflow-wrap: anywhere; }
  .presets { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
  .question textarea { display: block; width: 100%; font-size: 16px; padding: 12px; border: 1px solid var(--border, #343436); border-radius: 12px; background: var(--surface, #18181a); resize: none; }
  .status { margin: 0; padding: 4px 20px; padding-bottom: max(8px, var(--fs-safe-bottom, 0px)); min-height: 1.4em; font-size: 12px; color: var(--muted, #9a9aa0); flex-shrink: 0; }
</style>
