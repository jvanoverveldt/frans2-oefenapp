import { App, canUseAi } from "./state.js";
import { countWords, escapeHtml, formatTimer, renderCategoryBadge, renderEvalBreakdown, shuffleArray } from "./utils.js";
import { runPrompt, scheduleSaveProgress } from "./api.js";
import { renderSpeakVoiceHint, speakExaminer } from "./tts.js";
import { registerAudioCallbacks, startAudioRecording, startSpeakTimer, stopAudioRecording, stopSpeakTimer } from "./audio.js";
import {
  advanceReactionDrill,
  deleteCustomReactionSet,
  generateReactionDrill,
  getAllReactionSets,
  getSelectedReactionSet,
  importReactionSetsFromText,
  populateReactionSourceSelect,
  renderReactionDrillWorkspace,
  saveImportedReactionSets,
  saveManualReactionSet,
  setReactionCallbacks,
  startExactReactionSet,
  submitReactionAnswer,
  submitReactionUptake,
} from "./reaction.js";

export const SPEAKING_MODES = [
  { id: "reactiedrill", label: "Reactiedrill (1 zin)", strict: false },
  { id: "monoloog", label: "Monoloog (Thuisopdracht · 8%)", strict: false },
  { id: "gesprek_oefen", label: "Gesprek — Oefenmodus (30%)", strict: false },
  { id: "gesprek_examen", label: "Gesprek — Strikte Examenmodus (30%)", strict: true },
];

export const ORAL_CRITERIA = [
  { id: "taakvoltooiing", naam: "Taakvoltooiing & inhoud", max: 4, rubric: "Doel bereikt, alle spreek-/gesprekspunten uitgewerkt, spontane en relevante reacties." },
  { id: "woordenschat", naam: "Woordenschat", max: 3, rubric: "Vrij brede B1-woordenschat, correcte vaste uitdrukkingen en woordcombinaties." },
  { id: "grammatica", naam: "Grammatica & zinsbouw", max: 4, rubric: "Goede beheersing van vervoegingen, tijden en zinsbouw; fouten storen begrip niet." },
  { id: "tekststructuur", naam: "Structuur, signaalwoorden & interactie", max: 3, rubric: "Herkenbare opbouw (inleiding/midden/slot) met signaalwoorden; bij gesprek: openen, gaande houden en afsluiten." },
  { id: "register", naam: "Register & beleefdheid", max: 2, rubric: "Gepast register (tu/vous, conditionnel de politesse) en beleefdheidsconventies." },
  { id: "uitspraak_vlotheid", naam: "Uitspraak, intonatie & vlotheid", max: 4, rubric: "Voldoende heldere Franse uitspraak, klanken, liaison/intonatie en vlot spreektempo ondanks korte pauzes." },
];

export const DIALOGUE_HELP_PHRASES = {
  openen: ["Bonjour Madame / Monsieur, je viens pour...", "Salut ! Je voulais te parler de..."],
  herhalen: ["Excusez-moi, pourriez-vous répéter ?", "Pourriez-vous parler un peu plus lentement ?", "Je n'ai pas bien compris, que voulez-vous dire ?"],
  mening: ["À mon avis...", "Je trouve que...", "D'un côté..., mais d'un autre côté..."],
  afsluiten: ["Merci beaucoup pour votre aide !", "Au revoir et bonne journée !", "À bientôt !"],
};

