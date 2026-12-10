import { saveBytes, saveResponse } from "./lib/services/file-saver.ts";
import { native, requestStream, uploadFile } from "./lib/services/transport.ts";

// Pont transitoire pour l'interface historique (iframe). Les appels Rust vivent dans
// lib/services/transport.ts, partagés avec la nouvelle interface Svelte.
export function installLegacyTransport() {
  const bridge = Object.freeze({
    exchange: native.exchange,
    login: native.login,
    readSession: native.readSession,
    writeSession: native.writeSession,
    deleteSession: native.deleteSession,
    scheduleMigration: native.scheduleMigration,
    saveFile: saveBytes,
    saveResponse,
    canOpenSavedFile: native.savedFileOpenSupported,
    openSavedFile: native.openSavedFile,
    upload: uploadFile,
    request: requestStream
  });
  Object.defineProperty(window, "__franceStudentTransport", { value: bridge, configurable: false, writable: false });
}
