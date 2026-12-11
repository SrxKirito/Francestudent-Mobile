// Moteur de chat de France IDE : la conversation de l'agent distant est affichée avec EXACTEMENT les composants du chat
// France Student (ChatPane, ChatComposer, ChatMessage). Le réseau (sondage de l'ordinateur, actions) reste dans
// FranceIdeDialog ; ce moteur ne garde que l'état d'affichage et les pièces jointes en cours de saisie.
import { EMPTY_CHAT_STATE } from "./chat-engine.ts";
import type { ChatEngine, ChatHost } from "./chat-engine.ts";
import { emptyLive } from "./chat-live.ts";
import type { LiveState } from "./chat-live.ts";
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, checkAttachments, entryText, shrinkImage, stripTaskLines } from "./france-ide.ts";
import type { IdeCatalog, IdeEntry } from "./france-ide.ts";
import type { EngineAgent } from "./legacy-engine.ts";
import type { ChatMessage, ChatState, ComposerAttachment } from "../types/chat.ts";
import type { ImportApi } from "./conversation-import.ts";
import type { SharesApi } from "./chat-shares.ts";
import { errorMessage } from "../utils/errors.ts";

/** Ce que le moteur demande à l'écran France IDE (qui seul parle à l'ordinateur). */
export interface IdeChatPort {
  /** Transmet la demande à l'ordinateur ; faux si elle n'est pas partie (l'écran affiche alors la raison). */
  submit(prompt: string, files: File[]): Promise<boolean>;
  interrupt(): Promise<void>;
  selectModel(id: number | string): Promise<void>;
}

export interface IdeChatSnapshot {
  title: string;
  /** Messages de la conversation (utilisateur et assistant, le dernier pouvant être en cours d'écriture). */
  entries: IdeEntry[];
  busy: boolean;
  agentId: number | string | null;
}

export interface IdeChatEngine extends ChatEngine {
  update(snapshot: IdeChatSnapshot): void;
  /** Voyant « l'agent travaille » : affiché tant qu'aucune réponse n'a commencé. */
  live(): LiveState;
}

export const IDE_CHAT_ID = "france-ide";

const NO_IMPORT: ImportApi = {
  models: () => ({ models: [], currentId: null }),
  findExisting: () => null,
  run: async () => ({ ok: false, message: "L’import n’est pas disponible dans France IDE." })
};
const NO_SHARES: SharesApi = {
  target: () => null,
  call: async () => ({ ok: false })
};

/** Messages affichables : un message vide (réponse qui démarre) n'est pas montré, le voyant d'attente le remplace. */
export function ideMessages(entries: readonly IdeEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const entry of entries) {
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const content = entry.type === "assistant" ? stripTaskLines(entryText(entry)) : entryText(entry);
    if (entry.type === "assistant" && content === "") continue;
    messages.push({ index: messages.length, role: entry.type, content });
  }
  return messages;
}

/** Modèles de l'ordinateur, au format du sélecteur de modèles du chat (les identifiants du catalogue sont conservés tels quels). */
export function ideAgents(catalog: IdeCatalog | null): EngineAgent[] {
  return (catalog?.models ?? []).map(model => ({
    id: model.id as number, name: model.name, model: model.name, provider: model.provider ?? "", available: true,
    isDefault: String(model.id) === String(catalog?.modelId)
  }));
}

