"use strict";

/* Album — visionneuse de photos 100% locale, sans serveur.
   Dossier racine via File System Access API (showDirectoryPicker),
   vignettes en cache IndexedDB, tags/périodes dans .album_tags.json
   à la racine du dossier choisi. */

const $ = (id) => document.getElementById(id);
const META_FILE = ".album_tags.json";
const SLIDE_INTERVAL = 3000;
const IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".svg"];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet",
  "août", "septembre", "octobre", "novembre", "décembre"];

const state = {
  root: null,
  rootName: "",
  tree: [],
  dirHandles: new Map(),
  currentDir: "",
  images: [],
  view: [],
  viewSeq: 0,
  history: [],
  tags: {},
  periods: {},
  descriptions: {},
  filter: "",
  filterTags: new Set(),
  periodYear: "",
  periodMonth: "",
  focus: 0,
  fsIndex: null,
  slideTimer: null,
  thumbURLs: [],
  scanning: false,
  sortMode: "alpha",
  viewTree: [],
  virtualOpen: {},
};

/* ---------- IndexedDB (dossier racine + cache vignettes) ---------- */

let db = null;
function openDB() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open("album", 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
      if (!d.objectStoreNames.contains("thumbs")) d.createObjectStore("thumbs");
    };
    rq.onsuccess = () => { db = rq.result; res(db); };
    rq.onerror = () => rej(rq.error);
  });
}
function dbGet(store, key) {
  return new Promise((res, rej) => {
    const rq = db.transaction(store).objectStore(store).get(key);
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
function dbPut(store, key, val) {
  return new Promise((res, rej) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(val, key);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}
function dbDelete(store, key) {
  return new Promise((res, rej) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).delete(key);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}

/* ---------- tri naturel ---------- */

function naturalKey(s) {
  return String(s).split(/(\d+)/).map((t) => (/^\d+$/.test(t) ? parseInt(t, 10) : t.toLowerCase()));
}
function naturalCompare(a, b) {
  const ka = naturalKey(a), kb = naturalKey(b);
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
    const x = ka[i], y = kb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === "number" && typeof y === "number") { if (x !== y) return x - y; }
    else { const xs = String(x), ys = String(y); if (xs !== ys) return xs < ys ? -1 : 1; }
  }
  return 0;
}

function isImageName(name) {
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  return IMAGE_EXTS.includes(ext);
}

/* ---------- dossier racine ---------- */

async function pickRoot() {
  try {
    state.root = await window.showDirectoryPicker({ mode: "readwrite" });
  } catch (e) {
    if (e.name !== "AbortError") alert("Erreur : " + e.message);
    return;
  }
  await dbPut("meta", "root", state.root);
  await openRoot();
}

async function openRoot() {
  state.rootName = state.root.name;
  state.history = [];
  state.currentDir = "";
  await loadMeta();
  renderTagButtons();
  renderFilterPeriodSelectors();
  renderDirPeriodSelectors();
  renderDirDescSelector();
  const scanPromise = scanRoot();
  await selectDir("", false);
  await scanPromise;
  $("rootInfo").textContent = "Racine : " + state.rootName;
  renderTree();
}

async function restoreRoot() {
  const saved = await dbGet("meta", "root");
  if (!saved) return;
  let perm = "prompt";
  try { perm = await saved.queryPermission({ mode: "readwrite" }); } catch (e) { /* ignore */ }
  if (perm === "granted") {
    state.root = saved;
    await openRoot();
    return;
  }
  const btn = document.createElement("button");
  btn.textContent = "Réouvrir le dernier dossier : " + saved.name;
  btn.addEventListener("click", async () => {
    try {
      if (await saved.requestPermission({ mode: "readwrite" }) === "granted") {
        btn.remove();
        state.root = saved;
        await openRoot();
      }
    } catch (e) { /* ignore */ }
  });
  $("pickBtn").after(btn);
}

/* ---------- scan récursif progressif ----------
   L'arborescence s'affiche au fur et à mesure ; chaque dossier n'est parcouru
   qu'une seule fois (images comptées dans la même passe que les sous-dossiers). */

async function scanRoot() {
  state.scanning = true;
  state.dirHandles = new Map([["", state.root]]);
  let pending = false;
  let count = 0;
  const onNode = () => {
    count++;
    $("rootInfo").textContent = "Scan en cours… " + count + " dossiers";
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; renderTree(); });
  };
  const rootNode = { name: "", path: "", count: 0, children: [] };
  state.tree = rootNode.children;
  await walkDir(state.root, rootNode, onNode);
  state.scanning = false;
  renderTree();
}