export function showSpeakError(msg) {
  const el = document.getElementById("speak-error");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

export function initSpeakingModule() {
  setReactionCallbacks({
    onRender: renderSpeakingModule,
    onError: showSpeakError,
  });
  registerAudioCallbacks({
    onRender: renderSpeakingModule,
    onError: showSpeakError,
    onDialogueAudio: sendDialogueTurn,
    onReactionAudio: submitReactionAnswer,
    onReactionUptakeAudio: submitReactionUptake,
  });

  const wfSel = document.getElementById("speak-wf-select");
  wfSel.innerHTML =
    `<option value="__mix">Slimme mix (alle thema's)</option>` +
    App.curriculum.woordvelden
      .map((wf) => `<option value="${wf.id}">${String(wf.nummer).padStart(2, "0")} · ${escapeHtml(wf.titel_nl)}</option>`)
      .join("");

  const doelSel = document.getElementById("speak-doel-select");
  doelSel.innerHTML =
    `<option value="__mix">Mix van alle doelen</option>` +
    App.curriculum.communicatieve_doelen
      .map((d) => `<option value="${d.id}">${escapeHtml(d.naam)}</option>`)
      .join("");

  App.speak.wfId = "__mix";
  App.speak.doelId = "__mix";
  wfSel.value = App.speak.wfId;
  doelSel.value = App.speak.doelId;

  const regSel = document.getElementById("speak-register-select");
  if (regSel) regSel.value = App.speak.rdRegister;
  const cntSel = document.getElementById("speak-drill-count");
  if (cntSel) cntSel.value = String(App.speak.rdCount);
  const useSel = document.getElementById("speak-rd-usage-select");
  if (useSel) useSel.value = App.speak.rdUsage;

  populateReactionSourceSelect();
  renderSpeakingModeBar();
}

export function renderSpeakingModeBar() {
  const bar = document.getElementById("speak-mode-bar");
  bar.innerHTML = SPEAKING_MODES.map(
    (m) => `<button type="button" class="mode-btn${m.id === App.speak.mode ? " active" : ""}" data-speak-mode="${m.id}" role="tab">${escapeHtml(m.label)}</button>`
  ).join("");
  const isStrictExam = App.speak.mode === "gesprek_examen";
  const isReaction = App.speak.mode === "reactiedrill";
  const selectedSet = isReaction ? getSelectedReactionSet() : null;
  const isExactSet = Boolean(selectedSet && App.speak.rdUsage === "exact");
  const isTemplateSet = Boolean(selectedSet && App.speak.rdUsage === "template");

  populateReactionSourceSelect();

  const wfSel = document.getElementById("speak-wf-select");
  const doelSel = document.getElementById("speak-doel-select");
  if (wfSel && wfSel.options[0]?.value === "__mix") {
    wfSel.options[0].hidden = !isReaction;
    if (!isReaction && App.speak.wfId === "__mix") {
      App.speak.wfId = App.curriculum.woordvelden[0]?.id || "wf01";
      wfSel.value = App.speak.wfId;
    }
  }
  if (doelSel && doelSel.options[0]?.value === "__mix") {
    doelSel.options[0].hidden = !isReaction;
    if (!isReaction && App.speak.doelId === "__mix") {
      App.speak.doelId = App.curriculum.communicatieve_doelen[0]?.id || "vertellen";
      doelSel.value = App.speak.doelId;
    }
  }

  const cntSel = document.getElementById("speak-drill-count");
  if (cntSel) {
    const allOpt = [...cntSel.options].find((o) => o.value === "all");
    if (allOpt) allOpt.hidden = !isExactSet;
    if (!isExactSet && App.speak.rdCount === "all") {
      App.speak.rdCount = "5";
      cntSel.value = "5";
    }
  }

  document.getElementById("speak-rd-source-field")?.classList.toggle("hidden", !isReaction);
  document.getElementById("speak-rd-usage-field")?.classList.toggle("hidden", !selectedSet);
  document.getElementById("speak-wf-field")?.classList.toggle("hidden", isStrictExam || isExactSet);
  document.getElementById("speak-doel-field")?.classList.toggle("hidden", isStrictExam || isExactSet || isTemplateSet);
  document.getElementById("speak-register-field")?.classList.toggle("hidden", !isReaction || isExactSet);
  document.getElementById("speak-count-field")?.classList.toggle("hidden", !isReaction);
  document.getElementById("btn-rd-manage")?.classList.toggle("hidden", !isReaction);
  document.getElementById("btn-speak-random").classList.toggle("hidden", isStrictExam || isExactSet);

  const manageBtn = document.getElementById("btn-rd-manage");
  if (manageBtn) {
    manageBtn.classList.toggle("btn-primary", App.speak.rdManagerOpen);
    manageBtn.classList.toggle("btn-secondary", !App.speak.rdManagerOpen);
  }

  document.getElementById("btn-speak-generate").textContent =
    isExactSet
      ? "▶ Start vaste reeks"
      : isTemplateSet
        ? "✨ Genereer varianten"
        : isReaction
          ? "✨ Start reactiedrill"
          : App.speak.mode === "monoloog"
            ? "✨ Genereer spreekopdracht (Monoloog)"
            : isStrictExam
              ? "✨ Start strikt examengesprek"
              : "✨ Genereer gesprekscasus";
}

export function pickRandomSpeakingPair() {
  const wfs = App.curriculum.woordvelden;
  const doelen = App.curriculum.communicatieve_doelen;
  App.speak.wfId = wfs[Math.floor(Math.random() * wfs.length)].id;
  App.speak.doelId = doelen[Math.floor(Math.random() * doelen.length)].id;
  document.getElementById("speak-wf-select").value = App.speak.wfId;
  document.getElementById("speak-doel-select").value = App.speak.doelId;
}

export async function generateSpeakingAssignment() {
  if (App.speak.mode === "reactiedrill") {
    await generateReactionDrill();
    return;
  }
  if (!canUseAi()) {
    showSpeakError("Stel eerst je Gemini API-key in via Instellingen.");
    return;
  }
  stopSpeakTimer();
  stopAudioRecording();
  showSpeakError("");
  App.speak.loading = true;
  App.speak.helperOpen = false;
  renderSpeakingModule();

  try {
    const isStrictExam = App.speak.mode === "gesprek_examen";
    const wfs = App.curriculum.woordvelden;
    const doelen = App.curriculum.communicatieve_doelen;
    const wf = isStrictExam || App.speak.wfId === "__mix"
      ? wfs[Math.floor(Math.random() * wfs.length)]
      : (wfs.find((w) => w.id === App.speak.wfId) || wfs[0]);
    const doel = isStrictExam || App.speak.doelId === "__mix"
      ? doelen[Math.floor(Math.random() * doelen.length)]
      : (doelen.find((d) => d.id === App.speak.doelId) || doelen[0]);
    const sampleWords = shuffleArray(wf.woorden).slice(0, 8).map((w) => w.fr).join(", ");

    if (App.speak.mode === "monoloog") {
      const task = await runPrompt("speaking.generate_monologue", {
        wfTitel: wf.titel_nl,
        sampleWords,
        doelNaam: doel.naam,
        doelBeschrijving: doel.beschrijving,
      });
      App.speak.monologue = {
        id: `mono_${Date.now()}`,
        task,
        plan: "",
        timerTotalSeconds: 600,
        timerSecondsLeft: 600,
        timerOvertime: 0,
        audioBase64: null,
        audioMime: null,
        audioUrl: null,
        audioSec: null,
        audioDirty: false,
        textFallback: "",
        poging1: null,
        poging2: null,
        revising: false,
        revisionMandatory: false,
        archiveId: null,
      };
      startSpeakTimer(App.speak.monologue);
    } else {
      const casus = await runPrompt("speaking.generate_dialogue", {
        wfTitel: wf.titel_nl,
        sampleWords,
        doelNaam: doel.naam,
        doelBeschrijving: doel.beschrijving,
      });
      App.speak.dialogue = {
        id: `gespr_${Date.now()}`,
        strict: isStrictExam,
        casus,
        phase: "prep",
        scratchpad: "",
        timerTotalSeconds: 900,
        timerSecondsLeft: 900,
        timerOvertime: 0,
        turns: [],
        evaluation: null,
      };
      startSpeakTimer(App.speak.dialogue);
    }
  } catch (err) {
    showSpeakError(err.message);
  } finally {
    App.speak.loading = false;
    renderSpeakingModule();
  }
}

export function normalizeOralEval(res) {
  const rawCriteria = Array.isArray(res.criteria) ? res.criteria : [];
  const byId = new Map(rawCriteria.map((cr) => [String(cr.id || "").toLowerCase(), cr]));
  const normalized = ORAL_CRITERIA.map((def) => {
    const found = byId.get(def.id) || rawCriteria.find((cr) => String(cr.naam || "").toLowerCase().includes(def.naam.slice(0, 6).toLowerCase()));
    const rawScore = Number(found?.score);
    const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(def.max, Math.round(rawScore))) : 0;
    return { id: def.id, naam: def.naam, score, max: def.max, feedback: found?.feedback || "" };
  });
  const maxTotal = normalized.reduce((s, cr) => s + cr.max, 0);
  const totaalOp20 = normalized.reduce((s, cr) => s + cr.score, 0);
  const scorePct = Math.round((totaalOp20 / Math.max(1, maxTotal)) * 100);
  return {
    totaalOp20,
    scorePct,
    transcript: res.transcript || "",
    samenvatting: res.samenvatting || "",
    uitspraakFeedback: res.uitspraakFeedback || "",
    sterktes: Array.isArray(res.sterktes) ? res.sterktes : [],
    criteria: normalized,
    fouten: Array.isArray(res.fouten) ? res.fouten : [],
  };
}

