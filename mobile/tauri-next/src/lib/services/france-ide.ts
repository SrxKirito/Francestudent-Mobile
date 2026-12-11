// France IDE : liaison avec l'ordinateur où tourne FS-CLI (`/telephone`).
// Même protocole que l'écran Capacitor (`www/js/ide-link.js`) : l'adresse HTTPS du tunnel, un jeton Bearer gardé en mémoire,
// et, si l'utilisateur le permet, une association durable chiffrée dans le coffre du téléphone (reconnexion automatique).
// Toutes les requêtes passent par Rust (commande `ide_link_request`) : pas d'en-tête Origin, pas de CORS.
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../utils/errors.ts";

export interface IdeHttpRequest { url: string; method: "GET" | "POST"; token?: string; body?: string; timeoutMs?: number }
export interface IdeHttpResponse { status: number; body: string }
export type IdeTransport = (request: IdeHttpRequest) => Promise<IdeHttpResponse>;
export interface IdeVault { read(): Promise<string | null>; write(value: string): Promise<void>; delete(): Promise<void> }

export const nativeIdeTransport: IdeTransport = request => invoke<IdeHttpResponse>("ide_link_request", { request });
export const nativeIdeVault: IdeVault = {
  read: () => invoke<string | null>("ide_link_vault_read"),
  write: value => invoke<void>("ide_link_vault_write", { value }),
  delete: () => invoke<void>("ide_link_vault_delete")
};

export class IdeLinkError extends Error {
  status?: number;
  revoked?: boolean;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "IdeLinkError";
    if (status !== undefined) this.status = status;
  }
}

export interface IdeSession { origin: string; token: string; remembered: boolean; rememberWarning: string }
export interface IdeAddress { origin: string; ticket: string | null }

export const IDE_RELAY = "https://ntfy.sh";
const DISCOVERY_AAD = "frst-ide-link-discovery-v1";
const KEY_43 = /^[A-Za-z0-9_-]{43}$/;
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const FRANCE_IDE_PRESETS: Record<string, string[]> = { code: ["files", "terminal", "skills"], explore: ["web", "skills"] };

/** Brouillon et groupes d'outils : gardés en mémoire quand le panneau se ferme, jamais sur disque. */
export const ideMemory: { draft: string; selectedGroups: string[] | null } = { draft: "", selectedGroups: null };

/** Adresse HTTPS publique du tunnel, avec ou sans billet d'association (`#ide-link=…`). */
export function parseIdeAddress(value: string): IdeAddress {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new IdeLinkError("Utilise le QR code ou l’adresse HTTPS IDE Link affichée sur ton ordinateur."); }
  const publicHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i.test(url.hostname)
    && !/(?:\.(?:localhost|local|localdomain|internal|lan|home|invalid|test)$|\.trycloudflare\.com\.)/i.test(url.hostname);
  if (url.protocol !== "https:" || !publicHost || url.port || url.username || url.password || url.search || url.pathname !== "/") {
    throw new IdeLinkError("Utilise le QR code ou l’adresse HTTPS IDE Link affichée sur ton ordinateur.");
  }
  const fragment = new URLSearchParams(url.hash.slice(1));
  const ticket = fragment.get("ide-link");
  if (url.hash && (!ticket || !KEY_43.test(ticket) || [...fragment.keys()].some(key => key !== "ide-link"))) throw new IdeLinkError("QR code IDE Link invalide.");
  return { origin: url.origin, ticket };
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new IdeLinkError("Réponse de l’ordinateur illisible."); }
}

async function send(transport: IdeTransport, request: IdeHttpRequest): Promise<IdeHttpResponse> {
  try { return await transport(request); }
  catch (error) { throw new IdeLinkError(errorMessage(error) || "Connexion à l’ordinateur impossible."); }
}

/** Appel authentifié d'une route `/api/*` de FS-CLI (toujours en POST, corps JSON). */
export async function ideCall(transport: IdeTransport, session: { origin: string; token: string }, route: string, data: unknown = {}): Promise<any> {
  const response = await send(transport, { url: session.origin + route, method: "POST", token: session.token, body: JSON.stringify(data), timeoutMs: 15000 });
  const result: any = response.body ? parseJson(response.body) : {};
  if (response.status < 200 || response.status >= 300) throw new IdeLinkError(result?.error || `Connexion à l’ordinateur impossible (réponse ${response.status}).`, response.status);
  return result;
}

// ── Association mémorisée ────────────────────────────────────────────────────────────────────────────────────────────

