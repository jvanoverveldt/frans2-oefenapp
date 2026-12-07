import {
  ACTIVE_USER_STORAGE_KEY,
  App,
  LOCAL_FALLBACK_KEY,
  PROMPT_DOMAINS,
  SPEAKING_EVAL_DOMAINS,
  normalizeProgress,
} from "./state.js";

const VALID_DOMAINS = new Set(["meta", "vocab", "grammar", "writing", "speaking"]);

export function getUserFallbackKey(uid = App.activeUserId || "default") {
  return uid === "default" ? LOCAL_FALLBACK_KEY : `${LOCAL_FALLBACK_KEY}_${uid}`;
}

export function getActiveUserId() {
  try {
    return localStorage.getItem(ACTIVE_USER_STORAGE_KEY) || "default";
  } catch {
    return "default";
  }
}

export function setActiveUserId(uid) {
  const clean = String(uid || "default").trim() || "default";
  App.activeUserId = clean;
  try {
    localStorage.setItem(ACTIVE_USER_STORAGE_KEY, clean);
  } catch {}
}

export function setSaveStatus(text, tone = "") {
  const el = document.getElementById("save-status");
  if (!el) return;
  el.textContent = text;
  el.className = `status-chip ${tone}`.trim();
}

export function showBanner(msg, isError = false) {
  const el = document.getElementById("global-banner");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.className = `banner${isError ? " error" : ""}`;
}

export async function loadInitialData() {
  const [currResp, tplResp, ...promptResps] = await Promise.all([
    fetch("./curriculum.json"),
    fetch("./reaction_templates.json").catch(() => null),
    ...PROMPT_DOMAINS.map((d) => fetch(`./prompts/${d}.json`)),
  ]);
  if (!currResp.ok) throw new Error("Kan curriculum.json niet laden.");
  App.curriculum = await currResp.json();
  for (let i = 0; i < PROMPT_DOMAINS.length; i++) {
    const d = PROMPT_DOMAINS[i];
    const r = promptResps[i];
    if (!r || !r.ok) throw new Error(`Kan prompts/${d}.json niet laden.`);
    App.prompts[d] = await r.json();
  }
  if (tplResp && tplResp.ok) {
    try {
      const parsed = await tplResp.json();
      App.builtinReactionSets = Array.isArray(parsed) ? parsed : [];
    } catch {
      App.builtinReactionSets = [];
    }
  }

  try {
    const [usersResp, cfgResp] = await Promise.all([
      fetch("./api/users"),
      fetch("./api/config"),
    ]);
    if (!usersResp.ok || !cfgResp.ok) throw new Error("Server API niet beschikbaar");
    const usersData = await usersResp.json();
    App.users = Array.isArray(usersData.users) && usersData.users.length
      ? usersData.users
      : [{ id: "default", name: "Standaard" }];
    App.config = await cfgResp.json();
    App.serverMode = true;

    const storedUid = getActiveUserId();
    const validUid = App.users.some((u) => u.id === storedUid) ? storedUid : (usersData.defaultUserId || App.users[0].id || "default");
    setActiveUserId(validUid);

    const stateResp = await fetch(`./api/state?user=${encodeURIComponent(validUid)}`);
    if (!stateResp.ok) throw new Error("Kan voortgang niet laden.");
    App.progress = normalizeProgress(await stateResp.json());
    setSaveStatus("Opgeslagen op server", "ok");
  } catch {
    App.serverMode = false;
    App.users = [{ id: "default", name: "Standaard" }];
    setActiveUserId("default");
    const cached = localStorage.getItem(getUserFallbackKey("default"));
    App.progress = normalizeProgress(cached ? JSON.parse(cached) : null);
    setSaveStatus("Lokale browseropslag", "warn");
    showBanner("Start de app via 'python server.py' voor automatische serveropslag en Gemini AI-functies.");
  }
}

