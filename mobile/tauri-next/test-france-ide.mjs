// France IDE (Android) : adresse, appels /api/*, appairage, reconnexion chiffrée mémorisée, scan QR et branchement natif.
// L'ordinateur est simulé avec les mêmes primitives que FS-CLI (`src/phonelink.js`) : AES-256-GCM pour l'annonce ntfy.sh,
// HMAC-SHA-256 pour la preuve d'identité.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  FranceIdeClient, IdeLinkError, MAX_ATTACHMENTS, createRememberedLinks, ideCall, ideMemory, modelButtonLabel, modelGroups, parseIdeAddress,
  currentTask, readAttachments, splitEntries, stripTaskLines, validRememberedLink
} from "./src/lib/services/france-ide.ts";
import { createIdeScanner } from "./src/lib/services/france-ide-scanner.ts";
import { IDE_CHAT_ID, createIdeChatEngine, ideAgents, ideMessages } from "./src/lib/services/ide-chat-engine.ts";

let count = 0;
async function test(name, fn) {
  try { await fn(); count += 1; } catch (error) { console.error(`ÉCHEC : ${name}`); throw error; }
}

const b64 = bytes => crypto.randomBytes(bytes).toString("base64url");
const ORIGIN = "https://demo-ide.trycloudflare.com";
const TICKET = b64(32);

function memoryVault(initial = null) {
  const vault = { value: initial, writes: 0, deletes: 0,
    async read() { return vault.value; },
    async write(value) { vault.value = value; vault.writes += 1; },
    async delete() { vault.value = null; vault.deletes += 1; } };
  return vault;
}

/** Ordinateur simulé : annonce chiffrée, identité signée, reprise de session. */
function computer({ online = true, revoked = false, forgeAnnounce = false, wrongSecret = false, seq = 10, ttl = 20 * 60000 } = {}) {
  const identity = { id: b64(32), discoveryKey: b64(32), credential: b64(32) };
  const secret = wrongSecret ? b64(32) : identity.credential;
  const hmac = (purpose, proof) => crypto.createHmac("sha256", Buffer.from(secret, "base64url")).update(purpose + ":" + JSON.stringify(proof)).digest("base64url");
  const challenges = new Map();
  const requests = [];
  const announce = () => {
    const record = { v: 1, id: identity.id, seq, origin: ORIGIN, online, revoked, expiresAt: Date.now() + ttl };
    const key = forgeAnnounce ? crypto.randomBytes(32) : Buffer.from(identity.discoveryKey, "base64url");
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from("frst-ide-link-discovery-v1"));
    const data = Buffer.concat([cipher.update(JSON.stringify(record)), cipher.final(), cipher.getAuthTag()]);
    return JSON.stringify({ event: "message", message: JSON.stringify({ v: 1, iv: iv.toString("base64url"), data: data.toString("base64url") }) });
  };
  const transport = async request => {
    requests.push(request);
    const url = new URL(request.url);
    if (url.origin === "https://ntfy.sh") return { status: 200, body: announce() + "\n" };
    if (url.origin !== ORIGIN) throw new Error("Connexion à l’ordinateur impossible.");
    if (url.pathname === "/api/identity") {
      const proof = { v: 1, id: identity.id, origin: ORIGIN, nonce: url.searchParams.get("nonce"), challenge: b64(32), expiresAt: Date.now() + 30000 };
      challenges.set(proof.challenge, proof);
      return { status: 200, body: JSON.stringify({ proof, mac: hmac("server", proof) }) };
    }
    const body = request.body ? JSON.parse(request.body) : {};
    if (url.pathname === "/api/resume") {
      const proof = challenges.get(body.challenge);
      challenges.delete(body.challenge);
      if (!proof || body.mac !== hmac("client", proof)) return { status: 401, body: JSON.stringify({ error: "Preuve invalide." }) };
      return { status: 200, body: JSON.stringify({ token: b64(32) }) };
    }
    if (url.pathname === "/api/pair") {
      if (body.ticket !== TICKET && body.pin !== "123456") return { status: 401, body: JSON.stringify({ error: "Association refusée." }) };
      return { status: 200, body: JSON.stringify({ token: "pair" + b64(32).slice(0, 36), remembered: body.remember ? { v: 1, relay: "https://ntfy.sh", ...identity, name: "PC de test" } : undefined }) };
    }
    if (url.pathname === "/api/disconnect") return { status: 200, body: JSON.stringify({ ok: true }) };
    if (url.pathname === "/api/state") return { status: request.token ? 200 : 401, body: JSON.stringify(request.token ? { revision: "1", history: [] } : { error: "Non autorisé." }) };
    return { status: 404, body: JSON.stringify({ error: "Introuvable." }) };
  };
  return { identity, transport, requests };
}

