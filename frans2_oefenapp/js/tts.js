import { App } from "./state.js";
import { escapeHtml } from "./utils.js";

export const TTS_VOICE_STORAGE_KEY = "frans2_tts_voice_v1";
export const TtsState = { voices: [], loaded: false };

export function normalizeVoiceLang(lang) {
  return String(lang || "").trim().toLowerCase().replace(/_/g, "-");
}

export function isFrenchVoice(v) {
  const lang = normalizeVoiceLang(v?.lang);
  if (lang === "fr" || lang.startsWith("fr-")) return true;
  const name = String(v?.name || "").toLowerCase();
  return /\b(french|français|francais)\b/.test(name);
}

export function scoreFrenchVoice(v) {
  const lang = normalizeVoiceLang(v?.lang);
  const name = String(v?.name || "").toLowerCase();
  let score = 0;
  if (/(natural|neural|online|google|denise|henri|eloise|am[eé]lie|thomas|audrey)/.test(name)) score += 50;
  if (lang === "fr-fr") score += 20;
  else if (lang === "fr-be") score += 15;
  else if (lang.startsWith("fr-")) score += 10;
  if (!v.localService) score += 5;
  return score;
}

export function refreshTtsVoices() {
  if (!("speechSynthesis" in window)) return [];
  const voices = window.speechSynthesis.getVoices?.() || [];
  TtsState.voices = voices;
  if (voices.length > 0) TtsState.loaded = true;
  renderTtsVoiceControls();
  renderSpeakVoiceHint();
  return voices;
}

export function getFrenchVoices() {
  const voices = TtsState.voices.length ? TtsState.voices : (window.speechSynthesis?.getVoices?.() || []);
  return voices.filter(isFrenchVoice).sort((a, b) => scoreFrenchVoice(b) - scoreFrenchVoice(a));
}

export function getPreferredTtsVoiceUri() {
  try {
    return localStorage.getItem(TTS_VOICE_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function setPreferredTtsVoiceUri(uri) {
  try {
    if (uri) localStorage.setItem(TTS_VOICE_STORAGE_KEY, uri);
    else localStorage.removeItem(TTS_VOICE_STORAGE_KEY);
  } catch {}
}

export function pickFrenchVoice() {
  const frVoices = getFrenchVoices();
  if (!frVoices.length) return null;
  const preferred = getPreferredTtsVoiceUri();
  if (preferred) {
    const exact = frVoices.find((v) => v.voiceURI === preferred || v.name === preferred);
    if (exact) return exact;
  }
  return frVoices[0];
}

export function renderTtsVoiceControls() {
  const sel = document.getElementById("cfg-tts-voice");
  const help = document.getElementById("cfg-tts-help");
  if (!sel || !help) return;
  const allVoices = TtsState.voices.length ? TtsState.voices : (window.speechSynthesis?.getVoices?.() || []);
  const frVoices = getFrenchVoices();
  const preferred = getPreferredTtsVoiceUri();

  if (!("speechSynthesis" in window)) {
    sel.innerHTML = `<option value="">Spraaksynthese niet ondersteund</option>`;
    sel.disabled = true;
    help.textContent = "Deze browser ondersteunt geen voorleesstemmen.";
    return;
  }

  if (!frVoices.length) {
    sel.innerHTML = `<option value="">Geen Franse stem geïnstalleerd</option>`;
    sel.disabled = true;
    help.innerHTML = allVoices.length
      ? `Geen Franse stem gevonden in deze browser (typisch bij <strong>Firefox</strong> als het Franse spraakpakket niet in Windows/OS staat). Installeer <em>Frans (Frankrijk)</em> bij Windows-instellingen → Tijd en taal → Spraak (en herstart Firefox), of open de app in <strong>Edge</strong> of <strong>Chrome</strong> voor natuurlijke Franse stemmen.`
      : `Stemmen worden geladen…`;
    return;
  }

  sel.disabled = false;
  sel.innerHTML =
    `<option value="">Automatisch beste (${escapeHtml(frVoices[0].name)})</option>` +
    frVoices
      .map((v) => `<option value="${escapeHtml(v.voiceURI)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`)
      .join("");
  sel.value = frVoices.some((v) => v.voiceURI === preferred) ? preferred : "";
  help.textContent = `${frVoices.length} Franse ${frVoices.length === 1 ? "stem" : "stemmen"} beschikbaar op dit toestel.`;
}

export function renderSpeakVoiceHint() {
  const el = document.getElementById("speak-voice-hint");
  if (!el) return;
  if (!("speechSynthesis" in window)) {
    el.classList.add("hidden");
    return;
  }
  const allVoices = TtsState.voices.length ? TtsState.voices : (window.speechSynthesis?.getVoices?.() || []);
  const frVoices = getFrenchVoices();
  if (!allVoices.length || frVoices.length > 0) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<span>🔊 <strong>Geen Franse voorleesstem gevonden in deze browser.</strong> Zonder Franse systeemstem spreekt Firefox Frans met een Engelse/Nederlandse stem. Installeer het spraakpakket <em>Frans (Frankrijk)</em> in je computerinstellingen (Tijd en taal → Spraak) en herstart Firefox, of gebruik <strong>Edge</strong> / <strong>Chrome</strong> (die hebben ingebouwde natuurlijke Franse stemmen).</span>`;
  el.classList.remove("hidden");
}

export function initTtsVoices() {
  if (!("speechSynthesis" in window)) return;
  refreshTtsVoices();
  if (typeof window.speechSynthesis.addEventListener === "function") {
    window.speechSynthesis.addEventListener("voiceschanged", refreshTtsVoices);
  } else {
    window.speechSynthesis.onvoiceschanged = refreshTtsVoices;
  }
}

export function speakFrench(text, rate = 0.95) {
  if (!("speechSynthesis" in window) || !text) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  const frVoice = pickFrenchVoice();
  if (frVoice) {
    utter.voice = frVoice;
    utter.lang = frVoice.lang || "fr-FR";
  } else {
    utter.lang = "fr-FR";
  }
  utter.rate = rate;
  window.speechSynthesis.speak(utter);
}

export function speakExaminer(text, rate = App.speak.ttsRate) {
  speakFrench(text, rate);
}