/* Remplit `node` (déjà accroché à son parent) : chaque sous-dossier y est
   poussé dès sa découverte, même s'il ne contient aucune photo. */
async function walkDir(handle, node, onNode) {
  const entries = [];
  for await (const e of handle.entries()) entries.push(e);
  entries.sort((a, b) => naturalCompare(a[0], b[0]));
  for (const [name, h] of entries) {
    if (name.startsWith(".")) continue;
    if (h.kind === "file") {
      if (isImageName(name)) node.count++;
    } else {
      const childPath = node.path ? node.path + "/" + name : name;
      const child = { name, path: childPath, count: 0, children: [] };
      node.children.push(child);
      state.dirHandles.set(childPath, h);
      onNode();
      await walkDir(h, child, onNode);
    }
  }
}

/* Les vignettes ne sont générées qu'à l'accès au dossier : on ne récupère
   le File (métadonnées) que lorsqu'une vignette doit être produite. */
async function listImages(rel) {
  const handle = rel ? state.dirHandles.get(rel) : state.root;
  const out = [];
  for await (const [name, h] of handle.entries()) {
    if (h.kind === "file" && isImageName(name)) {
      out.push({ name, stem: name.slice(0, name.lastIndexOf(".")), handle: h, _file: null, dir: rel });
    }
  }
  return out.sort((a, b) => naturalCompare(a.name, b.name));
}

async function getFile(img) {
  if (!img._file) img._file = await img.handle.getFile();
  return img._file;
}

/* ---------- méta (tags + périodes) dans .album_tags.json ---------- */

async function loadMeta() {
  state.tags = {};
  state.periods = {};
  state.descriptions = {};
  try {
    const fh = await state.root.getFileHandle(META_FILE);
    const data = JSON.parse(await (await fh.getFile()).text());
    if (data && typeof data === "object") {
      state.tags = data.tags || {};
      state.periods = data.periods || {};
      state.descriptions = data.descriptions || {};
    }
  } catch (e) { /* fichier absent ou invalide : on repart à zéro */ }
}

async function ensureWrite() {
  let p = "prompt";
  try { p = await state.root.queryPermission({ mode: "readwrite" }); } catch (e) { /* ignore */ }
  if (p !== "granted") {
    try { p = await state.root.requestPermission({ mode: "readwrite" }); } catch (e) { p = "denied"; }
  }
  if (p !== "granted") {
    alert("L'autorisation d'écriture sur le dossier racine est requise pour enregistrer les tags.");
    return false;
  }
  return true;
}