export async function evaluateMonologue() {
  const m = App.speak.monologue;
  if (!m || !canUseAi()) return;

  const hasAudio = Boolean(m.audioBase64 && m.audioDirty);
  const hasText = countWords(m.textFallback) >= 15;
  if (!hasAudio && !hasText) {
    showSpeakError(m.revising ? "Neem eerst een nieuwe verbeterde audio-opname op (of vul de tekst-fallback aan)." : "Neem eerst je Franse monoloog op (of upload een audio-opname).");
    return;
  }

  const isRevision = Boolean(m.poging1 && m.revising);
  stopSpeakTimer();
  showSpeakError("");
  App.speak.busy = true;
  renderSpeakingModule();

  try {
    const critLines = ORAL_CRITERIA.map((c) => `- ${c.id} (${c.naam}, max ${c.max}): ${c.rubric}`).join("\n");
    const prevBlock = isRevision
      ? `\nDit is een VERBETER-OPNAME (vorige score: ${m.poging1.totaalOp20}/20). Vorige verbeterpunten: ${(m.poging1.fouten || []).map((f) => f.uitleg).join("; ")}. Beoordeel streng op deze nieuwe opname en benoem concreet wat verbeterd is.`
      : "";

    const res = await runPrompt(
      "speaking.evaluate_monologue",
      {
        titel: m.task.titel,
        context: m.task.context,
        register: m.task.register,
        spreekpunten: (m.task.spreekpunten || []).join(" | "),
        inputInstruction: hasAudio
          ? `Luister aandachtig naar de bijgevoegde audio-opname. Transcribeer EERST letterlijk wat de leerling in het Frans zegt (inclusief eventuele spreekfouten, aarzelingen of verkeerde vormen) en beoordeel daarna ook echt de uitspraak, klanken, liaison, intonatie en vlotheid.`
          : `Tekst-fallback (geen audio beschikbaar, beoordeel uitspraak_vlotheid conservatief op max 2/4 met melding):\n"""\n${m.textFallback.trim()}\n"""`,
        critLines,
        prevBlock,
      },
      hasAudio ? { audioBase64: m.audioBase64, audioMime: m.audioMime } : {}
    );
    const ev = normalizeOralEval(res);
    ev.datum = new Date().toISOString();
    m.audioDirty = false;

    if (!isRevision) {
      m.poging1 = ev;
      const needsRev = ev.scorePct < 85 || ev.fouten.length > 0;
      m.revising = needsRev;
      m.revisionMandatory = needsRev;
      m.archiveId = m.id;
      App.progress.evaluaties.push({
        id: m.id,
        datum: ev.datum,
        domein: "monoloog",
        submodus: "Monoloog (thuisopdracht · 8%)",
        titel: m.task.titel,
        scorePct: ev.scorePct,
        totaalOp20: ev.totaalOp20,
        opdracht: m.task,
        poging1: ev,
        poging2: null,
        heeftVerbetering: false,
      });
    } else {
      m.poging2 = ev;
      m.revising = false;
      m.revisionMandatory = false;
      const entry = App.progress.evaluaties.find((e) => e.id === m.archiveId);
      if (entry) {
        entry.poging2 = ev;
        entry.heeftVerbetering = true;
        entry.verbeterdPct = ev.scorePct;
      }
    }
    scheduleSaveProgress("speaking");
  } catch (err) {
    showSpeakError(err.message);
  } finally {
    App.speak.busy = false;
    renderSpeakingModule();
  }
}

export function startDialoguePhase() {
  const d = App.speak.dialogue;
  if (!d) return;
  d.phase = "dialogue";
  d.timerTotalSeconds = 600;
  d.timerSecondsLeft = 600;
  d.timerOvertime = 0;
  const opening = d.casus.openingszin_examinator || "Bonjour ! Installez-vous. Je vous écoute.";
  d.turns = [{ role: "examiner", text: opening }];
  startSpeakTimer(d);
  renderSpeakingModule();
  if (App.speak.ttsEnabled) speakExaminer(opening);
}

export async function sendDialogueTurn({ audioBase64 = null, audioMime = null, typedText = "" }) {
  const d = App.speak.dialogue;
  if (!d || d.phase !== "dialogue" || App.speak.busy) return;
  if (!audioBase64 && !typedText.trim()) return;

  showSpeakError("");
  App.speak.busy = true;
  renderSpeakingModule();

  try {
    const recentHistory = d.turns.slice(-8)
      .map((t) => `${t.role === "examiner" ? "Examinator" : "Leerling"}: ${t.text}`)
      .join("\n");

    const res = await runPrompt(
      "speaking.dialogue_turn",
      {
        titel: d.casus.titel,
        context: d.casus.context,
        rolExaminator: d.casus.rol_examinator,
        rolLeerling: d.casus.rol_leerling,
        register: d.casus.register,
        gesprekspunten: (d.casus.gesprekspunten || []).join(" | "),
        recentHistory,
        turnInstruction: audioBase64
          ? `De leerling antwoordde zojuist met de bijgevoegde Franse audio. Transcribeer kort en letterlijk wat ze zei, maak 1 zeer korte interne uitspraaknotitie (max 12 woorden), en antwoord daarna natuurlijk als examinator in het Frans (2-4 zinnen, B1-niveau, blijf in je rol, stel een logische of subtiel spontane vervolgvraag).`
          : `De leerling antwoordde (tekst-fallback): "${typedText.trim()}". Antwoord natuurlijk als examinator in het Frans (2-4 zinnen, B1-niveau, blijf in je rol, stel een logische of subtiel spontane vervolgvraag).`,
      },
      audioBase64 ? { audioBase64, audioMime } : {}
    );

    const studentText = (res.leerlingTranscript || typedText || "(onverstaanbare audio)").trim();
    const reply = (res.examinatorAntwoord || "Très bien, pouvez-vous m'en dire un peu plus ?").trim();
    d.turns.push({ role: "student", text: studentText, pronNote: res.uitspraakNotitie || "" });
    d.turns.push({ role: "examiner", text: reply });

    renderSpeakingModule();
    if (App.speak.ttsEnabled) speakExaminer(reply);
  } catch (err) {
    showSpeakError(err.message);
  } finally {
    App.speak.busy = false;
    renderSpeakingModule();
    const log = document.getElementById("dialogue-log");
    if (log) log.scrollTop = log.scrollHeight;
  }
}

