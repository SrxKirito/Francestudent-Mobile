// Accès partagés d'un projet : chemins, lecture de la liste, libellés, droits de retrait et requêtes.
import assert from "node:assert/strict";
import { addProjectShare, listProjectShares, parseProjectShares, projectSharesPath, removeProjectShare } from "./src/lib/services/project-shares.ts";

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

const ID = "123e4567-e89b-12d3-a456-426614174000";

await test("projectSharesPath : identifiant de projet valide uniquement", () => {
  assert.equal(projectSharesPath(ID), "/projects/" + ID + "/shares");
  for (const value of ["", "abc", null, 5, ID + "/../x", "../" + ID]) assert.throws(() => projectSharesPath(value), /Identifiant de projet invalide/);
});

await test("parseProjectShares : libellés, propriétaire et droit de retrait", () => {
  const rows = parseProjectShares([
    { userId: 1, userEmail: "moi@exemple.fr", owner: true, permission: "Write" },
    { userId: 2, userEmail: "ecriture@exemple.fr", permission: "Write" },
    { userId: 3, userEmail: "lecture@exemple.fr", permission: "View" },
    { userId: 4, permission: "Autre" },
    { userEmail: "sans-id@exemple.fr", permission: "View" },
    { userId: 2.5, userEmail: "decimal@exemple.fr" },
    { userId: 2147483648, userEmail: "trop-grand@exemple.fr" },
    null
  ]);
  assert.deepEqual(rows.map(row => row.label), [
    "moi@exemple.fr · Propriétaire", "ecriture@exemple.fr · Écriture", "lecture@exemple.fr · Lecture", "Utilisateur",
    "sans-id@exemple.fr · Lecture", "decimal@exemple.fr", "trop-grand@exemple.fr", "Utilisateur"
  ]);
  assert.deepEqual(rows.map(row => row.removable), [false, true, true, true, false, false, false, false]);
  assert.deepEqual(rows.map(row => row.userId), [1, 2, 3, 4, null, null, null, null]);
});

await test("parseProjectShares : une réponse qui n'est pas une liste est refusée", () => {
  for (const data of [null, {}, "x", 3]) assert.throws(() => parseProjectShares(data), /Liste des accès invalide/);
  assert.deepEqual(parseProjectShares([]), []);
});

await test("listProjectShares / addProjectShare / removeProjectShare : bonnes routes et corps", async () => {
  const calls = [];
  const api = { json: async (path, call = {}) => { calls.push({ path, method: call.method ?? "GET", body: call.body }); return path.endsWith("/shares") && !call.method ? [{ userId: 9, userEmail: "a@b.fr", permission: "View" }] : null; } };
  const rows = await listProjectShares(api, ID);
  assert.equal(rows.length, 1);
  await addProjectShare(api, ID, "  ami@exemple.fr  ");
  await removeProjectShare(api, ID, 9);
  assert.deepEqual(calls, [
    { path: "/projects/" + ID + "/shares", method: "GET", body: undefined },
    { path: "/projects/" + ID + "/shares", method: "POST", body: { userEmail: "ami@exemple.fr" } },
    { path: "/projects/" + ID + "/shares/9", method: "DELETE", body: undefined }
  ]);
});

await test("retrait : identifiant d'utilisateur invalide ou projet invalide → aucune requête", async () => {
  let sent = 0;
  const api = { json: async () => { sent++; return null; } };
  await assert.rejects(removeProjectShare(api, ID, 2.5), /Identifiant d’utilisateur invalide/);
  await assert.rejects(removeProjectShare(api, ID, Number.NaN), /Identifiant d’utilisateur invalide/);
  await assert.rejects(removeProjectShare(api, "x", 1), /Identifiant de projet invalide/);
  await assert.rejects(addProjectShare(api, "x", "a@b.fr"), /Identifiant de projet invalide/);
  await assert.rejects(listProjectShares(api, "x"), /Identifiant de projet invalide/);
  assert.equal(sent, 0);
});

await test("les erreurs du serveur remontent telles quelles", async () => {
  const api = { json: async () => { throw Object.assign(new Error("Utilisateur introuvable"), { status: 404 }); } };
  await assert.rejects(addProjectShare(api, ID, "x@y.fr"), error => error.message === "Utilisateur introuvable" && error.status === 404);
  await assert.rejects(listProjectShares({ json: async () => ({}) }, ID), /Liste des accès invalide/);
});

console.log(`test-svelte-project-shares : ${count} tests réussis`);