export async function loadUserState(userId) {
  clearTimeout(App.saveTimer);
  App.dirtyDomains.clear();
  App.dirtyShared.clear();
  App.saveFullPending = false;

  setActiveUserId(userId);
  App.vocab.session = null;
  App.grammar.session = null;
  App.grammar.offlineSession = null;
  App.speak.reaction = null;
  App.speak.monologue = null;
  App.speak.dialogue = null;

  if (!App.serverMode) {
    const cached = localStorage.getItem(getUserFallbackKey(userId));
    App.progress = normalizeProgress(cached ? JSON.parse(cached) : null);
    setSaveStatus("Lokale browseropslag", "warn");
    return App.progress;
  }

  const resp = await fetch(`./api/state?user=${encodeURIComponent(userId)}`);
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || "Kon profiel niet laden.");
  App.progress = normalizeProgress(data);
  localStorage.setItem(getUserFallbackKey(userId), JSON.stringify(App.progress));
  setSaveStatus("Opgeslagen op server", "ok");
  return App.progress;
}

function buildDomainPayload(domain) {
  const p = App.progress;
  if (domain === "vocab") return { woordvelden: p.woordvelden || {} };
  if (domain === "grammar") return { grammatica: p.grammatica || {}, grammaticaArchief: p.grammaticaArchief || [] };
  if (domain === "writing") {
    return {
      evaluaties: (p.evaluaties || []).filter((e) => !SPEAKING_EVAL_DOMAINS.has(e?.domein)),
      schrijfConcept: p.schrijfConcept || null,
    };
  }
  if (domain === "speaking") {
    return {
      evaluaties: (p.evaluaties || []).filter((e) => SPEAKING_EVAL_DOMAINS.has(e?.domein)),
    };
  }
  if (domain === "meta") {
    return {
      version: 3,
      updatedAt: p.updatedAt,
      zwakkePunten: p.zwakkePunten || [],
    };
  }
  return {};
}

function buildSharedPayload(kind) {
  if (kind === "custom_grammar") return App.progress.customGrammar || {};
  if (kind === "custom_reaction_sets") return App.progress.customReactionSets || [];
  return {};
}