async function saveMeta() {
  if (!(await ensureWrite())) return;
  const blob = new Blob([JSON.stringify({ tags: state.tags, periods: state.periods, descriptions: state.descriptions }, null, 2)], { type: "application/json" });
  const fh = await state.root.getFileHandle(META_FILE, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
}

/* ---------- tags (héritage par défaut) ---------- */

function parentRel(rel) {
  const parts = rel.split("/");
  parts.pop();
  return parts.join("/");
}

function effectiveTags(rel) {
  let cur = rel;
  for (;;) {
    if (Object.prototype.hasOwnProperty.call(state.tags, cur)) return state.tags[cur];
    if (!cur) return [];
    cur = parentRel(cur);
  }
}

function allTags() {
  const set = new Set();
  Object.values(state.tags).forEach((list) => list.forEach((t) => set.add(t)));
  return [...set].sort((a, b) => a.localeCompare(b));
}

function renderTagButtons() {
  const box = $("tagButtons");
  box.innerHTML = "";
  for (const t of allTags()) {
    const b = document.createElement("button");
    b.className = "tag-toggle" + (state.filterTags.has(t) ? " active" : "");
    b.textContent = t;
    b.addEventListener("click", () => {
      if (state.filterTags.has(t)) state.filterTags.delete(t);
      else state.filterTags.add(t);
      renderTagButtons();
      renderTree();
      applyFilterToView().catch(() => {});
    });
    box.appendChild(b);
  }
}

function filterTerms() {
  return state.filter.toLowerCase().split(/[,\s]+/).filter(Boolean);
}

function dirMatchesFilter(rel) {
  const tags = effectiveTags(rel);
  if (state.filterTags.size && !tags.some((t) => state.filterTags.has(t))) return false;
  const terms = filterTerms();
  if (terms.length && !terms.some((term) => tags.some((t) => t.toLowerCase().includes(term)))) return false;
  if (state.periodYear || state.periodMonth) {
    const p = effectivePeriod(rel);
    if (!p) return false;
    if (state.periodYear && !p.startsWith(state.periodYear)) return false;
    if (state.periodMonth && !p.endsWith("-" + state.periodMonth)) return false;
  }
  return true;
}

/* Période effective d'un dossier : son entrée propre si elle existe,
   sinon héritée du parent le plus proche. */
function effectivePeriod(rel) {
  let cur = rel;
  for (;;) {
    if (Object.prototype.hasOwnProperty.call(state.periods, cur)) return state.periods[cur];
    if (!cur) return "";
    cur = parentRel(cur);
  }
}

/* Vrai si le dossier apparaît dans l'arborescence filtrée du panneau
   gauche : lui-même, un ancêtre ou un descendant correspond au filtre. */
function dirVisibleInFilteredTree(rel) {
  let cur = rel;
  for (;;) {
    if (dirMatchesFilter(cur)) return true;
    if (!cur) break;
    cur = parentRel(cur);
  }
  const node = findNode(state.tree, rel);
  if (!node) return false;
  const stack = [...node.children];
  while (stack.length) {
    const n = stack.pop();
    if (dirMatchesFilter(n.path)) return true;
    stack.push(...n.children);
  }
  return false;
}

/* Dossiers feuilles (sans sous-dossier) visibles dans l'arborescence
   filtrée du panneau gauche. */
function collectFilteredLeaves() {
  const out = [];
  const walk = (nodes) => {
    for (const n of nodes) {
      if (!n.children.length && dirVisibleInFilteredTree(n.path)) out.push(n);
      walk(n.children);
    }
  };
  walk(state.tree);
  return out;
}

/* ---------- périodes (manuelles, par dossier) ---------- */

/* Année : saisie libre, avec liste 1970-2050 proposée. Stockage interne en YYYY-MM. */
function fillYearDatalists() {
  let opts = "";
  for (let y = 2050; y >= 1970; y--) opts += '<option value="' + y + '">';
  $("filterYearList").innerHTML = opts;
  $("dirYearList").innerHTML = opts;
}

function fillMonthSelect(sel, value) {
  sel.innerHTML = '<option value="">Mois</option>' +
    MONTHS.map((m, i) => {
      const v = String(i + 1).padStart(2, "0");
      return '<option value="' + v + '"' + (v === value ? " selected" : "") + ">" + m + "</option>";
    }).join("");
}

function renderFilterPeriodSelectors() {
  document.querySelectorAll("input.period-year").forEach((el) => { el.value = state.periodYear; });
  document.querySelectorAll("select.period-month").forEach((sel) => fillMonthSelect(sel, state.periodMonth));
}

function renderDirPeriodSelectors() {
  const p = effectivePeriod(state.currentDir);
  const y = /^\d{4}/.test(p) ? p.slice(0, 4) : "";
  const m = p.length >= 7 ? p.slice(5, 7) : "";
  document.querySelectorAll("input.dir-period-year").forEach((el) => { el.value = y; });
  document.querySelectorAll("select.dir-period-month").forEach((sel) => fillMonthSelect(sel, m));
}

function onFilterPeriodChange() {
  state.periodYear = (document.querySelector("input.period-year").value || "").trim();
  state.periodMonth = document.querySelector("select.period-month").value;
  renderFilterPeriodSelectors();
  renderTree();
  applyFilterToView().catch(() => {});
}

async function onDirPeriodChange() {
  const y = (document.querySelector("input.dir-period-year").value || "").trim();
  const m = document.querySelector("select.dir-period-month").value;
  if (y || m) state.periods[state.currentDir] = (y || "") + "-" + (m || "");
  else delete state.periods[state.currentDir];
  await saveMeta();
  renderDirPeriodSelectors();
  renderFilterPeriodSelectors();
  renderTree();
}

/* ---------- description du dossier courant (bulle au survol des images-📁) ---------- */

function renderDirDescSelector() {
  $("descInput").value = state.descriptions[state.currentDir] || "";
}

async function onDirDescChange() {
  const v = $("descInput").value.trim();
  if (v) state.descriptions[state.currentDir] = v;
  else delete state.descriptions[state.currentDir];
  await saveMeta();
  renderGrid();
}

/* ---------- arborescence ---------- */

function findNode(nodes, rel) {
  for (const n of nodes) {
    if (n.path === rel) return n;
    const found = findNode(n.children, rel);
    if (found) return found;
  }
  return null;
}

function findDirByName(name) {
  const current = findNode(state.tree, state.currentDir);
  if (current) {
    const child = current.children.find((n) => n.name === name);
    if (child) return child;
  }
  return findDirByNameGlobal(name);
}

/* Recherche d'un dossier par son nom parmi tous les sous-dossiers de la racine. */
function findDirByNameGlobal(name) {
  const queue = [...state.tree];
  while (queue.length) {
    const n = queue.shift();
    if (n.name === name) return n;
    queue.push(...n.children);
  }
  return null;
}

/* Nom de dossier extrait d'une vignette nommée « AAAA-MM - Nom du dossier ». */
const DATED_NAME_RE = /^\d{4}-\d{2}\s+-\s+(.+)$/;
function extractDatedDirName(stem) {
  const m = DATED_NAME_RE.exec(stem);
  return m ? m[1] : null;
}

function collectVisible(nodes, ancestorVisible) {
  const result = [];
  for (const n of nodes) {
    const selfMatch = !n.virtual && (ancestorVisible || dirMatchesFilter(n.path));
    const children = collectVisible(n.children, ancestorVisible || selfMatch);
    const selfVisible = n.virtual ? children.length > 0 : selfMatch;
    if (selfVisible || children.length) result.push({ node: n, selfVisible, children });
  }
  return result;
}

/* Onglet Chrono : arborescence Année -> « mois - nom du répertoire ».
   Un dossier n'est listé que s'il est direct sous la racine OU si sa période
   effective diffère de celle de son parent : chaque dossier n'apparaît qu'une
   seule fois, et « Sans période » ne contient que les dossiers sans aucune
   information de période. Le contenu d'un dossier se voit en y allant. */
function buildChronoTree() {
  const groups = new Map();
  const walk = (nodes, isRootLevel) => nodes.forEach((n) => {
    const p = effectivePeriod(n.path);
    const pp = isRootLevel ? null : effectivePeriod(parentRel(n.path));
    if (isRootLevel || p !== pp) {
      const key = /^\d{4}-\d{2}$/.test(p) ? p : "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(n);
    }
    walk(n.children, false);
  });
  walk(state.tree, true);
  const vopen = (path) => state.virtualOpen[path] !== false;
  const entry = (label, n) => ({ name: label, path: n.path, count: n.count, children: [], _open: false });
  const years = new Map();
  for (const [key, nodes] of groups) {
    if (!key) continue;
    const y = key.slice(0, 4), m = key.slice(5, 7);
    if (!years.has(y)) years.set(y, new Map());
    const mm = years.get(y);
    if (!mm.has(m)) mm.set(m, []);
    mm.get(m).push(...nodes);
  }
  const tree = [];
  for (const y of [...years.keys()].sort()) {
    const yearNode = { name: y, path: "@year:" + y, virtual: true, count: 0, _open: vopen("@year:" + y), children: [] };
    for (const m of [...years.get(y).keys()].sort()) {
      for (const n of years.get(y).get(m).sort((a, b) => naturalCompare(a.name, b.name))) {
        yearNode.children.push(entry(MONTHS[parseInt(m, 10) - 1] + " - " + n.name, n));
      }
    }
    tree.push(yearNode);
  }
  /* Les dossiers sans période ne sont pas listés dans l'onglet Chrono
     (ils restent accessibles via l'onglet Alpha). */
  return tree;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function isFiltering() {
  return filterTerms().length > 0 || state.filterTags.size > 0 || !!(state.periodYear || state.periodMonth);
}

/* Tri alpha (naturel) des niveaux de l'arborescence. */
function sortItems(items) {
  const arr = items.slice().sort((a, b) => naturalCompare(a.node.name, b.node.name));
  arr.forEach((i) => sortItems(i.children));
  return arr;
}

function renderTree() {
  const container = $("tree");
  const filtering = isFiltering();
  state.viewTree = state.sortMode === "chrono" ? buildChronoTree() : state.tree;
  const visible = collectVisible(state.viewTree, false);
  const items = state.sortMode === "chrono" ? visible : sortItems(visible);
  if (!items.length) {
    if (!state.root) {
      container.innerHTML = '<p style="color:var(--muted)">Choisissez un dossier racine.</p>';
    } else if (state.scanning) {
      container.innerHTML = '<p style="color:var(--muted)">Scan en cours…</p>';
    } else if (filtering) {
      container.innerHTML = '<p style="color:var(--muted)">Aucun dossier ne correspond au filtre.</p>';
    } else {
      container.innerHTML = '<p style="color:var(--muted)">Aucun sous-dossier dans la racine.</p>';
    }
    $("filterCount").textContent = "";
    return;
  }
  let count = 0;
  const html = renderNodes(items, filtering, () => { count++; });
  container.innerHTML = "<ul>" + html + "</ul>";
  $("filterCount").textContent = filtering ? count + " dossier(s)" : "";
}

function renderNodes(items, filtering, counter) {
  let out = "";
  for (const item of items) {
    const n = item.node;
    const tags = effectiveTags(n.path);
    const open = filtering || n._open;
    const hasChildren = n.children.length > 0;
    out += '<li><div class="node-row' + (n.path === state.currentDir ? " current" : "") + '">';
    out += '<span class="toggle' + (open ? " open" : "") + (hasChildren ? "" : " empty") + '" data-path="' + esc(n.path) + '">&gt;</span>';
    out += '<span class="node-name" data-path="' + esc(n.path) + '" title="' + esc(n.path) + '">' + esc(n.name) + "</span>";
    if (!n.virtual) out += '<span class="node-count">(' + n.count + ")</span>";
    if (tags.length) out += '<span class="node-tags">' + esc(tags.join(", ")) + "</span>";
    out += "</div>";
    if (open && item.children.length) {
      out += "<ul>" + renderNodes(item.children, filtering, counter) + "</ul>";
    }
    out += "</li>";
    if (dirMatchesFilter(n.path)) counter();
  }
  return out;
}

function setNodeOpen(node, open) {
  node._open = open;
  if (node.virtual) state.virtualOpen[node.path] = open;
}

function setAllOpen(open) {
  const walk = (nodes) => nodes.forEach((n) => { setNodeOpen(n, open); walk(n.children); });
  walk(state.viewTree);
  renderTree();
}

function setSortMode(mode) {
  state.sortMode = mode;
  $("tabAlpha").classList.toggle("active", mode === "alpha");
  $("tabChrono").classList.toggle("active", mode === "chrono");
  renderTree();
}

/* Déplie les branches parentes et positionne l'arborescence sur le dossier courant. */
function revealInTree(rel) {
  let cur = rel;
  while (cur) {
    const n = findNode(state.tree, cur) || findNode(state.viewTree, cur);
    if (n) setNodeOpen(n, true);
    cur = parentRel(cur);
  }
  if (state.sortMode === "chrono") {
    const p = effectivePeriod(rel);
    const yearNode = /^\d{4}/.test(p) ? findNode(state.viewTree, "@year:" + p.slice(0, 4)) : null;
    if (yearNode) setNodeOpen(yearNode, true);
  }
  renderTree();
  const el = document.querySelector(".node-row.current");
  if (el) el.scrollIntoView({ block: "nearest" });
}

/* ---------- sélection d'un dossier / vignettes ---------- */

async function selectDir(rel, pushHistory = true) {
  if (pushHistory && state.currentDir !== rel) state.history.push(state.currentDir);
  state.currentDir = rel;
  state.focus = 0;
  closeFullscreen();
  stopSlideshow();
  state.images = await listImages(rel);
  state.view = await computeView();
  $("dirTitle").textContent = rel ? "/" + rel : state.rootName + " (racine)";
  renderGrid();
  renderTagPanel();
  renderDirPeriodSelectors();
  renderDirDescSelector();
  revealInTree(rel);
}

async function thumbKey(img) {
  const f = await getFile(img);
  const rel = img.dir ? img.dir + "/" : "";
  return rel + img.name + "|" + f.size + "|" + f.lastModified;
}

async function thumbURL(img) {
  const key = await thumbKey(img);
  const cached = await dbGet("thumbs", key);
  if (cached) return URL.createObjectURL(cached);
  const file = await getFile(img);
  const bmp = await createImageBitmap(file);
  const max = 400;
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.82));
  await dbPut("thumbs", key, blob);
  return URL.createObjectURL(blob);
}

