import type { Agent } from "../types/agent.ts";
import type { Conversation } from "../types/conversation.ts";
import type { SidebarProject } from "../types/sidebar.ts";
import type { Theme } from "../types/state.ts";

// Types de la coque Svelte (discussions, archives, recherche sur le serveur, agents) partagés par le moteur natif et les composants.
// La coque lit ces valeurs, elle ne les écrit jamais elle-même.

export type EngineAgent = Pick<Agent, "id" | "name" | "provider" | "available"> & Partial<Pick<Agent, "model" | "isDefault">>;

/** Une ligne du panneau « Conversations archivées » (identifiant serveur, pas celui de l'appareil). */
export interface ArchivedRow {
  id: string;
  title: string;
  /** Restauration ou téléchargement en cours : les boutons de la ligne sont inactifs. */
  busy: boolean;
}

/** Panneau des archives, tel que l'ancienne interface (archived-chats.js) le montre. */
export interface ArchiveState {
  /** Le script des archives est présent dans l'ancienne interface. */
  available: boolean;
  open: boolean;
  status: string;
  rows: ArchivedRow[];
  moreHidden: boolean;
  moreLabel: string;
  moreDisabled: boolean;
}

/** Résultats de la recherche sur le serveur (remote-chat-search.js) : seulement ce qui est affiché. */
export interface RemoteSearchState {
  status: string;
  /** Titres des résultats, dans l'ordre ; on les ouvre par leur rang. */
  results: string[];
}

export const NO_ARCHIVE: ArchiveState = { available: false, open: false, status: "", rows: [], moreHidden: true, moreLabel: "", moreDisabled: false };
export const NO_REMOTE_SEARCH: RemoteSearchState = { status: "", results: [] };

export interface EngineSnapshot {
  /** L'ancienne interface a fini de démarrer (son écran de chargement est parti). */
  ready: boolean;
  /** Discussions SANS leurs messages, hors archivées et verrouillées (l'ancienne liste ne les montre pas non plus). */
  conversations: Conversation[];
  archive: ArchiveState;
  remoteSearch: RemoteSearchState;
  currentId: string | null;
  project: SidebarProject | null;
  /** Identifiant du projet ouvert (filtre de l'historique) ; `null` = page principale. */
  projectId: string | null;
  projectStatus: string;
  userName: string;
  /** Vide = logo France Student par défaut. */
  avatar: string;
  settingsOpen: boolean;
  theme: Theme;
  agents: EngineAgent[];
}

/** Ce que la coque offre au moteur : il l'appelle quand son état change ou qu'il veut piloter la barre latérale. */
export interface EngineHost {
  changed(): void;
  openSidebar(): void;
  closeSidebar(): void;
  menuToggle(): void;
  closeMenus(): void;
}

export type EngineAction = "new-chat" | "projects" | "library" | "project-settings" | "leave-project" | "settings";

export interface EngineLayout {
  /** La barre latérale de la coque est affichée en permanence (grand écran, non repliée). */
  sidebarVisible: boolean;
  collapsed: boolean;
}

export interface ShellEngine {
  attach(host: EngineHost): void;
  detach(): void;
  snapshot(): EngineSnapshot;
  /** Identifiants des discussions dont le titre ou les messages contiennent `query` (règle de l'ancienne recherche). */
  matches(query: string): Set<string>;
  setLayout(layout: EngineLayout): void;
  act(action: EngineAction): void;
  closeMenus(): void;
  openConversation(id: string): void;
  openServerConversation?(id: string): Promise<boolean>;
  exportConversation?(id: string): void;
  togglePin(id: string): void;
  renameConversation(id: string): void;
  deleteConversation(id: string): void;
  /** Archive une discussion sur le serveur (confirmation demandée par l'ancienne interface). */
  archiveConversation(id: string): void;
  /** Recopie la recherche de la coque dans l'ancien champ : déclenche la recherche locale et celle du serveur. */
  search(query: string): void;
  /** Début ou fin de saisie composée (la recherche sur le serveur attend la fin). */
  composition(active: boolean): void;
  toggleArchive(): void;
  restoreArchived(chatId: string): void;
  downloadArchived(chatId: string): void;
  moreArchived(): void;
  /** Ouvre le résultat de recherche du serveur de rang `index`. */
  openRemote(index: number): void;
}