export interface RememberedLink { v: 1; relay: string; id: string; discoveryKey: string; credential: string; name: string; lastSeq: number }

function bytesFromBase64Url(value: unknown): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new IdeLinkError("Donnée d’association invalide.");
  const base = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base + "=".repeat((4 - base.length % 4) % 4)), char => char.charCodeAt(0));
}
function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function validRememberedLink(value: any): RememberedLink {
  if (!value || value.v !== 1 || value.relay !== IDE_RELAY || ![value.id, value.discoveryKey, value.credential].every(key => typeof key === "string" && KEY_43.test(key))) {
    throw new IdeLinkError("L’association mémorisée est invalide. Scanne un nouveau QR code.");
  }
  return { v: 1, relay: IDE_RELAY, id: value.id, discoveryKey: value.discoveryKey, credential: value.credential, name: String(value.name || "Ordinateur").slice(0, 80), lastSeq: Number.isSafeInteger(value.lastSeq) && value.lastSeq >= 0 ? value.lastSeq : 0 };
}

export interface RememberedDeps { transport: IdeTransport; vault: IdeVault; subtle?: SubtleCrypto | undefined; random?: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>; now?: () => number }
export interface RememberedLinks {
  readonly current: RememberedLink | null;
  readonly available: boolean;
  save(value: unknown, options?: { guard?: () => boolean; resume?: boolean }): Promise<RememberedLink>;
  load(): Promise<RememberedLink | null>;
  forget(): Promise<void>;
  resume(saved: RememberedLink, options?: { canceled?: () => boolean }): Promise<{ origin: string; token: string; remembered: true }>;
}

