// Travail de l'agent dans France IDE : étapes, modifications (diff), durée mesurée et tokens estimés.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  advanceClock, describeWork, diffClass, estimateTokens, formatDuration, formatTokens, lastTurn, looksLikeDiff, startClock, thinkingOver, workItems
} from "./src/lib/services/ide-work.ts";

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

await test("lastTurn : tout ce qui suit le dernier message de l'utilisateur, réponse en direct comprise", () => {
  const history = [{ type: "user", text: "a" }, { type: "reason", text: "ancien" }, { type: "user", text: "b" }, { type: "reason", text: "pense" }, { type: "result", lines: ["ok"] }];
  assert.deepEqual(lastTurn({ history }).map(entry => entry.type), ["reason", "result"]);
  assert.deepEqual(lastTurn({ history, live: "début" }).map(entry => entry.type), ["reason", "result", "assistant"]);
  assert.equal(lastTurn({ history, live: "début" }).at(-1).streaming, true);
  assert.deepEqual(lastTurn({}), []);
  assert.equal(lastTurn({ history: [{ type: "reason", text: "x" }] }).length, 1);
});

await test("diffClass et looksLikeDiff : lignes ajoutées, retirées, blocs", () => {
  assert.deepEqual(["+a", "-b", "@@ -1 +1 @@", "+++ f", "--- f", " ctx", ""].map(diffClass), ["add", "del", "hunk", "meta", "meta", "ctx", "ctx"]);
  assert.equal(looksLikeDiff(["@@ -1,2 +1,2 @@", " a", "-b", "+c"]), true);
  assert.equal(looksLikeDiff(["-b", "+c"]), true);
  assert.equal(looksLikeDiff(["- un", "- deux", "- trois"]), false, "une simple liste n'est pas un diff");
  assert.equal(looksLikeDiff(["résultat", "ok"]), false);
});

await test("workItems : outil + résultat fusionnés, modification détectée par le nom ou le diff", () => {
  const turn = [
    { type: "reason", text: "Je lis le fichier" },
    { type: "tool", name: "read_file", arg: "src/a.ts" },
    { type: "result", lines: ["contenu"] },
    { type: "tool", name: "edit_file", arg: "src/a.ts", lines: ["-ancien", "+nouveau"] },
    { type: "tool", name: "run", arg: "npm test", lines: ["@@ -1 +1 @@", "-x", "+y"] },
    { type: "error", text: "échec" },
    { type: "assistant", text: "Terminé" }
  ];
  const items = workItems(turn, false);
  assert.deepEqual(items.map(item => item.kind), ["think", "tool", "change", "change", "note"]);
  assert.deepEqual(items.map(item => item.label), ["Réflexion", "read_file · src/a.ts", "edit_file · src/a.ts", "run · npm test", "Erreur"]);
  assert.deepEqual(items[1].detail, ["contenu"]);
  assert.deepEqual(items[2].detail, ["-ancien", "+nouveau"]);
  assert.deepEqual(items.map(item => item.status), ["done", "done", "done", "done", "error"]);
});

await test("workItems : la dernière étape sans résultat est « en cours » tant que l'agent travaille", () => {
  const turn = [{ type: "tool", name: "read_file", arg: "a" }, { type: "result", text: "ok" }, { type: "tool", name: "grep", arg: "x" }];
  assert.deepEqual(workItems(turn, true).map(item => item.status), ["done", "running"]);
  assert.deepEqual(workItems(turn, false).map(item => item.status), ["done", "done"]);
  // Un outil dont le résultat est arrivé n'est plus « en cours ».
  assert.deepEqual(workItems(turn.slice(0, 2), true).map(item => item.status), ["done"]);
  assert.deepEqual(workItems([{ type: "reason", text: "..." }], true).map(item => item.status), ["running"]);
});

await test("workItems : texte long tronqué, étiquette courte, 40 étapes au plus", () => {
  const long = Array.from({ length: 100 }, (_, index) => "ligne " + index);
  const [item] = workItems([{ type: "tool", name: "write_file", arg: "x".repeat(300), lines: long }], false);
  assert.ok(item.label.length <= 90 && item.label.endsWith("…"));
  assert.equal(item.detail.length, 61);
  assert.equal(item.detail.at(-1), "… 40 lignes de plus");
  const many = Array.from({ length: 70 }, (_, index) => ({ type: "tool", name: "t" + index, arg: "a" }));
  assert.equal(workItems(many, false).length, 40);
  assert.equal(workItems(many, false).at(-1).label, "t69 · a");
});

