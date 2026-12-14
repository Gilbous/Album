"use strict";

const state = {
  root: null,
  tree: [],
  currentDir: "",
  images: [],
  history: [],
  tags: {},
  filter: "",
  filterTags: new Set(),
  periodYear: "",
  periodMonth: "",
  view: [],
  focus: 0,
  fsIndex: null,
  slideTimer: null,
};

const $ = (id) => document.getElementById(id);
const enc = encodeURIComponent;
const LAST_ROOT_KEY = "album.lastRoot";
const SLIDE_INTERVAL = 3000;
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet",
  "août", "septembre", "octobre", "novembre", "décembre"];

async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch (e) { /* ignore */ }
    throw new Error(msg);
  }
  return res.json();
}

function absPath(relDir, name) {
  return (state.root + "/" + relDir).replace(/\/+$/, "") + "/" + name;
}

/* ---------- dossier racine ---------- */

async function openRoot(root) {
  const data = await api("/api/scan?root=" + enc(root));
  state.root = data.root;
  state.tree = data.tree;
  state.history = [];
  state.currentDir = "";
  localStorage.setItem(LAST_ROOT_KEY, state.root);
  $("lastRootBtn").hidden = false;
  state.tags = await api("/api/tags?root=" + enc(state.root));
  renderTagButtons();
  renderPeriodSelectors();
  renderTree();
  await selectDir("", false);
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
  const queue = [...state.tree];
  while (queue.length) {
    const n = queue.shift();
    if (n.name === name) return n;
    queue.push(...n.children);
  }
  return null;
}

function filterTerms() {
  return state.filter.toLowerCase().split(/[,\s]+/).filter(Boolean);
}

function parentRel(rel) {
  const parts = rel.split("/");
  parts.pop();
  return parts.join("/");
}

/* Tags effectifs d'un dossier : son entrée propre si elle existe,
   sinon hérités du parent le plus proche (héritage par défaut). */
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
    });
    box.appendChild(b);
  }
}

/* Filtre = boutons de tags (combinaison « ou ») ET saisie libre
   (répertoires ayant un tag contenant le texte saisi) ET période. */
function dirMatchesFilter(rel) {
  const tags = effectiveTags(rel);
  if (state.filterTags.size && !tags.some((t) => state.filterTags.has(t))) return false;
  const terms = filterTerms();
  if (terms.length && !terms.some((term) => tags.some((t) => t.toLowerCase().includes(term)))) return false;
  if (state.periodYear || state.periodMonth) {
    const node = findNode(state.tree, rel);
    const periods = node && node.periods ? node.periods : [];
    const ok = periods.some((p) =>
      (!state.periodYear || p.startsWith(state.periodYear)) &&
      (!state.periodMonth || p.endsWith("-" + state.periodMonth)));
    if (!ok) return false;
  }
  return true;
}

/* ---------- période ---------- */

