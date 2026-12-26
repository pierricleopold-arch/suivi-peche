# Suivi pêche (prototype v0.3)

## Mettre à jour depuis la v0.2 (à faire dans cet ordre)

1. **Base de données** : Supabase → **SQL Editor** → nouvelle requête → colle tout `supabase/v03.sql` → **Run**.
   Le résultat doit afficher « Mise à jour v0.3 OK ». Le script ne touche pas aux sorties déjà enregistrées.
2. **Fichiers** : ouvre le zip, **entre dans son dossier `suivi-peche`**, sélectionne tout ce qu'il contient (`docs`, `mobile`,
   `supabase`, `README.md`…) et colle-le dans `C:\Dev\suivi-peche` en choisissant **Remplacer les fichiers** (pas de dossier
   `suivi-peche` dans `suivi-peche`). Ne supprime pas le dossier caché `.git`, sinon GitHub Desktop ne reconnaît plus le dépôt.
   `mobile/.env` et `docs/config.js` sont déjà remplis.
3. **Appli : une dernière installation à la main.** Le module de mise à jour automatique doit être dans l'APK, donc il faut
   recompiler une fois. Dans cmd :
   ```
   cd C:\Dev\suivi-peche\mobile
   npm install --fetch-retries=5
   set EAS_NO_VCS=1
   npx eas-cli@latest build --platform android --profile preview
   ```
   Installe l'APK **par-dessus** l'ancien : les sorties déjà sur le téléphone sont conservées. Pour l'iPhone : même chose avec
   `--platform ios`.
4. **Site** : GitHub Desktop → Commit → **Push origin**. Adresse : https://pierricleopold-arch.github.io/suivi-peche/ (si
   l'ancienne version s'affiche encore au bout de 2 minutes : Ctrl + F5).

## Les prochaines mises à jour : automatiques

Quand je te donne une nouvelle version qui ne change que le code de l'appli (le cas le plus courant), plus besoin d'APK :
```
cd C:\Dev\suivi-peche\mobile
set EAS_NO_VCS=1
npx eas-cli@latest update --channel preview --message "ce qui change"
```
- Les téléphones la téléchargent tout seuls en arrière-plan, à l'ouverture de l'appli.
- Un **bandeau vert « Mise à jour prête »** propose alors de redémarrer (2 secondes). Sinon, elle s'installe au prochain lancement.
- **Jamais pendant une sortie** : pendant un enregistrement, le bandeau n'apparaît pas.
- Onglet **Compte → Version de l'appli** : version installée et bouton « Rechercher une mise à jour ».

**Quand faut-il quand même un nouvel APK ?** Quand une version ajoute un module natif (nouvelle permission, nouveau module
Expo, icône…). Je te le dirai à chaque fois. Dans ce cas :
1. augmente `"version"` dans `mobile/app.json` (par exemple `0.4.0`), puis lance le `build` comme à l'étape 3 ;
2. sur expo.dev → ton projet → **Builds** → le nouveau build : copie le lien de téléchargement de l'APK ;
3. sur le site, onglet **Appli** : version `0.4.0` + le lien → **✓ Valider**.

Les membres qui ont une version plus ancienne voient alors un **bandeau bleu « Nouvelle version »** avec un bouton
Télécharger. Une mise à jour automatique ne va qu'aux APK de la même version, donc un ancien APK ne reçoit jamais un code
qu'il ne saurait pas faire tourner.

## Nouveautés v0.3
- **Bouton « ✓ Valider »** en bas de la fiche d'une sortie (nom, description, prises), avec « ✓ Enregistré » quand c'est fait.
  Si on ferme la fiche (✕, bouton retour, « Voir sur la carte », « Partager ») sans avoir validé, l'appli demande
  « Enregistrer les modifications ? » : Enregistrer / Ne pas enregistrer / Annuler. Les photos, elles, sont enregistrées dès
  qu'on les ajoute.
- **Nom et description** : modifiables dans l'appli et sur le site (bouton **✎ Modifier** dans la fiche). La description est
  visible par tous ceux qui voient la sortie. Si le nom est modifié des deux côtés, la modification **la plus récente** gagne.