export function createRememberedLinks(deps: RememberedDeps): RememberedLinks {
  const subtle = deps.subtle ?? globalThis.crypto?.subtle;
  const now = deps.now ?? (() => new Date().getTime());
  const random = deps.random ?? (bytes => crypto.getRandomValues(bytes));
  let remembered: RememberedLink | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let epoch = 0;
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => { const operation = queue.then(work); queue = operation.catch(() => {}); return operation; };

  async function fetchText(url: string, method: "GET" | "POST" = "GET", body?: unknown): Promise<string> {
    const request: IdeHttpRequest = { url, method, timeoutMs: 10000 };
    if (body !== undefined) request.body = JSON.stringify(body);
    const response = await send(deps.transport, request);
    if (response.status < 200 || response.status >= 300) throw new IdeLinkError("Le service de découverte ou l’ordinateur est momentanément indisponible.");
    if (response.body.length > 65536) throw new IdeLinkError("Réponse de découverte trop volumineuse.");
    return response.body;
  }
  async function hmac(credential: string, purpose: string, proof: unknown) {
    const key = await subtle!.importKey("raw", bytesFromBase64Url(credential), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    return { key, data: new TextEncoder().encode(purpose + ":" + JSON.stringify(proof)) };
  }

  const links: RememberedLinks = {
    get current() { return remembered; },
    get available() { return Boolean(subtle); },
    save(value, { guard = () => true, resume = false } = {}) {
      if (!resume) epoch++;
      const normalized = validRememberedLink(value);
      return enqueue(async () => {
        if (!guard()) throw new IdeLinkError("Reconnexion annulée.");
 await deps.vault.write(JSON.stringify(normalized));
        remembered = normalized;
        return normalized;
      });
    },
    load() {
      const start = epoch;
      return enqueue(async () => {
        if (start !== epoch) return null;
        const value = await deps.vault.read();
        if (start !== epoch) return null;
        if (!value) { remembered = null; return null; }
        if (value.length > 16384) throw new IdeLinkError("Association mémorisée trop longue.");
 remembered = validRememberedLink(parseJson(value));
        return remembered;
      });
    },
    forget() {
      epoch++;
      return enqueue(async () => { await deps.vault.delete(); remembered = null; });
    },
    async resume(saved, { canceled = () => false } = {}) {
      if (!subtle) throw new IdeLinkError("Le chiffrement sécurisé est indisponible dans cette version de l’app. Utilise une association temporaire.");
      const start = epoch;
      const stop = () => { if (canceled() || start !== epoch) throw new IdeLinkError("Reconnexion annulée."); };
      stop();
      saved = validRememberedLink(saved);
      const text = await fetchText(`${saved.relay}/frst-ide-${saved.id}/json?poll=1&since=1h`); stop();
      const key = await subtle.importKey("raw", bytesFromBase64Url(saved.discoveryKey), "AES-GCM", false, ["decrypt"]);
      let latest: any = null;
      for (const line of text.split("\n").slice(-100)) {
        try {
          const event = JSON.parse(line);
          if (event.event !== "message" || typeof event.message !== "string" || event.message.length > 4096) continue;
          const envelope = JSON.parse(event.message);
   if (envelope.v !== 1 || bytesFromBase64Url(envelope.iv).length !== 12) continue;
          const plain = await subtle.decrypt({ name: "AES-GCM", iv: bytesFromBase64Url(envelope.iv), additionalData: new TextEncoder().encode(DISCOVERY_AAD), tagLength: 128 }, key, bytesFromBase64Url(envelope.data));
   const record = JSON.parse(new TextDecoder().decode(plain));
   if (record.v !== 1 || record.id !== saved.id || !Number.isSafeInteger(record.seq) || record.seq < saved.lastSeq || !Number.isFinite(record.expiresAt) || record.expiresAt < now() || record.expiresAt > now() + 46 * 60000 || typeof record.online !== "boolean" || typeof record.revoked !== "boolean") continue;
   if (!latest || record.seq > latest.seq) latest = record;
        } catch { /* Une annonce falsifiée ou abîmée n'autorise jamais une connexion. */ }
      }
      stop();
      if (!latest) throw new IdeLinkError("Ordinateur hors ligne ou annonce expirée. Ouvre le projet dans l’IDE.");
      if (latest.revoked) { const error = new IdeLinkError("Association révoquée depuis l’IDE. Scanne un nouveau QR code."); error.revoked = true; throw error; }
      if (!latest.online) throw new IdeLinkError("L’ordinateur est hors ligne ou IDE Link est suspendu.");
      const origin = parseIdeAddress(latest.origin).origin;
      const nonce = base64Url(random(new Uint8Array(32)));
      const signed: any = parseJson(await fetchText(origin + "/api/identity?nonce=" + nonce)); stop();
      const p = signed?.proof;
      if (!p || p.v !== 1 || p.id !== saved.id || p.origin !== origin || p.nonce !== nonce || !KEY_43.test(p.challenge || "") || !Number.isFinite(p.expiresAt) || p.expiresAt < now() || p.expiresAt > now() + 35000) throw new IdeLinkError("L’identité de l’ordinateur n’a pas pu être vérifiée.");
      const proof = { v: 1, id: p.id, origin: p.origin, nonce: p.nonce, challenge: p.challenge, expiresAt: p.expiresAt };
      const server = await hmac(saved.credential, "server", proof);
      if (!await subtle.verify("HMAC", server.key, bytesFromBase64Url(signed.mac), server.data)) throw new IdeLinkError("L’identité de l’ordinateur n’a pas pu être vérifiée.");
      const client = await hmac(saved.credential, "client", proof);
      const mac = base64Url(await subtle.sign("HMAC", client.key, client.data)); stop();
      const result: any = parseJson(await fetchText(origin + "/api/resume", "POST", { challenge: p.challenge, mac })); stop();
      if (!KEY_43.test(result?.token || "")) throw new IdeLinkError("Réponse de reconnexion invalide.");
      await links.save({ ...saved, lastSeq: latest.seq }, { guard: () => !canceled() && start === epoch, resume: true }); stop();
      return { origin, token: result.token, remembered: true as const };
    }
  };
  return links;
}

// ── Client : appairage, reconnexion, appels ──────────────────────────────────────────────────────────────────────────

export interface IdeClientDeps { transport: IdeTransport; links: RememberedLinks; deviceName?: string }

export class FranceIdeClient {
  session: IdeSession | null = null;
  /** Incrémenté à chaque changement de connexion : une réponse tardive d'une ancienne connexion est ignorée. */
  version = 0;
  readonly links: RememberedLinks;
  private readonly transport: IdeTransport;
  private readonly deviceName: string;

  constructor(deps: IdeClientDeps) {
    this.transport = deps.transport;
    this.links = deps.links;
    this.deviceName = deps.deviceName ?? "Android";
  }

  call(route: string, data: unknown = {}, session: IdeSession | null = this.session): Promise<any> {
    if (!session) return Promise.reject(new IdeLinkError("Connecte d’abord l’ordinateur."));
    return ideCall(this.transport, session, route, data);
  }

  /** Associe l'ordinateur avec un billet (QR) ou un PIN à six chiffres. */
  async pair(value: string, pin = ""): Promise<IdeSession | null> {
    const version = ++this.version;
    const parsed = parseIdeAddress(value);
    const credentials = parsed.ticket ? { ticket: parsed.ticket } : { pin };
    if (!parsed.ticket && !/^[0-9]{6}$/.test(pin)) throw new IdeLinkError("Saisis le PIN à six chiffres affiché dans l’IDE.");
    const canRemember = this.links.available;
    const result = await ideCall(this.transport, { origin: parsed.origin, token: "" }, "/api/pair", { ...credentials, remember: canRemember, deviceName: this.deviceName });
    if (version !== this.version) return null;
    let remembered = false, failure = "";
    if (result.remembered && canRemember) {
      try { await this.links.save(result.remembered, { guard: () => version === this.version }); remembered = true; }
      catch (error) { failure = errorMessage(error); }
    } else {
      try { await this.links.forget(); } catch (error) { failure = errorMessage(error); }
    }
    if (version !== this.version) return null;
    ideMemory.draft = ""; ideMemory.selectedGroups = null;
    this.session = { origin: parsed.origin, token: result.token, remembered, rememberWarning: failure ? failure + " La connexion actuelle reste temporaire sur ce téléphone." : "" };
    this.version++;
    return this.session;
  }

  /** Retrouve l'ordinateur mémorisé (annonce chiffrée ntfy.sh, puis preuve d'identité). */
  async reconnect(canceled: () => boolean = () => false): Promise<IdeSession | null> {
    const saved = this.links.current;
    if (!saved || this.session) return this.session;
    const version = this.version;
    try {
      const resumed = await this.links.resume(saved, { canceled: () => canceled() || version !== this.version });
      if (version !== this.version) return null;
      this.session = { ...resumed, rememberWarning: "" };
      return this.session;
    } catch (error) {
      if (version === this.version && (error as IdeLinkError)?.revoked) await this.links.forget();
      throw error;
    }
  }

  expire() { this.session = null; this.version++; }

  /** Révoque l'accès sur l'ordinateur, puis oublie l'association locale. */
  async disconnect(): Promise<void> {
    await this.call("/api/disconnect");
    await this.links.forget();
    ideMemory.draft = ""; ideMemory.selectedGroups = null;
    this.expire();
  }
}

// ── Données affichées ────────────────────────────────────────────────────────────────────────────────────────────────

export interface IdeDiffLine { t: string; n?: number; line: string }
/** Champs ajoutés par FS-CLI pour le travail de l'agent : tool (nom interne), status, ms, diff ; type « reason » : ms. Tous facultatifs. */
export interface IdeEntry { type: string; text?: string; lines?: string[]; arg?: string; name?: string; streaming?: boolean; tool?: string; status?: string; ms?: number; diff?: { added: number; removed: number; lines: (IdeDiffLine | null)[] } }
/** État du travail en cours (FS-CLI) : durées en ms, tokens estimés pendant le travail et exacts à la fin. */
export interface IdeWork { active?: boolean; elapsedMs?: number; thinking?: boolean; thinkMs?: number; tokens?: number; exact?: boolean }

export function entryText(entry: IdeEntry): string { return entry.text || (entry.lines || []).join("\n") || entry.arg || ""; }

export function splitEntries(data: { history?: IdeEntry[]; live?: string }): { messages: IdeEntry[]; activity: IdeEntry[] } {
  const entries: IdeEntry[] = [...(data.history || []), ...(data.live ? [{ type: "assistant", text: data.live, streaming: true }] : [])];
  return { messages: entries.filter(entry => entry.type === "user" || entry.type === "assistant"), activity: entries.filter(entry => entry.type !== "user" && entry.type !== "assistant") };
}

const ACTIVITY_TITLES: Record<string, string> = { result: "Résultat", reason: "Réflexion", info: "Information", warn: "À vérifier", error: "Erreur", print: "Sortie" };
export function activityTitle(entry: IdeEntry): string { return entry.name || ACTIVITY_TITLES[entry.type] || "Activité"; }
export function messageAuthor(entry: IdeEntry): string { return entry.type === "user" ? "Vous" : entry.streaming ? "Agent · en cours" : "Agent"; }
export function planMark(status: string): string { return status === "completed" ? "✓" : status === "in_progress" ? "◉" : "○"; }

// Liste de tâches écrite par l'agent (« - [ ] étape », « [~] étape en cours », « [x] étape faite ») : le chat du téléphone ne montre que l'étape en cours.
const TASK_LINE = /^[ \t]*(?:[-*][ \t]+)?\[[ xX~]\](?:[ \t].*)?$/;
const TASK_PARTIAL = /^[ \t]*(?:[-*][ \t]*)?\[[ xX~]?\]?[ \t]*$/;
const TASK_ITEM = /^[ \t]*(?:[-*][ \t]+)?\[([ xX~])\][ \t]+(\S.*)$/;

/** Retire d'un message de l'agent les lignes de liste de tâches ; le reste du texte est conservé tel quel. */
export function stripTaskLines(text: string): string {
  const lines = text.split("\n");
  const kept = lines.filter(line => { const plain = line.replace(/\r$/, ""); return !TASK_LINE.test(plain) && !TASK_PARTIAL.test(plain); });
  if (kept.length === lines.length) return text;
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Étape en cours (dernière ligne « [~] » pas encore cochée) dans les réponses qui suivent la dernière demande ; null s'il n'y en a pas. */
export function currentTask(entries: readonly IdeEntry[]): string | null {
  let start = 0;
  entries.forEach((entry, index) => { if (entry.type === "user") start = index + 1; });
  let current: string | null = null;
  for (const entry of entries.slice(start)) {
    if (entry.type !== "assistant") continue;
    for (const line of entryText(entry).split("\n")) {
      const match = TASK_ITEM.exec(line.replace(/\r$/, ""));
      if (!match) continue;
      const label = match[2].trim();
      if (match[1] === "~") current = label;
      else if (match[1] !== " " && label === current) current = null;
    }
  }
  return current;
}

export const REASONING_LABELS: Record<string, string> = { none: "Désactivée", minimal: "Minimale", low: "Faible", medium: "Moyenne", high: "Élevée", xhigh: "Très élevée" };

export interface IdeCatalog { models?: { id: number | string; name: string; provider?: string }[]; modelId: number | string; reasoning?: { levels?: string[]; level?: string }; busy?: boolean }

/** Modèles regroupés par fournisseur, dans l'ordre d'arrivée. */
export function modelGroups(catalog: IdeCatalog): { provider: string; models: { id: string; name: string }[] }[] {
  const groups = new Map<string, { provider: string; models: { id: string; name: string }[] }>();
  for (const model of catalog.models || []) {
    const provider = String(model.provider || "Autres");
    const group = groups.get(provider) ?? { provider, models: [] };
    groups.set(provider, group);
    group.models.push({ id: String(model.id), name: model.name });
  }
  return [...groups.values()];
}

export function modelButtonLabel(catalog: IdeCatalog | null): string {
  if (!catalog) return "Modèle et réflexion ▾";
  const current = (catalog.models || []).find(model => String(model.id) === String(catalog.modelId));
  const level = catalog.reasoning?.level;
  return `${current?.name || "Modèle"}${level ? " · " + (REASONING_LABELS[level] || level) : ""} ▾`;
}

export interface IdeAttachment { name: string; kind: "image" | "file"; data: string }

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function checkAttachments(files: { size: number }[]): void {
  if (files.length > MAX_ATTACHMENTS || files.reduce((sum, file) => sum + file.size, 0) > MAX_ATTACHMENT_BYTES) throw new IdeLinkError(`Maximum ${MAX_ATTACHMENTS} pièces jointes et 2 Mio au total.`);
}

/** Réduit une photo en JPEG pour qu'elle tienne dans sa part de la limite ; renvoie le fichier d'origine si le navigateur ne sait pas le faire. */
export async function shrinkImage(file: File, budget: number): Promise<File> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || file.size <= budget) return file;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { return file; }
  try {
    const steps: [number, number][] = [[1600, 0.8], [1280, 0.7], [1024, 0.6], [800, 0.5]];
    let best: Blob | null = null;
    for (const [side, quality] of steps) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return file;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob) return file;
      best = blob;
      if (blob.size <= budget) break;
    }
    if (!best || best.size >= file.size) return file;
    return new File([best], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } finally { bitmap.close?.(); }
}

export async function readAttachments(files: File[]): Promise<IdeAttachment[]> {
  checkAttachments(files);
  return Promise.all(files.map(async file => {
    const mime = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.type) ? file.type : "application/octet-stream";
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { throw new IdeLinkError("Lecture du fichier impossible."); }
    return { name: file.name, kind: mime.startsWith("image/") ? "image" as const : "file" as const, data: `data:${mime};base64,${toBase64(bytes)}` };
  }));
}
