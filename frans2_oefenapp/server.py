import json
import mimetypes
import os
import random
import re
import shutil
import signal
import socket
import ssl
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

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
    "curriculum.json": "curriculum.json",
    "reaction_templates.json": "reaction_templates.json",
}
ALLOWED_STATIC_DIRS = {
    "js": {".js"},
    "prompts": {".json"},
    "css": {".css"},
}
STATIC_MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}

CONFIG_FILE = DATA_DIR / "config.json"
USERS_DIR = DATA_DIR / "users"
USERS_INDEX_FILE = USERS_DIR / "index.json"
SHARED_DIR = DATA_DIR / "shared"
LEGACY_PROGRESS_FILE = DATA_DIR / "progress.json"
LEGACY_BACKUP_FILE = DATA_DIR / "progress.legacy.json"
HA_OPTIONS_FILE = Path("/data/options.json")

USER_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
VALID_DOMAINS = ("meta", "vocab", "grammar", "writing", "speaking")
VALID_SHARED = ("custom_grammar", "custom_reaction_sets")
SPEAKING_EVAL_DOMAINS = {"monoloog", "gesprek", "reactiedrill"}
RETRYABLE_GEMINI_STATUSES = {429, 500, 502, 503, 504}

STORAGE_LOCK = threading.RLock()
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


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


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
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=".tmp_", suffix=".json")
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


def resolve_static_file(rel_path: str):
    if rel_path in ALLOWED_STATIC:
        target = APP_DIR / ALLOWED_STATIC[rel_path]
        return target if target.is_file() else None
    if "\\" in rel_path:
        return None
    parts = rel_path.split("/")
    if len(parts) < 2 or parts[0] not in ALLOWED_STATIC_DIRS:
        return None
    if any(seg in ("", ".", "..") for seg in parts):
        return None
    base_dir = (APP_DIR / parts[0]).resolve()
    try:
        candidate = (APP_DIR / rel_path).resolve()
    except OSError:
        return None
    if not candidate.is_relative_to(base_dir):
        return None
    if candidate.suffix.lower() not in ALLOWED_STATIC_DIRS[parts[0]]:
        return None
    return candidate if candidate.is_file() else None


def default_domain_data(domain: str):
    if domain == "meta":
        return {"version": 3, "updatedAt": None, "zwakkePunten": []}
    if domain == "vocab":
        return {"woordvelden": {}}
    if domain == "grammar":
        return {"grammatica": {}, "grammaticaArchief": []}
    if domain == "writing":
        return {"evaluaties": [], "schrijfConcept": None}
    if domain == "speaking":
        return {"evaluaties": []}
    return {}


def default_shared_data(kind: str):
    if kind == "custom_grammar":
        return {}
    if kind == "custom_reaction_sets":
        return []
    return {}


def user_dir(user_id: str) -> Path:
    return USERS_DIR / user_id


def load_users_index():
    with STORAGE_LOCK:
        raw = read_json(USERS_INDEX_FILE, {})
        users = raw.get("users") if isinstance(raw, dict) and isinstance(raw.get("users"), list) else []
        cleaned = []
        seen = set()
        for entry in users:
            if not isinstance(entry, dict):
                continue
            uid = str(entry.get("id", "")).strip()
            if not USER_ID_RE.match(uid) or uid in seen:
                continue
            seen.add(uid)
            name = str(entry.get("name") or uid).strip()[:40] or uid
            cleaned.append({
                "id": uid,
                "name": name,
                "createdAt": entry.get("createdAt") or now_iso(),
            })
        if "default" not in seen:
            cleaned.insert(0, {"id": "default", "name": "Standaard", "createdAt": now_iso()})
        return {"version": 1, "users": cleaned}


def save_users_index(data):
    with STORAGE_LOCK:
        write_json_atomic(USERS_INDEX_FILE, data)


def slugify_user_id(name: str, existing_ids) -> str:
    ascii_slug = re.sub(r"[^a-z0-9_-]+", "-", name.lower()).strip("-_")
    base = ascii_slug[:24].strip("-_") or "leerling"
    if not USER_ID_RE.match(base):
        base = "leerling"
    candidate = base
    suffix = 2
    while candidate in existing_ids:
        tail = f"-{suffix}"
        candidate = f"{base[:max(1, 32 - len(tail))]}{tail}"
        suffix += 1
    return candidate