function setup(options = {}, vault = memoryVault()) {
  const pc = computer(options);
  const links = createRememberedLinks({ transport: pc.transport, vault });
  const client = new FranceIdeClient({ transport: pc.transport, links, deviceName: "Android" });
  return { pc, vault, links, client };
}

await test("adresse : tunnel HTTPS public, avec ou sans billet", () => {
  assert.deepEqual(parseIdeAddress(ORIGIN), { origin: ORIGIN, ticket: null });
  assert.deepEqual(parseIdeAddress(`${ORIGIN}/#ide-link=${TICKET}`), { origin: ORIGIN, ticket: TICKET });
});

await test("adresse : refuse http, adresses locales, port, identifiants, requête et billets invalides", () => {
  for (const value of ["http://demo-ide.trycloudflare.com/", "https://localhost/", "https://127.0.0.1/", "https://pc.local/", `${ORIGIN}:8443/`,
    "https://u:p@demo-ide.trycloudflare.com/", `${ORIGIN}/?a=1`, `${ORIGIN}/chemin`, `${ORIGIN}/#ide-link=court`, `${ORIGIN}/#autre=${TICKET}`, "pas une adresse"]) {
    assert.throws(() => parseIdeAddress(value), IdeLinkError, value);
  }
});

await test("appel : POST JSON avec jeton Bearer et erreur typée avec le code HTTP", async () => {
  const seen = [];
  const transport = async request => { seen.push(request); return request.url.endsWith("/ok") ? { status: 200, body: "{\"ok\":true}" } : { status: 429, body: "{\"error\":\"Trop de demandes.\"}" }; };
  assert.deepEqual(await ideCall(transport, { origin: ORIGIN, token: "abc" }, "/ok", { a: 1 }), { ok: true });
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].token, "abc");
  assert.equal(seen[0].body, "{\"a\":1}");
  await assert.rejects(() => ideCall(transport, { origin: ORIGIN, token: "abc" }, "/non"), error => error instanceof IdeLinkError && error.status === 429 && error.message === "Trop de demandes.");
});

await test("appel : une panne du transport devient une erreur lisible sans code HTTP", async () => {
  const transport = async () => { throw "Connexion à l’ordinateur impossible."; };
  await assert.rejects(() => ideCall(transport, { origin: ORIGIN, token: "x" }, "/api/state"), error => error instanceof IdeLinkError && error.status === undefined && /impossible/.test(error.message));
});

await test("association mémorisée : seules les données bien formées sont acceptées", () => {
  const good = { v: 1, relay: "https://ntfy.sh", id: b64(32), discoveryKey: b64(32), credential: b64(32), name: "PC", lastSeq: 3 };
  assert.equal(validRememberedLink(good).lastSeq, 3);
  assert.equal(validRememberedLink({ ...good, lastSeq: -1 }).lastSeq, 0);
  assert.throws(() => validRememberedLink({ ...good, relay: "https://autre.example" }), IdeLinkError);
  assert.throws(() => validRememberedLink({ ...good, id: "court" }), IdeLinkError);
  assert.throws(() => validRememberedLink(null), IdeLinkError);
});