export function scheduleSaveProgress(scopes = "all") {
  App.progress.updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(getUserFallbackKey(App.activeUserId), JSON.stringify(App.progress));
  } catch {}

  const scopeList = Array.isArray(scopes) ? scopes : [scopes];
  for (const s of scopeList) {
    if (s === "all") {
      App.saveFullPending = true;
    } else if (typeof s === "string" && s.startsWith("shared:")) {
      App.dirtyShared.add(s.slice("shared:".length));
    } else if (VALID_DOMAINS.has(s)) {
      App.dirtyDomains.add(s);
    }
  }

  if (!App.serverMode) {
    setSaveStatus("Lokaal bewaard", "warn");
    return;
  }

  setSaveStatus("Opslaan…");
  clearTimeout(App.saveTimer);
  App.saveTimer = setTimeout(async () => {
    const uid = App.activeUserId || "default";
    const full = App.saveFullPending;
    const domains = [...App.dirtyDomains];
    const sharedKinds = [...App.dirtyShared];
    App.saveFullPending = false;
    App.dirtyDomains.clear();
    App.dirtyShared.clear();

    try {
      if (full) {
        const resp = await fetch(`./api/progress?user=${encodeURIComponent(uid)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(App.progress),
        });
        if (!resp.ok) throw new Error();
      } else {
        const tasks = [];
        for (const domain of domains) {
          tasks.push(
            fetch(`./api/state/${domain}?user=${encodeURIComponent(uid)}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(buildDomainPayload(domain)),
            })
          );
        }
        for (const kind of sharedKinds) {
          tasks.push(
            fetch(`./api/shared/${kind}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(buildSharedPayload(kind)),
            })
          );
        }
        const resps = await Promise.all(tasks);
        if (resps.some((r) => !r.ok)) throw new Error();
      }
      setSaveStatus("Opgeslagen op server", "ok");
    } catch {
      if (full) App.saveFullPending = true;
      domains.forEach((d) => App.dirtyDomains.add(d));
      sharedKinds.forEach((k) => App.dirtyShared.add(k));
      setSaveStatus("Opslagfout (lokaal bewaard)", "warn");
    }
  }, 250);
}

export async function createUserApi(name) {
  const resp = await fetch("./api/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || "Kon profiel niet aanmaken.");
  App.users = data.users || App.users;
  return data;
}

export async function renameUserApi(id, name) {
  const resp = await fetch(`./api/users/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || "Kon profiel niet hernoemen.");
  App.users = data.users || App.users;
  return data;
}

export async function deleteUserApi(id) {
  const resp = await fetch(`./api/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || "Kon profiel niet verwijderen.");
  App.users = data.users || App.users;
  return data;
}

/* ---------- Gemini Client & Prompt Runner ---------- */

export function parseGeminiJsonSafe(rawText) {
  let cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const tryParse = (s) => {
    try {
      return { ok: true, value: JSON.parse(s) };
    } catch (err) {
      return { ok: false, err };
    }
  };

  let attempt = tryParse(cleaned);
  if (attempt.ok) return attempt.value;

  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  let start = -1;
  let end = -1;
  if (firstObj >= 0 && (firstArr < 0 || firstObj < firstArr)) {
    start = firstObj;
    end = cleaned.lastIndexOf("}");
  } else if (firstArr >= 0) {
    start = firstArr;
    end = cleaned.lastIndexOf("]");
  }
  if (start >= 0 && end > start) {
    cleaned = cleaned.slice(start, end + 1);
    attempt = tryParse(cleaned);
    if (attempt.ok) return attempt.value;
  }

  const repaired = cleaned
    .replace(/,\s*([}\]])/g, "$1")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ");
  attempt = tryParse(repaired);
  if (attempt.ok) return attempt.value;

  throw attempt.err;
}

export function renderPromptTemplate(template, vars = {}) {
  return String(template || "")
    .replace(/\{\{(\w+)\}\}/g, (_, key) => (vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ""))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function runPrompt(promptKey, vars = {}, { audioBase64 = null, audioMime = null, overrides = {} } = {}) {
  const [domain, name] = String(promptKey || "").split(".");
  const def = App.prompts?.[domain]?.[name];
  if (!def || !def.template) {
    throw new Error(`Prompt '${promptKey}' niet geladen.`);
  }
  const promptText = renderPromptTemplate(def.template, vars);
  const parts = [{ text: promptText }];
  if (audioBase64) {
    parts.push({ inlineData: { mimeType: audioMime, data: audioBase64 } });
  }
  return callGemini({
    contents: [{ role: "user", parts }],
    systemInstruction: def.systemInstruction || "",
    jsonMode: def.jsonMode !== false,
    responseSchema: def.responseSchema || null,
    maxOutputTokens: overrides.maxOutputTokens ?? def.maxOutputTokens ?? 1400,
    temperature: overrides.temperature ?? def.temperature ?? 0.55,
  });
}

export async function callGemini({ prompt, systemInstruction = "", jsonMode = false, responseSchema = null, contents = null, maxOutputTokens = 1400, temperature = 0.55 }) {
  if (!App.serverMode) {
    throw new Error("Start eerst 'python server.py' om Gemini AI-calls te gebruiken.");
  }

  const maxAttempts = jsonMode ? 2 : 1;
  let lastErr = null;

  for (let tryNum = 0; tryNum < maxAttempts; tryNum++) {
    const genCfg = {
      temperature: tryNum > 0 ? Math.min(temperature, 0.1) : temperature,
      maxOutputTokens: tryNum > 0 ? Math.max(maxOutputTokens, 1000) : maxOutputTokens,
    };
    if (jsonMode) {
      genCfg.responseMimeType = "application/json";
      if (responseSchema) genCfg.responseSchema = responseSchema;
    }

    const body = {
      model: App.config.model,
      contents: contents || [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: genCfg,
    };
    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    const resp = await fetch("./api/gemini", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `API-fout (${resp.status})`);
    }
    const parts = data.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter((p) => !p.thought)
      .map((p) => p.text || "")
      .join("")
      .trim();
    if (!text) {
      lastErr = new Error("Leeg antwoord ontvangen van Gemini.");
      continue;
    }
    if (!jsonMode) return text;
    try {
      return parseGeminiJsonSafe(text);
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error("AI-antwoord had een ongeldige structuur. Probeer nog eens op te nemen of te versturen.");
}
