import assert from "node:assert/strict";
import { createSpeechAdapter } from "./speech-bridge.mjs";

const calls = [], listeners = new Map(), unregistered = [];
let failEvent;
const adapter = createSpeechAdapter(async (command, args) => {
  calls.push({ command, args });
  if (command.endsWith("is_available")) return { available: true };
  if (command.endsWith("check_permission")) return { microphone: "granted", speechRecognition: "granted" };
}, async (plugin, event, handler) => {
  assert.equal(plugin, "stt");
  if (event === failEvent) throw Error("listener failed");
  listeners.set(event, handler);
  return { async unregister() { unregistered.push(event); listeners.delete(event); } };
});
assert.equal((await adapter.available()).available, true);
assert.equal((await adapter.checkPermissions()).speechRecognition, "granted");
let transcript, status, reason;
await adapter.addListener("partialResults", result => { transcript = result.matches[0]; });
await adapter.addListener("listeningState", result => { status = result.status; reason = result.error; });
await adapter.start({ language: "fr-FR" });
assert.equal(calls.at(-1).args.config.language, "fr-FR");
assert.equal(calls.at(-1).args.config.continuous, false);
listeners.get("result")({ transcript: "Bonjour", isFinal: false });
listeners.get("stateChange")({ state: "idle" });
assert.equal(transcript, "Bonjour"); assert.equal(status, "stopped");
listeners.get("error")({ message: "interruption" });
assert.equal(reason, "interruption");
const stale = listeners.get("result");
await adapter.removeAllListeners();
stale({ transcript: "stale" });
assert.equal(transcript, "Bonjour");
assert.deepEqual(unregistered.sort(), ["error", "result", "stateChange"]);
failEvent = "error";
await assert.rejects(adapter.addListener("listeningState", () => {}), /listener failed/);
assert.equal(listeners.size, 0);
await adapter.stop();
assert.equal(calls.at(-1).command, "plugin:stt|stop_listening");
console.log("Dictée : permissions, événements, erreurs et désinscriptions vérifiés.");
