#!/usr/bin/env python3
"""Album - visionneuse de photos 100% locale, basee sur l'arborescence des repertoires.

Aucune dependance externe : uniquement la bibliotheque standard de Python.
Lancer :  python3 album.py [port]   puis ouvrir http://127.0.0.1:<port>/
"""

import base64
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
CACHE_DIRNAME = ".album_cache"
TAGS_FILENAME = ".album_tags.json"
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".svg"}
MAX_BODY = 8 * 1024 * 1024


def is_image(name):
    return os.path.splitext(name)[1].lower() in IMAGE_EXTS


def natural_key(s):
    """Tri naturel : 2-12 < 2-13 < ... < 2-129 < 2-130 < 2-131."""
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def scan_tree(root):
    """Renvoie l'arborescence des repertoires (les repertoires caches sont ignores)."""
    def walk(rel):
        absdir = os.path.join(root, rel) if rel else root
        nodes = []
        try:
            entries = sorted(os.listdir(absdir), key=natural_key)
        except OSError:
            entries = []
        for entry in entries:
            if entry.startswith("."):
                continue
            abspath = os.path.join(absdir, entry)
            if os.path.isdir(abspath):
                child_rel = os.path.join(rel, entry) if rel else entry
                child_abs = os.path.join(root, child_rel)
                count = 0
                periods = set()
                try:
                    for e in os.listdir(child_abs):
                        ep = os.path.join(child_abs, e)
                        if is_image(e) and os.path.isfile(ep):
                            count += 1
                            try:
                                periods.add(time.strftime("%Y-%m", time.localtime(os.path.getmtime(ep))))
                            except OSError:
                                pass
                except OSError:
                    pass
                nodes.append({
                    "name": entry,
                    "path": child_rel,
                    "count": count,
                    "periods": sorted(periods),
                    "children": walk(child_rel),
                })
        return nodes

    return walk("")


def list_images(root, rel):
    absdir = os.path.join(root, rel) if rel else root
    try:
        names = sorted(os.listdir(absdir), key=natural_key)
    except OSError:
        names = []
    return [n for n in names if is_image(n) and os.path.isfile(os.path.join(absdir, n))]


def safe_path(root, rel):
    """Joint root et un chemin relatif en empechant toute sortie de root."""
    root_real = os.path.realpath(root)
    candidate = os.path.realpath(os.path.join(root_real, rel))
    if candidate != root_real and not candidate.startswith(root_real + os.sep):
        raise ValueError("chemin hors de la racine")
    return candidate


def thumb_cache_file(root, image_path):
    st = os.stat(image_path)
    key = hashlib.sha1(
        "{}|{}|{}".format(os.path.realpath(image_path), st.st_mtime, st.st_size).encode("utf-8")
    ).hexdigest()[:32]
    cache_dir = os.path.join(root, CACHE_DIRNAME, "thumbs")
    return os.path.join(cache_dir, key + ".jpg")


def load_tags(root):
    path = os.path.join(root, TAGS_FILENAME)
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_tags(root, tags):
    path = os.path.join(root, TAGS_FILENAME)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(tags, f, ensure_ascii=False, indent=2, sort_keys=True)


