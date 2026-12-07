import { App, defaultProgress, normalizeProgress } from "./state.js";
import { escapeHtml } from "./utils.js";
import {
  callGemini,
  createUserApi,
  deleteUserApi,
  loadUserState,
  renameUserApi,
  scheduleSaveProgress,
} from "./api.js";
import { refreshTtsVoices } from "./tts.js";
import { stopAudioRecording, stopSpeakTimer } from "./audio.js";
import { renderDashboard } from "./dashboard.js";
import { initVocabControls, renderVocabTab } from "./vocab.js";
import { initGrammarModule, renderGrammarTab } from "./grammar.js";
import { initWritingModule, renderWritingModule, stopWriteTimer } from "./writing.js";
import { initSpeakingModule, renderSpeakingModule } from "./speaking.js";

export function updateApiIndicator() {
  const dot = document.getElementById("api-dot");
  dot.classList.toggle("ready", Boolean(App.config.hasKey));
  document.getElementById("cfg-model").value = App.config.model || "gemini-3.5-flash-lite";
  const keyStatus = document.getElementById("cfg-key-status");
  if (App.config.hasKey) {
    keyStatus.innerHTML = `Sleutel actief (${escapeHtml(App.config.maskedKey)}, bron: <code>${escapeHtml(App.config.keySource)}</code>). Laat het veld leeg om huidige sleutel te behouden.`;
  } else {
    keyStatus.innerHTML = `Nog geen API-key ingesteld. Vraag een gratis/goedkope key aan via Google AI Studio en plak ze hier.`;
  }
}

export function showConfigFeedback(msg, isError = false) {
  const el = document.getElementById("cfg-feedback");
  if (!msg) {
    el.classList.add("hidden");
    return;
  }
  el.textContent = msg;
  el.className = `inline-feedback ${isError ? "error" : "ok"}`;
}

function refreshAllViews() {
  initVocabControls();
  initGrammarModule();
  initWritingModule();
  initSpeakingModule();
  renderDashboard();
  if (App.activeTab === "vocab") renderVocabTab();
  else if (App.activeTab === "grammar") renderGrammarTab();
  else if (App.activeTab === "schrijven") renderWritingModule();
  else if (App.activeTab === "spreken") renderSpeakingModule();
}