- **Indicateur d'envoi** dans la fiche : « ☁︎ Tout est en ligne », « ⏳ Envoi en cours… » ou « ⏳ À envoyer : 2 photos… »
  avec un bouton **Envoyer maintenant**. L'envoi part tout de suite après « Valider » ou l'ajout d'une photo (s'il y a du
  réseau). Sur chaque photo : ☁︎ = en ligne, ⏳ = pas encore envoyée.
- **Site : envoi incomplet visible.** Une sortie dont les photos ou les points ne sont pas encore tous arrivés porte un badge
  « ⏳ envoi incomplet (2/3 photos) ». Il disparaît tout seul quand le téléphone a fini d'envoyer.
- **Site : ↻ Actualiser** en haut, et actualisation automatique toutes les minutes (la sortie ouverte reste ouverte).
- **Seuils pêche / route** : réglés **uniquement sur le site** (en haut de la page, puis **✓ Valider**). Ce sont les mêmes pour
  tout le monde. Les applis les reçoivent à leur prochaine synchronisation, et l'onglet Compte affiche les valeurs utilisées.
- **GPS désactivé ou position refusée** : en appuyant sur « Démarrer la sortie », l'appli propose de l'activer (sur Android, la
  fenêtre « Activer la localisation » s'ouvre sans quitter l'appli) au lieu d'afficher « impossible ». Si tu passes par les
  réglages, la sortie démarre toute seule à ton retour dans l'appli. Pareil pour « Marquer un point ».