def ensure_user_files(user_id: str):
    with STORAGE_LOCK:
        udir = user_dir(user_id)
        udir.mkdir(parents=True, exist_ok=True)
        meta_path = udir / "meta.json"
        if not meta_path.is_file():
            write_json_atomic(meta_path, default_domain_data("meta"))


def read_domain(user_id: str, domain: str):
    with STORAGE_LOCK:
        default = default_domain_data(domain)
        data = read_json(user_dir(user_id) / f"{domain}.json", default)
        if not isinstance(data, dict):
            return default
        merged = dict(default)
        merged.update(data)
        return merged


def write_domain(user_id: str, domain: str, data: dict):
    with STORAGE_LOCK:
        ensure_user_files(user_id)
        payload = dict(data)
        if domain == "meta":
            payload.setdefault("version", 3)
            payload["updatedAt"] = payload.get("updatedAt") or now_iso()
            write_json_atomic(user_dir(user_id) / "meta.json", payload)
        else:
            write_json_atomic(user_dir(user_id) / f"{domain}.json", payload)
            meta = read_domain(user_id, "meta")
            meta["updatedAt"] = now_iso()
            write_json_atomic(user_dir(user_id) / "meta.json", meta)


def read_shared(kind: str):
    with STORAGE_LOCK:
        default = default_shared_data(kind)
        data = read_json(SHARED_DIR / f"{kind}.json", default)
        if kind == "custom_grammar":
            return data if isinstance(data, dict) else default
        if kind == "custom_reaction_sets":
            return data if isinstance(data, list) else default
        return data


def write_shared(kind: str, data):
    with STORAGE_LOCK:
        SHARED_DIR.mkdir(parents=True, exist_ok=True)
        write_json_atomic(SHARED_DIR / f"{kind}.json", data)


def assemble_user_state(user_id: str):
    with STORAGE_LOCK:
        meta = read_domain(user_id, "meta")
        vocab = read_domain(user_id, "vocab")
        grammar = read_domain(user_id, "grammar")
        writing = read_domain(user_id, "writing")
        speaking = read_domain(user_id, "speaking")
        custom_grammar = read_shared("custom_grammar")
        custom_reaction_sets = read_shared("custom_reaction_sets")

        w_evals = writing.get("evaluaties") if isinstance(writing.get("evaluaties"), list) else []
        s_evals = speaking.get("evaluaties") if isinstance(speaking.get("evaluaties"), list) else []
        combined_evals = sorted(
            [e for e in (w_evals + s_evals) if isinstance(e, dict)],
            key=lambda e: str(e.get("datum") or ""),
        )

        return {
            "version": 3,
            "userId": user_id,
            "updatedAt": meta.get("updatedAt"),
            "woordvelden": vocab.get("woordvelden", {}) if isinstance(vocab.get("woordvelden"), dict) else {},
            "grammatica": grammar.get("grammatica", {}) if isinstance(grammar.get("grammatica"), dict) else {},
            "grammaticaArchief": grammar.get("grammaticaArchief", []) if isinstance(grammar.get("grammaticaArchief"), list) else [],
            "evaluaties": combined_evals,
            "zwakkePunten": meta.get("zwakkePunten", []) if isinstance(meta.get("zwakkePunten"), list) else [],
            "schrijfConcept": writing.get("schrijfConcept") if isinstance(writing.get("schrijfConcept"), dict) else None,
            "customGrammar": custom_grammar,
            "customReactionSets": custom_reaction_sets,
        }