export async function evaluateDialogueSession() {
  const d = App.speak.dialogue;
  if (!d || App.speak.busy) return;
  const studentTurns = d.turns.filter((t) => t.role === "student");
  if (studentTurns.length < 2) {
    showSpeakError("Voer eerst minstens 2 spreekbeurten in het gesprek voordat je laat evalueren.");
    return;
  }

  stopSpeakTimer();
  stopAudioRecording();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  showSpeakError("");
  App.speak.busy = true;
  renderSpeakingModule();

  try {
    const critLines = ORAL_CRITERIA.map((c) => `- ${c.id} (${c.naam}, max ${c.max}): ${c.rubric}`).join("\n");
    const transcriptLines = d.turns
      .map((t, i) => `${i + 1}. ${t.role === "examiner" ? "Examinator" : "Leerling"}: ${t.text}${t.pronNote ? ` [uitspraak: ${t.pronNote}]` : ""}`)
      .join("\n");

    const res = await runPrompt("speaking.evaluate_dialogue", {
      titel: d.casus.titel,
      context: d.casus.context,
      register: d.casus.register,
      gesprekspunten: (d.casus.gesprekspunten || []).join(" | "),
      transcriptLines,
      critLines,
    });
    const ev = normalizeOralEval(res);
    ev.datum = new Date().toISOString();
    d.evaluation = ev;
    d.phase = "evaluated";

    App.progress.evaluaties.push({
      id: d.id,
      datum: ev.datum,
      domein: "gesprek",
      submodus: d.strict ? "Gesprek — Strikte Examenmodus (30%)" : "Gesprek — Oefenmodus (30%)",
      titel: d.casus.titel,
      scorePct: ev.scorePct,
      totaalOp20: ev.totaalOp20,
      casus: d.casus,
      turns: d.turns,
      evaluatie: ev,
    });
    scheduleSaveProgress("speaking");
  } catch (err) {
    showSpeakError(err.message);
  } finally {
    App.speak.busy = false;
    renderSpeakingModule();
  }
}

export function renderOralEvalCard(ev, prevEv = null, titlePrefix = "") {
  const baseCard = renderEvalBreakdown(ev, prevEv, titlePrefix);
  const extraParts = [];
  if (ev.uitspraakFeedback) {
    extraParts.push(`<div class="pron-box"><strong>🎙️ Uitspraak, intonatie &amp; vlotheid:</strong> ${escapeHtml(ev.uitspraakFeedback)}</div>`);
  }
  if (ev.transcript) {
    extraParts.push(`<details style="margin-bottom:0.85rem;"><summary style="cursor:pointer;font-weight:600;font-size:0.88rem;">Toon jouw Franse transcriptie</summary><div class="archive-text-box" style="margin-top:0.45rem;">${escapeHtml(ev.transcript)}</div></details>`);
  }
  if (!extraParts.length) return baseCard;
  return baseCard.replace(`<div class="criteria-grid">`, `${extraParts.join("")}<div class="criteria-grid">`);
}