await test("appairage par QR : billet envoyé, association gardée dans le coffre, appareil nommé Android", async () => {
  const { client, pc, vault } = setup();
  ideMemory.draft = "ancien brouillon";
  const session = await client.pair(`${ORIGIN}/#ide-link=${TICKET}`);
  assert.equal(session.origin, ORIGIN);
  assert.equal(session.remembered, true);
  assert.equal(client.session, session);
  assert.equal(vault.writes, 1);
  assert.equal(JSON.parse(vault.value).name, "PC de test");
  const pairBody = JSON.parse(pc.requests.find(request => request.url.endsWith("/api/pair")).body);
  assert.deepEqual([pairBody.ticket, pairBody.deviceName, pairBody.remember], [TICKET, "Android", true]);
  assert.equal(ideMemory.draft, "", "le brouillon d'une autre association est effacé");
});

await test("appairage par PIN : six chiffres exigés avant tout envoi", async () => {
  const { client, pc } = setup();
  await assert.rejects(() => client.pair(ORIGIN, "12"), /six chiffres/);
  assert.equal(pc.requests.length, 0);
  assert.ok(await client.pair(ORIGIN, "123456"));
  await assert.rejects(() => setup().client.pair(ORIGIN, "000000"), error => error.status === 401);
});

await test("appairage sans chiffrement disponible : connexion temporaire, rien n'est écrit dans le coffre", async () => {
  const pc = computer();
  const vault = memoryVault();
  const links = createRememberedLinks({ transport: pc.transport, vault, subtle: undefined });
  Object.defineProperty(links, "available", { value: false });
  const client = new FranceIdeClient({ transport: pc.transport, links });
  const session = await client.pair(`${ORIGIN}/#ide-link=${TICKET}`);
  assert.equal(session.remembered, false);
  assert.equal(vault.writes, 0);
});

await test("reconnexion : annonce chiffrée, identité vérifiée, nouveau jeton, numéro de séquence mémorisé", async () => {
  const { client, vault, pc } = setup({ seq: 42 });
  await client.pair(`${ORIGIN}/#ide-link=${TICKET}`);
  client.expire();
  const session = await client.reconnect();
  assert.equal(session.origin, ORIGIN);
  assert.match(session.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.parse(vault.value).lastSeq, 42);
  assert.ok(pc.requests.every(request => request.url.startsWith("https://")));
  assert.ok(pc.requests.filter(request => request.url.includes("/api/identity") || request.url.includes("ntfy.sh")).every(request => !request.token), "aucun jeton envoyé avant la preuve d'identité");
});

async function saved(options) {
  const pc = computer(options);
  const vault = memoryVault();
  const client = new FranceIdeClient({ transport: pc.transport, links: createRememberedLinks({ transport: pc.transport, vault }) });
  await client.links.save({ v: 1, relay: "https://ntfy.sh", ...pc.identity, name: "PC", lastSeq: 0 });
  return { client, vault, pc };
}

await test("reconnexion : annonce falsifiée, ordinateur hors ligne, annonce expirée ou révoquée", async () => {
  for (const [options, message] of [
    [{ forgeAnnounce: true }, /hors ligne ou annonce expirée/], [{ online: false }, /hors ligne ou IDE Link est suspendu/],
    [{ ttl: -1000 }, /hors ligne ou annonce expirée/], [{ revoked: true }, /révoquée/]
  ]) {
    const { client, vault } = await saved(options);
    await assert.rejects(() => client.reconnect(), message);
    assert.equal(client.session, null);
    assert.equal(vault.value === null, Boolean(options.revoked), "seule une association révoquée est oubliée");
  }
});

await test("reconnexion refusée si l'ordinateur ne prouve pas son identité (mauvais secret)", async () => {
  const { client, pc } = await saved({ wrongSecret: true });
  await assert.rejects(() => client.reconnect(), /identité de l’ordinateur/);
  assert.equal(client.session, null);
  assert.ok(!pc.requests.some(request => request.url.endsWith("/api/resume")), "aucune preuve du téléphone n'est envoyée à un ordinateur non vérifié");
});
await test("reconnexion : l'annulation arrête le processus, l'association révoquée est oubliée", async () => {
  const { client } = setup();
  await client.pair(`${ORIGIN}/#ide-link=${TICKET}`);
  client.expire();
  await assert.rejects(() => client.reconnect(() => true), /annulée/);
  assert.equal(client.session, null);
});

