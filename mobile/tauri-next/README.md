# Migration Tauri (travail en cours)

La préversion Tauri est distribuée par une source SideStore séparée de
l’application Capacitor. `npm run dev` et `npm run build` copient l'interface actuelle depuis `mobile/www` dans `public/legacy`
pour conserver le design existant. L'entrée France IDE et ses scripts sont
retirés de cette copie pour la version en cours ; la source et les données de
France IDE restent intactes pour une réintégration ultérieure. La copie est
générée et non versionnée ; la source existante reste intacte.

Un adaptateur expérimental transmet l'échange de cookie et les requêtes API
JSON au client Rust, avec streaming et annulation. Les fichiers choisis sont
transférés à Files v2 en blocs limités, après consultation des types MIME ; les
identifiants retournés sont conservés avec les messages. La connexion par mot
de passe utilise le parcours existant avec un transport Rust limité aux deux
domaines observés ; elle reste à valider avec un compte de test autorisé. Les
transferts mobiles n'ont pas encore été validés sur appareil. Cette base n'est
pas une preuve de parité fonctionnelle.

## Préversion SideStore 0.1.7

- Le menu des fichiers de la bibliothèque se ferme explicitement. Sur iOS, le fichier est préparé avant l’ouverture du sélecteur d’enregistrement.
- Les rendus interactifs privilégient les gestes. Les commandes secondaires sont regroupées sous « … ».
- Le chat conserve la dictée et retire la conversation vocale, la lecture à voix haute et les actions d’enregistrement, d’ouverture dans l’éditeur et de mémorisation du message.

## Préversion Android Tauri

Le workflow manuel `.github/workflows/tauri-android-publish.yml` génère un APK ARM64 de test sans publication par défaut. Il utilise l’identifiant `org.francestudent.mobile.next`, distinct de celui de Capacitor. Ne désinstalle pas Capacitor pour essayer la préversion.

La dictée requiert une autorisation microphone et un service de reconnaissance Android. Les notifications de fin de réponse (Réglages → Notifications) utilisent `tauri-plugin-notification` : l'autorisation Android est demandée seulement au clic sur « Activer les notifications », et la notification n'est envoyée que si l'app est en arrière-plan. Pas encore validé sur téléphone. La lecture des réponses utilise le moteur de synthèse du téléphone. Les fichiers sont exportés avec le sélecteur système, et leur ouverture nécessite une application compatible. Sur téléphone, vérifier la permission accordée et refusée, l’arrêt de la dictée et de la lecture, puis l’export, son annulation et la réouverture d’un fichier enregistré. Vérifier également la connexion, la reprise de session, le streaming et les pièces jointes. La validation Web ne couvre pas ces comportements natifs.

La reprise des données Capacitor n’est pas automatique. Le workflow de transition qui produit une application avec export `.fsbackup` ne cible actuellement que l’iPhone.

## Reprise des données de l'ancienne application

Le côté **import** est en place. Dans **Compte → Données de l'ancienne
application**, le bouton d'import programme une migration. Il faut ensuite
**fermer complètement l'application puis la rouvrir** (iOS ne la relance pas
seule) : elle s'ouvre alors sur une page d'import isolée, où l'on choisit un
fichier `.fsbackup`, saisit sa phrase de passe, examine les conflits puis
importe. Les données déjà présentes ne sont jamais écrasées. Après un import,
fermer et rouvrir l'application une dernière fois. « Revenir à l'application »
n'est possible que si rien n'a été écrit. Détails techniques et limites :
`migration/README.md`.

Limites actuelles : l'**export** n'est pas branché dans l'ancienne app Capacitor
publiée, donc aucun `.fsbackup` ne peut encore en être tiré. Une build de
transition générée sur copie existe (`migration/prepare-transition.mjs`, workflow
manuel `ios-transition-build.yml`, artefact seul) mais n'a jamais été compilée ;
sa publication est une décision humaine. Rien
de ce flux n'a été essayé sur iPhone (verrou natif, sélecteur de fichier dans la
WKWebView, installation via SideStore).