export function renderMonologueWorkspace(ws) {
  const m = App.speak.monologue;
  if (!m) {
    ws.innerHTML = `
      <div class="card empty-module">
        <h3>Monoloog (thuisopdracht · 8%)</h3>
        <p class="muted">Kies een thema en communicatief doel en klik op <strong>Genereer spreekopdracht</strong>. Je bereidt kort je kernwoorden voor, spreekt je Franse monoloog in (direct beoordeeld op uitspraak, structuur en woordenschat) en verbetert je opname in Stap 2.</p>
      </div>
    `;
    return;
  }

  const isRec = Boolean(App.speak.recorder && App.speak.recMode === "monoloog");
  const over = m.timerSecondsLeft <= 0;
  const step = !m.poging1 ? 1 : m.revising ? 2 : 3;
  const showRecorder = !m.poging1 || m.revising;
  const activeEval = m.poging2 || m.poging1;

  const stepperHtml = `
    <div class="write-stepper" aria-label="Voortgang monoloog">
      <span class="step-pill ${step > 1 ? "done" : "active"}">${step > 1 ? "✓ " : ""}1. Voorbereiden &amp; opnemen</span>
      <span class="step-sep">→</span>
      <span class="step-pill ${step === 2 ? "active" : step > 2 ? "done" : ""}">${step > 2 ? "✓ " : ""}2. Verbeter-opname</span>
      <span class="step-sep">→</span>
      <span class="step-pill ${step === 3 ? "done" : ""}">${step === 3 ? "✓ " : ""}3. Afgerond</span>
    </div>
  `;

  const topbarHtml = `
    <div class="write-topbar">
      <div class="timer-box">
        <span id="speak-timer-display" class="timer-display${over ? " overtime" : ""}">
          ${over ? `00:00 (tijd om · +${formatTimer(m.timerOvertime || 0)})` : formatTimer(m.timerSecondsLeft)}
        </span>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-timer">${App.speak.timerRunning ? "Pauzeer" : "Start timer"}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="reset-timer">Reset</button>
        <span class="muted" style="font-size:0.78rem;">Voorbereidingstimer (indicatief)</span>
      </div>
      <span class="weight-pill">Monoloog · 8%</span>
    </div>
  `;

  const promptHtml = `
    <div class="prompt-card">
      <div class="prompt-meta">
        <span class="chip chip-sm">${escapeHtml(m.task.thema)}</span>
        <span class="chip chip-sm">Register: ${escapeHtml(m.task.register)}</span>
        <span class="chip chip-sm">Richtduur: ${escapeHtml(m.task.richtduur || "2-3 min")}</span>
      </div>
      <h3>${escapeHtml(m.task.titel)}</h3>
      <p style="margin:0 0 0.5rem;">${escapeHtml(m.task.context)}</p>
      <ul class="req-list">${(m.task.spreekpunten || []).map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>
    </div>
  `;

  const revisionGuideHtml = m.revising && m.poging1
    ? `
      <div class="card" style="margin-bottom:1rem;border-color:#f59e0b;background:var(--warn-soft);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.45rem;">
          <strong>🎙️ Stap 2: Neem een verbeterde versie op</strong>
          ${renderCategoryBadge(m.poging1.scorePct)}
        </div>
        ${m.poging1.uitspraakFeedback ? `<p style="margin:0 0 0.45rem;font-size:0.88rem;"><strong>Uitspraak:</strong> ${escapeHtml(m.poging1.uitspraakFeedback)}</p>` : ""}
        ${m.poging1.fouten.length ? `<div class="mistakes-list" style="margin-bottom:0;">
          ${m.poging1.fouten.map((f) => `<div class="mistake-item" style="background:#fff;"><span class="mistake-quote">${escapeHtml(f.citaat)}</span> — ${escapeHtml(f.uitleg)} ${f.tip ? `<span class="muted">(Tip: ${escapeHtml(f.tip)})</span>` : ""}</div>`).join("")}
        </div>` : ""}
      </div>
    `
    : "";

  const recorderBlockHtml = showRecorder
    ? `
      <div class="card">
        <div class="recorder-box${isRec ? " recording" : ""}">
          <button type="button" class="btn btn-record${isRec ? " is-recording" : ""}" data-speak-action="${isRec ? "stop-rec" : "start-rec-mono"}" ${App.speak.busy ? "disabled" : ""}>
            ${isRec ? "⏹ Stop opname" : m.audioUrl && m.audioDirty ? "🎙️ Opnieuw opnemen" : "🎙️ Start audio-opname"}
          </button>
          ${isRec ? `<div id="speak-rec-timer" class="rec-timer">${formatTimer(App.speak.recSeconds)} / 03:00</div>` : ""}
          ${m.audioUrl && m.audioDirty && !isRec ? `
            <audio class="audio-preview" controls src="${m.audioUrl}"></audio>
            <span class="muted">Beluister je opname of dien haar direct in voor uitspraak- en taalevaluatie.</span>
          ` : `<span class="muted">Spreek rustig in het Frans (max. 3 min). Gemini beoordeelt zowel inhoud als uitspraak &amp; vlotheid.</span>`}
          <div class="fallback-bar">
            <label class="btn btn-secondary btn-sm file-label">
              📎 Audio uploaden
              <input id="mono-audio-upload" type="file" accept="audio/*" capture="microphone" hidden />
            </label>
            <button type="button" class="btn btn-primary" data-speak-action="eval-mono" ${App.speak.busy || isRec || (!m.audioDirty && countWords(m.textFallback) < 15) ? "disabled" : ""}>
              ${App.speak.busy ? "Audio analyseren & beoordelen…" : m.revising ? "✓ Dien verbeterde opname in" : "Evalueer spreekopname (Stap 1)"}
            </button>
          </div>
        </div>
        <details style="margin-top:0.8rem;">
          <summary class="muted" style="cursor:pointer;font-size:0.84rem;">Geen microfoon beschikbaar? Gebruik tekst-fallback</summary>
          <textarea id="mono-text-fallback" class="scratchpad-editor" style="margin-top:0.5rem;" spellcheck="false" placeholder="Typ hier enkel als je geen microfoon kunt gebruiken…">${escapeHtml(m.textFallback)}</textarea>
        </details>
      </div>
    `
    : `
      <div class="card">
        <div class="stage-toolbar" style="margin-bottom:0;">
          <strong>✓ Monoloog afgerond!</strong>
          <button type="button" class="btn btn-primary btn-sm" data-speak-action="clear-mono">✨ Nieuwe spreekopdracht</button>
        </div>
      </div>
    `;

  const planPanelHtml = `
    <aside class="helper-panel">
      <div>
        <h4>Spreekplan (kernwoorden — blijft zichtbaar)</h4>
        <textarea id="mono-plan" class="scratchpad-editor" style="min-height:200px;" spellcheck="false" placeholder="Inleiding (groet + thema):\n- ...\n\nMidden (kernwoorden + signaalwoorden):\n- D'abord...\n- Ensuite...\n\nSlot:\n- En conclusion...">${escapeHtml(m.plan)}</textarea>
      </div>
      <div>
        <h4>Handige signaalwoorden</h4>
        <p class="muted" style="margin:0;font-size:0.82rem;">d'abord · ensuite · de plus · par exemple · cependant · parce que · donc · en conclusion</p>
      </div>
    </aside>
  `;

  ws.innerHTML = `
    ${stepperHtml}
    ${topbarHtml}
    <div class="write-grid with-helper">
      <div>
        ${promptHtml}
        ${revisionGuideHtml}
        ${recorderBlockHtml}
        ${activeEval ? renderOralEvalCard(activeEval, m.poging2 ? m.poging1 : null, m.poging2 ? "Verbeter-opname" : "Poging 1") : ""}
      </div>
      ${planPanelHtml}
    </div>
  `;
}

