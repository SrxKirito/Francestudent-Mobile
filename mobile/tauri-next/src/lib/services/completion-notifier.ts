// Notification Android de fin de réponse, via le plugin officiel Tauri (`tauri-plugin-notification`).
// Aucune demande d'autorisation au démarrage : elle n'est faite qu'au clic sur « Activer les notifications ».
import { isTauri } from "@tauri-apps/api/core";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import type { CompletionNotifier } from "./local-settings.ts";

export interface NotificationDriver {
  isPermissionGranted(): Promise<boolean>;
  requestPermission(): Promise<"granted" | "denied" | "default">;
  sendNotification(options: { title: string; body: string }): void | Promise<void>;
}

const nativeDriver: NotificationDriver = { isPermissionGranted, requestPermission, sendNotification };

export function isAndroidTauri(): boolean {
  try {
    return isTauri() && /Android/i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

export function createCompletionNotifier(
  supported: boolean = isAndroidTauri(),
  driver: NotificationDriver = nativeDriver
): CompletionNotifier {
  return {
    supported,
    async enable() {
      if (!supported) return false;
      try {
        if (await driver.isPermissionGranted()) return true;
        return (await driver.requestPermission()) === "granted";
      } catch {
        return false;
      }
    },
    async notify(title) {
      if (!supported) return;
      if (!(await driver.isPermissionGranted())) return;   // autorisation retirée depuis : aucune notification
      await driver.sendNotification({ title: "France Student", body: `Réponse terminée : ${title}` });
    }
  };
}
