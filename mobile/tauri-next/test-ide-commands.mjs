// Commandes du CLI proposées dans France IDE : liste reçue de l'ordinateur, saisie « / », choix.
import assert from "node:assert/strict";
import { commandChoices, commandHint, commandQuery, parseCommands } from "./src/lib/services/ide-commands.ts";

let count = 0;
async function test(name, fn) {
  try {
    await fn();
    count += 1;
    console.log("OK  " + name);
  } catch (error) {
    console.error("ÉCHEC  " + name);
    throw error;
  }
}

const sample = parseCommands([
  { name: "/usage", usage: "/usage", desc: "quota restant", level: "free" },
  { name: "/status", usage: "/status", desc: "état de la conversation", level: "free" },
  { name: "/undo", usage: "/undo", desc: "annuler la dernière modification", level: "locked" },
  { name: "/context", usage: "/context", desc: "contexte utilisé", level: "free" }
]);

await test("parseCommands : ancien FS-CLI (rien), liste mal formée, doublons, niveau inconnu", () => {
  assert.deepEqual(parseCommands(undefined), []);
  assert.deepEqual(parseCommands("x"), []);
  const list = parseCommands([null, 3, { name: "usage" }, { name: "/a b" }, { name: "//x" }, { name: "/Usage", desc: "a", level: "bizarre" }, { name: "/usage", desc: "doublon" }]);
  assert.deepEqual(list, [{ name: "/usage", usage: "/usage", desc: "a", level: "free" }]);
  assert.equal(parseCommands(Array.from({ length: 200 }, (_, index) => ({ name: "/c" + index }))).length, 80);
});

await test("commandQuery : seulement « / » suivi d'un mot, sans espace ni retour à la ligne", () => {
  assert.equal(commandQuery("/"), "");
  assert.equal(commandQuery("/Us"), "us");
  for (const text of ["", "bonjour", "/usage 7", "/usage ", " /usage", "/a\nb", "//etc", "/chemin/fichier"]) assert.equal(commandQuery(text), null, JSON.stringify(text));
});

await test("commandChoices : début du nom d'abord, puis le reste ; « / » seul les montre toutes", () => {
  assert.deepEqual(commandChoices(sample, "").map(command => command.name), ["/usage", "/status", "/undo", "/context"]);
  assert.deepEqual(commandChoices(sample, "u").map(command => command.name), ["/usage", "/undo", "/status", "/context"], "« u » : usage, undo, puis ceux qui le contiennent (status, context)");
  assert.deepEqual(commandChoices(sample, "annuler").map(command => command.name), ["/undo"], "cherche aussi dans la description");
  assert.deepEqual(commandChoices(sample, "zzz"), []);
  const many = parseCommands(Array.from({ length: 30 }, (_, index) => ({ name: "/c" + index })));
  assert.equal(commandChoices(many, "").length, 12);
});

await test("commandHint : description, ou rappel de l'autorisation à donner sur le PC", () => {
  assert.equal(commandHint(sample[0]), "quota restant");
  assert.match(commandHint(sample[2]), /telephone autoriser/);
  assert.equal(commandHint({ name: "/x", usage: "/x <n>", desc: "", level: "free" }), "/x <n>");
});

console.log(count + " tests OK");