/* File de génération des vignettes : décodage limité à MAX_DECODES simultanés,
   déclenché uniquement quand la vignette entre dans la zone visible. */
const MAX_DECODES = 3;
const thumbQueue = [];
let activeDecodes = 0;

function pumpThumbQueue() {
  while (activeDecodes < MAX_DECODES && thumbQueue.length) {
    const job = thumbQueue.shift();
    activeDecodes++;
    thumbURL(job.img).then((url) => {
      state.thumbURLs.push(url);
      if (job.imgEl.isConnected) job.imgEl.src = url;
      else URL.revokeObjectURL(url);
    }).catch(() => {}).finally(() => {
      activeDecodes--;
      pumpThumbQueue();
    });
  }
}

const thumbObserver = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (en.isIntersecting) {
      thumbObserver.unobserve(en.target);
      thumbQueue.push({ img: en.target._img, imgEl: en.target.querySelector("img") });
      pumpThumbQueue();
    }
  }
}, { root: $("content"), rootMargin: "400px" });

/* Le filtre ne s'applique qu'aux dossiers possédant des sous-dossiers :
   dans un dossier feuille (sans sous-dossier), toutes les photos sont
   affichées telles quelles. */
function filterAppliesToView() {
  if (!isFiltering()) return false;
  if (!state.currentDir) return state.tree.length > 0;
  const node = findNode(state.tree, state.currentDir);
  return !!(node && node.children.length);
}

