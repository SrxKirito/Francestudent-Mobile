// Scan du QR code d'association affiché par FS-CLI (`/telephone`), via le plugin officiel Tauri `barcode-scanner`.
// La caméra s'affiche derrière la fenêtre (mode « windowed ») : l'écran France IDE devient transparent pendant le scan.
import { cancel, checkPermissions, Format, requestPermissions, scan } from "@tauri-apps/plugin-barcode-scanner";
import { isTauri } from "@tauri-apps/api/core";
import { errorMessage } from "../utils/errors.ts";
import { IdeLinkError, parseIdeAddress } from "./france-ide.ts";

export interface ScannerDriver {
  checkPermissions(): Promise<string>;
  requestPermissions(): Promise<string>;
  scan(): Promise<{ content: string }>;
  cancel(): Promise<void>;
}

const nativeDriver: ScannerDriver = {
  checkPermissions: () => checkPermissions(),
  requestPermissions: () => requestPermissions(),
  scan: () => scan({ windowed: true, formats: [Format.QRCode] }),
  cancel: () => cancel()
};

export interface IdeScanner {
  /** Faux hors application Tauri (navigateur de développement) : le bouton de scan est alors masqué. */
  readonly supported: boolean;
  /** Adresse lue dans le QR code, ou `null` si l'utilisateur a annulé. */
  scan(): Promise<string | null>;
  cancel(): Promise<void>;
}

export function createIdeScanner(supported: boolean = isTauri(), driver: ScannerDriver = nativeDriver): IdeScanner {
  let cancelled = false;
  return {
    supported,
    async scan() {
      if (!supported) throw new IdeLinkError("Le scan QR nécessite l’app mobile. Tu peux aussi coller le lien d’association.");
      cancelled = false;
      if (await driver.checkPermissions() !== "granted" && await driver.requestPermissions() !== "granted") {
        throw new IdeLinkError("Autorise la caméra pour scanner le QR code, ou colle le lien d’association.");
      }
      let content: string;
      try { content = (await driver.scan()).content; }
      catch (error) {
        if (cancelled) return null;
        throw new IdeLinkError(errorMessage(error) || "Scan impossible.");
      }
      if (cancelled) return null;
      parseIdeAddress(content);   // refuse tout QR code qui n'est pas une adresse IDE Link valide
      return content;
    },
    async cancel() {
      cancelled = true;
      try { await driver.cancel(); } catch { /* aucun scan en cours */ }
    }
  };
}
