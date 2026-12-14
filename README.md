# Album

Application de visualisation de photos **100 % locale**, basée sur l'organisation
des répertoires. Aucun accès extérieur : un petit serveur Python (bibliothèque
standard uniquement) écoute sur `127.0.0.1` et sert une interface web.

## Lancement

```bash
python3 album.py [port]   # port 8000 par défaut
```

Sous Windows, double-cliquer sur **`Album.bat`** lance le serveur et ouvre
directement le navigateur sur <http://127.0.0.1:8000/> (port personnalisable :
`Album.bat 9000`).

Puis ouvrir <http://127.0.0.1:8000/> dans un navigateur.

## Fonctionnalités

- Choix d'un dossier racine, avec rappel du dernier dossier ouvert.
- Scan récursif des sous-dossiers ; arborescence dans le panneau gauche,
  repliée par défaut (`>` pour ouvrir une branche, boutons « Tout déplier » /
  « Tout replier »).
- Clic sur un dossier : vignettes des images affichées à droite, **5 par ligne**,
  mises en cache (dossier caché `.album_cache/` à la racine) ; bouton
  « Régénérer les vignettes » pour vider le cache du dossier courant.
- Clic sur une vignette :
  - si le nom de l'image correspond à un dossier scanné → ouverture de ce
    sous-dossier (`Page Up` pour revenir en arrière) ;
  - sinon → image en plein écran (`Échap` pour revenir, `Home` lance le
    diaporama, `End` l'interrompt).
- Clavier : flèches pour naviguer, `Entrée` pour « cliquer », `Ctrl+←` pour
  revenir à l'étape précédente.
- Tags sur les dossiers, barre de filtre par tag ; les tags sont stockés dans
  `.album_tags.json` à la base du répertoire scanné.

## Structure

```
album.py            serveur HTTP (stdlib uniquement)
static/index.html   interface
static/app.js       logique cliente (arborescence, vignettes, clavier, tags)
static/style.css    mise en page
```
