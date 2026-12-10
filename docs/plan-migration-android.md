# Plan de migration Android (Tauri / Svelte)

Ce document est le pendant de `plan-migration-ios.md`. Il décrit ce qui a été constaté pour Android et ce qui reste à valider avant de remplacer la version Capacitor. Il ne certifie pas la parité fonctionnelle et ne déclenche aucune publication.

## État observé

| Élément | Valeur et portée |
| --- | --- |
| Application Capacitor | `org.francestudent.chat` ; construite par `.github/workflows/build-android.yml` (APK de vérification). |
| Préversion Tauri | `org.francestudent.mobile.next`, installable à côté de Capacitor. Étiquette de l'application : « France Student Preview » (configuration passée à `android init` et à `android build`). |
| Interface | Même code Svelte et même moteur historique que sur iPhone (`mobile/www` copié dans `public/legacy`). Les écarts sont uniquement natifs. |
| Vérification automatique | `.github/workflows/tauri-android-preview.yml` (équivalent de `tauri-iphone-preview.yml`) : tests, `svelte-check`, build, `cargo test` du client, APK ARM64 signé avec une clé temporaire, contrôle de l'identifiant, de `INTERNET`, `RECORD_AUDIO`, `POST_NOTIFICATIONS`, de l'absence de `debuggable` et de la bibliothèque `arm64-v8a`. |
| Publication | `.github/workflows/tauri-android-publish.yml` : manuel, sans publication par défaut, clé de préversion dédiée. |
| Outils | NDK 29.0.14206865, plateforme `platforms;android-37.0`, build-tools 37.0.0, Java 21, Rust avec la cible `aarch64-linux-android`. L'identifiant `platforms;android-37` n'existe pas dans le dépôt de paquets du SDK. |

## Fonctions natives Android

| Fonction | Mécanisme | État |
| --- | --- | --- |
| Dictée | `tauri-plugin-stt` (vendored) | Construit ; à valider sur téléphone (autoriser, refuser, réessayer). |
| Export et ouverture de fichiers | `tauri-plugin-dialog`, `tauri-plugin-fs`, `tauri-plugin-file-preview` (vendored, dépendance `androidx.activity` ajoutée) | Construit ; à valider sur téléphone. |
| Session | `tauri-plugin-secure-keystore` | Construit ; connexion non essayée avec un compte réel. |
| Notifications de fin de réponse | `tauri-plugin-notification` ; autorisation demandée uniquement au clic sur « Activer les notifications » ; notification envoyée seulement si l'application est en arrière-plan | Test unitaire (`test-completion-notifier.mjs`) ; permission déclarée dans l'APK ; envoi réel non essayé. |
| Clavier | Géré par le WebView Android (pas d'ajustement iOS) | Champ de connexion resté visible avec clavier ouvert sur l'émulateur Android 37 ; zone de saisie du chat non essayée. |

## Ce qui n'est pas repris

- France IDE (liaison avec FS-CLI) est retiré de la version Tauri, sur Android comme sur iPhone.
- La reprise des données de l'application Capacitor n'est pas automatique ; le workflow de transition ne cible que l'iPhone.
- Sous Windows, `tauri android build` échoue à la création du lien symbolique de la bibliothèque Rust (mode développeur requis). Contournement local : copier `libfrancestudent_mobile_lib.so` dans `src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/` puis lancer `gradlew assembleArm64Release -x rustBuildArm64Release`. Sur GitHub (Linux), ce contournement n'est pas utile.

## Validation à faire sur un téléphone de test

1. Installer l'APK de préversion à côté de Capacitor.
2. Se connecter avec un compte de test, relancer l'application, vérifier la reprise de session.
3. Envoyer un message, vérifier le streaming, le passage en arrière-plan et la reprise.
4. Joindre un fichier ; ouvrir la Bibliothèque et les catégories de Stockage ; exporter puis rouvrir un fichier.
5. Dictée : autoriser, refuser, arrêter. Notifications : activer, accepter puis refuser l'autorisation, quitter l'application pendant une réponse.
6. Ne pas désinstaller Capacitor avant d'avoir comparé les données.

## France IDE (`/telephone` de FS-CLI) sur Android

- Écran : `mobile/tauri-next/src/components/FranceIdeDialog.svelte`, bouton « France IDE » dans la barre latérale (Android seulement).
- Service : `src/lib/services/france-ide.ts` (appairage QR/PIN, appels `/api/*`, reconnexion chiffrée via ntfy.sh) ; scan QR : `france-ide-scanner.ts` (plugin `barcode-scanner`).
- Rust : `src-tauri/src/ide_link.rs` (HTTPS public uniquement, sans en-tête Origin, coffre sécurisé). Capacité : `capabilities/android-ide-link.json`.
- Tests : `test-france-ide.mjs` (dans `npm test`) et `cargo test ide_link`.
- Non vérifié : scan caméra, appairage et reconnexion sur un vrai téléphone avec un vrai tunnel Cloudflare ; rendu visuel de l'écran connecté.