/* Liste des vignettes affichées. Quand un filtre est actif et que le
   dossier courant a des sous-dossiers, la grille montre les images
   associées aux dossiers feuilles de l'arborescence filtrée (l'image
   de même nom située dans le dossier parent de chaque feuille). */
async function computeView() {
  let view = state.images;
  if (filterAppliesToView()) {
    const parents = new Map();
    view = [];
    for (const leaf of collectFilteredLeaves()) {
      const parent = parentRel(leaf.path);
      if (!parents.has(parent)) parents.set(parent, await listImages(parent));
      const img = parents.get(parent).find((im) => im.stem === leaf.name);
      if (img) view.push(img);
    }
    view.sort((a, b) => naturalCompare(a.name, b.name));
  }
  if (state.focus >= view.length) state.focus = Math.max(0, view.length - 1);
  return view;
}

async function applyFilterToView() {
  const seq = ++state.viewSeq;
  const view = await computeView();
  if (seq !== state.viewSeq) return;
  state.view = view;
  renderGrid();
}

function renderGrid() {
  thumbObserver.disconnect();
  state.thumbURLs.forEach((u) => URL.revokeObjectURL(u));
  state.thumbURLs = [];
  const grid = $("grid");
  $("emptyMsg").hidden = state.view.length > 0;
  $("emptyMsg").textContent = filterAppliesToView()
    ? "Aucune image ne correspond au filtre."
    : "Aucune image dans ce dossier.";
  grid.innerHTML = "";
  state.view.forEach((img, i) => {
    const cell = document.createElement("button");
    cell.className = "cell" + (i === state.focus ? " focused" : "");
    cell._img = img;
    const dirNode = findDirByName(img.stem);
    if (dirNode) {
      const desc = state.descriptions[dirNode.path];
      if (desc) cell.title = desc;
    }
    const isDir = !!dirNode;
    const imgEl = document.createElement("img");
    imgEl.alt = img.name;
    imgEl.loading = "lazy";
    const label = document.createElement("div");
    label.className = "label";
    label.innerHTML = (isDir ? '<span class="dirbadge">&#128193;</span> ' : "") + esc(img.name);
    cell.appendChild(imgEl);
    cell.appendChild(label);
    cell.addEventListener("click", () => { state.focus = i; openImage(i); });
    cell.addEventListener("focus", () => { state.focus = i; paintFocus(); });
    grid.appendChild(cell);
    thumbObserver.observe(cell);
  });
}

