import importlib.util
import io
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "frans2_oefenapp"
JS_DIR = APP / "js"
PROMPTS_DIR = APP / "prompts"

EXPECTED_MODULES = {
    "state.js", "utils.js", "api.js", "tts.js", "audio.js", "dashboard.js",
    "vocab.js", "grammar.js", "writing.js", "reaction.js", "speaking.js",
    "settings.js", "main.js",
}
EXPECTED_PROMPTS = {
    "vocab.json": {"sentences"},
    "grammar.json": {"generate", "evaluate"},
    "writing.json": {"generate_exam", "generate_single", "evaluate"},
    "speaking.json": {
        "generate_monologue", "generate_dialogue",
        "evaluate_monologue", "dialogue_turn", "evaluate_dialogue",
    },
    "reaction.json": {
        "import_split", "generate_template", "generate_free",
        "evaluate_answer", "evaluate_uptake",
    },
}


def run_step(label, fn):
    fn()
    print(f"[PASS] {label}")


def check_curriculum_and_templates():
    val_script = ROOT / ".agents" / "skills" / "curriculum-validator" / "scripts" / "validate.py"
    res = subprocess.run([sys.executable, str(val_script)], cwd=str(ROOT), capture_output=True, text=True)
    assert res.returncode == 0, f"Curriculum validator failed:\n{res.stdout}\n{res.stderr}"

    tpl_path = APP / "reaction_templates.json"
    data = json.loads(tpl_path.read_text(encoding="utf-8"))
    assert isinstance(data, list) and len(data) >= 1, "reaction_templates.json must be non-empty list"
    for s in data:
        assert s.get("id") and s.get("naam") and s.get("instructie_nl"), f"Invalid reaction template set: {s}"
        assert isinstance(s.get("items"), list) and len(s["items"]) >= 1, f"Empty items in {s['id']}"

    curr = json.loads((APP / "curriculum.json").read_text(encoding="utf-8"))
    verbs = [w for wf in curr["woordvelden"] for w in wf["woorden"] if w.get("woordsoort") == "werkwoord"]
    assert len(verbs) >= 200, f"Expected >= 200 tagged verbs, found {len(verbs)}"
    for v in verbs:
        assert not re.match(r"^(?:le |la |les |un |une |des )", v["fr"].lower()), f"Verb should not start with noun article: {v['fr']}"
    words_by_fr = {w["fr"]: w for wf in curr["woordvelden"] for w in wf["woorden"]}
    for non_verb in ("quatre", "hier", "Noël"):
        assert words_by_fr.get(non_verb, {}).get("woordsoort") != "werkwoord", f"Non-verb tagged as verb: {non_verb}"