function imagePeriod(img) {
  const d = new Date(img.mtime * 1000);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

function periodMatches(img) {
  if (!state.periodYear && !state.periodMonth) return true;
  const p = imagePeriod(img);
  return (!state.periodYear || p.startsWith(state.periodYear)) &&
    (!state.periodMonth || p.endsWith("-" + state.periodMonth));
}

function applyPeriod() {
  state.view = state.images.filter(periodMatches);
  state.focus = 0;
  renderGrid();
}

function collectYears() {
  const years = new Set();
  const walk = (nodes) => nodes.forEach((n) => {
    (n.periods || []).forEach((p) => years.add(p.slice(0, 4)));
    walk(n.children);
  });
  walk(state.tree);
  return [...years].sort().reverse();
}

function renderPeriodSelectors() {
  document.querySelectorAll("select.period-year").forEach((sel) => {
    sel.innerHTML = '<option value="">Année</option>' +
      collectYears().map((y) => '<option value="' + y + '"' + (y === state.periodYear ? " selected" : "") + ">" + y + "</option>").join("");
  });
  document.querySelectorAll("select.period-month").forEach((sel) => {
    sel.innerHTML = '<option value="">Mois</option>' +
      MONTHS.map((m, i) => {
        const v = String(i + 1).padStart(2, "0");
        return '<option value="' + v + '"' + (v === state.periodMonth ? " selected" : "") + ">" + m + "</option>";
      }).join("");
  });
}

function onPeriodChange() {
  state.periodYear = document.querySelector("select.period-year").value;
  state.periodMonth = document.querySelector("select.period-month").value;
  renderPeriodSelectors();
  applyPeriod();
  renderTree();
}

function collectVisible(nodes, ancestorVisible) {
  const terms = filterTerms();
  const result = [];
  for (const n of nodes) {
    const selfVisible = ancestorVisible || dirMatchesFilter(n.path);
    const children = collectVisible(n.children, selfVisible);
    if (selfVisible || children.length) {
      result.push({ node: n, selfVisible, children });
    }
  }
  return result;
}

function renderTree() {
  const container = $("tree");
  const filtering = filterTerms().length > 0;
  const visible = collectVisible(state.tree, false);
  if (!visible.length) {
    container.innerHTML = filtering
      ? '<p style="color:var(--muted)">Aucun dossier ne correspond au filtre.</p>'
      : '<p style="color:var(--muted)">Ouvrez un dossier racine.</p>';
    $("filterCount").textContent = "";
    return;
  }
  let count = 0;
  const html = renderNodes(visible, filtering, () => { count++; });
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
    out += '<span class="node-count">(' + n.count + ")</span>";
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

function setAllOpen(open) {
  const walk = (nodes) => nodes.forEach((n) => { n._open = open; walk(n.children); });
  walk(state.tree);
  renderTree();
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

/* ---------- vignettes ---------- */

async function selectDir(rel, pushHistory = true) {
  if (pushHistory && state.currentDir !== rel) state.history.push(state.currentDir);
  state.currentDir = rel;
  state.focus = 0;
  closeFullscreen();
  stopSlideshow();
  const data = await api("/api/images?root=" + enc(state.root) + "&dir=" + enc(rel));
  state.images = data.images;
  $("dirTitle").textContent = rel ? "/" + rel : "/ (racine)";
  applyPeriod();
  renderTagPanel();
  revealInTree(rel);
}

/* Deplie les branches parentes et positionne l'arborescence sur le dossier courant. */
function revealInTree(rel) {
  let cur = rel;
  while (cur) {
    const n = findNode(state.tree, cur);
    if (n) n._open = true;
    cur = parentRel(cur);
  }
  renderTree();
  const el = document.querySelector(".node-row.current");
  if (el) el.scrollIntoView({ block: "nearest" });
}

function renderGrid() {
  const grid = $("grid");
  $("emptyMsg").hidden = state.view.length > 0;
  grid.innerHTML = "";
  state.view.forEach((img, i) => {
    const cell = document.createElement("button");
    cell.className = "cell" + (i === state.focus ? " focused" : "");
    cell.dataset.index = i;
    const isDir = !!findDirByName(img.stem);
    const imgEl = document.createElement("img");
    imgEl.alt = img.name;
    imgEl.loading = "lazy";
    attachThumb(imgEl, img, isDir);
    const label = document.createElement("div");
    label.className = "label";
    label.innerHTML = (isDir ? '<span class="dirbadge">&#128193;</span> ' : "") + esc(img.name);
    cell.appendChild(imgEl);
    cell.appendChild(label);
    cell.addEventListener("click", () => { state.focus = i; openImage(i); });
    cell.addEventListener("focus", () => { state.focus = i; paintFocus(); });
    grid.appendChild(cell);
  });
}

function attachThumb(imgEl, img) {
  const path = absPath(state.currentDir, img.name);
  const cachedUrl = "/api/thumb?root=" + enc(state.root) + "&path=" + enc(path);
  imgEl.dataset.done = "";
  imgEl.src = cachedUrl;
  imgEl.onerror = async () => {
    if (imgEl.dataset.done === "gen") return;
    imgEl.dataset.done = "gen";
    try {
      const original = "/api/img?root=" + enc(state.root) + "&path=" + enc(path);
      const bitmap = await loadImage(original);
      const max = 400;
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
      imgEl.src = dataUrl;
      fetch(cachedUrl, { method: "POST", body: dataUrl }).catch(() => {});
    } catch (e) {
      imgEl.dataset.done = "";
    }
  };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = src;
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
  if (!state.root) return;
  await fetch("/api/cache?root=" + enc(state.root) + "&dir=" + enc(state.currentDir), { method: "DELETE" });
  renderGrid();
}

/* ---------- clic vignette / plein ecran ---------- */

function openImage(i) {
  const img = state.view[i];
  if (!img) return;
  const target = findDirByName(img.stem);
  if (target) {
    selectDir(target.path);
  } else {
    openFullscreen(i);
  }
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

function renderFullscreen() {
  const img = state.view[state.fsIndex];
  if (!img) return;
  const path = absPath(state.currentDir, img.name);
  $("fsImg").src = "/api/img?root=" + enc(state.root) + "&path=" + enc(path);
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

/* ---------- navigation arriere ---------- */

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

/* ---------- tags ---------- */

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
  /* Ecrit une entrée explicite pour ce dossier : les tags effectifs
     (hérités compris) servent de base, puis on applique la modification. */
  if (tags.length) state.tags[state.currentDir] = tags;
  else delete state.tags[state.currentDir];
  await api("/api/tags?root=" + enc(state.root), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state.tags),
  });
  renderTagPanel();
  renderTagButtons();
  renderTree();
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
  if (e.target.tagName === "INPUT") {
    if (e.key === "Enter" && e.target.id === "tagInput") addTag();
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

/* ---------- evenements ---------- */

$("openBtn").addEventListener("click", () => {
  const root = $("rootInput").value.trim();
  if (root) openRoot(root).catch((e) => alert("Impossible d'ouvrir ce dossier : " + e.message));
});
$("rootInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("openBtn").click();
});
$("lastRootBtn").addEventListener("click", () => {
  const last = localStorage.getItem(LAST_ROOT_KEY);
  if (last) { $("rootInput").value = last; openRoot(last).catch((e) => alert(e.message)); }
});
$("expandAllBtn").addEventListener("click", () => setAllOpen(true));
$("collapseAllBtn").addEventListener("click", () => setAllOpen(false));
$("regenBtn").addEventListener("click", () => regenerateThumbs().catch((e) => alert(e.message)));
$("tagAddBtn").addEventListener("click", () => addTag().catch((e) => alert(e.message)));
$("filterInput").addEventListener("input", (e) => { state.filter = e.target.value; renderTree(); });
$("clearFilterBtn").addEventListener("click", () => {
  $("filterInput").value = "";
  state.filter = "";
  state.filterTags.clear();
  state.periodYear = "";
  state.periodMonth = "";
  renderTagButtons();
  renderPeriodSelectors();
  applyPeriod();
  renderTree();
});
$("refreshTagsBtn").addEventListener("click", async () => {
  if (!state.root) return;
  try {
    state.tags = await api("/api/tags?root=" + enc(state.root));
    renderTagButtons();
    renderTree();
  } catch (e) {
    alert(e.message);
  }
});
document.querySelectorAll("select.period-year").forEach((sel) => sel.addEventListener("change", onPeriodChange));
document.querySelectorAll("select.period-month").forEach((sel) => sel.addEventListener("change", onPeriodChange));
$("browseBtn").addEventListener("click", async () => {
  try {
    const res = await api("/api/pickfolder", { method: "POST" });
    if (res.path) {
      $("rootInput").value = res.path;
      openRoot(res.path).catch((e) => alert(e.message));
    }
  } catch (e) {
    alert(e.message);
  }
});
$("helpBtn").addEventListener("click", () => { $("helpModal").hidden = false; });
$("helpCloseBtn").addEventListener("click", () => { $("helpModal").hidden = true; });
$("helpModal").addEventListener("click", (e) => { if (e.target === $("helpModal")) $("helpModal").hidden = true; });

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

$("tree").addEventListener("click", (e) => {
  const toggle = e.target.closest(".toggle");
  if (toggle && !toggle.classList.contains("empty")) {
    const node = findNode(state.tree, toggle.dataset.path);
    if (node) { node._open = !node._open; renderTree(); }
    return;
  }
  const name = e.target.closest(".node-name");
  if (name) selectDir(name.dataset.path).catch((err) => alert(err.message));
});

/* ---------- démarrage ---------- */

(function init() {
  const last = localStorage.getItem(LAST_ROOT_KEY);
  if (last) {
    $("rootInput").value = last;
    $("lastRootBtn").hidden = false;
  }
  renderTree();
})();
