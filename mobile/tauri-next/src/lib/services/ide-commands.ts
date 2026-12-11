// Commandes du CLI proposées dans France IDE : l'ordinateur envoie sa liste dans /api/state (`commands`), l'app ne décide de rien.
// Le contrôle (permise, à valider, refusée) se fait sur le PC ; ici on ne fait que proposer et expliquer.

export type IdeCommandLevel = "free" | "confirmed" | "locked";
export interface IdeCommand { name: string; usage: string; desc: string; level: IdeCommandLevel }

const LEVELS: IdeCommandLevel[] = ["free", "confirmed", "locked"];

/** liste reçue de l'ordinateur (un ancien FS-CLI n'en envoie pas) : on garde ce qui est bien formé, sans doublon */
export function parseCommands(value: unknown): IdeCommand[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const list: IdeCommand[] = [];
  for (const item of value.slice(0, 80)) {
    const raw = item as Record<string, unknown> | null;
    const name = typeof raw?.name === "string" ? raw.name.trim().toLowerCase() : "";
    if (!/^\/[^\s/]{1,40}$/.test(name) || seen.has(name)) continue;
    seen.add(name);
    const level = LEVELS.find(known => known === raw?.level) ?? "free";
    list.push({ name, usage: typeof raw?.usage === "string" && raw.usage ? raw.usage.slice(0, 80) : name, desc: typeof raw?.desc === "string" ? raw.desc.slice(0, 160) : "", level });
  }
  return list;
}

/** « /us » → "us" · « / » → "" · « /usage 7 », « bonjour » ou texte sur plusieurs lignes → null (plus rien à proposer) */
export function commandQuery(text: string): string | null {
  const match = /^\/([^\s/]*)$/.exec(text);
  return match ? match[1].toLowerCase() : null;
}

/** commandes qui commencent par la saisie d'abord, puis celles qui la contiennent ; 12 au plus */
export function commandChoices(list: IdeCommand[], query: string): IdeCommand[] {
  const q = query.toLowerCase();
  const starts = list.filter(command => command.name.slice(1).startsWith(q));
  const inside = q ? list.filter(command => !command.name.slice(1).startsWith(q) && (command.name.includes(q) || command.desc.toLowerCase().includes(q))) : [];
  return [...starts, ...inside].slice(0, 12);
}

/** texte sous le nom de la commande */
export function commandHint(command: IdeCommand): string {
  if (command.level === "locked") return (command.desc ? command.desc + " · " : "") + "à autoriser sur le PC (/telephone autoriser)";
  return command.desc || command.usage;
}