export function renderUserControls() {
  const sel = document.getElementById("user-select");
  if (sel) {
    sel.innerHTML = (App.users || [])
      .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)}</option>`)
      .join("");
    sel.value = App.activeUserId;
    sel.classList.toggle("hidden", !App.serverMode || (App.users || []).length <= 1);
  }

  const listEl = document.getElementById("cfg-users-list");
  if (!listEl) return;

  if (!App.serverMode) {
    listEl.innerHTML = `<p class="help-text">Meerdere gebruikersprofielen zijn enkel beschikbaar wanneer de server actief is.</p>`;
    return;
  }

  const users = App.users || [];
  listEl.innerHTML = users.map((u) => {
    const isActive = u.id === App.activeUserId;
    return `
      <div class="custom-ex-row" style="align-items:center;padding:0.45rem 0.65rem;">
        <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
          <strong>${escapeHtml(u.name)}</strong>
          ${isActive ? `<span class="chip chip-sm active">Actief</span>` : ""}
        </div>
        <div class="btn-row" style="gap:0.35rem;">
          ${!isActive ? `<button type="button" class="btn btn-primary btn-sm" data-user-switch="${escapeHtml(u.id)}">Wissel</button>` : ""}
          <button type="button" class="btn btn-secondary btn-sm" data-user-rename="${escapeHtml(u.id)}">Hernoem</button>
          ${users.length > 1 ? `<button type="button" class="btn btn-ghost-danger btn-sm" data-user-delete="${escapeHtml(u.id)}">Verwijder</button>` : ""}
        </div>
      </div>
    `;
  }).join("");
}

export async function handleSwitchUser(userId) {
  if (!userId || userId === App.activeUserId) return;
  try {
    stopWriteTimer();
    stopSpeakTimer();
    stopAudioRecording();
    await loadUserState(userId);
    refreshAllViews();
    renderUserControls();
    showConfigFeedback("");
  } catch (err) {
    showConfigFeedback(err.message, true);
  }
}

export async function handleAddUser() {
  if (!App.serverMode) {
    showConfigFeedback("Start eerst de server om gebruikersprofielen te beheren.", true);
    return;
  }
  const inp = document.getElementById("cfg-new-user-name");
  const name = (inp?.value || "").trim();
  if (!name) {
    showConfigFeedback("Geef een profielnaam op.", true);
    return;
  }
  try {
    const data = await createUserApi(name);
    if (inp) inp.value = "";
    const newId = data?.user?.id;
    if (newId) {
      stopWriteTimer();
      stopSpeakTimer();
      stopAudioRecording();
      await loadUserState(newId);
      refreshAllViews();
    }
    renderUserControls();
    showConfigFeedback(`Profiel "${name}" aangemaakt en geactiveerd.`);
  } catch (err) {
    showConfigFeedback(err.message, true);
  }
}

export async function handleRenameUser(userId) {
  if (!App.serverMode) return;
  const cur = (App.users || []).find((u) => u.id === userId);
  const next = window.prompt("Nieuwe naam voor dit profiel:", cur?.name || "");
  if (next === null) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === cur?.name) return;
  try {
    await renameUserApi(userId, trimmed);
    renderUserControls();
    showConfigFeedback(`Profiel hernoemd naar "${trimmed}".`);
  } catch (err) {
    showConfigFeedback(err.message, true);
  }
}

export async function handleDeleteUser(userId) {
  if (!App.serverMode || (App.users || []).length <= 1) return;
  const cur = (App.users || []).find((u) => u.id === userId);
  if (!confirm(`Profiel "${cur?.name || userId}" en alle persoonlijke voortgang definitief verwijderen?`)) return;
  try {
    await deleteUserApi(userId);
    if (App.activeUserId === userId) {
      const nextId = App.users[0]?.id || "default";
      stopWriteTimer();
      stopSpeakTimer();
      stopAudioRecording();
      await loadUserState(nextId);
      refreshAllViews();
    }
    renderUserControls();
    showConfigFeedback("Profiel verwijderd.");
  } catch (err) {
    showConfigFeedback(err.message, true);
  }
}

export function openSettings() {
  updateApiIndicator();
  refreshTtsVoices();
  renderUserControls();
  document.getElementById("cfg-apikey").value = "";
  showConfigFeedback("");
  document.getElementById("settings-modal").classList.remove("hidden");
}

export function closeSettings() {
  document.getElementById("settings-modal").classList.add("hidden");
}

export async function saveConfig(clearKey = false) {
  if (!App.serverMode) {
    showConfigFeedback("Start eerst 'python server.py' om serverinstellingen op te slaan.", true);
    return;
  }
  const model = document.getElementById("cfg-model").value.trim() || "gemini-3.5-flash-lite";
  const apiKey = document.getElementById("cfg-apikey").value.trim();
  try {
    const resp = await fetch("./api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, apiKey: clearKey ? "" : apiKey, clearKey }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Opslaan mislukt");
    App.config = data;
    document.getElementById("cfg-apikey").value = "";
    updateApiIndicator();
    renderDashboard();
    showConfigFeedback(clearKey ? "API-key gewist." : "Instellingen opgeslagen op server.");
  } catch (err) {
    showConfigFeedback(err.message, true);
  }
}

export async function testApiConnection() {
  showConfigFeedback("Verbinding testen…");
  try {
    const reply = await callGemini({
      prompt: "Réponds uniquement par: OK",
      maxOutputTokens: 16,
    });
    showConfigFeedback(`Verbinding geslaagd (${App.config.model}): "${reply}"`);
  } catch (err) {
    showConfigFeedback(err.message, true);
  }
}

export function exportProgressJson() {
  const blob = new Blob([JSON.stringify(App.progress, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `frans2-voortgang-${App.activeUserId}-${stamp}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importProgressJson(file) {
  try {
    const parsed = JSON.parse(await file.text());
    App.progress = normalizeProgress(parsed);
    App.vocab.session = null;
    App.grammar.session = null;
    App.grammar.offlineSession = null;
    scheduleSaveProgress("all");
    refreshAllViews();
    showConfigFeedback("Voortgang succesvol geïmporteerd en opgeslagen.");
  } catch {
    showConfigFeedback("Ongeldig JSON-bestand.", true);
  }
}

export function resetCurrentUserProgress() {
  if (!confirm("Weet je zeker dat je alle voortgang van het actieve profiel wilt wissen?")) return;
  stopWriteTimer();
  stopSpeakTimer();
  stopAudioRecording();
  App.progress = defaultProgress();
  App.vocab.session = null;
  App.grammar.session = null;
  App.grammar.offlineSession = null;
  App.speak.reaction = null;
  App.speak.monologue = null;
  App.speak.dialogue = null;
  scheduleSaveProgress("all");
  refreshAllViews();
  showConfigFeedback("Voortgang gewist.");
}