def save_full_state_bundle(user_id: str, payload: dict):
    with STORAGE_LOCK:
        ensure_user_files(user_id)
        evals = payload.get("evaluaties") if isinstance(payload.get("evaluaties"), list) else []
        speaking_evals = [e for e in evals if isinstance(e, dict) and e.get("domein") in SPEAKING_EVAL_DOMAINS]
        writing_evals = [e for e in evals if isinstance(e, dict) and e.get("domein") not in SPEAKING_EVAL_DOMAINS]

        meta_data = {
            "version": 3,
            "updatedAt": payload.get("updatedAt") or now_iso(),
            "zwakkePunten": payload.get("zwakkePunten") if isinstance(payload.get("zwakkePunten"), list) else [],
        }
        vocab_data = {
            "woordvelden": payload.get("woordvelden") if isinstance(payload.get("woordvelden"), dict) else {},
        }
        grammar_data = {
            "grammatica": payload.get("grammatica") if isinstance(payload.get("grammatica"), dict) else {},
            "grammaticaArchief": payload.get("grammaticaArchief") if isinstance(payload.get("grammaticaArchief"), list) else [],
        }
        writing_data = {
            "evaluaties": writing_evals,
            "schrijfConcept": payload.get("schrijfConcept") if isinstance(payload.get("schrijfConcept"), dict) else None,
        }
        speaking_data = {
            "evaluaties": speaking_evals,
        }

        udir = user_dir(user_id)
        write_json_atomic(udir / "meta.json", meta_data)
        write_json_atomic(udir / "vocab.json", vocab_data)
        write_json_atomic(udir / "grammar.json", grammar_data)
        write_json_atomic(udir / "writing.json", writing_data)
        write_json_atomic(udir / "speaking.json", speaking_data)

        if "customGrammar" in payload and isinstance(payload["customGrammar"], dict):
            write_shared("custom_grammar", payload["customGrammar"])
        if "customReactionSets" in payload and isinstance(payload["customReactionSets"], list):
            write_shared("custom_reaction_sets", payload["customReactionSets"])


def migrate_legacy_progress_if_needed():
    with STORAGE_LOCK:
        ensure_data_dir()
        USERS_DIR.mkdir(parents=True, exist_ok=True)
        SHARED_DIR.mkdir(parents=True, exist_ok=True)
        idx = load_users_index()
        if not USERS_INDEX_FILE.is_file():
            save_users_index(idx)

        default_meta = user_dir("default") / "meta.json"
        if LEGACY_PROGRESS_FILE.is_file() and not default_meta.is_file():
            legacy_data = read_json(LEGACY_PROGRESS_FILE, None)
            if isinstance(legacy_data, dict):
                save_full_state_bundle("default", legacy_data)
                backup_target = LEGACY_BACKUP_FILE if not LEGACY_BACKUP_FILE.exists() else DATA_DIR / f"progress.legacy.{int(time.time())}.json"
                os.replace(LEGACY_PROGRESS_FILE, backup_target)
                print(
                    f"[frans2] Legacy progress.json gemigreerd naar users/default/ en shared/ (backup: {backup_target.name})",
                    flush=True,
                )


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


def _compute_retry_delay(attempt: int, base_delay: float, retry_after_hdr=None) -> float:
    if retry_after_hdr is not None:
        try:
            parsed = float(str(retry_after_hdr).strip())
            return max(0.5, min(8.0, parsed))
        except (TypeError, ValueError):
            pass
    return base_delay * (2 ** attempt) + random.uniform(0, 0.35)


