// Personnalisations natives Android appliquées au projet généré (src-tauri/gen est ignoré par git et recréé par
// « tauri android init ») : à lancer après « tauri android init », avant « tauri android build ».
//   1. règles R8 (ML Kit, scan du QR code France IDE) : android-proguard-extra.pro → app/proguard-extra.pro ;
//   2. MainActivity : bande du bord gauche rendue à l'app, pour que le balayage qui ouvre la barre latérale ne soit
//      pas pris par le geste « retour » d'Android (navigation par gestes).
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const appDir = path.join(root, "src-tauri", "gen", "android", "app");
const rules = path.join(root, "android-proguard-extra.pro");

const IMPORTS = ["android.graphics.Rect", "android.os.Build"];
const METHOD = `
  /**
   * Bord gauche rendu à l'app : le geste « retour » d'Android ne prend plus le balayage qui ouvre la barre latérale.
   * Android limite l'exclusion à 200 dp de haut par bord : bande de 32 dp au milieu de l'écran, un peu vers le bas.
   */
  private fun keepLeftEdgeForSidebar() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    window.decorView.addOnLayoutChangeListener { view, left, top, _, bottom, _, _, _, _ ->
      val density = view.resources.displayMetrics.density
      val height = bottom - top
      val span = minOf(height, (200 * density).toInt())
      val from = (top + height * 0.55 - span / 2).toInt().coerceIn(top, bottom - span)
      view.systemGestureExclusionRects = listOf(Rect(left, from, left + (32 * density).toInt(), from + span))
    }
  }
`;

/** Ajoute l'exclusion du bord gauche à un MainActivity.kt généré ; renvoie null si déjà fait ou si la forme est inattendue. */
function patchMainActivity(source) {
  if (source.includes("keepLeftEdgeForSidebar")) return null;
  const call = /(\n[ \t]*)super\.onCreate\(savedInstanceState\)/;
  if (!call.test(source)) throw new Error("MainActivity.kt inattendu : super.onCreate(savedInstanceState) introuvable");
  let out = source.replace(call, (all, indent) => `${all}${indent}keepLeftEdgeForSidebar()`);
  const missing = IMPORTS.filter(name => !out.includes(`import ${name}`));
  if (missing.length) out = out.replace(/(\nimport [^\n]+)/, `$1${missing.map(name => `\nimport ${name}`).join("")}`);
  const close = out.lastIndexOf("}");
  if (close < 0) throw new Error("MainActivity.kt inattendu : accolade finale introuvable");
  return `${out.slice(0, close).replace(/\s*$/, "\n")}${METHOD}}\n`;
}

module.exports = { patchMainActivity };

if (require.main === module) {
  if (!fs.existsSync(rules)) { console.error(`Règles introuvables : ${rules}`); process.exit(1); }
  if (!fs.existsSync(appDir)) { console.error(`Projet Android absent : lance d'abord « npm run tauri -- android init » (${appDir})`); process.exit(1); }
  fs.copyFileSync(rules, path.join(appDir, "proguard-extra.pro"));
  console.log("Règles R8 copiées : app/proguard-extra.pro");

  const javaDir = path.join(appDir, "src", "main", "java");
  const found = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "MainActivity.kt") found.push(full);
    }
  })(javaDir);
  if (found.length !== 1) { console.error(`Un seul MainActivity.kt est attendu, ${found.length} trouvé(s).`); process.exit(1); }
  const patched = patchMainActivity(fs.readFileSync(found[0], "utf8"));
  if (patched) fs.writeFileSync(found[0], patched);
  console.log(`MainActivity : bord gauche ${patched ? "rendu à l'app" : "déjà réglé"} (${path.relative(appDir, found[0])})`);
}