function paintFocus() {
  document.querySelectorAll(".cell").forEach((c, i) => c.classList.toggle("focused", i === state.focus));
}

function scrollFocusIntoView() {
  const cells = document.querySelectorAll(".cell");
  if (cells[state.focus]) cells[state.focus].scrollIntoView({ block: "nearest" });
}

async function regenerateThumbs() {
  for (const img of state.view) {
    try { await dbDelete("thumbs", await thumbKey(img)); } catch (e) { /* ignore */ }
  }
  renderGrid();
}

/* ---------- clic vignette / plein écran ---------- */

function openImage(i) {
  const img = state.view[i];
  if (!img) return;
  /* Priorité absolue : une vignette « AAAA-MM - Nom » ouvre le dossier
     « Nom » recherché dans toute l'arborescence, avant toute autre règle. */
  const dated = extractDatedDirName(img.stem);
  if (dated) {
    const target = findDirByNameGlobal(dated);
    if (target) { selectDir(target.path); return; }
  }
  const target = findDirByName(img.stem);
  if (target) selectDir(target.path);
  else openFullscreen(i);
}

function openFullscreen(i) {
  state.fsIndex = i;
  $("fullscreen").hidden = false;
  renderFullscreen();
}

function closeFullscreen() {
  state.fsIndex = null;
  $("fullscreen").hidden = true;
}