def call_gemini_upstream(
    url: str,
    data_bytes: bytes,
    model: str = "",
    retries: int = 3,
    base_delay: float = 1.2,
    timeout: int = 45,
    urlopen_fn=None,
    sleep_fn=None,
):
    opener = urlopen_fn or urllib.request.urlopen
    sleeper = sleep_fn or time.sleep
    total_attempts = max(1, int(retries) + 1)

    for attempt in range(total_attempts):
        req = urllib.request.Request(
            url,
            data=data_bytes,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with opener(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return 200, json.loads(raw), attempt + 1
        except urllib.error.HTTPError as err:
            err_body = ""
            try:
                err_body = err.read().decode("utf-8", errors="ignore")
            except Exception:
                pass
            try:
                err_json = json.loads(err_body)
                msg = err_json.get("error", {}).get("message", err_body) or str(err)
            except Exception:
                msg = err_body or str(err)

            if err.code in RETRYABLE_GEMINI_STATUSES and attempt < total_attempts - 1:
                hdrs = getattr(err, "headers", None)
                retry_after = hdrs.get("Retry-After") if hdrs else None
                delay = _compute_retry_delay(attempt, base_delay, retry_after)
                print(
                    f"[frans2-gemini] Tijdelijke fout ({err.code}) bij {model or DEFAULT_MODEL}, "
                    f"retry {attempt + 1}/{total_attempts - 1} over {delay:.1f}s...",
                    flush=True,
                )
                sleeper(delay)
                continue
            return err.code, msg, attempt + 1
        except (urllib.error.URLError, TimeoutError, socket.timeout) as err:
            reason = str(getattr(err, "reason", None) or err)
            if attempt < total_attempts - 1:
                delay = _compute_retry_delay(attempt, base_delay, None)
                print(
                    f"[frans2-gemini] Netwerkfout bij {model or DEFAULT_MODEL} ({reason}), "
                    f"retry {attempt + 1}/{total_attempts - 1} over {delay:.1f}s...",
                    flush=True,
                )
                sleeper(delay)
                continue
            return 502, f"Kan Gemini API niet bereiken: {reason}", attempt + 1

    return 500, "Onbekende fout bij Gemini-call", total_attempts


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

    def get_requested_user_id(self, parsed_url):
        qs = parse_qs(parsed_url.query)
        user_id = (qs.get("user", ["default"])[0] or "default").strip()
        if not USER_ID_RE.match(user_id):
            self.send_json({"error": "Ongeldige gebruikers-ID"}, 400)
            return None
        idx = load_users_index()
        if not any(u["id"] == user_id for u in idx["users"]):
            self.send_json({"error": "Gebruiker niet gevonden"}, 404)
            return None
        return user_id

    def handle_write_domain(self, domain: str, parsed_url, body):
        if domain not in VALID_DOMAINS:
            self.send_json({"error": "Onbekend domein"}, 404)
            return
        user_id = self.get_requested_user_id(parsed_url)
        if not user_id:
            return
        if not isinstance(body, dict):
            self.send_json({"error": "Domeindata moet een JSON-object zijn"}, 400)
            return
        write_domain(user_id, domain, body)
        self.send_json({"ok": True, "domain": domain, "userId": user_id})

    def handle_write_shared(self, kind: str, body):
        if kind not in VALID_SHARED:
            self.send_json({"error": "Onbekend gedeeld onderdeel"}, 404)
            return
        if kind == "custom_grammar" and not isinstance(body, dict):
            self.send_json({"error": "custom_grammar moet een JSON-object zijn"}, 400)
            return
        if kind == "custom_reaction_sets" and not isinstance(body, list):
            self.send_json({"error": "custom_reaction_sets moet een JSON-lijst zijn"}, 400)
            return
        write_shared(kind, body)
        self.send_json({"ok": True, "kind": kind})

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path.lstrip("/")

        if path == "api/health":
            self.send_json({"ok": True, "https": HTTPS_ACTIVE, "storageVersion": 3})
            return

        if path == "api/users":
            idx = load_users_index()
            self.send_json({"users": idx["users"], "defaultUserId": "default"})
            return

        if path in ("api/progress", "api/state"):
            user_id = self.get_requested_user_id(parsed)
            if not user_id:
                return
            self.send_json(assemble_user_state(user_id))
            return

        if path.startswith("api/state/"):
            domain = path[len("api/state/"):]
            if domain not in VALID_DOMAINS:
                self.send_json({"error": "Onbekend domein"}, 404)
                return
            user_id = self.get_requested_user_id(parsed)
            if not user_id:
                return
            self.send_json(read_domain(user_id, domain))
            return

        if path.startswith("api/shared/"):
            kind = path[len("api/shared/"):]
            if kind not in VALID_SHARED:
                self.send_json({"error": "Onbekend gedeeld onderdeel"}, 404)
                return
            self.send_json(read_shared(kind))
            return

        if path == "api/config":
            self.send_json(config_response_payload(get_effective_config()))
            return

        target = resolve_static_file(path)
        if target is not None:
            content = target.read_bytes()
            ctype = STATIC_MIME.get(target.suffix.lower())
            if not ctype:
                ctype, _ = mimetypes.guess_type(str(target))
                ctype = ctype or "application/octet-stream"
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
        parsed = urlparse(self.path)
        path = parsed.path.lstrip("/")

        try:
            body = self.read_json_body()
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 413)
            return
        except Exception:
            self.send_json({"error": "Ongeldige JSON-invoer"}, 400)
            return

        if path == "api/progress":
            user_id = self.get_requested_user_id(parsed)
            if not user_id:
                return
            if not isinstance(body, dict):
                self.send_json({"error": "Voortgang moet een JSON-object zijn"}, 400)
                return
            save_full_state_bundle(user_id, body)
            self.send_json({"ok": True, "userId": user_id})
            return

        if path == "api/users":
            if not isinstance(body, dict):
                self.send_json({"error": "Ongeldige gebruikersdata"}, 400)
                return
            name = str(body.get("name", "")).strip()[:40]
            if not name:
                self.send_json({"error": "Naam is verplicht"}, 400)
                return
            with STORAGE_LOCK:
                idx = load_users_index()
                existing_ids = {u["id"] for u in idx["users"]}
                raw_id = body.get("id")
                if raw_id is not None:
                    uid = str(raw_id).strip()
                    if not USER_ID_RE.match(uid):
                        self.send_json({"error": "Ongeldige gebruikers-ID"}, 400)
                        return
                    if uid in existing_ids:
                        self.send_json({"error": "Gebruikers-ID bestaat al"}, 409)
                        return
                else:
                    uid = slugify_user_id(name, existing_ids)
                new_user = {"id": uid, "name": name, "createdAt": now_iso()}
                idx["users"].append(new_user)
                save_users_index(idx)
                ensure_user_files(uid)
                self.send_json({"ok": True, "user": new_user, "users": idx["users"]}, 201)
            return

        if path.startswith("api/users/"):
            uid = path[len("api/users/"):]
            if not USER_ID_RE.match(uid):
                self.send_json({"error": "Ongeldige gebruikers-ID"}, 400)
                return
            if not isinstance(body, dict):
                self.send_json({"error": "Ongeldige gebruikersdata"}, 400)
                return
            name = str(body.get("name", "")).strip()[:40]
            if not name:
                self.send_json({"error": "Naam is verplicht"}, 400)
                return
            with STORAGE_LOCK:
                idx = load_users_index()
                target = next((u for u in idx["users"] if u["id"] == uid), None)
                if not target:
                    self.send_json({"error": "Gebruiker niet gevonden"}, 404)
                    return
                target["name"] = name
                save_users_index(idx)
                self.send_json({"ok": True, "user": target, "users": idx["users"]})
            return

        if path.startswith("api/state/"):
            self.handle_write_domain(path[len("api/state/"):], parsed, body)
            return

        if path.startswith("api/shared/"):
            self.handle_write_shared(path[len("api/shared/"):], body)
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

    def do_PUT(self):
        parsed = urlparse(self.path)
        path = parsed.path.lstrip("/")

        try:
            body = self.read_json_body()
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 413)
            return
        except Exception:
            self.send_json({"error": "Ongeldige JSON-invoer"}, 400)
            return

        if path.startswith("api/state/"):
            self.handle_write_domain(path[len("api/state/"):], parsed, body)
            return

        if path.startswith("api/shared/"):
            self.handle_write_shared(path[len("api/shared/"):], body)
            return

        self.send_json({"error": "Niet gevonden"}, 404)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        path = parsed.path.lstrip("/")

        if not path.startswith("api/users/"):
            self.send_json({"error": "Niet gevonden"}, 404)
            return

        uid = path[len("api/users/"):]
        if not USER_ID_RE.match(uid):
            self.send_json({"error": "Ongeldige gebruikers-ID"}, 400)
            return
        if uid == "default":
            self.send_json({"error": "Het standaardprofiel kan niet verwijderd worden"}, 400)
            return

        with STORAGE_LOCK:
            idx = load_users_index()
            remaining = [u for u in idx["users"] if u["id"] != uid]
            if len(remaining) == len(idx["users"]):
                self.send_json({"error": "Gebruiker niet gevonden"}, 404)
                return
            idx["users"] = remaining
            save_users_index(idx)
            udir = user_dir(uid).resolve()
            users_root = USERS_DIR.resolve()
            if udir.is_dir() and udir.is_relative_to(users_root) and udir != users_root:
                shutil.rmtree(udir, ignore_errors=True)
            self.send_json({"ok": True, "users": idx["users"]})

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
        try:
            code, result, attempts = call_gemini_upstream(
                url,
                json.dumps(payload).encode("utf-8"),
                model=model,
            )
            if code == 200:
                self.send_json(result, 200)
            elif code == 502 and isinstance(result, str) and result.startswith("Kan Gemini API niet bereiken: "):
                reason = result.split(": ", 1)[1]
                self.send_json({"error": f"Kan Gemini API niet bereiken na {attempts} pogingen: {reason}"}, 502)
            elif code in RETRYABLE_GEMINI_STATUSES:
                self.send_json({"error": f"Gemini API tijdelijk overbelast ({code}) na {attempts} pogingen: {result}"}, code)
            else:
                self.send_json({"error": f"Gemini API fout ({code}): {result}"}, code)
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
    migrate_legacy_progress_if_needed()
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
