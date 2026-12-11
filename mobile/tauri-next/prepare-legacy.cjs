"use strict";
// Ressources de l'ancienne interface encore servies sous /legacy : KaTeX (formules) et logos des fournisseurs.
// Tout le reste de mobile/www n'est plus copié : l'application ne charge plus que l'interface Svelte.
require("./prepare-document-assets.cjs");
const fs = require("node:fs");
const path = require("node:path");
const source = path.resolve(__dirname, "../www");
const destination = path.resolve(__dirname, "public/legacy");
// Repart d'un dossier propre : les anciennes copies (js/, tauri-*.js, index.html…) ne doivent pas survivre.
fs.rmSync(destination, { recursive: true, force: true });
for (const name of ["katex", "logo"]) {
  const from = path.join(source, name);
  if (!fs.existsSync(from)) throw new Error(`mobile/www/${name} introuvable`);
  fs.cpSync(from, path.join(destination, name), { recursive: true, force: true });
}
