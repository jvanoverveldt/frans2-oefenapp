import json
import mimetypes
import os
import signal
import socket
import ssl
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("DATA_DIR", APP_DIR / "data")).resolve()
PORT = int(os.environ.get("PORT", "8099"))
HTTPS_PORT = int(os.environ.get("HTTPS_PORT", "8443"))
HOST = os.environ.get("HOST", "0.0.0.0")
DEFAULT_MODEL = "gemini-3.5-flash-lite"
MAX_BODY_BYTES = 12 * 1024 * 1024

ALLOWED_STATIC = {
    "": "index.html",
    "index.html": "index.html",
    "style.css": "style.css",
    "app.js": "app.js",
    "curriculum.json": "curriculum.json",
    "reaction_templates.json": "reaction_templates.json",
}

PROGRESS_FILE = DATA_DIR / "progress.json"
CONFIG_FILE = DATA_DIR / "config.json"
HA_OPTIONS_FILE = Path("/data/options.json")

HTTPS_ACTIVE = False
HTTPS_HOSTNAME = ""


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True

    def __init__(self, server_address, handler_class):
        host, port = server_address
        if host in ("", "0.0.0.0", "::") and socket.has_ipv6:
            self.address_family = socket.AF_INET6
            super().__init__(("::", port), handler_class, bind_and_activate=False)
            try:
                self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
                self.server_bind()
                self.server_activate()
                return
            except OSError:
                self.server_close()
        self.address_family = socket.AF_INET
        super().__init__((host or "0.0.0.0", port), handler_class)


class TLSThreadingHTTPServer(ReusableThreadingHTTPServer):
    def __init__(self, server_address, handler_class, ssl_context):
        self.ssl_context = ssl_context
        super().__init__(server_address, handler_class)

    def process_request_thread(self, request, client_address):
        try:
            request.settimeout(15)
            first = request.recv(1, socket.MSG_PEEK)
            if not first:
                self.shutdown_request(request)
                return
            if first != b"\x16":
                raw_req = request.recv(4096).decode("latin-1", errors="ignore")
                host_hdr = ""
                for line in raw_req.splitlines()[1:]:
                    if line.lower().startswith("host:"):
                        host_hdr = line.split(":", 1)[1].strip()
                        break
                target_host = host_hdr or f"{HTTPS_HOSTNAME or 'homeassistant.local'}:{HTTPS_PORT}"
                resp = (
                    f"HTTP/1.1 301 Moved Permanently\r\n"
                    f"Location: https://{target_host}/\r\n"
                    f"Content-Length: 0\r\n"
                    f"Connection: close\r\n\r\n"
                ).encode("ascii", errors="ignore")
                request.sendall(resp)
                print(f"[frans2-https] HTTP->HTTPS redirect voor {client_address[0]} naar https://{target_host}/", flush=True)
                self.shutdown_request(request)
                return
            tls_sock = self.ssl_context.wrap_socket(request, server_side=True)
            tls_sock.settimeout(None)
        except ssl.SSLError as exc:
            print(f"[frans2-https] TLS-handshake afgebroken door {client_address[0]}: {exc}", flush=True)
            self.shutdown_request(request)
            return
        except OSError as exc:
            print(f"[frans2-https] Verbindingsfout van {client_address[0]}: {exc}", flush=True)
            self.shutdown_request(request)
            return
        super().process_request_thread(tls_sock, client_address)