await test("durée et tokens : formats et estimation (1 token ≈ 4 caractères, réponse et réflexion seulement)", () => {
  assert.deepEqual([0, 999, 12_000, 59_999, 65_000, 3_605_000].map(formatDuration), ["0 s", "0 s", "12 s", "59 s", "1 min 05 s", "60 min 05 s"]);
  assert.deepEqual([0, 999, 1000, 1234, 15_800].map(formatTokens), ["0", "999", "1,0 k", "1,2 k", "15,8 k"]);
  const turn = [{ type: "reason", text: "a".repeat(40) }, { type: "tool", name: "x", text: "z".repeat(4000) }, { type: "assistant", lines: ["b".repeat(10), "c".repeat(9)] }];
  assert.equal(estimateTokens(turn), 15);
  assert.equal(estimateTokens([]), 0);
});

await test("chronomètre : la réflexion se termine dès qu'un outil ou la réponse apparaît", () => {
  const clock = startClock(1000);
  const thinking = [{ type: "reason", text: "..." }];
  assert.equal(thinkingOver(thinking), false);
  assert.equal(advanceClock(clock, thinking, 5000), clock, "rien ne change tant que l'agent réfléchit");
  const over = advanceClock(clock, [...thinking, { type: "tool", name: "read_file" }], 9000);
  assert.deepEqual(over, { startedAt: 1000, thinkEndedAt: 9000, endedAt: null });
  assert.equal(advanceClock(over, [{ type: "assistant", text: "x" }], 20_000), over, "la fin de réflexion n'est notée qu'une fois");
  const ended = { startedAt: 0, thinkEndedAt: null, endedAt: 3000 };
  assert.equal(advanceClock(ended, [{ type: "assistant", text: "x" }], 9000), ended);
});

await test("describeWork : résumé selon l'étape (réflexion, outil, rédaction, terminé)", () => {
  const reasoning = [{ type: "reason", text: "a".repeat(80) }];
  let view = describeWork({ clock: startClock(0), now: 8000, active: true, turn: reasoning, items: workItems(reasoning, true) });
  assert.equal(view.headline, "Réflexion… 8 s");
  assert.equal(view.meta, "Réflexion 8 s · Durée 8 s · ≈ 20 tokens");

  const tooling = [...reasoning, { type: "tool", name: "edit_file", arg: "a.ts", lines: ["-x", "+y"] }, { type: "tool", name: "grep", arg: "z" }];
  const clock = advanceClock(startClock(0), tooling, 8000);
  view = describeWork({ clock, now: 15_000, active: true, turn: tooling, items: workItems(tooling, true) });
  assert.equal(view.headline, "grep · z");
  assert.equal(view.meta, "Réflexion 8 s · Durée 15 s · ≈ 20 tokens · 2 actions · 1 modification");

  const writing = [...tooling, { type: "assistant", text: "Voici", streaming: true }];
  view = describeWork({ clock, now: 16_000, active: true, turn: writing, items: workItems(writing, true).map(item => ({ ...item, status: "done" })) });
  assert.equal(view.headline, "Rédaction de la réponse…");

  view = describeWork({ clock: { ...clock, endedAt: 65_000 }, now: 99_000, active: false, turn: writing, items: workItems(writing, false) });
  assert.equal(view.headline, "Terminé en 1 min 05 s");
  assert.match(view.meta, /Durée 1 min 05 s/);

  assert.deepEqual(describeWork({ clock: null, now: 0, active: false, turn: [], items: [] }), { headline: "Dernière demande", meta: "" });
  assert.equal(describeWork({ clock: null, now: 0, active: true, turn: [], items: [] }).headline, "Travail en cours…");
});