- **Carte des prises** (appli : bouton **🐟 Prises** sur la carte, puis choix de l'espèce ; site : bouton **🐟 Carte des
  prises**, l'espèce se choisit dans le filtre des prises) :
  - un rond par sortie, placé au **barycentre des zones pêchées** : moyenne des positions pondérée par le temps passé en pêche
    et à l'arrêt (vitesse sous le seuil pêche) ;
  - **surface du rond proportionnelle au poids** de l'espèce choisie, sinon au poids total ;
  - toucher un rond affiche le détail, avec « Ouvrir la sortie » ;
  - une sortie avec des prises mais sans poids apparaît en petit rond en pointillés.
- **Site, onglet Espèces** : pour renommer, modifie le nom puis **✓ Valider** (ou Entrée). « ✓ Enregistré » s'affiche à chaque
  changement.
- **Site, onglet Appli** : version de l'APK à installer, lien de téléchargement et message (voir plus haut).

---

## Historique : passage de la v0.1 à la v0.2

1. **Base de données** : Supabase → **SQL Editor** → nouvelle requête → colle tout `supabase/v02.sql` → **Run**.
   Le résultat doit afficher « Mise à jour v0.2 OK ». Ce script ajoute les pseudos, les espèces, les prises, les photos et le partage
   multiple. Il ne touche pas aux sorties déjà enregistrées.
2. **« Confirm email » doit être désactivé** (Authentication → Sign In / Providers → Email). C'est maintenant **obligatoire** :
   les comptes par numéro de téléphone ne peuvent pas confirmer d'e-mail.
3. **Fichiers** : remplace ton dossier `C:\dev\suivi-peche` par celui de cette version. `mobile/.env` et `docs/config.js` sont
   déjà remplis avec ton projet (adresse, clé publishable et `EXPO_PUBLIC_ACCOUNT_EMAIL`, voir plus bas).
4. **Appli** : dans `C:\dev\suivi-peche\mobile`, avec cmd :
   ```
   npm install --fetch-retries=5
   set EAS_NO_VCS=1
   npx eas-cli@latest build --platform android --profile preview
   ```
   Installe le nouvel APK **par-dessus** l'ancien : les sorties déjà sur le téléphone sont conservées.
5. **Site** : GitHub Desktop → Commit → **Push origin** (ou `npx serve docs` en local).
6. **Comptes dans l'appli** : onglet Compte → **Créer un compte** avec pseudo + numéro + mot de passe. Pour l'ancien compte de test
   créé avec un e-mail : « Ancien compte avec e-mail ? », puis l'appli demande de choisir un pseudo et un numéro.

### Comment marchent les comptes par numéro (sans SMS)
Supabase a besoin d'une adresse e-mail pour chaque compte. L'appli fabrique donc une adresse « + » à partir de
`EXPO_PUBLIC_ACCOUNT_EMAIL` (dans `mobile/.env`). Exemple : le numéro 06 12 34 56 78 donne `pierric.leopold+tel0612345678@gmail.com`.
- Aucun e-mail n'est envoyé, tant que « Confirm email » reste désactivé.
- L'utilisateur ne voit jamais cette adresse : il tape seulement son numéro et son mot de passe.
- ⚠️ Choisis cette adresse **avant** de créer les premiers comptes par numéro. Si tu la changes ensuite, ces comptes ne
  pourront plus se connecter. Tu peux utiliser une adresse Gmail créée exprès plutôt que la tienne.

### Nouveautés v0.2
- **GPS « batterie maximale »** : le téléphone lit la position au plus toutes les 15 s. L'appli ne **garde un point qu'à chaque
  changement de direction**, plus un point au moins toutes les 3 min en pêche et toutes les 5 min en route. Résultat : très
  peu de points en ligne droite.
- **Points GPS visibles** sur la trace (appli et site) : touche un point pour voir **l'heure et la vitesse**.
- **Le plus loin** : distance maximale depuis le point de départ, avec l'heure. Elle apparaît dans le récap et en ★ sur la carte.
- **Fiche de sortie** (appli) : à la fin d'une sortie, ou en touchant une sortie dans la liste. On y trouve le récap, les **prises**
  par espèce (nombre au pavé numérique, poids en kg) et les **photos** (appareil photo ou galerie).
- **Espèces** : la liste est commune à tous. Tu la gères depuis le site, onglet Espèces (ajouter, renommer, masquer, réordonner).
  Au départ : thon, bonite, wahoo, marlin.
- **Comptes** : numéro + pseudo + mot de passe. Le partage se fait en cherchant un **pseudo ou un numéro**, avec **plusieurs
  sorties ou points d'un coup** (« Sélectionner pour partager »).
- **Sorties partagées visibles dans l'appli**, en violet, avec leurs prises et leurs photos. Une copie est gardée pour la mer.
- **Boutons ✕** sur toutes les fenêtres. Toucher le fond ou glisser ferme le clavier, et un bouton **OK** apparaît au-dessus
  du pavé numérique sur iPhone.
- **Site administrateur** :
  - filtres par **membre**, par **dates** et par **espèce** ;
  - pseudos sur chaque sortie ;
  - fiche avec ✕ (ou la touche Échap), prises, photos (clic pour agrandir) et point le plus loin ;
  - onglets **Membres** (avec les numéros) et **Espèces**.
- **Vitesse max en pêche réglable** (8 nd par défaut, pour la traîne au large). Depuis la v0.3, elle se règle uniquement en haut du site.

---

Ce prototype contient une appli téléphone (iPhone et Android) qui enregistre la trace GPS de la sortie en arrière-plan, et un site pour revoir et analyser les traces sur ordinateur.

## Contenu du dossier

| Dossier | Contenu |
|---|---|
| `mobile/` | L'appli téléphone (Expo / React Native), un seul code pour iPhone et Android |
| `docs/` | Le site de consultation sur ordinateur (le nom `docs` est imposé par GitHub Pages) |
| `supabase/schema.sql`, `v02.sql`, `v03.sql` | La base de données en ligne et ses règles de sécurité (nouveau projet : lancer `schema.sql`, puis `v02.sql`, puis `admin.sql`, puis `v03.sql`) |

## Ce que faisait déjà la v0.1

**Appli téléphone**
- Bouton **Démarrer / Arrêter la sortie**. La trace continue quand le téléphone est verrouillé.
- **Échantillonnage automatique selon la vitesse**, pour économiser la batterie :
  - Arrêt (moins de 0,5 nd) : 1 point toutes les 2 min ou tous les 25 m, GPS en précision réduite.
  - Pêche (0,5 à 5 nd) : 1 point toutes les 20 s ou tous les 10 m.
  - Route (plus de 5 nd) : 1 point tous les 150 m.
  - L'appli change de mode en mer, sur la médiane des 3 dernières vitesses. Les seuils sont décalés dans un sens et dans l'autre pour qu'elle n'oscille pas à chaque vague.
- Chaque point contient la date et l'heure (UTC), la latitude, la longitude, la vitesse en nœuds, le cap et la précision du GPS.
- Tout est enregistré **d'abord sur le téléphone**, puis envoyé en ligne dès qu'il y a du réseau : à la fin de la sortie, à l'ouverture de l'appli, et toutes les 10 min en mer si le réseau passe.
- **Carte** : fond « plan » (OpenStreetMap) ou « océan » (Esri), plus le balisage OpenSeaMap. La trace est colorée selon le mode : gris = arrêt, orange = pêche, bleu = route.
- Bouton **📍 Marquer un point** à la position du bateau, ou **appui long** sur la carte. Chaque point a un nom et une note.
- Onglet **Sorties** : voir une sortie, l'exporter en GPX, la renommer, la partager, la supprimer.
- Onglet **Points** : mes points et ceux qu'on m'a partagés, export GPX.
- Onglet **Compte** : connexion, état de la synchro, explication des modes GPS.

**Site sur ordinateur**
- Liste des sorties (les miennes et celles qu'on m'a partagées), trace colorée sur la carte.
- Statistiques : durée, distance, vitesse moyenne et maximale, et **temps et distance en pêche, en route et à l'arrêt**.
- **Graphique de la vitesse** dans le temps. Au survol, le point correspondant s'affiche sur la carte.
- Seuils pêche / route réglables en haut de la page. Tout se recalcule aussitôt.
- Clic sur la trace : heure, vitesse et mode à cet endroit.
- Export **GPX** (Navionics, OpenCPN, Google Earth…) et **CSV** (s'ouvre directement dans Excel).
- Partage d'une sortie ou d'un point par e-mail, et retrait d'un partage.

---

## Étape 1 — Créer les comptes (tout est gratuit)

1. **Node.js** sur ton ordinateur : version « LTS » sur nodejs.org.
2. **Supabase** (supabase.com) : crée un **nouveau projet**, sans toucher à celui du carnet de pêche.
   - Menu **SQL Editor** → New query → colle tout le contenu de `supabase/schema.sql` → **Run**.
   - Menu **Authentication** → réglages du fournisseur **Email** : désactive **« Confirm email »**. En usage perso, ça t'évite de devoir cliquer sur un lien de confirmation.
   - Menu **Project Settings** → API : note la **Project URL** et la **clé publishable** (ou « anon »).
3. **Expo** (expo.dev) : crée un compte. Il sert à compiler l'appli dans le cloud.
4. **GitHub** : crée un nouveau dépôt `suivi-peche` et mets-y ce dossier.

## Étape 2 — Brancher l'appli et le site sur ta base

- Dans `mobile/`, copie `.env.example` en **`.env`** et remplis les deux lignes.
- Dans `docs/config.js`, remplis les deux mêmes valeurs.

La clé publishable peut être visible sans risque : la base n'autorise chacun qu'à voir ses propres données et ce qu'on lui a partagé.

## Étape 3 — Installer sur Android (gratuit)

Dans un terminal :

```bash
cd mobile
npm install
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
```

- À la première compilation, réponds **oui** pour créer le projet EAS et pour générer la clé de signature Android.
- La compilation se fait dans le cloud (10 à 20 min). À la fin, tu obtiens un **lien et un QR code** : ouvre-le sur le téléphone Android, télécharge l'APK et installe-le. Il faudra autoriser l'installation depuis cette source.
- **Important sur Android** : Paramètres → Applis → Suivi pêche → Batterie → **Non restreinte**. Et pour la position, choisis **« Toujours autoriser »**.

## Étape 4 — Installer sur iPhone

**Option A : avec un Mac (gratuit)**
1. Installe **Xcode** depuis le Mac App Store, ouvre-le une fois, puis connecte-toi avec ton identifiant Apple dans Xcode → Settings → Accounts.
2. Sur l'iPhone : Réglages → Confidentialité et sécurité → **Mode développeur** → activer (le téléphone redémarre).
3. Branche l'iPhone au Mac, puis :
   ```bash
   cd mobile
   npm install
   npx expo run:ios --device --configuration Release
   ```
   Si Xcode réclame une « équipe de signature », ouvre `mobile/ios/*.xcworkspace` dans Xcode. Dans Signing & Capabilities, choisis ton nom (« Personal Team »), puis clique sur ▶.
4. Sur l'iPhone : Réglages → Général → VPN et gestion de l'appareil → faire confiance à ton compte.
5. **Limite Apple** : avec un compte gratuit, l'appli cesse de s'ouvrir au bout de **7 jours**. Il suffit de rebrancher l'iPhone et de relancer `npx expo run:ios --device --configuration Release` (tes données restent sur le téléphone).

**Option B : sans Mac (Apple Developer, 99 USD par an)**
```bash
cd mobile
npx eas-cli@latest device:create      # enregistre ton iPhone (lien à ouvrir sur l'iPhone)
npx eas-cli@latest build --platform ios --profile preview
```
Ouvre ensuite le lien de la compilation sur l'iPhone pour installer l'appli.

À la première sortie, autorise la position sur **« Toujours »** (Réglages → Suivi pêche → Position).

## Étape 5 — Le site sur ordinateur

- **Sur ton ordinateur** : `npx serve docs`, puis ouvre l'adresse affichée (http://localhost:3000).
- **En ligne avec GitHub Pages** : dépôt → Settings → Pages → Deploy from a branch → `main`, dossier **`/docs`**.
  - GitHub Pages est gratuit pour un dépôt **public**. Pour un dépôt privé, il faut GitHub Pro.
  - Un dépôt public ne pose pas de problème ici : seule la clé publishable y apparaît, et tes données restent protégées par la base.

---

## Premier test conseillé (à quai, avant la mer)

1. Démarre une sortie, verrouille le téléphone et marche 10 min.
2. Rouvre l'appli : les points doivent être là. Arrête la sortie.
3. Ouvre le site et vérifie que la sortie est arrivée.
4. Refais la même chose en fermant l'appli de force : la trace s'arrête, c'est normal. Au prochain lancement, l'appli te propose de **reprendre** ou de **terminer** la sortie.

## En mer

- Démarre la sortie avant de quitter le port. Ensuite, **verrouille** le téléphone, mais **ne ferme pas l'appli** (ne la balaie pas hors de l'écran).
- La **trace s'enregistre même sans réseau**. Le fond de carte, lui, a besoin de réseau : les zones déjà affichées restent souvent en cache, mais rien n'est garanti au large.
- ⚠️ Ce n'est pas un outil de navigation : garde tes cartes marines et ton traceur pour naviguer.

## Ajuster le comportement (là où regarder)

| Pour changer… | Fichier |
|---|---|
| Fréquence des points, seuils de changement de mode | `mobile/src/geo.ts` (`REGIMES`, `REGIME_SWITCH`, `SPEED_THRESHOLDS`) |
| Fréquence de la synchro en mer | `mobile/src/tracking.ts` (`BACKGROUND_SYNC_EVERY_MS`) |
| Couleurs | `mobile/src/config.ts` et `docs/style.css` |
| Écrans de l'appli | `mobile/src/screens/` |
| Fonds de carte | `mobile/src/map/mapHtml.ts` et `docs/app.js` |
| Calculs du site (stats, CSV, lissage) | `docs/analyse.js` |

Après une modification de l'appli, refais la compilation de l'étape 3 ou 4. Le site, lui, se met à jour tout seul.

## Ce qui a été vérifié, et ce qui ne l'a pas été

- ✅ Le code TypeScript est valide, et l'appli se compile pour Android et pour iOS.
- ✅ Les permissions natives sont bonnes : arrière-plan iOS (`UIBackgroundModes: location`) et Android (`ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE_LOCATION`).
- ✅ 36 tests passent sur les calculs (25 pour l'appli, 11 pour le site) : distances, vitesses, changements de mode, stats, GPX et CSV.
- ✅ 19 tests passent sur la sécurité de la base : chacun ne voit que ses données plus ce qu'on lui partage, et personne ne peut modifier les sorties des autres.
- ✅ Le site et la carte du téléphone ont été affichés et testés dans un navigateur avec une sortie fictive.
- ❌ **L'appli n'a pas été essayée sur un vrai téléphone.** Le comportement réel du GPS en arrière-plan et la consommation de batterie sont à valider lors du premier test à quai.

**Limites connues de la v0.1** : la carte du téléphone n'est pas disponible hors ligne. Un nouveau téléphone ne récupère pas les anciennes sorties depuis le cloud. Le site ne permet pas encore de créer des points.
