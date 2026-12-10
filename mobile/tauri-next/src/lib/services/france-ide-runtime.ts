// Instance unique du client France IDE : la connexion survit à la fermeture du panneau (le sondage seul s'arrête).
import { FranceIdeClient, createRememberedLinks, nativeIdeTransport, nativeIdeVault } from "./france-ide.ts";
import { createIdeScanner, type IdeScanner } from "./france-ide-scanner.ts";

let client: FranceIdeClient | null = null;
let scanner: IdeScanner | null = null;

export function franceIdeClient(): FranceIdeClient {
  client ??= new FranceIdeClient({
    transport: nativeIdeTransport,
    links: createRememberedLinks({ transport: nativeIdeTransport, vault: nativeIdeVault }),
    deviceName: franceIdeDeviceName()
  });
  return client;
}

/** Nom affiché sur l'ordinateur pour ce téléphone. */
export function franceIdeDeviceName(): string {
  try {
    const ua = navigator.userAgent;
    if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
    if (/iPhone|iPod/i.test(ua)) return "iPhone";
  } catch { /* hors navigateur */ }
  return "Android";
}

export function franceIdeScanner(): IdeScanner {
  scanner ??= createIdeScanner();
  return scanner;
}

/** France IDE est proposé dans l'app Tauri sur Android, iPhone et iPad (pas dans le navigateur ni sur ordinateur). */
export function franceIdeAvailable(): boolean {
  try {
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
      || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    return mobile && "__TAURI_INTERNALS__" in window;
  } catch { return false; }
}