export function renderDialogueWorkspace(ws) {
  const d = App.speak.dialogue;
  if (!d) {
    ws.innerHTML = `
      <div class="card empty-module">
        <h3>Mondeling Gesprek (30%)</h3>
        <p class="muted">Klik bovenaan op <strong>Genereer gesprekscasus</strong>. Je krijgt eerst een indicatieve voorbereidingstimer van 15 minuten voor je kladblad (sleutelwoorden) en voert daarna een interactief Frans gesprek van 10 minuten met de AI-examinator.</p>
      </div>
    `;
    return;
  }

  const over = d.timerSecondsLeft <= 0;
  const isRec = Boolean(App.speak.recorder && App.speak.recMode === "gesprek");
  const lastExaminerTurn = [...d.turns].reverse().find((t) => t.role === "examiner");
  const studentTurnCount = d.turns.filter((t) => t.role === "student").length;
  const step = d.phase === "prep" ? 1 : d.phase === "dialogue" ? 2 : 3;

  const stepperHtml = `
    <div class="write-stepper">
      <span class="step-pill ${step > 1 ? "done" : "active"}">${step > 1 ? "✓ " : ""}1. Voorbereiding (15 min)</span>
      <span class="step-sep">→</span>
      <span class="step-pill ${step === 2 ? "active" : step > 2 ? "done" : ""}">${step > 2 ? "✓ " : ""}2. Examengesprek (10 min)</span>
      <span class="step-sep">→</span>
      <span class="step-pill ${step === 3 ? "done" : ""}">${step === 3 ? "✓ " : ""}3. Evaluatie</span>
    </div>
  `;

  const topbarHtml = `
    <div class="write-topbar">
      <div class="timer-box">
        <span id="speak-timer-display" class="timer-display${over ? " overtime" : ""}">
          ${over ? `00:00 (tijd om · +${formatTimer(d.timerOvertime || 0)})` : formatTimer(d.timerSecondsLeft)}
        </span>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-timer">${App.speak.timerRunning ? "Pauzeer" : "Start timer"}</button>
        <span class="muted" style="font-size:0.78rem;">${d.phase === "prep" ? "Voorbereiding (15 min)" : "Gesprek (10 min)"} · indicatief</span>
      </div>
      <div class="btn-row">
        ${d.strict
          ? `<span class="exam-strict-badge">Strikte examenmodus · enkel audio</span>`
          : `<button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-helper">${App.speak.helperOpen ? "Verberg spreekhulp" : "Spreekhulp (zinnen)"}</button>`
        }
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-tts">${App.speak.ttsEnabled ? "🔊 Stem aan" : "🔇 Stem uit"}</button>
      </div>
    </div>
  `;

  const casusHtml = `
    <div class="prompt-card">
      <div class="prompt-meta">
        <span class="weight-pill">Mondeling Gesprek (30%)</span>
        <span class="chip chip-sm">${escapeHtml(d.casus.thema)}</span>
        <span class="chip chip-sm">Register: ${escapeHtml(d.casus.register)}</span>
      </div>
      <h3>${escapeHtml(d.casus.titel)}</h3>
      <p style="margin:0 0 0.4rem;">${escapeHtml(d.casus.context)}</p>
      <div class="muted"><strong>Jouw rol:</strong> ${escapeHtml(d.casus.rol_leerling)} · <strong>Examinator:</strong> ${escapeHtml(d.casus.rol_examinator)}</div>
      <ul class="req-list">${(d.casus.gesprekspunten || []).map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>
    </div>
  `;

  let mainBodyHtml = "";
  if (d.phase === "prep") {
    mainBodyHtml = `
      <div class="card">
        <h3 style="margin:0 0 0.45rem;">Kladblad — noteer enkel sleutelwoorden</h3>
        <p class="muted" style="margin:0 0 0.65rem;">Op het examen mag je je kladblad met sleutelwoorden meenemen in de cockpit. Het blijft hiernaast zichtbaar tijdens het hele gesprek.</p>
        <textarea id="dialogue-scratchpad" class="scratchpad-editor" style="min-height:170px;" spellcheck="false" placeholder="Kernwoorden per gesprekspunt:\n- Opening:\n- Punt 1:\n- Punt 2:\n- Vraag aan examinator:\n- Afsluiting:">${escapeHtml(d.scratchpad)}</textarea>
        <div class="btn-row" style="margin-top:0.85rem;justify-content:flex-end;">
          <button type="button" class="btn btn-primary" data-speak-action="start-dialogue">🎙️ Start examengesprek (10 min) →</button>
        </div>
      </div>
    `;
  } else if (d.phase === "dialogue") {
    const examinerDisplayHtml = d.strict
      ? `
        <div class="audio-only-examiner">
          <div>
            <strong>🎧 Examinator (beurt ${d.turns.filter((t) => t.role === "examiner").length})</strong>
            <div class="muted">Tekst is verborgen in Strikte Examenmodus — luister goed of vraag <em>"Pourriez-vous répéter ?"</em></div>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-secondary btn-sm" data-speak-action="replay-normal" ${!lastExaminerTurn ? "disabled" : ""}>🔊 Herhaal</button>
            <button type="button" class="btn btn-secondary btn-sm" data-speak-action="replay-slow" ${!lastExaminerTurn ? "disabled" : ""}>🐢 Trager</button>
          </div>
        </div>
      `
      : `
        <div class="dialogue-log" id="dialogue-log">
          ${d.turns.map((t) => `
            <div class="bubble ${t.role === "examiner" ? "bubble-examiner" : "bubble-student"}">
              <div class="bubble-role">
                <span>${t.role === "examiner" ? "Examinator" : "Jij"}</span>
                ${t.role === "examiner" ? `<button type="button" class="mini-icon-btn" data-speak-examiner="${escapeHtml(t.text)}" title="Herhaal">🔊</button>` : ""}
              </div>
              <div>${escapeHtml(t.text)}</div>
            </div>
          `).join("")}
        </div>
      `;

    mainBodyHtml = `
      <div class="card">
        ${examinerDisplayHtml}
        <div class="recorder-box${isRec ? " recording" : ""}">
          <button type="button" class="btn btn-record${isRec ? " is-recording" : ""}" data-speak-action="${isRec ? "stop-rec" : "start-rec-dial"}" ${App.speak.busy ? "disabled" : ""}>
            ${App.speak.busy ? "⏳ Examinator denkt na…" : isRec ? "⏹ Stop & verstuur antwoord" : "🎙️ Spreek antwoord in (of druk Spatie)"}
          </button>
          ${isRec ? `<div id="speak-rec-timer" class="rec-timer">${formatTimer(App.speak.recSeconds)} / 01:30</div>` : `<span class="muted">Beurten gesproken: ${studentTurnCount} · Klik om te starten, klik opnieuw om direct te verzenden.</span>`}
          <div class="fallback-bar">
            <label class="btn btn-secondary btn-sm file-label">
              📎 Audio-beurt uploaden
              <input id="dial-audio-upload" type="file" accept="audio/*" capture="microphone" hidden />
            </label>
            <button type="button" class="btn btn-primary btn-sm" data-speak-action="eval-dial" ${App.speak.busy || isRec || studentTurnCount < 2 ? "disabled" : ""}>
              ✓ Beëindig &amp; evalueer gesprek
            </button>
          </div>
          <div class="chat-fallback-row">
            <input id="dialogue-chat-input" class="input" type="text" spellcheck="false" placeholder="Chat-fallback: typ een Franse reactie en druk op Enter…" ${App.speak.busy ? "disabled" : ""} />
            <button type="button" class="btn btn-secondary" data-speak-action="send-chat" ${App.speak.busy ? "disabled" : ""}>Verzend</button>
          </div>
        </div>
      </div>
    `;
  } else {
    mainBodyHtml = `
      <div class="card" style="margin-bottom:1rem;">
        <div class="stage-toolbar" style="margin-bottom:0.5rem;">
          <strong>✓ Volledig gesprekstranscript (${studentTurnCount} leerlingbeurten)</strong>
          <button type="button" class="btn btn-primary btn-sm" data-speak-action="clear-dial">✨ Nieuwe gesprekscasus</button>
        </div>
        <div class="dialogue-log" style="max-height:320px;margin-bottom:0;">
          ${d.turns.map((t) => `
            <div class="bubble ${t.role === "examiner" ? "bubble-examiner" : "bubble-student"}">
              <div class="bubble-role"><span>${t.role === "examiner" ? "Examinator" : "Jij"}</span></div>
              <div>${escapeHtml(t.text)}</div>
            </div>
          `).join("")}
        </div>
      </div>
      ${d.evaluation ? renderOralEvalCard(d.evaluation, null, "Examengesprek") : ""}
    `;
  }

  const showSidePanel = d.phase === "dialogue" || (!d.strict && App.speak.helperOpen);
  const sidePanelHtml = showSidePanel
    ? `
      <aside class="helper-panel">
        ${d.phase === "dialogue" ? `
          <div>
            <h4>Jouw kladblad (sleutelwoorden)</h4>
            <textarea id="dialogue-scratchpad" class="scratchpad-editor" style="min-height:170px;" spellcheck="false" placeholder="Sleutelwoorden…">${escapeHtml(d.scratchpad)}</textarea>
          </div>
        ` : ""}
        ${!d.strict && App.speak.helperOpen ? `
          <div>
            <h4>Spreekhulp (gesprekszinnen)</h4>
            ${Object.entries(DIALOGUE_HELP_PHRASES).map(([k, arr]) => `
              <div class="connector-group">
                <strong style="text-transform:capitalize;">${k}:</strong>
                <ul class="req-list" style="margin-top:0.2rem;font-size:0.82rem;">${arr.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>
              </div>
            `).join("")}
          </div>
        ` : ""}
      </aside>
    `
    : "";

  ws.innerHTML = `
    ${stepperHtml}
    ${topbarHtml}
    <div class="write-grid${showSidePanel ? " with-helper" : ""}">
      <div>
        ${casusHtml}
        ${mainBodyHtml}
      </div>
      ${sidePanelHtml}
    </div>
  `;
}

export function renderSpeakingArchive() {
  const wrap = document.getElementById("speak-archive");
  const countEl = document.getElementById("speak-archive-count");
  const items = App.progress.evaluaties
    .filter((e) => e.domein === "monoloog" || e.domein === "gesprek" || e.domein === "reactiedrill")
    .reverse();
  countEl.textContent = `${items.length} opgeslagen spreekoefening(en) — met transcript en 5-categorieën feedback`;
  if (!items.length) {
    wrap.innerHTML = `<div class="card muted">Nog geen opgeslagen reactiedrills, monologen of gesprekken.</div>`;
    return;
  }

  wrap.innerHTML = `<div class="archive-list">${items.map((item) => {
    const isOpen = App.speak.openArchiveId === item.id;
    const catHtml = item.poging2
      ? `${renderCategoryBadge(item.poging1.scorePct)} → ${renderCategoryBadge(item.poging2.scorePct)}`
      : renderCategoryBadge(item.scorePct);

    let bodyHtml = "";
    if (item.domein === "reactiedrill") {
      bodyHtml = `
        <p class="muted" style="margin:0.65rem 0 0.5rem;">${item.firstTryGoodCount ?? 0} / ${item.totalCount ?? (item.items || []).length} reacties meteen op niveau Goed.</p>
        ${(item.items || []).map((q, i) => `
          <div class="rd-summary-item">
            <div class="stage-toolbar">
              <strong>${i + 1}. « ${escapeHtml(q.prompt_fr)} »</strong>
              <div class="btn-row" style="gap:0.35rem;">
                ${renderCategoryBadge(q.scorePct1 ?? 0)}
                ${q.scorePct2 !== null && q.scorePct2 !== undefined ? `<span>→</span>${renderCategoryBadge(q.scorePct2)}` : ""}
              </div>
            </div>
            <div><strong>1e reactie:</strong> ${escapeHtml(q.transcript1 || "")}</div>
            ${q.modelRecast ? `<div class="muted"><strong>Modelzin:</strong> ${escapeHtml(q.modelRecast)}</div>` : ""}
            ${q.transcript2 ? `<div class="muted"><strong>Herhaling:</strong> ${escapeHtml(q.transcript2)}</div>` : ""}
          </div>
        `).join("")}
      `;
    } else if (item.domein === "monoloog") {
      bodyHtml = `
        <p class="muted" style="margin:0.75rem 0 0.5rem;">${escapeHtml(item.opdracht?.context || "")}</p>
        ${item.poging1 ? renderOralEvalCard(item.poging1, null, "Poging 1") : ""}
        ${item.poging2 ? renderOralEvalCard(item.poging2, item.poging1, "Verbeter-opname") : ""}
      `;
    } else {
      const turnsHtml = (item.turns || []).map((t) => `
        <div class="bubble ${t.role === "examiner" ? "bubble-examiner" : "bubble-student"}">
          <div class="bubble-role"><span>${t.role === "examiner" ? "Examinator" : "Jij"}</span></div>
          <div>${escapeHtml(t.text)}</div>
        </div>
      `).join("");
      bodyHtml = `
        <p class="muted" style="margin:0.75rem 0 0.5rem;">${escapeHtml(item.casus?.context || "")}</p>
        <div class="dialogue-log" style="max-height:260px;">${turnsHtml}</div>
        ${item.evaluatie ? renderOralEvalCard(item.evaluatie, null, "Examengesprek") : ""}
      `;
    }

    return `
      <details class="archive-item" data-archive-id="${escapeHtml(item.id)}"${isOpen ? " open" : ""}>
        <summary class="archive-summary">
          <div>
            <strong>${escapeHtml(item.titel)}</strong>
            <div class="muted">${new Date(item.datum).toLocaleDateString("nl-BE")} · ${escapeHtml(item.submodus || item.domein)}</div>
          </div>
          <div class="btn-row" style="gap:0.35rem;">${catHtml}</div>
        </summary>
        <div class="archive-body">${bodyHtml}</div>
      </details>
    `;
  }).join("")}</div>`;
}

export function renderSpeakHttpsHint() {
  const el = document.getElementById("speak-https-hint");
  if (!el) return;
  if (window.isSecureContext || !App.config?.httpsEnabled) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  const host = App.config.httpsHostname || window.location.hostname || "homeassistant.local";
  const port = App.config.httpsPort || 8443;
  const httpsUrl = `https://${host}:${port}/`;
  el.innerHTML = `<span>🎙️ <strong>Microfoon via HTTP geblokkeerd door de browser.</strong> Open <a href="${escapeHtml(httpsUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(httpsUrl)}</a> (eenmalig lokaal certificaat accepteren) voor directe spraakopname, of gebruik <em>Audio uploaden</em> / tekstinvoer.</span>`;
  el.classList.remove("hidden");
}

export function renderSpeakingModule() {
  if (!App.curriculum) return;
  const isDrillFocus = App.speak.mode === "reactiedrill" && Boolean(App.speak.reaction) && !App.speak.reaction.finished && !App.speak.rdManagerOpen;
  document.getElementById("tab-spreken")?.classList.toggle("rd-focus-active", isDrillFocus);
  renderSpeakHttpsHint();
  renderSpeakVoiceHint();
  renderSpeakingModeBar();
  renderSpeakingArchive();
  const ws = document.getElementById("speak-workspace");
  if (App.speak.loading) {
    ws.innerHTML = `<div class="card empty-module"><p class="muted">✨ Realistische B1-spreekopdracht wordt gegenereerd…</p></div>`;
    return;
  }
  if (App.speak.mode === "reactiedrill") {
    renderReactionDrillWorkspace(ws);
  } else if (App.speak.mode === "monoloog") {
    renderMonologueWorkspace(ws);
  } else {
    renderDialogueWorkspace(ws);
  }
}

export function handleSpeakingWorkspaceClick(e) {
  const speakEx = e.target.closest("[data-speak-examiner]");
  if (speakEx) {
    speakExaminer(speakEx.dataset.speakExaminer);
    return;
  }

  const runExactBtn = e.target.closest("[data-rd-run-exact]");
  if (runExactBtn) {
    const setObj = getAllReactionSets().find((s) => s.id === runExactBtn.dataset.rdRunExact);
    if (setObj) {
      App.speak.rdSource = setObj.id;
      App.speak.rdUsage = "exact";
      const useSel = document.getElementById("speak-rd-usage-select");
      if (useSel) useSel.value = "exact";
      startExactReactionSet(setObj);
    }
    return;
  }

  const useTplBtn = e.target.closest("[data-rd-use-tpl]");
  if (useTplBtn) {
    const setObj = getAllReactionSets().find((s) => s.id === useTplBtn.dataset.rdUseTpl);
    if (setObj) {
      App.speak.rdSource = setObj.id;
      App.speak.rdUsage = "template";
      App.speak.rdManagerOpen = false;
      App.speak.reaction = null;
      const useSel = document.getElementById("speak-rd-usage-select");
      if (useSel) useSel.value = "template";
      renderSpeakingModule();
    }
    return;
  }

  const delSetBtn = e.target.closest("[data-rd-del-set]");
  if (delSetBtn) {
    deleteCustomReactionSet(delSetBtn.dataset.rdDelSet);
    return;
  }

  const actBtn = e.target.closest("[data-speak-action]");
  if (!actBtn) return;
  const act = actBtn.dataset.speakAction;
  const activeObj = App.speak.mode === "monoloog" ? App.speak.monologue : App.speak.dialogue;
  const rdItem = App.speak.reaction?.items?.[App.speak.reaction.idx];

  if (act === "start-rd") {
    generateSpeakingAssignment();
  } else if (act === "open-rd-manager") {
    App.speak.rdManagerOpen = true;
    renderSpeakingModule();
  } else if (act === "close-rd-manager") {
    App.speak.rdManagerOpen = false;
    renderSpeakingModule();
  } else if (act === "run-rd-import") {
    importReactionSetsFromText();
  } else if (act === "save-rd-import") {
    saveImportedReactionSets();
  } else if (act === "cancel-rd-import") {
    App.speak.rdImportPreview = null;
    renderSpeakingModule();
  } else if (act === "toggle-rd-manual") {
    App.speak.rdManualOpen = !App.speak.rdManualOpen;
    renderSpeakingModule();
  } else if (act === "save-rd-manual") {
    saveManualReactionSet();
  } else if (act === "toggle-timer" && activeObj) {
    if (App.speak.timerRunning) stopSpeakTimer();
    else startSpeakTimer(activeObj);
    renderSpeakingModule();
  } else if (act === "reset-timer" && activeObj) {
    stopSpeakTimer();
    activeObj.timerSecondsLeft = activeObj.timerTotalSeconds;
    activeObj.timerOvertime = 0;
    renderSpeakingModule();
  } else if (act === "toggle-helper") {
    App.speak.helperOpen = !App.speak.helperOpen;
    renderSpeakingModule();
  } else if (act === "toggle-tts") {
    App.speak.ttsEnabled = !App.speak.ttsEnabled;
    if (!App.speak.ttsEnabled && "speechSynthesis" in window) window.speechSynthesis.cancel();
    renderSpeakingModule();
  } else if (act === "start-rec-mono") {
    startAudioRecording("monoloog");
  } else if (act === "start-rec-dial") {
    startAudioRecording("gesprek");
  } else if (act === "start-rec-rd") {
    startAudioRecording("reactie");
  } else if (act === "start-rec-rd-uptake") {
    startAudioRecording("reactie_uptake");
  } else if (act === "stop-rec") {
    stopAudioRecording();
  } else if (act === "replay-rd-normal" && rdItem) {
    speakExaminer(rdItem.prompt_fr, 0.96);
  } else if (act === "replay-rd-slow" && rdItem) {
    speakExaminer(rdItem.prompt_fr, 0.78);
  } else if (act === "toggle-rd-text" && rdItem) {
    rdItem.textRevealed = !rdItem.textRevealed;
    renderSpeakingModule();
  } else if (act === "toggle-rd-starters" && rdItem) {
    rdItem.startersOpen = !rdItem.startersOpen;
    renderSpeakingModule();
  } else if (act === "speak-rd-model" && rdItem?.attempt1?.modelRecast) {
    speakExaminer(rdItem.attempt1.modelRecast, 0.95);
  } else if (act === "speak-rd-model-slow" && rdItem?.attempt1?.modelRecast) {
    speakExaminer(rdItem.attempt1.modelRecast, 0.78);
  } else if (act === "send-rd-text") {
    const inp = document.getElementById("rd-text-input");
    if (inp && inp.value.trim()) {
      const txt = inp.value.trim();
      inp.value = "";
      submitReactionAnswer({ typedText: txt });
    }
  } else if (act === "send-rd-uptake-text") {
    const inp = document.getElementById("rd-uptake-input");
    if (inp && inp.value.trim()) {
      const txt = inp.value.trim();
      inp.value = "";
      submitReactionUptake({ typedText: txt });
    }
  } else if (act === "next-rd") {
    advanceReactionDrill();
  } else if (act === "clear-rd") {
    stopAudioRecording();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    App.speak.reaction = null;
    renderSpeakingModule();
  } else if (act === "eval-mono") {
    evaluateMonologue();
  } else if (act === "clear-mono") {
    stopSpeakTimer();
    App.speak.monologue = null;
    renderSpeakingModule();
  } else if (act === "start-dialogue") {
    startDialoguePhase();
  } else if (act === "replay-normal" || act === "replay-slow") {
    const lastEx = [...(App.speak.dialogue?.turns || [])].reverse().find((t) => t.role === "examiner");
    if (lastEx) speakExaminer(lastEx.text, act === "replay-slow" ? 0.8 : 0.98);
  } else if (act === "send-chat") {
    const inp = document.getElementById("dialogue-chat-input");
    if (inp && inp.value.trim()) {
      const txt = inp.value.trim();
      inp.value = "";
      sendDialogueTurn({ typedText: txt });
    }
  } else if (act === "eval-dial") {
    evaluateDialogueSession();
  } else if (act === "clear-dial") {
    stopSpeakTimer();
    App.speak.dialogue = null;
    renderSpeakingModule();
  }
}