## Import de conversations ChatGPT

Le panneau d'import accepte les conversations ChatGPT partagées (liens de
partage) et les ajoute localement, sans écraser les conversations existantes.

La session de l'enveloppe Tauri est enregistrée dans le stockage sécurisé du
système. Une session déjà présente dans son propre stockage Web est copiée et
relue avant d'être retirée de ce stockage ; en cas de conflit ou d'erreur, la
copie existante est conservée. Cela ne récupère pas automatiquement les
données d'origine Capacitor, dont l'origine Web et le conteneur peuvent différer.

La bibliothèque et les catégories Fichiers et Images de Stockage chargent les
pages suivantes au défilement. Les aperçus d’images FRST de 4 Mio maximum sont
réutilisés depuis un cache local cloisonné par compte, plafonné à 24 Mio et
48 entrées, avec une durée de réutilisation de sept jours. Les valeurs du budget,
de l’activité et du quota de stockage sont préchargées après la connexion.
Le chat garde la génération associée à sa discussion pendant la navigation.
En cas de coupure lors d’un passage en arrière-plan, il reprend le flux par
son curseur ou relit la réponse enregistrée côté serveur. Un échec d’écriture
local peut être retenté au premier plan. En cas de quota local confirmé,
l’application libère le cache des aperçus FRST avant de retenter l’écriture.
La suppression côté serveur nécessite une action explicite ; le classement
par projet de l'ancienne bibliothèque reste local, car aucun rattachement direct
de fichiers aux projets n'est documenté dans l'OpenAPI.

## Démarrage

Le chat charge les styles et restaure la session en parallèle. La détection du
microphone continue après le montage. Pour une session déjà associée à ce
compte, l’historique local s’affiche dès que le périmètre de session est
confirmé et que le stockage est lu. Le profil et la synchronisation serveur
se mettent à jour séparément. Si le compte n’a pas encore d’association locale,
l’app attend son identification avant d’afficher l’historique.

## Variantes de réponse

« Régénérer » génère une nouvelle version. Les flèches sous la réponse
permettent de revenir aux versions précédentes. Les autres échanges restent
visibles. Le prochain envoi prend en compte la version sélectionnée.

## Branches de discussion

« Créer une branche », sous une réponse, ouvre une nouvelle discussion dans le
même projet avec les échanges jusqu’à cette réponse. Les messages copiés restent
dans l’historique local de la branche. Au premier envoi, le chat transmet au modèle
jusqu’à 20 000 caractères des échanges les plus récents. Le serveur crée alors
une discussion distincte. Les pièces jointes des anciens messages restent
consultables dans la branche. Pour les analyser de nouveau, joins-les au message.

## Mémoire des discussions

Dans **Paramètres → Général → Mémoire**, l’utilisateur peut ajouter, modifier
ou oublier des souvenirs, puis autoriser leur utilisation. Le stockage reste
local à l’appareil et cloisonné par compte. Le chat ajoute les souvenirs
actifs à l’envoi dans un contexte masqué dans l’historique visible. Désactiver
la mémoire ou oublier un souvenir agit sur les prochains envois. Le contexte
des conversations déjà envoyées reste géré par le serveur.

Vérifications locales : `npm ci`, `npm run check`, `npm run build`, puis
`cargo check --locked` dans `src-tauri`. Pour les tests du client, exécuter
`cargo test --locked` dans `../tauri-api`. La compilation et les tests iOS
nécessitent macOS, Xcode et les cibles Rust iOS ; un build Windows ne valide pas
Android ou iOS. Le workflow `build-iphone.yml` construit encore Capacitor et ne
doit pas être utilisé pour publier cette migration. Pour Tauri, utiliser
`tauri-iphone-publish.yml` (manuel, dry-run par défaut, pré-release sous
l'identité `org.francestudent.mobile.next`) ; voir `docs/plan-migration-ios.md`.
Tests : `npm test` (JavaScript, y compris le moteur de migration) et
`cargo test --lib` dans `src-tauri`.