async function renderFullscreen() {
  const img = state.view[state.fsIndex];
  if (!img) return;
  const file = await getFile(img);
  $("fsImg").src = URL.createObjectURL(file);
  $("fsCaption").textContent = img.name + "  (" + (state.fsIndex + 1) + "/" + state.view.length + ")";
}

function fsStep(delta) {
  if (state.fsIndex === null || !state.view.length) return;
  state.fsIndex = (state.fsIndex + delta + state.view.length) % state.view.length;
  renderFullscreen();
}

/* ---------- diaporama ---------- */

function startSlideshow() {
  stopSlideshow();
  if (!state.view.length) return;
  if (state.fsIndex === null) openFullscreen(state.focus || 0);
  state.slideTimer = setInterval(() => fsStep(1), SLIDE_INTERVAL);
  $("slideBadge").hidden = false;
}

function stopSlideshow() {
  if (state.slideTimer) {
    clearInterval(state.slideTimer);
    state.slideTimer = null;
  }
  $("slideBadge").hidden = true;
}

/* ---------- navigation arrière ---------- */

function back() {
  if (state.fsIndex !== null) {
    closeFullscreen();
    return;
  }
  if (state.history.length) {
    const prev = state.history.pop();
    selectDir(prev, false);
  }
}

/* ---------- panneau tags du dossier courant ---------- */

function renderTagPanel() {
  const chips = $("tagChips");
  chips.innerHTML = "";
  const tags = effectiveTags(state.currentDir);
  for (const t of tags) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = t + " ";
    const del = document.createElement("button");
    del.textContent = "×";
    del.title = "Retirer ce tag";
    del.addEventListener("click", () => updateTags(tags.filter((x) => x !== t)));
    chip.appendChild(del);
    chips.appendChild(chip);
  }
}

async function updateTags(tags) {
  if (tags.length) state.tags[state.currentDir] = tags;
  else delete state.tags[state.currentDir];
  await saveMeta();
  renderTagPanel();
  renderTagButtons();
  renderTree();
  applyFilterToView().catch(() => {});
}

async function addTag() {
  const input = $("tagInput");
  const value = input.value.trim();
  if (!value) return;
  const tags = effectiveTags(state.currentDir).slice();
  if (!tags.includes(value)) tags.push(value);
  input.value = "";
  await updateTags(tags);
}

/* ---------- clavier ---------- */

document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") {
    if (e.key === "Enter" && e.target.id === "tagInput") addTag();
    if (e.key === "Enter" && e.target.id === "descInput") onDirDescChange();
    return;
  }
  const ctrlLeft = e.ctrlKey && e.key === "ArrowLeft";
  if (ctrlLeft || e.key === "PageUp") {
    e.preventDefault();
    back();
    return;
  }
  if (state.fsIndex !== null) {
    switch (e.key) {
      case "Escape": e.preventDefault(); closeFullscreen(); break;
      case "ArrowLeft": e.preventDefault(); stopSlideshow(); fsStep(-1); break;
      case "ArrowRight": e.preventDefault(); stopSlideshow(); fsStep(1); break;
      case "Home": e.preventDefault(); startSlideshow(); break;
      case "End": e.preventDefault(); stopSlideshow(); break;
      case "Enter": e.preventDefault(); openImage(state.fsIndex); break;
    }
    return;
  }
  if (!state.view.length) return;
  switch (e.key) {
    case "ArrowLeft": e.preventDefault(); state.focus = Math.max(0, state.focus - 1); paintFocus(); scrollFocusIntoView(); break;
    case "ArrowRight": e.preventDefault(); state.focus = Math.min(state.view.length - 1, state.focus + 1); paintFocus(); scrollFocusIntoView(); break;
    case "ArrowUp": e.preventDefault(); state.focus = Math.max(0, state.focus - 5); paintFocus(); scrollFocusIntoView(); break;
    case "ArrowDown": e.preventDefault(); state.focus = Math.min(state.view.length - 1, state.focus + 5); paintFocus(); scrollFocusIntoView(); break;
    case "Enter": e.preventDefault(); openImage(state.focus); break;
    case "Home": e.preventDefault(); startSlideshow(); break;
    case "End": e.preventDefault(); stopSlideshow(); break;
  }
});