def ensure_data_dir():
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def read_json(path: Path, default):
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def write_json_atomic(path: Path, payload):
    ensure_data_dir()
    fd, tmp_name = tempfile.mkstemp(dir=str(DATA_DIR), prefix=".tmp_", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def get_ha_options():
    return read_json(HA_OPTIONS_FILE, {}) if HA_OPTIONS_FILE.is_file() else {}


def parse_bool(val, default=False):
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        return val.strip().lower() in ("1", "true", "yes", "on")
    return default


def get_effective_config():
    cfg = read_json(CONFIG_FILE, {})
    ha_opts = get_ha_options()
    api_key = cfg.get("apiKey") or ha_opts.get("gemini_api_key") or os.environ.get("GEMINI_API_KEY", "")
    model = cfg.get("model") or ha_opts.get("gemini_model") or os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL
    if cfg.get("apiKey"):
        source = "server"
    elif ha_opts.get("gemini_api_key"):
        source = "homeassistant"
    elif os.environ.get("GEMINI_API_KEY"):
        source = "env"
    else:
        source = "none"
    return {"apiKey": api_key.strip(), "model": model.strip() or DEFAULT_MODEL, "source": source}


def mask_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "•" * len(key)
    return f"{key[:4]}…{key[-4:]}"


def config_response_payload(cfg, extra=None):
    payload = {
        "model": cfg["model"],
        "hasKey": bool(cfg["apiKey"]),
        "maskedKey": mask_key(cfg["apiKey"]),
        "keySource": cfg["source"],
        "httpsEnabled": HTTPS_ACTIVE,
        "httpsPort": HTTPS_PORT,
        "httpsHostname": HTTPS_HOSTNAME,
    }
    if extra:
        payload.update(extra)
    return payload


class FransHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print(f"[frans2] {self.address_string()} - {fmt % args}", flush=True)

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise ValueError("Payload te groot (max 12 MB).")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        path = urlparse(self.path).path.lstrip("/")

        if path == "api/health":
            self.send_json({"ok": True, "https": HTTPS_ACTIVE})
            return

        if path == "api/progress":
            self.send_json(read_json(PROGRESS_FILE, {}))
            return

        if path == "api/config":
            self.send_json(config_response_payload(get_effective_config()))
            return

        if path in ALLOWED_STATIC:
            target = APP_DIR / ALLOWED_STATIC[path]
            if not target.is_file():
                self.send_json({"error": "Bestand niet gevonden"}, 404)
                return
            content = target.read_bytes()
            ctype, _ = mimetypes.guess_type(str(target))
            if not ctype:
                ctype = "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype = f"{ctype}; charset=utf-8"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return

        self.send_json({"error": "Niet gevonden"}, 404)

    def do_POST(self):
        path = urlparse(self.path).path.lstrip("/")

        try:
            body = self.read_json_body()
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 413)
            return
        except Exception:
            self.send_json({"error": "Ongeldige JSON-invoer"}, 400)
            return

        if path == "api/progress":
            if not isinstance(body, dict):
                self.send_json({"error": "Voortgang moet een JSON-object zijn"}, 400)
                return
            write_json_atomic(PROGRESS_FILE, body)
            self.send_json({"ok": True})
            return

        if path == "api/config":
            current = read_json(CONFIG_FILE, {})
            if "model" in body and isinstance(body["model"], str) and body["model"].strip():
                current["model"] = body["model"].strip()
            if body.get("clearKey"):
                current.pop("apiKey", None)
            elif "apiKey" in body and isinstance(body["apiKey"], str) and body["apiKey"].strip():
                current["apiKey"] = body["apiKey"].strip()
            write_json_atomic(CONFIG_FILE, current)
            self.send_json(config_response_payload(get_effective_config(), {"ok": True}))
            return

        if path == "api/gemini":
            self.handle_gemini(body)
            return

        self.send_json({"error": "Niet gevonden"}, 404)

    def handle_gemini(self, body):
        cfg = get_effective_config()
        api_key = cfg["apiKey"]
        if not api_key:
            self.send_json({"error": "Geen Gemini API-key ingesteld. Open Instellingen om je sleutel toe te voegen."}, 400)
            return

        model = (body.get("model") or cfg["model"] or DEFAULT_MODEL).strip()
        payload = {}
        for key in ("contents", "systemInstruction", "generationConfig"):
            if key in body and body[key] is not None:
                payload[key] = body[key]

        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                raw = resp.read().decode("utf-8")
                self.send_json(json.loads(raw), 200)
        except urllib.error.HTTPError as err:
            err_body = err.read().decode("utf-8", errors="ignore")
            try:
                err_json = json.loads(err_body)
                msg = err_json.get("error", {}).get("message", err_body)
            except Exception:
                msg = err_body or str(err)
            self.send_json({"error": f"Gemini API fout ({err.code}): {msg}"}, err.code)
        except urllib.error.URLError as err:
            self.send_json({"error": f"Kan Gemini API niet bereiken: {err.reason}"}, 502)
        except Exception as exc:
            self.send_json({"error": f"Onverwachte fout bij Gemini-call: {exc}"}, 500)


