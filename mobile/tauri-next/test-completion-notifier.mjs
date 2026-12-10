// Notifications de fin de réponse Android : autorisation demandée seulement à l'activation, refus géré,
// aucune notification sans autorisation, et pas de prise en charge hors Android.
import assert from "node:assert/strict";
import { createCompletionNotifier } from "./src/lib/services/completion-notifier.ts";
import {
  NOTIFICATIONS_DENIED, NOTIFICATIONS_DISABLED, NOTIFICATIONS_ENABLED, NOTIFICATIONS_UNAVAILABLE, createStorageSettings
} from "./src/lib/services/local-settings.ts";

let count = 0;
async function test(name, fn) {
  try {
    await fn();
    count += 1;
  } catch (error) {
    console.error(`ÉCHEC : ${name}`);
    throw error;
  }
}

function driver({ granted = false, answer = "granted" } = {}) {
  const calls = [];
  return {
    calls,
    async isPermissionGranted() { calls.push("is"); return granted; },
    async requestPermission() { calls.push("request"); granted = answer === "granted"; return answer; },
    sendNotification(options) { calls.push(["send", options]); }
  };
}

function memory() {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); } };
}

await test("hors Android : non pris en charge, aucune autorisation demandée", async () => {
  const d = driver();
  const notifier = createCompletionNotifier(false, d);
  assert.equal(notifier.supported, false);
  assert.equal(await notifier.enable(), false);
  await notifier.notify("Test");
  assert.deepEqual(d.calls, []);
  const settings = createStorageSettings(memory(), undefined, notifier);
  assert.equal(settings.catalog().notificationsSupported, false);
  await assert.rejects(() => settings.toggleNotifications(), error => error.message === NOTIFICATIONS_UNAVAILABLE);
  await assert.rejects(() => createStorageSettings(memory()).toggleNotifications(), error => error.message === NOTIFICATIONS_UNAVAILABLE);
});

await test("activation : l'autorisation est demandée une fois, puis le réglage est enregistré", async () => {
  const d = driver({ granted: false, answer: "granted" });
  const settings = createStorageSettings(memory(), undefined, createCompletionNotifier(true, d));
  assert.equal(settings.catalog().notificationsSupported, true);
  assert.equal(settings.read().completionNotifications, false);
  assert.equal(await settings.toggleNotifications(), NOTIFICATIONS_ENABLED);
  assert.equal(settings.read().completionNotifications, true);
  assert.deepEqual(d.calls, ["is", "request"]);
});

await test("autorisation déjà accordée : pas de nouvelle demande", async () => {
  const d = driver({ granted: true });
  const settings = createStorageSettings(memory(), undefined, createCompletionNotifier(true, d));
  assert.equal(await settings.toggleNotifications(), NOTIFICATIONS_ENABLED);
  assert.deepEqual(d.calls, ["is"]);
});

await test("autorisation refusée : réglage laissé désactivé, message clair", async () => {
  const d = driver({ granted: false, answer: "denied" });
  const settings = createStorageSettings(memory(), undefined, createCompletionNotifier(true, d));
  assert.equal(await settings.toggleNotifications(), NOTIFICATIONS_DENIED);
  assert.equal(settings.read().completionNotifications, false);
});

await test("erreur du plugin : traitée comme un refus, rien n'est enregistré comme activé", async () => {
  const d = driver();
  d.isPermissionGranted = async () => { throw new Error("indisponible"); };
  const settings = createStorageSettings(memory(), undefined, createCompletionNotifier(true, d));
  assert.equal(await settings.toggleNotifications(), NOTIFICATIONS_DENIED);
  assert.equal(settings.read().completionNotifications, false);
});

await test("désactivation : sans appel au système", async () => {
  const d = driver({ granted: true });
  const settings = createStorageSettings(memory(), undefined, createCompletionNotifier(true, d));
  await settings.toggleNotifications();
  d.calls.length = 0;
  assert.equal(await settings.toggleNotifications(), NOTIFICATIONS_DISABLED);
  assert.equal(settings.read().completionNotifications, false);
  assert.deepEqual(d.calls, []);
});

await test("notify : envoie le titre de la discussion seulement si l'autorisation est toujours accordée", async () => {
  const granted = driver({ granted: true });
  await createCompletionNotifier(true, granted).notify("Révisions");
  assert.deepEqual(granted.calls[1], ["send", { title: "France Student", body: "Réponse terminée : Révisions" }]);
  const revoked = driver({ granted: false });
  await createCompletionNotifier(true, revoked).notify("Révisions");
  assert.deepEqual(revoked.calls, ["is"], "autorisation retirée : aucune notification");
});

console.log(`test-completion-notifier : ${count} tests réussis`);
