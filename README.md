# Album

Application de visualisation de photos **100 % locale**, basée sur l'organisation
des répertoires — **fichiers statiques uniquement, sans serveur, sans installation**.
Aucune donnée n'est envoyée sur le réseau.

## Lancement

Ouvrez **`index.html`** avec **Chrome, Edge ou Opera** (l'API *File System Access*
n'est pas supportée par Firefox/Safari) — par exemple en double-cliquant sur
**`Album.bat`** sous Windows. Tous les fichiers doivent rester ensemble :

```
Album/
├── index.html
├── app.js
├── style.css
└── Album.bat
```

Cliquez ensuite sur **« Choisir le dossier racine… »** et autorisez l'accès en
lecture/écriture. Le dossier est mémorisé entre les sessions (bouton
« Réouvrir le dernier dossier » proposé au démarrage).

## Fonctionnalités

- Scan récursif des sous-dossiers ; arborescence dans le panneau gauche,
  repliée par défaut (`>` pour ouvrir une branche, boutons « Tout déplier » /
  « Tout replier »), avec le nombre de photos de chaque dossier entre parenthèses.
  Deux onglets : **Alpha** (arborescence par ordre alphabétique naturel) et
  **Chrono** (arborescence Année → « mois - nom du répertoire », selon la
  période effective héritée ; les dossiers sans période n'y figurent pas).
  Les deux onglets tiennent compte des filtres actifs.
  Poignée pour redimensionner le panneau.
- Clic sur un dossier : vignettes des images affichées à droite, **5 par ligne**,
  en conservant les proportions (pas de rognage), triées par ordre alphabétique
  naturel (`2-12 < 2-13 < 2-129 < 2-130`). Les vignettes sont mises en cache
  (IndexedDB) ; bouton « Régénérer les vignettes » pour vider le cache du dossier
  courant.
- Clic sur une vignette :
  - si le nom de l'image suit le motif `AAAA-MM - Nom` → ouverture du dossier
    « Nom » recherché parmi **tous les sous-dossiers de la racine**
    (prioritaire sur toute autre règle) ;
  - sinon, si le nom de l'image correspond à un dossier scanné → ouverture de ce
    sous-dossier, l'arborescence se positionne dessus (`Page Up` pour revenir) ;
  - sinon → image en plein écran (`Échap` pour revenir, `Home` lance le diaporama
    — badge « ▶ DIAPORAMA » en haut à droite —, `End` l'interrompt).
- Clavier : flèches pour déplacer la sélection (l'écran suit), `Entrée` pour
  « cliquer », `Ctrl+←` pour revenir à l'étape précédente. Bouton « ? » : popup
  des modes de navigation.
- Tags de dossiers (hérités par défaut par les sous-répertoires, modifiables
  localement), barre de filtre à deux zones : boutons des tags existants
  (combinaison « ou ») + saisie libre, bouton « Rafraîchir ».
- **Période** (année + mois) renseignée manuellement par dossier, **héritée par
  les sous-répertoires** — zone présente sur le filtre et sur le panneau du
  répertoire, laissée vierge tant qu'elle n'est renseignée nulle part.
- **Description** facultative par dossier : saisie dans le panneau de droite,
  affichée en bulle au survol de l'image portant le nom du dossier (vignette 📁).
- Tags, périodes et descriptions stockés dans **`.album_tags.json`** à la base du répertoire choisi.
