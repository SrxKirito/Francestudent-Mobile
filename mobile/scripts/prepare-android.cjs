const fs = require('node:fs'), path = require('node:path'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const BACKGROUND = '#0f0f10';

function cap(...args) {
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules/@capacitor/cli/bin/capacitor'), ...args], {cwd:root, stdio:'inherit'});
  if (result.status !== 0) process.exit(result.status || 1);
}
function write(file, text) { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, text); }
function copy(from, to) { fs.mkdirSync(path.dirname(to), {recursive:true}); fs.copyFileSync(from, to); }

if (!fs.existsSync(path.join(root, 'android'))) cap('add', 'android');

// 1. Plugins natifs et activité principale (toutes les sources de android-native).
const java = path.join(root, 'android/app/src/main/java/org/francestudent/chat');
fs.mkdirSync(java, {recursive:true});
const nativeDir = path.join(root, 'android-native');
const natives = fs.readdirSync(nativeDir).filter(name => name.endsWith('.java'));
for (const name of natives) copy(path.join(nativeDir, name), path.join(java, name));

// 2. Dépendances Gradle.
const gradle = path.join(root, 'android/app/build.gradle');
let text = fs.readFileSync(gradle, 'utf8');
if (!text.includes('play-services-code-scanner')) text += "\ndependencies { implementation 'com.google.android.gms:play-services-code-scanner:16.1.0' }\n";
fs.writeFileSync(gradle, text);

// 3. Manifeste : autorisations, reconnaissance vocale, FileProvider (idempotent).
const res = path.join(root, 'android/app/src/main/res');
const manifestPath = path.join(root, 'android/app/src/main/AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');
const permissions = [
  'android.permission.INTERNET',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.POST_NOTIFICATIONS'
];
const missing = permissions.filter(name => !manifest.includes(`android:name="${name}"`));
if (missing.length) manifest = manifest.replace('</manifest>', missing.map(name => `    <uses-permission android:name="${name}" />\n`).join('') + '</manifest>');
if (!manifest.includes('android.speech.RecognitionService')) {
  manifest = manifest.replace('</manifest>', '    <queries>\n        <intent>\n     <action android:name="android.speech.RecognitionService" />\n        </intent>\n    </queries>\n</manifest>');
}
if (!manifest.includes('androidx.core.content.FileProvider')) {
  manifest = manifest.replace('</application>', ' <provider android:name="androidx.core.content.FileProvider" android:authorities="${applicationId}.fileprovider" android:exported="false" android:grantUriPermissions="true">\n     <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/file_paths" />\n        </provider>\n    </application>');
}
fs.writeFileSync(manifestPath, manifest);
const filePaths = path.join(res, 'xml/file_paths.xml');
if (!fs.existsSync(filePaths) || !fs.readFileSync(filePaths, 'utf8').includes('cache-path')) {
  write(filePaths, '<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n    <cache-path name="previews" path="previews/" />\n    <external-path name="my_images" path="." />\n    <cache-path name="my_cache_images" path="." />\n</paths>\n');
}

// 4. Visuels : icône et écran de démarrage repris du catalogue iPhone.
const assets = path.join(root, 'ios/App/App/Assets.xcassets');
const icon = path.join(assets, 'AppIcon.appiconset/AppIcon-512@2x.png');
const logo = path.join(assets, 'AppLogo.imageset/logo.png');
if (fs.existsSync(icon)) {
  copy(icon, path.join(res, 'drawable-nodpi/fs_icon_foreground.png'));
  for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) copy(icon, path.join(res, 'mipmap-xxxhdpi', name));
  const adaptive = `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/fs_icon_background" />\n    <foreground>\n <inset android:drawable="@drawable/fs_icon_foreground" android:inset="17%" />\n    </foreground>\n</adaptive-icon>\n`;
  write(path.join(res, 'mipmap-anydpi-v26/ic_launcher.xml'), adaptive);
  write(path.join(res, 'mipmap-anydpi-v26/ic_launcher_round.xml'), adaptive);
  write(path.join(res, 'values/fs_colors.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="fs_icon_background">${BACKGROUND}</color>\n    <color name="fs_splash_background">${BACKGROUND}</color>\n</resources>\n`);
} else console.warn('Icône iPhone introuvable : icône Android par défaut conservée.');
if (fs.existsSync(logo)) {
  copy(logo, path.join(res, 'drawable-nodpi/splash_logo.png'));
  write(path.join(res, 'drawable/splash_screen.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<layer-list xmlns:android="http://schemas.android.com/apk/res/android">\n    <item android:drawable="@color/fs_splash_background" />\n    <item>\n        <bitmap android:src="@drawable/splash_logo" android:gravity="center" />\n    </item>\n</layer-list>\n`);
  const styles = path.join(res, 'values/styles.xml');
  if (fs.existsSync(styles)) {
    const css = fs.readFileSync(styles, 'utf8');
    const next = css.replace(/@drawable\/splash(?!\w)/g, '@drawable/splash_screen');
    if (next !== css) fs.writeFileSync(styles, next);
  }
} else console.warn('Logo iPhone introuvable : écran de démarrage Android par défaut conservé.');

cap('sync', 'android');
console.log(`Android préparé : ${natives.length} fichiers natifs, autorisations, aperçu de documents, flux de réponse, sélecteur de pièces jointes, icône et écran de démarrage.`);