export function createIdeChatEngine(port: IdeChatPort, onChange?: () => void): IdeChatEngine {
  let host: ChatHost | null = null;
  let snapshot: IdeChatSnapshot = { title: "", entries: [], busy: false, agentId: null };
  let attachments: { id: string; file: File }[] = [];
  let draft = { seq: 0, text: "" };
  let sending = false;
  let stopping = false;
  let counter = 0;
  const previews = new Map<string, string>();

  const changed = (): void => { host?.changed(); onChange?.(); };
  const fail = (error: unknown): void => host?.toast(errorMessage(error) || "Action impossible.", true);

  function releasePreviews(): void {
    for (const url of previews.values()) URL.revokeObjectURL(url);
    previews.clear();
  }

  return {
    importApi: NO_IMPORT,
    sharesApi: NO_SHARES,
    attach(next) { host = next; },
    detach() { host = null; releasePreviews(); },

    update(next) {
      snapshot = next;
      if (!next.busy) stopping = false;
      changed();
    },

    live() {
      return { ...emptyLive(), active: snapshot.busy || sending };
    },

    state(): ChatState {
      const composerFiles: ComposerAttachment[] = attachments.map(({ id, file }) => ({
        id, name: file.name, kind: file.type.startsWith("image/") ? "image" : "file"
      }));
      return {
        ...EMPTY_CHAT_STATE,
        ready: true,
        id: IDE_CHAT_ID,
        title: snapshot.title,
        busy: snapshot.busy || sending,
        stopping,
        messages: ideMessages(snapshot.entries),
        composer: { ...EMPTY_CHAT_STATE.composer, agentId: snapshot.agentId, webSearchMode: "disabled", attachments: composerFiles },
        draft
      };
    },

    send(text) {
      const prompt = text.trim();
      if (!host || !prompt || sending) return false;
      const sent = attachments.map(item => item.file);
      attachments = [];
      sending = true;
      changed();
      void port.submit(prompt, sent).then(ok => {
        if (ok) return;
        // La demande n'est pas partie : le texte et les fichiers reviennent dans la zone de saisie.
        draft = { seq: draft.seq + 1, text: prompt };
        attachments = [...sent.map(file => ({ id: "ide-file-" + ++counter, file })), ...attachments];
      }).catch(fail).finally(() => { sending = false; changed(); });
      return true;
    },

    stop() {
      if (stopping) return;
      stopping = true;
      changed();
      void port.interrupt().catch(fail).finally(() => { stopping = false; changed(); });
    },

    addFiles(files) {
      const incoming = Array.from(files);
      if (attachments.length + incoming.length > MAX_ATTACHMENTS) { fail(new Error(`Maximum ${MAX_ATTACHMENTS} pièces jointes : retire-en avant d’en ajouter.`)); return; }
      const budget = Math.floor(MAX_ATTACHMENT_BYTES / Math.max(1, attachments.length + incoming.length));
      const commit = (ready: File[]): void => {
 try { checkAttachments([...attachments.map(item => item.file), ...ready]); }
        catch (error) { fail(error); return; }
        attachments = [...attachments, ...ready.map(file => ({ id: "ide-file-" + ++counter, file }))];
        changed();
      };
      // Les grosses photos de la galerie sont réduites pour que jusqu'à 10 images tiennent dans la limite de l'ordinateur.
      if (!incoming.some(file => file.type.startsWith("image/") && file.size > budget)) { commit(incoming); return; }
      void Promise.all(incoming.map(file => shrinkImage(file, budget))).then(commit).catch(fail);
    },
    removeAttachment(id) {
      attachments = attachments.filter(item => item.id !== id);
      const url = previews.get(id);
      if (url) { URL.revokeObjectURL(url); previews.delete(id); }
      changed();
    },
    attachmentPreview(id) {
      const known = previews.get(id);
      if (known) return known;
      const file = attachments.find(item => item.id === id)?.file;
      if (!file || !file.type.startsWith("image/") || typeof URL.createObjectURL !== "function") return "";
      const url = URL.createObjectURL(file);
      previews.set(id, url);
      return url;
    },
    setAgent(id) { void port.selectModel(id).catch(fail); },

    // Ce que France IDE ne propose pas : les boutons correspondants sont masqués, ces appels ne font rien.
    retryUpload() {},
    regenerate() {},
    editSent() {},
    editFailed() {},
    async vote() {},
    setOption() {},
    async image() { return null; },
    async resolveImage() { return null; },
    async downloadImage() {},
    preview() {}
  };
}
