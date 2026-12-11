// Contexte et compactage d'une conversation : analyse de la réponse, lignes affichées, messages d'erreur et requêtes.
import assert from "node:assert/strict";
import {
  contextBlockedReason, contextRows, describeContextError, formatTokens, isChatId, parseContextUsage, requestContext,
  NOT_SYNCED, WAIT_FOR_REPLY
} from "./src/lib/services/chat-context.ts";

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

const CHAT_ID = "123e4567-e89b-12d3-a456-426614174000";

await test("isChatId : identifiant de discussion du serveur uniquement", () => {
  assert.equal(isChatId(CHAT_ID), true);
  assert.equal(isChatId(CHAT_ID.toUpperCase()), true);
  for (const value of ["", "abc", null, undefined, 12, CHAT_ID + "x", "../" + CHAT_ID]) assert.equal(isChatId(value), false);
});

await test("parseContextUsage : pourcentage calculé depuis la fenêtre, borné à 100", () => {
  const usage = parseContextUsage({ usedTokens: 25_000, contextWindow: 100_000, freeTokens: 75_000, usagePercent: 0.9, compactThreshold: 80_000, measured: true, modelName: "GPT", categories: [{ key: "tools", tokens: 1200 }] });
  assert.equal(usage.percent, 25);
  assert.equal(usage.used, 25_000);
  assert.equal(usage.free, 75_000);
  assert.equal(usage.threshold, 80_000);
  assert.equal(usage.measured, true);
  assert.deepEqual(usage.categories, [{ key: "tools", tokens: 1200 }]);
  assert.equal(parseContextUsage({ usedTokens: 500, contextWindow: 100 }).percent, 100);
});

await test("parseContextUsage : sans fenêtre, usagePercent est repris ; sans rien, aucun pourcentage", () => {
  assert.equal(parseContextUsage({ usedTokens: 10, usagePercent: 42.5 }).percent, 42.5);
  assert.equal(parseContextUsage({ usedTokens: 10, usagePercent: -5 }).percent, 0);
  assert.equal(parseContextUsage({ usedTokens: 10 }).percent, null);
});

await test("parseContextUsage : valeurs invalides ignorées, réponse inutilisable refusée", () => {
  const usage = parseContextUsage({ usedTokens: 10, freeTokens: -1, contextWindow: "x", model: "ancien", categories: [null, { key: 3, tokens: 1 }, { key: "ok", tokens: 2.4 }, { key: "bad", tokens: NaN }] });
  assert.equal(usage.free, null);
  assert.equal(usage.contextWindow, null);
  assert.equal(usage.modelName, "ancien");
  assert.equal(usage.measured, false);
  assert.deepEqual(usage.categories, [{ key: "ok", tokens: 2 }]);
  for (const data of [null, undefined, "x", [], {}, { usedTokens: -3 }, { usedTokens: "10" }]) assert.throws(() => parseContextUsage(data), /Réponse inattendue/);
});

await test("contextRows : ordre et libellés français, catégories inconnues gardées", () => {
  const usage = parseContextUsage({ usedTokens: 25_000, contextWindow: 100_000, freeTokens: 75_000, compactThreshold: 80_000, modelName: "GPT", categories: [{ key: "system_prompt", tokens: 5 }, { key: "mcp", tokens: 6 }, { key: "autre", tokens: 7 }] });
  assert.deepEqual(contextRows(usage).map(row => row.label), ["Modèle", "Utilisé", "Disponible", "Fenêtre de contexte", "Seuil de compaction", "Instructions système", "MCP", "autre"]);
  assert.equal(contextRows(usage)[1].value, formatTokens(25_000) + " (25 %)");
  const small = parseContextUsage({ usedTokens: 5, contextWindow: 100 });
  assert.equal(contextRows(small)[0].label, "Utilisé");
  assert.ok(contextRows(small)[0].value.endsWith("(5.0 %)"));
  assert.equal(contextRows(parseContextUsage({ usedTokens: 5 }))[0].value, formatTokens(5));
});

await test("contextBlockedReason : conversation non enregistrée, réponse en cours seulement pour compacter", () => {
  assert.equal(contextBlockedReason(null, false), NOT_SYNCED);
  assert.equal(contextBlockedReason("local-1", true), NOT_SYNCED);
  assert.equal(contextBlockedReason(CHAT_ID, false, true), "");
  assert.equal(contextBlockedReason(CHAT_ID, true, true), WAIT_FOR_REPLY);
  assert.equal(contextBlockedReason(CHAT_ID, true, false), "");
});

await test("describeContextError : un message par statut, 409 et 422 seulement pour la compaction", () => {
  const status = value => Object.assign(new Error("x"), { status: value });
  assert.match(describeContextError(status(401), false), /Session expirée/);
  assert.match(describeContextError(status(403), false), /Accès refusé/);
  assert.match(describeContextError(status(404), false), /introuvable/);
  assert.match(describeContextError(status(409), true), /Compaction impossible : une réponse/);
  assert.match(describeContextError(status(422), true), /pas compatible/);
  assert.equal(describeContextError(status(409), false), "Opération impossible (HTTP 409).");
  assert.match(describeContextError(status(429), false), /Trop de requêtes/);
  assert.match(describeContextError(status(503), false), /momentanément indisponible/);
  assert.match(describeContextError(new Error("coupé"), false), /Connexion impossible : coupé/);
  assert.match(describeContextError(null, false), /erreur inconnue/);
});

await test("requestContext : un seul appel GET ou POST sans corps, identifiant encodé, aucun essai de plus", async () => {
  const calls = [];
  const api = { json: async (path, call) => { calls.push({ path, call }); return { usedTokens: 1, measured: true }; } };
  const read = await requestContext(api, CHAT_ID, "GET");
  assert.equal(read.used, 1);
  await requestContext(api, CHAT_ID, "POST", new AbortController().signal);
  assert.deepEqual(calls.map(entry => [entry.path, entry.call.method, "body" in entry.call]), [
    ["/chats/" + CHAT_ID + "/context", "GET", false],
    ["/chats/" + CHAT_ID + "/context", "POST", false]
  ]);
  await assert.rejects(requestContext(api, "../etc", "POST"), error => error.message === NOT_SYNCED);
  assert.equal(calls.length, 2);
  const failing = { json: async () => { throw Object.assign(new Error("HTTP 409"), { status: 409 }); } };
  let attempts = 0;
  const counting = { json: async (...args) => { attempts++; return failing.json(...args); } };
  await assert.rejects(requestContext(counting, CHAT_ID, "POST"), error => error.status === 409);
  assert.equal(attempts, 1);
  await assert.rejects(requestContext({ json: async () => ({ nope: true }) }, CHAT_ID, "GET"), /Réponse inattendue/);
});

console.log(`test-svelte-chat-context : ${count} tests réussis`);