await test("déconnexion : accès révoqué côté ordinateur, coffre vidé, brouillon effacé", async () => {
  const { client, vault, pc } = setup();
  await client.pair(`${ORIGIN}/#ide-link=${TICKET}`);
  ideMemory.draft = "à effacer";
  await client.disconnect();
  assert.equal(client.session, null);
  assert.equal(vault.value, null);
  assert.equal(ideMemory.draft, "");
  assert.ok(pc.requests.some(request => request.url.endsWith("/api/disconnect") && request.token));
  await assert.rejects(() => client.call("/api/state"), /Connecte d’abord/);
});

await test("chargement du coffre : une valeur illisible ou trop longue est refusée", async () => {
  const bad = createRememberedLinks({ transport: async () => ({ status: 200, body: "" }), vault: memoryVault("pas du json") });
  await assert.rejects(() => bad.load(), IdeLinkError);
  const long = createRememberedLinks({ transport: async () => ({ status: 200, body: "" }), vault: memoryVault("x".repeat(16385)) });
  await assert.rejects(() => long.load(), /trop longue/);
  const empty = createRememberedLinks({ transport: async () => ({ status: 200, body: "" }), vault: memoryVault(null) });
  assert.equal(await empty.load(), null);
});

await test("affichage : messages, activité, flux en direct, modèles et pièces jointes", async () => {
  const split = splitEntries({ history: [{ type: "user", text: "salut" }, { type: "result", lines: ["a", "b"] }, { type: "assistant", text: "bonjour" }], live: "en cours" });
  assert.deepEqual(split.messages.map(entry => entry.type), ["user", "assistant", "assistant"]);
  assert.equal(split.messages.at(-1).streaming, true);
  assert.equal(split.activity.length, 1);
  const catalog = { modelId: 2, models: [{ id: 1, name: "A", provider: "P1" }, { id: 2, name: "B", provider: "P1" }, { id: 3, name: "C" }], reasoning: { levels: ["low"], level: "low" } };
  assert.deepEqual(modelGroups(catalog).map(group => [group.provider, group.models.length]), [["P1", 2], ["Autres", 1]]);
  assert.equal(modelButtonLabel(catalog), "B · Faible ▾");
  assert.equal(modelButtonLabel(null), "Modèle et réflexion ▾");
  const [attachment] = await readAttachments([new File(["abc"], "note.txt", { type: "text/plain" })]);
  assert.deepEqual(attachment, { name: "note.txt", kind: "file", data: "data:text/plain;base64,YWJj" });
  await assert.rejects(() => readAttachments(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => new File(["a"], "a.txt"))), /Maximum 10/);
  await assert.rejects(() => readAttachments([new File([new Uint8Array(2 * 1024 * 1024 + 1)], "gros.bin")]), /2 Mio/);
});

await test("scan QR : permission demandée, annulation sans erreur, QR étranger refusé", async () => {
  const calls = [];
  const driver = (permission, content) => ({
    async checkPermissions() { calls.push("check"); return permission; },
    async requestPermissions() { calls.push("request"); return "granted"; },
    async scan() { calls.push("scan"); return { content }; },
    async cancel() { calls.push("cancel"); }
  });
  assert.equal(await createIdeScanner(true, driver("granted", `${ORIGIN}/#ide-link=${TICKET}`)).scan(), `${ORIGIN}/#ide-link=${TICKET}`);
  assert.deepEqual(calls, ["check", "scan"]);
  calls.length = 0;
  await createIdeScanner(true, driver("prompt", ORIGIN)).scan();
  assert.deepEqual(calls, ["check", "request", "scan"]);
  await assert.rejects(() => createIdeScanner(true, driver("granted", "WIFI:S:maison;T:WPA;P:secret;;")).scan(), IdeLinkError);
  await assert.rejects(() => createIdeScanner(true, { ...driver("denied"), requestPermissions: async () => "denied" }).scan(), /caméra/);
  await assert.rejects(() => createIdeScanner(false, driver("granted", ORIGIN)).scan(), /app mobile/);
  let reject;
  const scanner = createIdeScanner(true, { ...driver("granted"), scan: () => new Promise((_, fail) => { reject = fail; }), cancel: async () => reject(new Error("annulé")) });
  const pending = scanner.scan();
  await new Promise(resolve => setTimeout(resolve, 0));
  await scanner.cancel();
  assert.equal(await pending, null);
});

