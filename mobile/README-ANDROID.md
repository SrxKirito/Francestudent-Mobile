# Android — IDE Link

L’interface dans `www` est partagée avec iPhone : conversation, activité,
sélection des outils, QR/PIN et reconnexion au projet mémorisé.

`npm ci` puis `npm run sync` crée le projet Capacitor Android ignoré par Git,
copie les plugins de `android-native` et synchronise les ressources. Les fichiers
MainActivity et plugins générés viennent de ces sources : les modifier ici,
puis relancer la préparation. `npm run apk` construit un APK debug avec Java 21
et le SDK Android installés. Le workflow Compiler Android fournit aussi cet APK
comme artefact de vérification ; ce n’est pas une signature de distribution.

Le coffre utilise AndroidKeyStore et AES-GCM. Seul le texte chiffré va dans les
préférences privées, avec une clé non exportée. Une restauration sans la clé du
téléphone exige un nouveau scan. Ni clés ni association dans localStorage.

Le scanner utilise [Google Code Scanner](https://developers.google.com/ml-kit/vision/barcode-scanning/code-scanner),
limité aux QR codes. Google Play Services doit être disponible ; le module peut
être téléchargé au premier usage. Sinon, utiliser le lien et le PIN. L’association
reste temporaire si WebCrypto ou le coffre n’est pas disponible. La reconnexion
ne maintient pas un service Android permanent en arrière-plan.

La compilation CI ne remplace pas un essai sur téléphone : vérifier scanner,
annulation, coffre après relance, révocation, veille et changement de projet.

## Parité avec l’app iPhone

Les plugins natifs de `android-native` couvrent les mêmes appels JavaScript que
les plugins Swift :

| Plugin JS | iPhone | Android |
| --- | --- | --- |
| `ChatStream` (`start`, `read`, `cancel`, `configureNotifications`) | `ChatStreamPlugin.swift` | `ChatStreamPlugin.java` : flux HTTPS réservé à `api.francestudent.ai`, tampon de 32 Mio, notification locale si la réponse se termine en arrière-plan (autorisation `POST_NOTIFICATIONS` demandée sur Android 13+). |
| `AttachmentPicker` (`pickPhotos`, `pickFiles`) | PHPicker / UIDocumentPicker | `AttachmentPickerPlugin.java` : sélecteur de photos (10 max, JPEG 2048 px) et de fichiers, 50 Mio au total. |
| `FileSaver` (`save`, `preview`) | dossier Documents / QuickLook | `FileSaverPlugin.java` : l’enregistrement passe par le sélecteur Android d’emplacement ; l’aperçu ouvre une application compatible via FileProvider. Images et texte restent affichés dans l’app. |
| `QRScanner`, `IDELinkVault` | VisionKit / Trousseau | Google Code Scanner / AndroidKeyStore |

`npm run sync` copie aussi l’icône et le logo du catalogue `ios/.../Assets.xcassets`
(icône adaptative sur fond `#0f0f10`, écran de démarrage centré), déclare les
autorisations (caméra, micro, notifications), la requête de reconnaissance vocale
et le FileProvider. Sans service Android permanent, une génération longue peut être
interrompue quand l’app est en arrière-plan ; l’app reprend alors le flux existant au
retour, comme sur iPhone.

À contrôler sur téléphone : aspect de l’icône adaptative, zones sûres et clavier
(l’adaptation `ios-compat` ne s’applique qu’à iOS), aperçu PDF/Office, notifications.

