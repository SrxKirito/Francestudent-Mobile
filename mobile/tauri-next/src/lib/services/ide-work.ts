// Travail de l'agent dans France IDE : ce qu'il fait pendant une demande (réflexion, outils, modifications), la durée
// et le nombre de tokens. Fonctions pures, sans DOM ni rune.
//
// Source des données : l'historique et l'état renvoyés par FS-CLI (`/api/state`).
//  - FS-CLI récent envoie le statut de chaque outil, ses diffs, la durée de réflexion et les tokens (`work`) : ces valeurs
//    sont affichées telles quelles (tokens estimés pendant le travail, exacts à la fin).
//  - Avec un FS-CLI plus ancien, la durée est mesurée par le téléphone (relevé toutes les 1,5 s environ) et les tokens sont
//    estimés d'après le texte reçu (1 token ≈ 4 caractères) : des ordres de grandeur seulement.
import { activityTitle } from "./france-ide.ts";
import type { IdeEntry, IdeWork } from "./france-ide.ts";

export type WorkKind = "think" | "tool" | "change" | "note";
export type WorkStatus = "running" | "done" | "error";
export interface WorkItem { id: string; kind: WorkKind; label: string; status: WorkStatus; detail: string[] }

export interface WorkClock { startedAt: number; thinkEndedAt: number | null; endedAt: number | null }
/** Dernier état `work` reçu de FS-CLI et heure de réception (performance.now), pour faire avancer la durée entre deux relevés. */
export interface ServerWork { work: IdeWork; at: number }

const MAX_ITEMS = 40;
const MAX_DETAIL_LINES = 60;
const MAX_DIFF_LINES = 120;
const MAX_LABEL = 90;
const CHANGE_NAME = /(^|[_\s.-])(edit|write|patch|replace|apply|modif|creat|insert|delete|remove|rename|diff|update)/i;

/** Entrées de la demande en cours ou de la dernière demande : tout ce qui suit le dernier message de l'utilisateur. */
export function lastTurn(data: { history?: IdeEntry[]; live?: string }): IdeEntry[] {
  const entries: IdeEntry[] = [...(data.history ?? []), ...(data.live ? [{ type: "assistant", text: data.live, streaming: true }] : [])];
  let start = 0;
  for (let index = entries.length - 1; index >= 0; index--) {
    if (entries[index].type === "user") { start = index + 1; break; }
  }
  return entries.slice(start);
}