await test("workItems : statut, durée et diff fournis par FS-CLI font foi", () => {
  const turn = [
    { type: "reason", text: "Je lis", ms: 3000 },
    { type: "tool", name: "Read", arg: "src/a.js", tool: "read_file", status: "done", ms: 1200 },
    { type: "tool", name: "Update", arg: "src/a.js", tool: "edit_file", status: "done", ms: 400, diff: { added: 1, removed: 1, lines: [{ t: "-", n: 3, line: "a" }, null, { t: "+", n: 3, line: "b" }, { t: " ", n: 4, line: "c" }] } },
    { type: "tool", name: "PowerShell", arg: "npm test", tool: "shell", status: "running" }
  ];
  const items = workItems(turn, true);
  assert.deepEqual(items.map(item => item.kind), ["think", "tool", "change", "tool"]);
  assert.deepEqual(items.map(item => item.label), ["Réflexion · 3 s", "Read · src/a.js · 1 s", "Update · src/a.js (+1 −1)", "PowerShell · npm test"]);
  assert.deepEqual(items[2].detail, ["-a", "@@ ⋮", "+b", " c"]);
  assert.deepEqual(items.map(item => diffClass(item.detail[0] ?? "")), ["ctx", "ctx", "del", "ctx"]);
  assert.deepEqual(items.map(item => item.status), ["done", "done", "done", "running"]);
  assert.deepEqual(workItems(turn, false).map(item => item.status), ["done", "done", "done", "running"], "le statut de FS-CLI fait foi, même hors travail");
  assert.equal(workItems([{ type: "tool", name: "Read", arg: "x", status: "error" }], false)[0].status, "error");
  assert.equal(workItems([{ type: "tool", name: "Write", arg: "x", tool: "write_file", status: "done" }], false)[0].kind, "change");
  const big = { added: 300, removed: 0, lines: Array.from({ length: 200 }, (_, index) => ({ t: "+", n: index, line: "l" + index })) };
  const [capped] = workItems([{ type: "tool", name: "Write", arg: "x", status: "done", diff: big }], false);
  assert.equal(capped.detail.length, 121);
  assert.equal(capped.detail.at(-1), "… 80 lignes de plus");
});

await test("describeWork : durées et tokens de FS-CLI, avancés entre deux relevés", () => {
  const turn = [{ type: "tool", name: "Read", arg: "a", status: "running", tool: "read_file" }];
  const server = { work: { active: true, elapsedMs: 8000, thinking: false, thinkMs: 5000, tokens: 420, exact: false }, at: 1000 };
  let view = describeWork({ clock: null, now: 4000, active: true, turn, items: workItems(turn, true), server });
  assert.equal(view.headline, "Read · a");
  assert.equal(view.meta, "Réflexion 5 s · Durée 11 s · ≈ 420 tokens · 1 action");

  const thinking = { work: { active: true, elapsedMs: 2000, thinking: true, thinkMs: 2000, tokens: 0 }, at: 0 };
  view = describeWork({ clock: null, now: 3000, active: true, turn: [], items: [], server: thinking });
  assert.equal(view.headline, "Réflexion… 5 s");
  assert.equal(view.meta, "Réflexion 5 s · Durée 5 s");

  const done = { work: { active: false, elapsedMs: 65_000, thinkMs: 5000, tokens: 1234, exact: true }, at: 0 };
  view = describeWork({ clock: null, now: 999_999, active: false, turn: [{ type: "assistant", text: "ok" }], items: [], server: done });
  assert.equal(view.headline, "Terminé en 1 min 05 s", "la durée ne grandit plus quand la demande est finie");
  assert.equal(view.meta, "Réflexion 5 s · Durée 1 min 05 s · 1,2 k tokens");

  // Un FS-CLI plus ancien n'envoie pas `work` : le téléphone mesure lui-même.
  view = describeWork({ clock: startClock(0), now: 8000, active: true, turn: [], items: [], server: null });
  assert.equal(view.headline, "Réflexion… 8 s");
});

await test("France IDE : la vue du travail est affichée entre les questions et la conversation, durée mesurée avec performance", () => {
  const dialog = readFileSync(new URL("./src/components/FranceIdeDialog.svelte", import.meta.url), "utf8");
  assert.match(dialog, /<IdeWorkFeed items=\{workList\} headline=\{work\.headline\} meta=\{work\.meta\} active=\{workActive\} \/>/);
  assert.ok(dialog.indexOf("<IdeWorkFeed") < dialog.indexOf('<div class="ide-chat">'));
  assert.match(dialog, /turn = lastTurn\(data\)/);
  assert.match(dialog, /serverWork = data\.work && typeof data\.work === "object" \? \{ work: data\.work, at: performance\.now\(\) \} : null/);
  assert.match(dialog, /clock = startClock\(performance\.now\(\)\)/);
  assert.doesNotMatch(dialog, /\[\.\]/, "aucun caractère parasite dans les appels");
  const feed = readFileSync(new URL("./src/components/IdeWorkFeed.svelte", import.meta.url), "utf8");
  assert.match(feed, /:global\(:root\.ios-keyboard-open\) \.work \.body \{ display: none; \}/);
  assert.match(feed, /\.ln\.add/);
  assert.match(feed, /\.ln\.del/);
});

console.log(`test-svelte-ide-work : ${count} tests réussis`);