class AlbumHandler(BaseHTTPRequestHandler):
    server_version = "Album/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("[album] %s\n" % (fmt % args))

    # ---------- utilitaires ----------

    def _send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_error_json(self, msg, status=400):
        self._send_json({"error": msg}, status)

    def _query(self):
        parsed = urlparse(self.path)
        return parsed.path, parse_qs(parsed.query)

    def _get_root(self, qs):
        root = unquote(qs.get("root", [""])[0])
        if not root or not os.path.isdir(root):
            raise ValueError("repertoire racine invalide")
        return os.path.realpath(root)

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ValueError("corps trop volumineux")
        return self.rfile.read(length) if length else b""

    # ---------- routes ----------

    def do_GET(self):
        path, qs = self._query()
        try:
            if path == "/" or path == "/index.html":
                return self._serve_static("index.html")
            if path.startswith("/static/"):
                return self._serve_static(path[len("/static/"):])
            if path == "/api/scan":
                root = self._get_root(qs)
                return self._send_json({"root": root, "tree": scan_tree(root)})
            if path == "/api/images":
                root = self._get_root(qs)
                rel = unquote(qs.get("dir", [""])[0])
                absdir = safe_path(root, rel)
                if not os.path.isdir(absdir):
                    raise ValueError("repertoire invalide")
                images = [
                    {
                        "name": n,
                        "stem": os.path.splitext(n)[0],
                        "mtime": os.path.getmtime(os.path.join(absdir, n)),
                    }
                    for n in list_images(root, rel)
                ]
                return self._send_json({"dir": rel, "images": images})
            if path == "/api/thumb":
                root = self._get_root(qs)
                image = safe_path(root, unquote(qs.get("path", [""])[0]))
                cache = thumb_cache_file(root, image)
                if os.path.isfile(cache):
                    return self._serve_file(cache, "image/jpeg")
                return self._send_error_json("pas en cache", 404)
            if path == "/api/img":
                root = self._get_root(qs)
                image = safe_path(root, unquote(qs.get("path", [""])[0]))
                if not os.path.isfile(image):
                    return self._send_error_json("image introuvable", 404)
                ctype = mimetypes.guess_type(image)[0] or "application/octet-stream"
                return self._serve_file(image, ctype)
            if path == "/api/tags":
                root = self._get_root(qs)
                return self._send_json(load_tags(root))
            return self._send_error_json("route inconnue", 404)
        except ValueError as e:
            return self._send_error_json(str(e), 400)
        except Exception as e:  # noqa: BLE001
            return self._send_error_json("erreur interne: %s" % e, 500)

    def do_POST(self):
        path, qs = self._query()
        try:
            if path == "/api/thumb":
                root = self._get_root(qs)
                image = safe_path(root, unquote(qs.get("path", [""])[0]))
                if not os.path.isfile(image):
                    raise ValueError("image introuvable")
                body = self._read_body().decode("utf-8", "replace")
                if not body.startswith("data:image/"):
                    raise ValueError("data URL invalide")
                payload = body.split(",", 1)[1]
                raw = base64.b64decode(payload)
                cache = thumb_cache_file(root, image)
                os.makedirs(os.path.dirname(cache), exist_ok=True)
                with open(cache, "wb") as f:
                    f.write(raw)
                return self._send_json({"ok": True, "cached": os.path.basename(cache)})
            if path == "/api/tags":
                root = self._get_root(qs)
                data = json.loads(self._read_body().decode("utf-8") or "{}")
                if not isinstance(data, dict):
                    raise ValueError("format de tags invalide")
                save_tags(root, data)
                return self._send_json({"ok": True})
            if path == "/api/pickfolder":
                if os.name != "nt":
                    raise ValueError("la boîte de dialogue de sélection est disponible sous Windows uniquement")
                script = (
                    "Add-Type -AssemblyName System.Windows.Forms; "
                    "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
                    "$d.Description = 'Choisir le dossier racine des photos'; "
                    "$d.ShowNewFolderButton = $true; "
                    "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.SelectedPath }"
                )
                try:
                    proc = subprocess.run(
                        ["powershell", "-NoProfile", "-Command", script],
                        capture_output=True, text=True, timeout=300,
                    )
                except subprocess.TimeoutExpired:
                    raise ValueError("délai dépassé, aucune sélection effectuée")
                selected = (proc.stdout or "").strip().splitlines()
                return self._send_json({"path": selected[-1].strip() if selected else ""})
            return self._send_error_json("route inconnue", 404)
        except ValueError as e:
            return self._send_error_json(str(e), 400)
        except Exception as e:  # noqa: BLE001
            return self._send_error_json("erreur interne: %s" % e, 500)

    def do_DELETE(self):
        path, qs = self._query()
        try:
            if path == "/api/cache":
                root = self._get_root(qs)
                rel = unquote(qs.get("dir", [""])[0])
                absdir = safe_path(root, rel)
                removed = 0
                for name in list_images(root, rel):
                    cache = thumb_cache_file(root, os.path.join(absdir, name))
                    if os.path.isfile(cache):
                        os.remove(cache)
                        removed += 1
                return self._send_json({"ok": True, "removed": removed})
            return self._send_error_json("route inconnue", 404)
        except ValueError as e:
            return self._send_error_json(str(e), 400)
        except Exception as e:  # noqa: BLE001
            return self._send_error_json("erreur interne: %s" % e, 500)

    # ---------- fichiers statiques ----------

    def _serve_static(self, rel):
        safe = os.path.realpath(os.path.join(STATIC_DIR, rel))
        if not safe.startswith(os.path.realpath(STATIC_DIR) + os.sep) or not os.path.isfile(safe):
            return self._send_error_json("fichier introuvable", 404)
        ctype = mimetypes.guess_type(safe)[0] or "application/octet-stream"
        return self._serve_file(safe, ctype)

    def _serve_file(self, path, ctype):
        with open(path, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = ThreadingHTTPServer(("127.0.0.1", port), AlbumHandler)
    print("Album - application 100% locale")
    print("Ouvrez http://127.0.0.1:%d/ dans votre navigateur" % port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
