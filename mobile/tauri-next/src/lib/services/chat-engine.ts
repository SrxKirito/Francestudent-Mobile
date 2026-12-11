// Contrat entre le chat Svelte et son moteur (`createNativeChatEngine`, `createIdeChatEngine`).
import type { ChatOptionName, ChatState, PreviewTarget } from "../types/chat.ts";
import type { EditorTarget } from "./document-editor.ts";
import type { InteractiveFollowUp } from "./interactive-app-session.ts";
import type { CommonsImage, ImageSearch } from "./image-search.ts";
import type { GeneratedImage, ProcessChatStreamOptions } from "../types/chat-stream.ts";
import type { ImportApi } from "./conversation-import.ts";
import type { SharesApi } from "./chat-shares.ts";

export interface ChatHost {
  changed(): void;
  toast(text: string, isError: boolean): void;
  /** Si présent, la lecture du flux SSE est déléguée ici. */
  readStream?(options: ProcessChatStreamOptions): Promise<string>;
}

export interface ChatEngine {
  attach(host: ChatHost): void;
  detach(): void;
  state(): ChatState;
  send(text: string, skillPrefix?: string): boolean;
  sendWithInteractiveContext?(text: string, context: InteractiveFollowUp, skillPrefix?: string): boolean;
  readEditorDraft?(conversationId: string, index: number, block: EditorTarget, revision: string): string | undefined;
  saveEditorDraft?(conversationId: string, index: number, block: EditorTarget, revision: string, snapshot: string): void;
  stop(): void;
  regenerate(index: number): void;
  selectResponseVersion?(index: number, version: number): void;
  branch?(index: number): void;
  removeAttachment(id: string): void;
  /** Relance le téléversement d'une pièce jointe en échec. */
  retryUpload(id: string): void;
  addFiles(files: ArrayLike<File>): void;
  editSent(index: number): void;
  editFailed(index: number): void;
  vote(index: number, isUpvoted: boolean): Promise<void>;
  setOption(name: ChatOptionName, value: string | boolean): void;
  setAgent(id: number | string): void;
  image(messageIndex: number, imageIndex: number): Promise<string | null>;
  resolveImage(image: GeneratedImage): Promise<string | null>;
  attachmentPreview(id: string): string;
  downloadImage(src: string): Promise<void>;
  storeImageSearch?(id: string, index: number, search: ImageSearch): void;
  saveImageResult?(id: string, index: number, image: CommonsImage, action: "download" | "library"): Promise<void>;
  preview(target: PreviewTarget): void;
  /** Import d'une conversation ChatGPT partagée. */
  importApi: ImportApi;
  /** Partage d'une conversation : liste et droits restent décidés par le serveur. */
  sharesApi: SharesApi;
}

export const EMPTY_CHAT_STATE: ChatState = {
  ready: false,
  id: null,
  chatId: null,
  title: "",
  busy: false,
  stopping: false,
  pending: false,
  conversationAgent: null,
  messages: [],
  composer: {
    agentId: null, webSearch: false, webSearchMode: "auto", imageMode: false, powerpointMode: false,
    studyMode: "", imageModel: "", attachments: []
  },
  draft: { seq: 0, text: "" }
};

/** Seuls http(s) sont affichables comme lien de source. */
export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}