await test("branchement natif : commandes Rust, plugin caméra, capacité Android, bouton réservé à Android", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const lib = read("./src-tauri/src/lib.rs");
  for (const command of ["ide_link_request", "ide_link_vault_read", "ide_link_vault_write", "ide_link_vault_delete"]) {
    assert.ok(lib.includes(`ide_link::${command}`), `${command} doit être enregistrée`);
    assert.ok(read("./src/lib/services/france-ide.ts").includes(`"${command}"`), `${command} doit être appelée par le service`);
  }
  assert.ok(lib.includes("tauri_plugin_barcode_scanner::init()"));
  // version release Android : R8 casse ML Kit sans ces règles (app qui quitte au scan) ; gen/ est recréé par la CI
  const rules = read("./android-proguard-extra.pro");
  assert.match(rules, /-keep class com\.google\.mlkit\.\*\* \{ \*; \}/);
  assert.match(rules, /-keep class com\.google\.android\.gms\.internal\.mlkit_\*\* \{ \*; \}/);
  for (const flow of ["tauri-android-preview.yml", "tauri-android-publish.yml"]) {
    const text = readFileSync(new URL(`../../.github/workflows/${flow}`, import.meta.url), "utf8");
    const init = text.indexOf("android init");
    const copy = text.indexOf("scripts/android-native.cjs");
    const build = text.indexOf("android build");
    assert.ok(init > 0 && copy > init && build > copy, `${flow} : personnalisations Android copiées entre init et build`);
  }
  // bord gauche rendu à l'app (geste retour d'Android) : patch de MainActivity.kt, recréé par la CI
  const { patchMainActivity } = createRequire(import.meta.url)("./scripts/android-native.cjs");
  const generated = "package org.exemple\n\nimport android.os.Bundle\nimport androidx.activity.enableEdgeToEdge\n\nclass MainActivity : TauriActivity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    enableEdgeToEdge()\n    super.onCreate(savedInstanceState)\n  }\n}\n";
  const patched = patchMainActivity(generated);
  assert.match(patched, /super\.onCreate\(savedInstanceState\)\n    keepLeftEdgeForSidebar\(\)/);
  assert.match(patched, /import android\.graphics\.Rect/);
  assert.match(patched, /import android\.os\.Build/);
  assert.match(patched, /systemGestureExclusionRects/);
  assert.equal(patched.trimEnd().endsWith("}"), true);
  assert.equal(patchMainActivity(patched), null, "déjà patché : rien à refaire");
  assert.throws(() => patchMainActivity("class MainActivity {}"), /inattendu/);
  assert.match(read("./src/components/AppLayout.svelte"), /touch\.clientX < 14 && !\/Android\/i\.test\(navigator\.userAgent\)/);
  assert.match(read("./src-tauri/Cargo.toml"), /tauri-plugin-barcode-scanner/);
  const capability = JSON.parse(read("./src-tauri/capabilities/android-ide-link.json"));
  assert.deepEqual(capability.platforms, ["android", "iOS"]);
  assert.match(read("./src-tauri/Info.ios.plist"), /NSCameraUsageDescription<\/key><string>[^<]*QR/);
  const runtime = read("./src/lib/services/france-ide-runtime.ts");
  assert.match(runtime, /iPhone\|iPad/, "France IDE doit être proposé sur iPhone et iPad");
  assert.match(runtime, /return "iPhone"/);
  assert.ok(capability.permissions.includes("barcode-scanner:allow-scan"));
  assert.match(read("./src/components/AppLayout.svelte"), /onfranceide=\{franceIdeAvailable\(\)/);
  assert.match(read("./src/components/Sidebar.svelte"), /\{#if onfranceide\}/);
  assert.ok(!/connect-src[^;"]*(trycloudflare|ntfy)/.test(read("./src-tauri/tauri.conf.json")), "aucune requête de la page : tout passe par Rust");
});

await test("France IDE réutilise le chat de base : messages, modèles, envoi, arrêt et pièces jointes", async () => {
  const entries = [
    { type: "user", text: "Bonjour" }, { type: "reason", text: "…" }, { type: "assistant", text: "" },
    { type: "assistant", lines: ["Salut", "toi"], streaming: true }, { type: "info", text: "ignoré" }
  ];
  assert.deepEqual(ideMessages(entries), [
    { index: 0, role: "user", content: "Bonjour" }, { index: 1, role: "assistant", content: "Salut\ntoi" }
  ]);
  const catalog = { modelId: 2, models: [{ id: 1, name: "A", provider: "P1" }, { id: 2, name: "B" }] };
  assert.deepEqual(ideAgents(catalog).map(agent => [agent.id, agent.name, agent.provider, agent.available, agent.isDefault]), [[1, "A", "P1", true, false], [2, "B", "", true, true]]);
  assert.deepEqual(ideAgents(null), []);

  const calls = [];
  let accept = true;
  const port = {
    async submit(prompt, files) { calls.push(["submit", prompt, files.map(file => file.name)]); return accept; },
    async interrupt() { calls.push(["interrupt"]); },
    async selectModel(id) { calls.push(["model", id]); }
  };
  let changes = 0;
  const engine = createIdeChatEngine(port, () => { changes += 1; });
  const toasts = [];
  let refreshed = 0;
  engine.attach({ changed: () => { refreshed += 1; }, toast: (text, error) => toasts.push([text, error]) });
  assert.equal(engine.state().id, IDE_CHAT_ID);
  assert.equal(engine.state().ready, true);
  assert.equal(engine.state().composer.webSearchMode, "disabled");
  assert.equal(engine.send("   "), false, "un message vide ne part pas");

  engine.update({ title: "Projet", entries, busy: false, agentId: 2 });
  assert.equal(engine.state().title, "Projet");
  assert.equal(engine.state().messages.length, 2);
  assert.equal(engine.state().composer.agentId, 2);
  assert.equal(engine.live().active, false);
  assert.ok(refreshed > 0 && changes > 0, "chaque mise à jour prévient le chat et l'écran");

  engine.addFiles([new File(["x"], "a.txt", { type: "text/plain" }), new File(["y"], "b.png", { type: "image/png" })]);
  assert.deepEqual(engine.state().composer.attachments.map(item => [item.name, item.kind]), [["a.txt", "file"], ["b.png", "image"]]);
  assert.equal(engine.attachmentPreview(engine.state().composer.attachments[0].id), "", "pas d'aperçu pour un fichier");
  assert.match(engine.attachmentPreview(engine.state().composer.attachments[1].id), /^blob:/);
  engine.removeAttachment(engine.state().composer.attachments[0].id);
  assert.equal(engine.state().composer.attachments.length, 1);
  engine.addFiles(Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => new File(["z"], `f${i}.txt`)));
  assert.equal(engine.state().composer.attachments.length, 1, "au-delà de la limite, rien n'est ajouté");
  assert.equal(toasts.at(-1)[1], true);

  assert.equal(engine.send("  Fais ceci  "), true);
  assert.equal(engine.state().busy, true, "occupé pendant l'envoi");
  assert.equal(engine.live().active, true);
  assert.equal(engine.send("deuxième"), false, "pas d'envoi pendant un envoi");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls.at(-1), ["submit", "Fais ceci", ["b.png"]]);
  assert.equal(engine.state().composer.attachments.length, 0);
  assert.equal(engine.state().busy, false);

  accept = false;
  engine.addFiles([new File(["w"], "c.txt")]);
  assert.equal(engine.send("raté"), true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(engine.state().draft, { seq: 1, text: "raté" }, "le texte revient dans la zone de saisie");
  assert.deepEqual(engine.state().composer.attachments.map(item => item.name), ["c.txt"], "les fichiers aussi");

  engine.update({ title: "Projet", entries, busy: true, agentId: 2 });
  assert.equal(engine.send("occupé"), true, "pendant que l'agent travaille, un message part dans la file d'attente de l'ordinateur");
  assert.deepEqual(calls.at(-1), ["submit", "occupé", ["c.txt"]], "avec la pièce jointe encore en attente");
  engine.stop();
  assert.equal(engine.state().stopping, true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls.at(-1), ["interrupt"]);
  engine.setAgent(1);
  assert.deepEqual(calls.at(-1), ["model", 1]);
  engine.detach();
});

await test("France IDE : le chat n'affiche que l'étape en cours, pas la liste de tâches de l'agent", () => {
  const text = "- [x] Explorer le projet\n[~] Coller une image\n- [ ] Réglages\n\nVoici le résultat.";
  assert.equal(stripTaskLines(text), "Voici le résultat.");
  assert.equal(stripTaskLines("Bonjour\n\nÀ bientôt"), "Bonjour\n\nÀ bientôt", "un texte sans liste n'est pas modifié");
  assert.equal(stripTaskLines("Texte\n- ["), "Texte", "une ligne de liste en cours d'écriture n'apparaît pas");
  assert.deepEqual(ideMessages([{ type: "assistant", text: "- [ ] A\n- [~] B" }, { type: "assistant", text: "Fini." }]).map(item => item.content), ["Fini."]);
  const reply = (body) => ({ type: "assistant", text: body });
  assert.equal(currentTask([{ type: "user", text: "go" }, reply("- [ ] A\n- [ ] B\n[~] A")]), "A");
  assert.equal(currentTask([{ type: "user", text: "go" }, reply("[~] A"), reply("[x] A\n[~] B")]), "B");
  assert.equal(currentTask([{ type: "user", text: "go" }, reply("[~] A"), reply("[x] A")]), null, "tout est fait");
  assert.equal(currentTask([reply("[~] ancienne"), { type: "user", text: "autre" }, reply("Réponse")]), null, "une demande plus ancienne ne compte plus");
});

const readSource = path => readFileSync(new URL(path, import.meta.url), "utf8");
await test("l'écran France IDE affiche ChatPane, sans formulaire de saisie propre, et laisse voir la caméra pendant le scan", () => {
  const dialog = readSource("./src/components/FranceIdeDialog.svelte");
  assert.match(dialog, /import ChatPane from "\.\/ChatPane\.svelte"/);
  assert.match(dialog, /<ChatPane \{chat\} \{commands\} aboveComposer=\{pendingPopup\} \/>/);
  assert.match(dialog, /commands = parseCommands\(data\.commands\)/, "la liste des commandes vient de l'ordinateur, à chaque état");
  assert.match(dialog, /commands = \[\]/, "elle est vidée à la déconnexion");
  assert.match(dialog, /chat\.variant = "ide"/);
  assert.ok(!/<form class="compose"/.test(dialog), "la saisie est celle du chat de base");
  assert.match(dialog, /const tabs = \["chat", "activity", "settings"\]/);
  assert.match(dialog, /classList\.toggle\("ide-scanning", on\)/);
  assert.match(dialog, /:global\(html\.ide-scanning\)[^}]*background: transparent !important/);
  assert.match(dialog, /:global\(html\.ide-scanning body\) \{ visibility: hidden; \}/);
  assert.match(readSource("./src/components/ChatComposer.svelte"), /\{#if chat\.variant !== "ide"\}/);
  assert.match(readSource("./src/components/ChatMessage.svelte"), /\{#if chat\.variant !== "ide"\}/);
});

await test("France IDE : fenêtre pleine zone visible, vues dans le menu latéral, liste des modèles bornée", () => {
  const dialog = readSource("./src/components/FranceIdeDialog.svelte");
  const pane = readSource("./src/components/ChatPane.svelte");
  // La fenêtre suit la zone visible (clavier compris) au lieu d'être centrée sur l'écran entier.
  assert.match(dialog, /inset: var\(--ios-viewport-top, 0px\) 0 auto 0; margin: 0 auto/);
  assert.match(dialog, /height: var\(--ios-viewport-height, 100dvh\)/);
  assert.doesNotMatch(dialog, /margin: auto; width: min\(960px/);
  // Plus de barre d'onglets : les trois vues sont dans le menu des 3 barres.
  assert.doesNotMatch(dialog, /role="tab"|role="tablist"|class="navigation"/);
  assert.match(dialog, /<nav id="ide-menu" class="drawer"/);
  assert.match(dialog, /\{#each tabs as name \(name\)\}[\s\S]*?class="drawer-item"/);
  assert.match(dialog, /aria-controls="ide-menu" aria-expanded=\{menuOpen\}/);
  assert.match(dialog, /oncancel=\{cancel\}/);
  // La marge basse n'est comptée qu'une fois (ligne d'état), et pas du tout sous le clavier.
  assert.match(dialog, /\.ide-chat :global\(\.composer\) \{ padding-bottom: 4px; \}/);
  assert.match(dialog, /\.status \{[^}]*var\(--fs-safe-bottom, 0px\)/);
  // Dans France IDE, le chat n'a plus son propre bouton de barre latérale ; la liste des modèles défile.
  assert.match(pane, /\{#if chat\.variant !== "ide"\}<button id="menu-toggle"/);
  assert.match(pane, /style:max-height=\{menuMax \? menuMax \+ "px" : undefined\}/);
  assert.match(readSource("./src/styles/chat.css"), /\.chat-pane \.model-menu \{ overflow-y: auto;/);
});

console.log(`test-france-ide : ${count} tests réussis`);

await test("France IDE : les commandes du CLI sont proposées quand on tape « / », sans toucher au menu des skills", () => {
  const composer = readSource("./src/components/ChatComposer.svelte");
  const pane = readSource("./src/components/ChatPane.svelte");
  assert.match(pane, /<ChatComposer \{chat\} \{skills\} \{commands\} \/>/);
  assert.match(composer, /const commandMenu = \$derived\(!skills && commands\.length > 0/, "pas de menu de commandes quand les skills France Student sont là");
  assert.match(composer, /id="command-menu"/);
  assert.match(composer, /aria-controls=\{skillMenu \? "skill-menu" : commandMenu \? "command-menu" : undefined\}/);
  assert.match(composer, /selectSkill\(item\.name\.slice\(1\)\)/, "choisir une commande la met dans la saisie, sans l'envoyer");
});

await test("France IDE : la demande de validation s'affiche en popup juste au-dessus de la barre de saisie (Valider / Refuser)", () => {
  const dialog = readSource("./src/components/FranceIdeDialog.svelte");
  const pane = readSource("./src/components/ChatPane.svelte");
  assert.ok(pane.indexOf("{@render aboveComposer?.()}") !== -1 && pane.indexOf("{@render aboveComposer?.()}") < pane.indexOf("<ChatComposer {chat}"), "le contenu est rendu juste avant la saisie");
  assert.match(dialog, /\{#snippet pendingPopup\(\)\}\{#if pending\.length\}/);
  assert.match(dialog, /class="pending popup" role="alert"/);
  assert.match(dialog, /void decide\(item, "o"\)\}>Valider<\/button>/);
  assert.match(dialog, /void decide\(item, "n"\)\}>Refuser<\/button>/);
  assert.match(dialog, /disabled=\{answering === item\.id\}/, "une seule réponse par demande");
  assert.ok(!/<div class="pending">/.test(dialog), "plus de bloc de validation en haut du chat");
});
