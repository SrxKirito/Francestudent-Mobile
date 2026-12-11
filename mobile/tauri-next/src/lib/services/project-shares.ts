// Accès partagés d'un projet : le serveur est seul maître de la liste et des droits, l'écran n'invente aucune permission.
// GET et POST /projects/{projectId}/shares, DELETE /projects/{projectId}/shares/{targetUserId}.
import type { ApiClient } from "./api-client.ts";

export interface ProjectShare {
  userId: number | null;
  label: string;
  owner: boolean;
  /** Le bouton « Retirer » n'existe que pour un autre utilisateur identifié, jamais pour le propriétaire. */
  removable: boolean;
}

const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function projectSharesPath(projectId: unknown): string {
  if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) throw new Error("Identifiant de projet invalide.");
  return "/projects/" + encodeURIComponent(projectId) + "/shares";
}

function int32(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

function shareLabel(user: Record<string, unknown>): string {
  const name = typeof user.userEmail === "string" && user.userEmail ? user.userEmail : "Utilisateur";
  if (user.owner === true) return name + " · Propriétaire";
  if (user.permission === "Write") return name + " · Écriture";
  if (user.permission === "View") return name + " · Lecture";
  return name;
}

export function parseProjectShares(data: unknown): ProjectShare[] {
  if (!Array.isArray(data)) throw new Error("Liste des accès invalide.");
  const shares: ProjectShare[] = [];
  for (const item of data) {
    const user = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const owner = user.owner === true;
    const userId = int32(user.userId) ? user.userId : null;
    shares.push({ userId, label: shareLabel(user), owner, removable: !owner && userId !== null });
  }
  return shares;
}

export async function listProjectShares(api: ApiClient, projectId: string, signal?: AbortSignal): Promise<ProjectShare[]> {
  const path = projectSharesPath(projectId);
  return parseProjectShares(await api.json(path, signal ? { signal } : {}));
}

export async function addProjectShare(api: ApiClient, projectId: string, email: string, signal?: AbortSignal): Promise<void> {
  const path = projectSharesPath(projectId);
  await api.json(path, { method: "POST", body: { userEmail: email.trim() }, ...(signal ? { signal } : {}) });
}

export async function removeProjectShare(api: ApiClient, projectId: string, userId: number, signal?: AbortSignal): Promise<void> {
  const path = projectSharesPath(projectId);
  if (!int32(userId)) throw new Error("Identifiant d’utilisateur invalide.");
  await api.json(path + "/" + encodeURIComponent(String(userId)), { method: "DELETE", ...(signal ? { signal } : {}) });
}
