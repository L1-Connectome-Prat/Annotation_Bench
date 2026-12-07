"""
Annotation Bench, run locally - serves the app and, if there is one, a Data
folder of your own NBLASTs.

    Datasets    every .h5 under the data folder, in the app's dataset menu
    Example     app/example (DALcl1/2v and the L1 neuropil), as on the website

Nothing is written: annotations leave the app only through its Export menu.

Standard library only: any Python 3.8+ runs it.

Usage (repo root)
    python serve.py                     opens http://127.0.0.1:8765
    python serve.py --port 9000 --data /path/to/Data --no-browser

"""
import os
import json
import argparse
import threading
import webbrowser
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, unquote

#------------------------------------------------------------------------------
ROOT     = os.path.dirname(os.path.abspath(__file__))
APP_DIR  = os.path.join(ROOT, "app")
DATA_URL = "Data/"

TYPES = {".js"      : "text/javascript",
         ".mjs"     : "text/javascript",
         ".css"     : "text/css",
         ".html"    : "text/html",
         ".json"    : "application/json",
         ".wasm"    : "application/wasm",
         ".h5"      : "application/octet-stream",
         ".hdf5"    : "application/octet-stream",
         ".parquet" : "application/octet-stream",
         ".swc"     : "text/plain",
         ".csv"     : "text/csv"}


#------------------------------------------------------------------------------
def make_handler(data_dir):
    """
    Request handler bound to one data folder.

    """
    data_dir = os.path.realpath(data_dir)

    class Handler(SimpleHTTPRequestHandler):

        extensions_map = {**SimpleHTTPRequestHandler.extensions_map, **TYPES}

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory = APP_DIR, **kwargs)

        def log_message(self, fmt, *args):
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-cache")
            super().end_headers()

        #----------------------------------------------------------------------
        def data_path(self, url_path):
            """
            Absolute path inside the data folder, or None.

            """
            relative = unquote(url_path).lstrip("/")
            if not relative.startswith(DATA_URL):
                return None
            path = os.path.realpath(os.path.join(data_dir, relative[len(DATA_URL):]))
            if path != data_dir and not path.startswith(data_dir + os.sep):
                return None
            return path

        def send_json(self, payload, status = 200):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        #----------------------------------------------------------------------
        def do_GET(self):
            url = urlparse(self.path)

            if url.path == "/api/datasets":
                self.send_json(list_datasets(data_dir))
                return

            if url.path.lstrip("/").startswith(DATA_URL):
                self.send_data(url.path)
                return

            super().do_GET()

        def do_HEAD(self):
            url = urlparse(self.path)
            if url.path.lstrip("/").startswith(DATA_URL):
                self.send_data(url.path, body = False)
                return
            super().do_HEAD()

        def send_data(self, url_path, body = True):
            """
            A file from the data folder (headers only for HEAD).

            """
            path = self.data_path(url_path)
            if not path or not os.path.isfile(path):
                self.send_error(404)
                return
            ext = os.path.splitext(path)[1].lower()
            self.send_response(200)
            self.send_header("Content-Type", TYPES.get(ext, "application/octet-stream"))
            self.send_header("Content-Length", str(os.path.getsize(path)))
            self.end_headers()
            if body:
                with open(path, "rb") as f:
                    self.copyfile(f, self.wfile)

    return Handler


#------------------------------------------------------------------------------
def list_datasets(data_dir):
    """
    Every .h5 under the data folder, as {path, label}.

    """
    found = []
    for folder, dirs, files in os.walk(data_dir):
        dirs[:] = sorted(d for d in dirs if d not in ("Sessions", "Skeletons") and not d.startswith("."))
        for name in sorted(files):
            if name.lower().endswith((".h5", ".hdf5")):
                relative = os.path.relpath(os.path.join(folder, name), data_dir).replace(os.sep, "/")
                stem     = os.path.splitext(name)[0]
                parent   = os.path.basename(folder)
                label    = stem if parent == stem or folder == data_dir else f"{parent}/{stem}"
                found.append({"path" : DATA_URL + relative, "label" : label})
    return found


#------------------------------------------------------------------------------
if __name__ == "__main__":
    parser = argparse.ArgumentParser(description = "Run the Annotation Bench locally.")
    parser.add_argument("--port",       type = int, default = 8765)
    parser.add_argument("--data",       default = os.path.join(ROOT, "Data"))
    parser.add_argument("--no-browser", action = "store_true")
    args = parser.parse_args()

    has_data = os.path.isdir(args.data)
    where    = os.path.abspath(args.data) if has_data else "none"

    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(args.data))
    url    = f"http://127.0.0.1:{args.port}/"
    print(f"Annotation Bench on {url}  (data: {where})  Ctrl+C to stop")

    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
