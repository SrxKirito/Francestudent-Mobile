// Contexte et compactage d'une conversation (GET et POST /chats/{chatId}/context, sans corps, réponse ChatContextUsageDto).
// Le POST est réservé au propriétaire : 409 = réponse en cours ou conversation vide, 422 = modèle incompatible.
// La compaction n'est jamais automatique : elle part une seule fois après la confirmation de l'utilisateur,
// elle n'est jamais rejouée et les messages affichés sur l'appareil ne sont jamais modifiés.
import type { ApiClient } from "./api-client.ts";

export interface ContextCategory {
  key: string;
  tokens: number;
}

export interface ContextUsage {
  modelName: string;
  contextWindow: number | null;
  used: number;
  free: number | null;
  /** Pourcentage d'occupation borné à 0–100, ou `null` quand il ne peut pas être calculé. */
  percent: number | null;
  threshold: number | null;
  measured: boolean;
  categories: ContextCategory[];
}

export interface ContextRow {
  label: string;
  value: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  system_prompt: "Instructions système",
  tools: "Outils",
  rules: "Règles",
  skills: "Compétences",
  mcp: "MCP",
  conversation: "Conversation"
};

export const ESTIMATE_NOTE = "Valeurs estimées : elles seront mesurées après un prochain échange avec le modèle.";
export const NOT_SYNCED = "Cette conversation n’est pas encore enregistrée sur le serveur.";
export const WAIT_FOR_REPLY = "Attends la fin de la réponse en cours, ou annule-la, avant de compacter.";

const numbers = new Intl.NumberFormat("fr-FR");
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isChatId(value: unknown): value is string {
  return typeof value === "string" && CHAT_ID.test(value);
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

export function formatTokens(value: number): string {
  return numbers.format(value) + " tokens";
}

export function parseContextUsage(data: unknown): ContextUsage {
  const record = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const used = tokenCount(record?.usedTokens);
  if (!record || used === null) throw new Error("Réponse inattendue du serveur.");
  const contextWindow = tokenCount(record.contextWindow);
  // Le pourcentage vient de la fenêtre quand elle est connue : l'échelle de `usagePercent` n'est jamais devinée.
  let percent: number | null = null;
  if (contextWindow) percent = (used / contextWindow) * 100;
  else if (typeof record.usagePercent === "number" && Number.isFinite(record.usagePercent)) percent = record.usagePercent;
  const categories: ContextCategory[] = [];
  if (Array.isArray(record.categories)) {
    for (const item of record.categories) {
      const entry = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
      const tokens = tokenCount(entry?.tokens);
      if (entry && typeof entry.key === "string" && tokens !== null) categories.push({ key: entry.key, tokens });
    }
  }
  const model = typeof record.modelName === "string" && record.modelName ? record.modelName : typeof record.model === "string" ? record.model : "";
  return {
    modelName: model,
    contextWindow,
    used,
    free: tokenCount(record.freeTokens),
    percent: percent === null ? null : Math.max(0, Math.min(100, percent)),
    threshold: tokenCount(record.compactThreshold),
    measured: record.measured === true,
    categories
  };
}

/** Lignes affichées, dans l'ordre : modèle, utilisé, disponible, fenêtre, seuil, puis les catégories. */
export function contextRows(usage: ContextUsage): ContextRow[] {
  const rows: ContextRow[] = [];
  if (usage.modelName) rows.push({ label: "Modèle", value: usage.modelName });
  const share = usage.percent !== null ? " (" + usage.percent.toFixed(usage.percent < 10 ? 1 : 0) + " %)" : "";
  rows.push({ label: "Utilisé", value: formatTokens(usage.used) + share });
  if (usage.free !== null) rows.push({ label: "Disponible", value: formatTokens(usage.free) });
  if (usage.contextWindow !== null) rows.push({ label: "Fenêtre de contexte", value: formatTokens(usage.contextWindow) });
  if (usage.threshold !== null) rows.push({ label: "Seuil de compaction", value: formatTokens(usage.threshold) });
  for (const category of usage.categories) rows.push({ label: CATEGORY_LABELS[category.key] ?? category.key, value: formatTokens(category.tokens) });
  return rows;
}

/** Raison pour laquelle la conversation ne peut pas être interrogée, ou « » quand tout est possible. */
export function contextBlockedReason(chatId: unknown, forCompaction: boolean, busy = false): string {
  if (!isChatId(chatId)) return NOT_SYNCED;
  if (forCompaction && busy) return WAIT_FOR_REPLY;
  return "";
}

export function describeContextError(error: unknown, compaction: boolean): string {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number") {
    if (status === 401) return "Session expirée. Reconnecte-toi puis réessaie.";
    if (status === 403) return "Accès refusé par le serveur.";
    if (status === 404) return "Conversation introuvable sur le serveur.";
    if (status === 409 && compaction) return "Compaction impossible : une réponse est en cours de génération ou la conversation est vide. Réessaie quand la réponse est terminée.";
    if (status === 422 && compaction) return "Compaction impossible : le modèle de cette conversation n’est pas compatible avec la compaction.";
    if (status === 429) return "Trop de requêtes. Réessaie dans quelques instants.";
    if (status >= 500) return "Le serveur est momentanément indisponible. Réessaie plus tard.";
    return "Opération impossible (HTTP " + status + ").";
  }
  const message = (error as { message?: unknown } | null)?.message;
  return "Connexion impossible : " + (typeof message === "string" && message ? message : "erreur inconnue");
}

/** `GET` lit le contexte ; `POST` le compacte. Une seule requête, jamais rejouée. */
export async function requestContext(api: ApiClient, chatId: string, method: "GET" | "POST", signal?: AbortSignal): Promise<ContextUsage> {
  if (!isChatId(chatId)) throw new Error(NOT_SYNCED);
  const call = signal ? { method, signal } : { method };
  return parseContextUsage(await api.json("/chats/" + encodeURIComponent(chatId) + "/context", call));
}
