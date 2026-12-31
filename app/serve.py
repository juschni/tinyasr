#!/usr/bin/env python3
"""Lokaler Server für die Diktat-Web-App: setzt COOP/COEP, liefert Modelle unter /models/."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
MODELS = os.path.join(REPO, "models")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def translate_path(self, path):
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean.startswith("/models/"):
            rel = clean[len("/models/") :]
            rel = os.path.normpath(rel).lstrip(os.sep)
            full = os.path.join(MODELS, rel)
            if os.path.commonpath([MODELS, os.path.abspath(full)]) == MODELS:
                return full
        if clean.startswith("/__cursor/assets/models/"):
            rel = clean[len("/__cursor/assets/models/") :]
            rel = os.path.normpath(rel).lstrip(os.sep)
            full = os.path.join(MODELS, rel)
            if os.path.commonpath([MODELS, os.path.abspath(full)]) == MODELS:
                return full
        return super().translate_path(path)

    def guess_type(self, path):
        if path.endswith(".webmanifest"):
            return "application/manifest+json"
        if path.endswith(".wasm"):
            return "application/wasm"
        if path.endswith(".gz"):
            return "application/gzip"
        return super().guess_type(path)


if __name__ == "__main__":
    os.chdir(ROOT)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Diktat: http://127.0.0.1:{PORT}/", flush=True)
    httpd.serve_forever()