def check_prompts_and_placeholders():
    loaded_prompts = {}
    for fname, keys in EXPECTED_PROMPTS.items():
        pfile = PROMPTS_DIR / fname
        assert pfile.exists(), f"Missing prompt file: {pfile}"
        pdata = json.loads(pfile.read_text(encoding="utf-8"))
        assert set(pdata.keys()) == keys, f"{fname} keys mismatch: {set(pdata.keys())} vs {keys}"
        domain = fname.replace(".json", "")
        for k, entry in pdata.items():
            assert entry.get("template"), f"Missing template in {domain}.{k}"
            loaded_prompts[f"{domain}.{k}"] = set(re.findall(r"\{\{(\w+)\}\}", entry["template"]))

    def extract_object_keys(src, open_brace_idx):
        """Walk from '{' to its matching '}' and extract top-level property names."""
        n = len(src)
        i = open_brace_idx + 1
        depth = 1
        top_entries = []
        cur_start = i

        def skip_template_literal(pos):
            pos += 1
            while pos < n:
                c = src[pos]
                if c == "\\":
                    pos += 2
                    continue
                if c == "`":
                    return pos + 1
                if c == "$" and pos + 1 < n and src[pos + 1] == "{":
                    pos += 2
                    tdepth = 1
                    while pos < n and tdepth > 0:
                        tc = src[pos]
                        if tc == "\\":
                            pos += 2
                            continue
                        if tc in ('"', "'"):
                            q = tc
                            pos += 1
                            while pos < n and src[pos] != q:
                                if src[pos] == "\\":
                                    pos += 1
                                pos += 1
                            pos += 1
                        elif tc == "`":
                            pos = skip_template_literal(pos)
                        elif tc == "{":
                            tdepth += 1
                            pos += 1
                        elif tc == "}":
                            tdepth -= 1
                            pos += 1
                        else:
                            pos += 1
                    continue
                pos += 1
            return pos

        while i < n and depth > 0:
            ch = src[i]
            if ch == "\\":
                i += 2
                continue
            if ch in ('"', "'"):
                q = ch
                i += 1
                while i < n and src[i] != q:
                    if src[i] == "\\":
                        i += 1
                    i += 1
                i += 1
                continue
            if ch == "`":
                i = skip_template_literal(i)
                continue
            if ch == "/" and i + 1 < n and src[i + 1] == "/":
                nl = src.find("\n", i + 2)
                i = n if nl < 0 else nl + 1
                continue
            if ch in "({[":
                depth += 1
            elif ch in ")}]":
                depth -= 1
                if depth == 0:
                    top_entries.append(src[cur_start:i])
                    break
            elif ch == "," and depth == 1:
                top_entries.append(src[cur_start:i])
                cur_start = i + 1
            i += 1

        keys_out = set()
        for entry in top_entries:
            s = entry.strip()
            if not s:
                continue
            m = re.match(r"^(\w+)\s*:", s)
            if m:
                keys_out.add(m.group(1))
            else:
                m2 = re.match(r"^(\w+)$", s)
                if m2:
                    keys_out.add(m2.group(1))
        return keys_out

    call_start_re = re.compile(r'runPrompt\(\s*["\']([a-z]+\.[a-z_]+)["\']\s*,\s*\{')
    found_calls = {}
    for mod in sorted(JS_DIR.glob("*.js")):
        txt = mod.read_text(encoding="utf-8")
        for m in call_start_re.finditer(txt):
            key = m.group(1)
            assert key in loaded_prompts, f"Unknown prompt key '{key}' in {mod.name}"
            open_brace_idx = m.end() - 1
            passed_vars = extract_object_keys(txt, open_brace_idx)
            expected_vars = loaded_prompts[key]
            missing = expected_vars - passed_vars
            extra = passed_vars - expected_vars
            assert not missing and not extra, f"Prompt vars mismatch for {key} in {mod.name}: missing={missing}, extra={extra}"
            found_calls[key] = True

    assert set(found_calls.keys()) == set(loaded_prompts.keys()), (
        f"Unused or uncalled prompts: unused={set(loaded_prompts) - set(found_calls)}"
    )


def check_frontend_static_and_graph():
    actual = {p.name for p in JS_DIR.glob("*")}
    assert actual == EXPECTED_MODULES, f"Unexpected js/ contents: {actual}"
    assert not (APP / "app.js").exists(), "Legacy frans2_oefenapp/app.js must not exist"
    assert not (JS_DIR / ".gitkeep").exists(), "Legacy js/.gitkeep must not exist"

    import_re = re.compile(r'import\s*\{([^}]*)\}\s*from\s*["\'](\./[^"\']+)["\']', re.S)
    export_re = re.compile(r'^export\s+(?:async\s+)?(?:function|const|let|var)\s+([A-Za-z0-9_]+)', re.M)
    exports_map = {}
    graph = {}

    for mod in sorted(JS_DIR.glob("*.js")):
        res = subprocess.run(["node", "--check", str(mod)], capture_output=True, text=True)
        assert res.returncode == 0, f"Syntax error in {mod.name}: {res.stderr}"
        txt = mod.read_text(encoding="utf-8")
        assert "onclick=" not in txt, f"Inline onclick= found in {mod.name}"
        assert not re.search(r'(?:fetch|src|href)\s*[:=(]\s*["\']/(?!/)', txt), f"Root-absolute path in {mod.name}"
        exports_map[mod.name] = set(export_re.findall(txt))
        graph[mod.name] = []
        for syms, target in import_re.findall(txt):
            target_name = target.replace("./", "")
            assert (JS_DIR / target_name).exists(), f"Missing import target {target_name} in {mod.name}"
            parsed_syms = [s.strip().split(" as ")[0].strip() for s in syms.split(",") if s.strip()]
            graph[mod.name].append((target_name, parsed_syms))

    for mod_name, edges in graph.items():
        for target_name, syms in edges:
            missing = [s for s in syms if s not in exports_map[target_name]]
            assert not missing, f"{mod_name} imports missing symbols from {target_name}: {missing}"

    WHITE, GRAY, BLACK = 0, 1, 2
    color = {k: WHITE for k in graph}

    def dfs(u):
        color[u] = GRAY
        for v, _ in graph[u]:
            if color[v] == GRAY:
                raise AssertionError(f"Circular dependency detected: {u} -> {v}")
            if color[v] == WHITE:
                dfs(v)
        color[u] = BLACK

    for k in graph:
        if color[k] == WHITE:
            dfs(k)

    html = (APP / "index.html").read_text(encoding="utf-8")
    assert "onclick=" not in html, "Inline onclick= found in index.html"
    assert '<script type="module" src="./js/main.js"></script>' in html, "Module script tag missing"
    assert not re.search(r'(?:src|href)\s*=\s*["\']/(?!/)', html), "Root-absolute path in index.html"

    for lf_name in ("run.sh", "Dockerfile"):
        raw = (APP / lf_name).read_bytes()
        assert b"\r\n" not in raw, f"CRLF line endings found in {lf_name}"