def start_optional_https_server():
    global HTTPS_ACTIVE, HTTPS_HOSTNAME, HTTPS_PORT
    ha_opts = get_ha_options()
    env_enable = os.environ.get("ENABLE_HTTPS")
    enabled = parse_bool(env_enable, False) if env_enable is not None else parse_bool(ha_opts.get("enable_https"), False)
    HTTPS_HOSTNAME = (os.environ.get("HTTPS_HOSTNAME") or ha_opts.get("https_hostname") or "").strip()
    if ha_opts.get("https_port"):
        try:
            HTTPS_PORT = int(ha_opts["https_port"])
        except (TypeError, ValueError):
            pass

    if not enabled:
        return None

    cert_path = Path(os.environ.get("SSL_CERTFILE", str(DATA_DIR / "ssl" / "cert.pem")))
    key_path = Path(os.environ.get("SSL_KEYFILE", str(DATA_DIR / "ssl" / "key.pem")))
    if not cert_path.is_file() or not key_path.is_file():
        print(f"[frans2] HTTPS overgeslagen: certificaat of sleutel niet gevonden ({cert_path}, {key_path}).", flush=True)
        return None

    try:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
        https_server = TLSThreadingHTTPServer((HOST, HTTPS_PORT), FransHandler, ctx)
        thread = threading.Thread(target=https_server.serve_forever, daemon=True)
        thread.start()
        HTTPS_ACTIVE = True
        display_host = HTTPS_HOSTNAME or "homeassistant.local"
        print(f"Frans 2 Oefenapp HTTPS (microfoon) draait op https://{display_host}:{HTTPS_PORT} (bind: {HOST}:{HTTPS_PORT})", flush=True)
        try:
            test_ctx = ssl._create_unverified_context()
            with socket.create_connection(("127.0.0.1", HTTPS_PORT), timeout=3) as raw_s:
                with test_ctx.wrap_socket(raw_s, server_hostname=display_host) as tls_s:
                    tls_s.sendall(b"GET /api/health HTTP/1.0\r\nHost: localhost\r\n\r\n")
                    reply = tls_s.recv(128).decode("ascii", errors="ignore").splitlines()[0]
                    print(f"[frans2-https] Interne TLS self-test: {reply}", flush=True)
        except Exception as exc:
            print(f"[frans2-https] WAARSCHUWING interne TLS self-test mislukt: {exc}", flush=True)
        return https_server
    except Exception as exc:
        print(f"[frans2] HTTPS kon niet gestart worden (HTTP blijft wel actief): {exc}", flush=True)
        return None


def main():
    ensure_data_dir()
    http_server = ReusableThreadingHTTPServer((HOST, PORT), FransHandler)
    https_server = start_optional_https_server()

    def shutdown_handler(_signum, _frame):
        threading.Thread(target=http_server.shutdown, daemon=True).start()
        if https_server is not None:
            threading.Thread(target=https_server.shutdown, daemon=True).start()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, shutdown_handler)
        except Exception:
            pass

    print(f"Frans 2 Oefenapp draait op http://localhost:{PORT} (data: {DATA_DIR})", flush=True)
    try:
        http_server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        print("Server gestopt.", flush=True)
        http_server.server_close()
        if https_server is not None:
            https_server.server_close()


if __name__ == "__main__":
    main()