export function diffClass(line: string): "add" | "del" | "hunk" | "meta" | "ctx" {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

/** Vrai pour un texte qui ressemble à un diff : un bloc « @@ », ou autant d'ajouts que de retraits en majorité. */
export function looksLikeDiff(lines: readonly string[]): boolean {
  if (lines.some(line => line.startsWith("@@"))) return true;
  const added = lines.filter(line => line.startsWith("+") && !line.startsWith("+++")).length;
  const removed = lines.filter(line => line.startsWith("-") && !line.startsWith("---")).length;
  return added > 0 && removed > 0 && added + removed >= lines.length / 2;
}

function shorten(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

function capped(all: string[], max: number): string[] {
  return all.length > max ? [...all.slice(0, max), "… " + (all.length - max) + " lignes de plus"] : all;
}

function bodyLines(entry: IdeEntry): string[] {
  const text = entry.text || (entry.lines ?? []).join("\n");
  return text ? capped(text.replace(/\s+$/, "").split("\n"), MAX_DETAIL_LINES) : [];
}

/** Diff envoyé par FS-CLI (lignes ajoutées, retirées, contexte, « null » entre deux zones) → lignes « +… », « -… », « @@ ». */
function diffLines(diff: NonNullable<IdeEntry["diff"]>): string[] {
  const lines = (diff.lines ?? []).map(item => (item === null ? "@@ ⋮" : (item.t === "+" || item.t === "-" ? item.t : " ") + item.line));
  return capped(lines, MAX_DIFF_LINES);
}

function duration(ms: number | undefined): string {
  return typeof ms === "number" && ms >= 1000 ? " · " + formatDuration(ms) : "";
}

/** Étapes affichées, de la plus ancienne à la plus récente. La dernière est « en cours » tant que l'agent travaille. */
export function workItems(turn: readonly IdeEntry[], active: boolean): WorkItem[] {
  const items: WorkItem[] = [];
  const resolved = new Set<string>();
  turn.forEach((entry, index) => {
    if (entry.type === "user" || entry.type === "assistant") return;
    const id = "work-" + index;
    const detail = bodyLines(entry);
    if (entry.type === "reason") {
      items.push({ id, kind: "think", label: "Réflexion" + duration(entry.ms), status: "done", detail });
      return;
    }
    const previous = items[items.length - 1];
    if (entry.type === "result" && previous && (previous.kind === "tool" || previous.kind === "change") && !resolved.has(previous.id)) {
      const merged = [...previous.detail, ...detail];
      resolved.add(previous.id);
      items[items.length - 1] = { ...previous, kind: previous.kind === "tool" && looksLikeDiff(merged) ? "change" : previous.kind, detail: merged };
      return;
    }
    if (entry.name) {
      const lines = entry.diff ? diffLines(entry.diff) : detail;
      const stats = entry.diff ? " (+" + entry.diff.added + " −" + entry.diff.removed + ")" : "";
      const label = shorten(entry.name + (entry.arg ? " · " + entry.arg : ""), MAX_LABEL - stats.length) + stats + duration(entry.ms);
      const change = Boolean(entry.diff) || CHANGE_NAME.test(entry.tool || entry.name) || looksLikeDiff(lines);
      const status: WorkStatus = entry.status === "error" ? "error" : entry.status === "running" ? "running" : "done";
      items.push({ id, kind: change ? "change" : "tool", label, status, detail: lines });
      // Statut donné par FS-CLI : il fait foi. Sinon, un outil avec sortie est fini, un outil sans sortie attend son résultat.
      if (entry.status || lines.length) resolved.add(id);
      return;
    }
    items.push({ id, kind: "note", label: activityTitle(entry), status: entry.type === "error" ? "error" : "done", detail });
  });
  const last = items[items.length - 1];
  if (active && last && last.kind !== "note" && !resolved.has(last.id)) items[items.length - 1] = { ...last, status: "running" };
  return items.slice(-MAX_ITEMS);
}

/** Vrai dès que l'agent a fini de « réfléchir » : un outil est appelé ou la réponse commence. */
export function thinkingOver(turn: readonly IdeEntry[]): boolean {
  return turn.some(entry => entry.type === "assistant" || Boolean(entry.name));
}

/** Tokens estimés : texte de la réponse et de la réflexion reçus pour cette demande (1 token ≈ 4 caractères). */
export function estimateTokens(turn: readonly IdeEntry[]): number {
  let characters = 0;
  for (const entry of turn) {
    if (entry.type !== "assistant" && entry.type !== "reason") continue;
    characters += (entry.text || (entry.lines ?? []).join("\n")).length;
  }
  return Math.ceil(characters / 4);
}

export function startClock(now: number): WorkClock {
  return { startedAt: now, thinkEndedAt: null, endedAt: null };
}

/** Note la fin de la réflexion dès que l'ordinateur montre autre chose que de la réflexion. */
export function advanceClock(clock: WorkClock, turn: readonly IdeEntry[], now: number): WorkClock {
  if (clock.endedAt !== null || clock.thinkEndedAt !== null || !thinkingOver(turn)) return clock;
  return { ...clock, thinkEndedAt: now };
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + " s";
  const minutes = Math.floor(seconds / 60);
  return minutes + " min " + String(seconds % 60).padStart(2, "0") + " s";
}

export function formatTokens(count: number): string {
  return count < 1000 ? String(count) : (count / 1000).toFixed(1).replace(".", ",") + " k";
}

const plural = (count: number, one: string, many: string): string => count + " " + (count > 1 ? many : one);

/** Ligne de résumé (toujours visible) et détail chiffré de la vue « travail de l'agent ». */
export function describeWork(input: {
  clock: WorkClock | null; now: number; active: boolean; turn: readonly IdeEntry[]; items: readonly WorkItem[]; server?: ServerWork | null;
}): { headline: string; meta: string } {
  const { clock, now, turn, items, server } = input;
  const sw = server?.work;
  const fromServer = typeof sw?.elapsedMs === "number";

  // Durées et tokens : ceux de FS-CLI quand il les envoie, sinon ceux mesurés ou estimés par le téléphone.
  let active = input.active, thinking: boolean, elapsed: number, thinkMs: number, tokens: number, exact = false, known: boolean;
  if (fromServer && sw && server) {
    active = active || Boolean(sw.active);
    elapsed = (sw.elapsedMs ?? 0) + (sw.active ? Math.max(0, now - server.at) : 0);
    thinking = active && Boolean(sw.thinking);
    thinkMs = thinking ? elapsed : sw.thinkMs ?? 0;
    tokens = sw.tokens ?? estimateTokens(turn);
    exact = Boolean(sw.exact);
    known = elapsed > 0 || active;
  } else {
    const finish = clock?.endedAt ?? now;
    thinking = active && clock !== null && clock.thinkEndedAt === null && clock.endedAt === null;
    elapsed = clock ? finish - clock.startedAt : 0;
    thinkMs = clock ? (clock.thinkEndedAt ?? finish) - clock.startedAt : 0;
    tokens = estimateTokens(turn);
    known = clock !== null;
  }

  const running = items.find(item => item.status === "running" && item.kind !== "think");
  const writing = turn[turn.length - 1]?.type === "assistant";
  let headline: string;
  if (thinking) headline = "Réflexion… " + formatDuration(thinkMs);
  else if (active && running) headline = running.label;
  else if (active && writing) headline = "Rédaction de la réponse…";
  else if (active) headline = "Travail en cours…";
  else if (known) headline = "Terminé en " + formatDuration(elapsed);
  else headline = "Dernière demande";

  const actions = items.filter(item => item.kind === "tool" || item.kind === "change").length;
  const changes = items.filter(item => item.kind === "change").length;
  const parts: string[] = [];
  if (known && (thinking || thinkMs >= 1000)) parts.push("Réflexion " + formatDuration(thinkMs));
  if (known) parts.push("Durée " + formatDuration(elapsed));
  if (tokens > 0) parts.push((exact ? "" : "≈ ") + formatTokens(tokens) + " tokens");
  if (actions > 0) parts.push(plural(actions, "action", "actions"));
  if (changes > 0) parts.push(plural(changes, "modification", "modifications"));
  return { headline, meta: parts.join(" · ") };
}