/* ---------- événements ---------- */

$("pickBtn").addEventListener("click", pickRoot);
$("expandAllBtn").addEventListener("click", () => setAllOpen(true));
$("collapseAllBtn").addEventListener("click", () => setAllOpen(false));
$("tabAlpha").addEventListener("click", () => setSortMode("alpha"));
$("tabChrono").addEventListener("click", () => setSortMode("chrono"));
$("regenBtn").addEventListener("click", () => regenerateThumbs().catch((e) => alert(e.message)));
$("tagAddBtn").addEventListener("click", () => addTag().catch((e) => alert(e.message)));
$("filterInput").addEventListener("input", (e) => { state.filter = e.target.value; renderTree(); applyFilterToView().catch(() => {}); });
$("clearFilterBtn").addEventListener("click", () => {
  $("filterInput").value = "";
  state.filter = "";
  state.filterTags.clear();
  state.periodYear = "";
  state.periodMonth = "";
  renderTagButtons();
  renderFilterPeriodSelectors();
  renderTree();
  applyFilterToView().catch(() => {});
});
$("refreshTagsBtn").addEventListener("click", async () => {
  if (!state.root) return;
  await loadMeta();
  renderTagButtons();
  renderFilterPeriodSelectors();
  renderDirPeriodSelectors();
  renderDirDescSelector();
  renderTagPanel();
  renderTree();
  applyFilterToView().catch(() => {});
});
document.querySelectorAll("input.period-year").forEach((el) => el.addEventListener("change", onFilterPeriodChange));
document.querySelectorAll("select.period-month").forEach((sel) => sel.addEventListener("change", onFilterPeriodChange));
document.querySelectorAll("input.dir-period-year").forEach((el) => el.addEventListener("change", onDirPeriodChange));
document.querySelectorAll("select.dir-period-month").forEach((sel) => sel.addEventListener("change", onDirPeriodChange));
$("descInput").addEventListener("change", onDirDescChange);
$("helpBtn").addEventListener("click", () => { $("helpModal").hidden = false; });
$("helpCloseBtn").addEventListener("click", () => { $("helpModal").hidden = true; });
$("helpModal").addEventListener("click", (e) => { if (e.target === $("helpModal")) $("helpModal").hidden = true; });

$("tree").addEventListener("click", (e) => {
  const toggle = e.target.closest(".toggle");
  if (toggle && !toggle.classList.contains("empty")) {
    const node = findNode(state.viewTree, toggle.dataset.path);
    if (node) { setNodeOpen(node, !node._open); renderTree(); }
    return;
  }
  const name = e.target.closest(".node-name");
  if (name) {
    const node = findNode(state.viewTree, name.dataset.path);
    if (node && !node.virtual) selectDir(node.path).catch((err) => alert(err.message));
  }
});

/* Poignée de redimensionnement du panneau gauche. */
(function initResizer() {
  const resizer = $("resizer");
  const sidebar = $("sidebar");
  resizer.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const move = (ev) => {
      const w = Math.min(600, Math.max(150, ev.clientX));
      sidebar.style.width = w + "px";
      sidebar.style.minWidth = w + "px";
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
})();

/* ---------- démarrage ---------- */

(async function init() {
  if (!("showDirectoryPicker" in window)) {
    $("rootInfo").textContent = "Navigateur incompatible : ouvrez cette page avec Chrome, Edge ou Opera (API File System Access requise).";
    $("pickBtn").disabled = true;
    return;
  }
  fillYearDatalists();
  renderTree();
  try {
    await openDB();
    await restoreRoot();
  } catch (e) {
    console.error(e);
  }
})();