def check_python_compile():
    res = subprocess.run(
        [sys.executable, "-m", "py_compile", str(APP / "server.py"), str(ROOT / "server.py")],
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, f"py_compile failed:\n{res.stderr}"


def check_node_unit_tests():
    res = subprocess.run(
        ["node", str(ROOT / "tests" / "logic_test.mjs")],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, f"logic_test.mjs failed:\n{res.stdout}\n{res.stderr}"


def check_server_api_and_storage():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def req(base, path, method="GET", body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"} if body is not None else {}
        r = urllib.request.Request(f"{base}{path}", data=data, headers=headers, method=method)
        try:
            with opener.open(r, timeout=5) as resp:
                raw = resp.read()
                ctype = resp.headers.get("Content-Type", "")
                return resp.status, ctype, raw
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get("Content-Type", ""), e.read()

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    base = f"http://127.0.0.1:{port}"

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        legacy_progress = {
            "version": 2,
            "updatedAt": "2026-12-01T10:00:00Z",
            "woordvelden": {"wf01": {"words": {"la table": {"box": 4, "seen": 3, "correct": 3, "wrong": 0}}}},
            "grammatica": {"gr01": {"sessions": [{"scorePct": 90, "dayKey": "2026-12-01"}], "weakPoints": [], "offlineCount": 1}},
            "customGrammar": {"gr01": {"focus": "Focus toets", "exercises": []}},
            "customReactionSets": [{"id": "cust_1", "naam": "TestSet", "items": []}],
            "grammaticaArchief": [{"id": "arch_1", "topicId": "gr01", "scorePct": 90}],
            "evaluaties": [
                {"id": "ev_w", "domein": "schrijven", "scorePct": 82},
                {"id": "ev_s", "domein": "monoloog", "scorePct": 78},
            ],
            "zwakkePunten": ["lidwoorden"],
            "schrijfConcept": {"id": "sc_1", "texts": ["Bonjour"]},
        }
        (tmp / "progress.json").write_text(json.dumps(legacy_progress), encoding="utf-8")

        env = os.environ.copy()
        env["PORT"] = str(port)
        env["DATA_DIR"] = str(tmp)
        proc = subprocess.Popen([sys.executable, str(APP / "server.py")], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            for _ in range(30):
                try:
                    st, _, raw = req(base, "/api/health")
                    if st == 200:
                        health = json.loads(raw)
                        assert health["ok"] is True and health["storageVersion"] == 3
                        break
                except Exception:
                    time.sleep(0.15)
            else:
                raise RuntimeError("Server failed to start")

            # Migration assertions
            assert not (tmp / "progress.json").exists()
            assert (tmp / "progress.legacy.json").exists()
            assert (tmp / "users" / "default" / "vocab.json").exists()
            assert (tmp / "shared" / "custom_grammar.json").exists()

            st, _, raw = req(base, "/api/progress")
            assert st == 200
            prog = json.loads(raw)
            assert prog["woordvelden"]["wf01"]["words"]["la table"]["box"] == 4
            assert len(prog["evaluaties"]) == 2
            assert prog["customReactionSets"][0]["id"] == "cust_1"

            # Per-domain PUT
            st, _, _ = req(base, "/api/state/vocab?user=default", method="PUT", body={
                "woordvelden": {"wf02": {"words": {"le train": {"box": 2, "seen": 1, "correct": 1, "wrong": 0}}}}
            })
            assert st == 200
            st, _, raw = req(base, "/api/state/vocab?user=default")
            assert "wf02" in json.loads(raw)["woordvelden"]

            # Multi-user CRUD + isolation + shared data
            st, _, raw = req(base, "/api/users", method="POST", body={"name": "Emma"})
            assert st == 201
            emma_id = json.loads(raw)["user"]["id"]
            st, _, raw = req(base, f"/api/state?user={emma_id}")
            emma_state = json.loads(raw)
            assert emma_state["woordvelden"] == {}
            assert emma_state["customReactionSets"][0]["id"] == "cust_1"

            st, _, _ = req(base, f"/api/users/{emma_id}", method="POST", body={"name": "Emma B1"})
            assert st == 200
            st, _, _ = req(base, f"/api/users/{emma_id}", method="DELETE")
            assert st == 200
            st, _, _ = req(base, "/api/users/default", method="DELETE")
            assert st == 400  # Cannot delete last remaining profile

            # Static routes & security checks
            for secret in ("/config.json", "/progress.json", "/users/index.json", "/app.js", "/../server.py"):
                st, _, _ = req(base, secret)
                assert st == 404, f"Expected 404 for {secret}, got {st}"

            for mod_name in EXPECTED_MODULES:
                st, ctype, _ = req(base, f"/js/{mod_name}")
                assert st == 200 and "javascript" in ctype.lower(), f"Failed /js/{mod_name}: {st} {ctype}"

            for p_name in EXPECTED_PROMPTS:
                st, ctype, _ = req(base, f"/prompts/{p_name}")
                assert st == 200 and "json" in ctype.lower(), f"Failed /prompts/{p_name}: {st} {ctype}"
        finally:
            proc.terminate()
            proc.wait(timeout=5)


def check_gemini_retry_logic():
    spec = importlib.util.spec_from_file_location("frans_server", str(APP / "server.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    class DummyResp:
        def __init__(self, body_dict):
            self._data = json.dumps(body_dict).encode("utf-8")

        def read(self):
            return self._data

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def make_http_err(code, msg, retry_after=None):
        hdrs = {"Retry-After": str(retry_after)} if retry_after is not None else {}
        body = json.dumps({"error": {"message": msg}}).encode("utf-8")
        return urllib.error.HTTPError("https://example.invalid", code, msg, hdrs, io.BytesIO(body))

    # 1. 503 -> 503 -> 200 succeeds on attempt 3
    seq1 = [
        make_http_err(503, "high demand"),
        make_http_err(503, "still busy"),
        DummyResp({"candidates": [{"content": {"parts": [{"text": "OK"}]}}]}),
    ]
    sleeps1 = []
    code, res, attempts = mod.call_gemini_upstream(
        "https://example.invalid", b"{}", model="gemini-test", retries=3, base_delay=0.1,
        urlopen_fn=lambda req, timeout=45: seq1.pop(0) if not isinstance(seq1[0], Exception) else (_ for _ in ()).throw(seq1.pop(0)),
        sleep_fn=sleeps1.append,
    )
    assert code == 200 and attempts == 3 and len(sleeps1) == 2 and res["candidates"][0]["content"]["parts"][0]["text"] == "OK"

    # 2. 429 with Retry-After: 2 sleeps 2.0s and succeeds on attempt 2
    seq2 = [
        make_http_err(429, "rate limit", retry_after="2"),
        DummyResp({"ok": True}),
    ]
    sleeps2 = []
    code, res, attempts = mod.call_gemini_upstream(
        "https://example.invalid", b"{}", model="gemini-test", retries=3, base_delay=0.1,
        urlopen_fn=lambda req, timeout=45: seq2.pop(0) if not isinstance(seq2[0], Exception) else (_ for _ in ()).throw(seq2.pop(0)),
        sleep_fn=sleeps2.append,
    )
    assert code == 200 and attempts == 2 and sleeps2 == [2.0] and res == {"ok": True}

    # 3. 400 fails immediately without retry
    sleeps3 = []
    code, msg, attempts = mod.call_gemini_upstream(
        "https://example.invalid", b"{}", model="gemini-test", retries=3, base_delay=0.1,
        urlopen_fn=lambda req, timeout=45: (_ for _ in ()).throw(make_http_err(400, "bad request")),
        sleep_fn=sleeps3.append,
    )
    assert code == 400 and attempts == 1 and sleeps3 == [] and "bad request" in msg

    # 4. Persistent 503 stops after 4 attempts
    sleeps4 = []
    code, msg, attempts = mod.call_gemini_upstream(
        "https://example.invalid", b"{}", model="gemini-test", retries=3, base_delay=0.1,
        urlopen_fn=lambda req, timeout=45: (_ for _ in ()).throw(make_http_err(503, "overloaded")),
        sleep_fn=sleeps4.append,
    )
    assert code == 503 and attempts == 4 and len(sleeps4) == 3 and "overloaded" in msg


if __name__ == "__main__":
    run_step("Curriculum & reaction_templates validation", check_curriculum_and_templates)
    run_step("Prompts schema & 1:1 placeholder check", check_prompts_and_placeholders)
    run_step("Frontend ES6 syntax, DAG, Ingress & LF checks", check_frontend_static_and_graph)
    run_step("Python syntax compilation", check_python_compile)
    run_step("Node logic unit tests (tests/logic_test.mjs)", check_node_unit_tests)
    run_step("Gemini upstream retry logic unit tests", check_gemini_retry_logic)
    run_step("Server API, migration, multi-user & security tests", check_server_api_and_storage)
    print("\nALL REGRESSION TESTS PASSED!")
