import { App } from "./state.js";
import { countWords } from "./utils.js";
import { loadInitialData, scheduleSaveProgress, showBanner } from "./api.js";
import { initTtsVoices, refreshTtsVoices, setPreferredTtsVoiceUri, speakFrench } from "./tts.js";
import { handleAudioFileUpload, startAudioRecording, stopAudioRecording, stopSpeakTimer } from "./audio.js";
import { renderDashboard } from "./dashboard.js";
import {
  handleVocabStageClick,
  initVocabControls,
  openVocabField,
  populateVocabGroups,
  populateVocabWordTypes,
  renderVocabOverview,
  renderVocabStage,
  renderVocabTab,
  setVocabMode,
  submitClozeInstant,
  submitQuizInstant,
} from "./vocab.js";
import {
  handleGrammarStageClick,
  initGrammarModule,
  openGrammarTopic,
  renderGrammarOverview,
  renderGrammarRuleCard,
  renderGrammarStage,
  renderGrammarTab,
  setGrammarMode,
  showGrammarError,
  submitGrammarOfflineInstant,
} from "./grammar.js";
import {
  generateWritingAssignment,
  handleWritingWorkspaceClick,
  initWritingModule,
  pickRandomWritingPair,
  renderWritingModeBar,
  renderWritingModule,
} from "./writing.js";
import { advanceReactionDrill, submitReactionAnswer, submitReactionUptake } from "./reaction.js";
import {
  generateSpeakingAssignment,
  handleSpeakingWorkspaceClick,
  initSpeakingModule,
  pickRandomSpeakingPair,
  renderSpeakingModule,
  sendDialogueTurn,
} from "./speaking.js";
import {
  closeSettings,
  exportProgressJson,
  handleAddUser,
  handleDeleteUser,
  handleRenameUser,
  handleSwitchUser,
  importProgressJson,
  openSettings,
  renderUserControls,
  resetCurrentUserProgress,
  saveConfig,
  testApiConnection,
  updateApiIndicator,
} from "./settings.js";

export function switchTab(tabId) {
  App.activeTab = tabId;
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === tabId;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tabId}`);
  });
  if (tabId === "dashboard") renderDashboard();
  if (tabId === "vocab") renderVocabTab();
  if (tabId === "grammar") renderGrammarTab();
  if (tabId === "schrijven") renderWritingModule();
  if (tabId === "spreken") renderSpeakingModule();
}

export function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      if (target === "vocab" && App.activeTab === "vocab") {
        App.vocab.view = "overview";
      } else if (target === "grammar" && App.activeTab === "grammar") {
        App.grammar.view = "overview";
      }
      switchTab(target);
    });
  });

  document.getElementById("user-select")?.addEventListener("change", (e) => {
    handleSwitchUser(e.target.value);
  });

  document.getElementById("wf-filters").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    App.wfFilter = chip.dataset.filter;
    document.querySelectorAll("#wf-filters .chip").forEach((c) => c.classList.toggle("active", c === chip));
    renderVocabOverview();
  });

  document.getElementById("wf-search").addEventListener("input", (e) => {
    App.wfSearch = e.target.value;
    renderVocabOverview();
  });

  document.getElementById("vocab-overview-view").addEventListener("click", (e) => {
    const verbBtn = e.target.closest("[data-open-verbs]");
    if (verbBtn) {
      openVocabField("__mix_all", "werkwoord");
      return;
    }
    const wfBtn = e.target.closest("[data-open-wf]");
    if (wfBtn) openVocabField(wfBtn.dataset.openWf);
  });

  document.getElementById("btn-vocab-back").addEventListener("click", () => {
    App.vocab.view = "overview";
    renderVocabTab();
  });

  document.getElementById("gr-overview-view").addEventListener("click", (e) => {
    const pfBtn = e.target.closest("[data-gr-pillar]");
    if (pfBtn) {
      App.grammar.pillar = pfBtn.dataset.grPillar;
      renderGrammarOverview();
      return;
    }
    const grBtn = e.target.closest("[data-open-gr]");
    if (grBtn) openGrammarTopic(grBtn.dataset.openGr);
  });

  document.getElementById("btn-gr-back").addEventListener("click", () => {
    App.grammar.view = "overview";
    renderGrammarTab();
  });

  document.getElementById("gr-rule-card").addEventListener("click", (e) => {
    const speakBtn = e.target.closest("[data-speak]");
    if (speakBtn) {
      speakFrench(speakBtn.dataset.speak);
      return;
    }
    if (e.target.closest("[data-gr-toggle-rule]")) {
      App.grammar.ruleCollapsed = !App.grammar.ruleCollapsed;
      renderGrammarRuleCard();
    }
  });

  document.getElementById("tab-dashboard").addEventListener("click", (e) => {
    const tabBtn = e.target.closest("[data-goto-tab]");
    if (tabBtn) {
      if (tabBtn.dataset.gotoSpeakMode) App.speak.mode = tabBtn.dataset.gotoSpeakMode;
      if (tabBtn.dataset.gotoTab === "vocab") App.vocab.view = "overview";
      if (tabBtn.dataset.gotoTab === "grammar") App.grammar.view = "overview";
      switchTab(tabBtn.dataset.gotoTab);
    }
    const evalRow = e.target.closest("[data-open-eval]");
    if (evalRow) {
      const id = evalRow.dataset.openEval;
      const dom = evalRow.dataset.openEvalDomain || "schrijven";
      if (dom === "monoloog" || dom === "gesprek" || dom === "reactiedrill") {
        App.speak.openArchiveId = id;
        switchTab("spreken");
      } else {
        App.write.openArchiveId = id;
        switchTab("schrijven");
      }
      const target = document.querySelector(`[data-archive-id="${CSS.escape(id)}"]`);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  document.getElementById("speak-mode-bar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-speak-mode]");
    if (!btn) return;
    stopSpeakTimer();
    stopAudioRecording();
    App.speak.mode = btn.dataset.speakMode;
    renderSpeakingModule();
  });

  document.getElementById("speak-rd-source-select").addEventListener("change", (e) => {
    App.speak.rdSource = e.target.value;
    App.speak.reaction = null;
    renderSpeakingModule();
  });

  document.getElementById("speak-rd-usage-select").addEventListener("change", (e) => {
    App.speak.rdUsage = e.target.value === "template" ? "template" : "exact";
    App.speak.reaction = null;
    renderSpeakingModule();
  });

  document.getElementById("speak-wf-select").addEventListener("change", (e) => {
    App.speak.wfId = e.target.value;
  });

  document.getElementById("speak-doel-select").addEventListener("change", (e) => {
    App.speak.doelId = e.target.value;
  });

  document.getElementById("speak-register-select").addEventListener("change", (e) => {
    App.speak.rdRegister = e.target.value;
  });

  document.getElementById("speak-drill-count").addEventListener("change", (e) => {
    App.speak.rdCount = e.target.value;
  });

  document.getElementById("btn-rd-manage").addEventListener("click", () => {
    App.speak.rdManagerOpen = !App.speak.rdManagerOpen;
    renderSpeakingModule();
  });

  document.getElementById("btn-speak-random").addEventListener("click", pickRandomSpeakingPair);
  document.getElementById("btn-speak-generate").addEventListener("click", generateSpeakingAssignment);

  const speakWs = document.getElementById("speak-workspace");
  speakWs.addEventListener("click", handleSpeakingWorkspaceClick);
  speakWs.addEventListener("input", (e) => {
    if (e.target.id === "mono-plan" && App.speak.monologue) {
      App.speak.monologue.plan = e.target.value;
    } else if (e.target.id === "mono-text-fallback" && App.speak.monologue) {
      App.speak.monologue.textFallback = e.target.value;
      const evalBtn = speakWs.querySelector('[data-speak-action="eval-mono"]');
      if (evalBtn) evalBtn.disabled = App.speak.busy || (!App.speak.monologue.audioDirty && countWords(e.target.value) < 15);
    } else if (e.target.id === "dialogue-scratchpad" && App.speak.dialogue) {
      App.speak.dialogue.scratchpad = e.target.value;
    } else if (e.target.id === "rd-import-raw") {
      App.speak.rdImportRaw = e.target.value;
    } else if (e.target.id === "rd-import-label") {
      App.speak.rdImportLabel = e.target.value;
    } else if (e.target.dataset?.rdPreviewTitle !== undefined && App.speak.rdImportPreview) {
      const idx = Number(e.target.dataset.rdPreviewTitle);
      if (App.speak.rdImportPreview[idx]) App.speak.rdImportPreview[idx].naam = e.target.value;
    } else if (e.target.dataset?.rdPreviewInstr !== undefined && App.speak.rdImportPreview) {
      const idx = Number(e.target.dataset.rdPreviewInstr);
      if (App.speak.rdImportPreview[idx]) App.speak.rdImportPreview[idx].instructie_nl = e.target.value;
    }
  });
  speakWs.addEventListener("change", (e) => {
    if (e.target.dataset?.rdPreviewCheck !== undefined && App.speak.rdImportPreview) {
      const idx = Number(e.target.dataset.rdPreviewCheck);
      if (App.speak.rdImportPreview[idx]) App.speak.rdImportPreview[idx].selected = e.target.checked;
    } else if (e.target.id === "mono-audio-upload" && e.target.files?.[0]) {
      handleAudioFileUpload(e.target.files[0], "monoloog");
      e.target.value = "";
    } else if (e.target.id === "dial-audio-upload" && e.target.files?.[0]) {
      handleAudioFileUpload(e.target.files[0], "gesprek");
      e.target.value = "";
    } else if (e.target.id === "rd-audio-upload" && e.target.files?.[0]) {
      handleAudioFileUpload(e.target.files[0], "reactie");
      e.target.value = "";
    } else if (e.target.id === "rd-uptake-upload" && e.target.files?.[0]) {
      handleAudioFileUpload(e.target.files[0], "reactie_uptake");
      e.target.value = "";
    }
  });
  speakWs.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.id === "dialogue-chat-input") {
      e.preventDefault();
      const txt = e.target.value.trim();
      if (txt) {
        e.target.value = "";
        sendDialogueTurn({ typedText: txt });
      }
    } else if (e.key === "Enter" && e.target.id === "rd-text-input") {
      e.preventDefault();
      const txt = e.target.value.trim();
      if (txt) {
        e.target.value = "";
        submitReactionAnswer({ typedText: txt });
      }
    } else if (e.key === "Enter" && e.target.id === "rd-uptake-input") {
      e.preventDefault();
      const txt = e.target.value.trim();
      if (txt) {
        e.target.value = "";
        submitReactionUptake({ typedText: txt });
      }
    }
  });

  // Spatiebalk en Enter voor snelle Reactiedrill- / Gespreksflow
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.repeat) {
      if (App.activeTab !== "spreken" || App.speak.mode !== "reactiedrill" || App.speak.busy || App.speak.rdManagerOpen) return;
      const modal = document.getElementById("settings-modal");
      if (modal && !modal.classList.contains("hidden")) return;
      const rd = App.speak.reaction;
      const it = rd && !rd.finished ? rd.items[rd.idx] : null;
      if (!it) return;

      if (App.speak.recorder) {
        e.preventDefault();
        stopAudioRecording();
        return;
      }

      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (it.completed) {
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
          e.preventDefault();
          advanceReactionDrill();
        }
        return;
      }

      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
      e.preventDefault();
      const inputId = it.attempt1 ? "rd-uptake-input" : "rd-text-input";
      const inp = document.getElementById(inputId);
      const pending = inp?.value.trim() || "";
      if (pending) {
        inp.value = "";
        if (it.attempt1) submitReactionUptake({ typedText: pending });
        else submitReactionAnswer({ typedText: pending });
      } else if (rd.lastInputMode === "tekst" && inp) {
        inp.focus();
      } else {
        startAudioRecording(it.attempt1 ? "reactie_uptake" : "reactie");
      }
      return;
    }

    if (e.code !== "Space" || e.repeat) return;
    if (App.activeTab !== "spreken" || App.speak.mode === "monoloog" || App.speak.busy) return;
    const tag = (document.activeElement?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
    if (App.speak.mode === "reactiedrill") {
      const rd = App.speak.reaction;
      const it = rd && !rd.finished ? rd.items[rd.idx] : null;
      if (!it || it.completed) return;
      e.preventDefault();
      if (App.speak.recorder) stopAudioRecording();
      else startAudioRecording(it.attempt1 ? "reactie_uptake" : "reactie");
      return;
    }
    if (!App.speak.dialogue || App.speak.dialogue.phase !== "dialogue") return;
    e.preventDefault();
    if (App.speak.recorder) stopAudioRecording();
    else startAudioRecording("gesprek");
  });

  document.getElementById("write-mode-bar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-write-mode]");
    if (!btn) return;
    App.write.mode = btn.dataset.writeMode;
    renderWritingModeBar();
  });

  document.getElementById("write-wf-select").addEventListener("change", (e) => {
    App.write.wfId = e.target.value;
  });

  document.getElementById("write-doel-select").addEventListener("change", (e) => {
    App.write.doelId = e.target.value;
  });

  document.getElementById("btn-write-random").addEventListener("click", pickRandomWritingPair);
  document.getElementById("btn-write-generate").addEventListener("click", generateWritingAssignment);

  const writeWs = document.getElementById("write-workspace");
  writeWs.addEventListener("click", handleWritingWorkspaceClick);
  writeWs.addEventListener("input", (e) => {
    const c = App.progress.schrijfConcept;
    if (!c) return;
    const idx = c.activeTaskIdx || 0;
    if (e.target.id === "write-editor") {
      c.texts[idx] = e.target.value;
      const wc = countWords(e.target.value);
      const wcEl = document.getElementById("write-word-count");
      if (wcEl) {
        const richt = c.tasks[idx]?.richtwoorden;
        wcEl.textContent = `${wc} woorden${richt ? ` (richtlijn: ${richt})` : ""}`;
        wcEl.classList.toggle("in-range", wc >= 110);
      }
      scheduleSaveProgress("writing");
    } else if (e.target.id === "write-scratchpad") {
      c.scratchpads[idx] = e.target.value;
      scheduleSaveProgress("writing");
    }
  });

  document.getElementById("vocab-wf-select").addEventListener("change", (e) => {
    App.vocab.scope = e.target.value;
    App.vocab.group = "__all";
    App.vocab.session = null;
    App.vocab.aiError = "";
    populateVocabGroups();
    populateVocabWordTypes();
    renderVocabStage();
  });

  document.getElementById("vocab-group-select").addEventListener("change", (e) => {
    App.vocab.group = e.target.value;
    App.vocab.session = null;
    App.vocab.aiError = "";
    populateVocabWordTypes();
    renderVocabStage();
  });

  document.getElementById("vocab-pos-select")?.addEventListener("change", (e) => {
    App.vocab.wordType = e.target.value;
    App.vocab.session = null;
    App.vocab.aiError = "";
    renderVocabStage();
  });

  document.getElementById("vocab-mode-bar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-vocab-mode]");
    if (btn) setVocabMode(btn.dataset.vocabMode);
  });

  document.getElementById("gr-topic-select").addEventListener("change", (e) => {
    App.grammar.topicId = e.target.value;
    App.grammar.ruleCollapsed = false;
    App.grammar.session = null;
    App.grammar.offlineSession = null;
    showGrammarError("");
    renderGrammarStage();
  });

  document.getElementById("gr-mode-bar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-gr-mode]");
    if (btn) setGrammarMode(btn.dataset.grMode);
  });

  const grStage = document.getElementById("gr-stage");
  grStage.addEventListener("click", handleGrammarStageClick);
  grStage.addEventListener("focusin", (e) => {
    if (e.target.dataset?.grAns !== undefined) {
      App.grammar.activeInputId = e.target.id;
    }
  });
  grStage.addEventListener("input", (e) => {
    if (e.target.dataset?.grAns !== undefined && App.grammar.session) {
      App.grammar.session.answers[Number(e.target.dataset.grAns)] = e.target.value;
    }
  });
  grStage.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.id === "gr-offline-input") {
      e.preventDefault();
      submitGrammarOfflineInstant(false);
    }
  });

  const stage = document.getElementById("vocab-stage");
  stage.addEventListener("click", handleVocabStageClick);
  stage.addEventListener("input", (e) => {
    if (e.target.id === "vocab-list-search") {
      App.vocab.listSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderVocabStage();
      const el = document.getElementById("vocab-list-search");
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    }
  });
  stage.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    if (e.target.id === "vocab-answer-input" && App.vocab.session?.type === "toets") {
      e.preventDefault();
      submitQuizInstant(false);
    } else if (e.target.id === "cloze-answer" && App.vocab.session?.type === "invul") {
      e.preventDefault();
      submitClozeInstant(false);
    }
  });

  document.getElementById("btn-settings").addEventListener("click", openSettings);
  document.getElementById("settings-modal").addEventListener("click", (e) => {
    if (e.target.dataset.closeModal) closeSettings();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSettings();
  });

  document.querySelectorAll(".quick-models .chip").forEach((c) => {
    c.addEventListener("click", () => {
      document.getElementById("cfg-model").value = c.dataset.model;
    });
  });

  document.getElementById("btn-save-config").addEventListener("click", () => saveConfig(false));
  document.getElementById("btn-clear-key").addEventListener("click", () => saveConfig(true));
  document.getElementById("btn-test-api").addEventListener("click", testApiConnection);
  document.getElementById("cfg-tts-voice").addEventListener("change", (e) => {
    setPreferredTtsVoiceUri(e.target.value);
  });
  document.getElementById("btn-test-voice").addEventListener("click", () => {
    refreshTtsVoices();
    speakFrench("Bonjour ! Je suis prêt à pratiquer le français avec toi.", 0.95);
  });
  document.getElementById("btn-export").addEventListener("click", exportProgressJson);
  document.getElementById("input-import").addEventListener("change", (e) => {
    if (e.target.files?.[0]) importProgressJson(e.target.files[0]);
    e.target.value = "";
  });
  document.getElementById("btn-reset-progress").addEventListener("click", resetCurrentUserProgress);

  document.getElementById("btn-add-user")?.addEventListener("click", handleAddUser);
  document.getElementById("cfg-new-user-name")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleAddUser();
    }
  });
  document.getElementById("cfg-users-list")?.addEventListener("click", (e) => {
    const sw = e.target.closest("[data-user-switch]");
    if (sw) {
      handleSwitchUser(sw.dataset.userSwitch);
      return;
    }
    const rn = e.target.closest("[data-user-rename]");
    if (rn) {
      handleRenameUser(rn.dataset.userRename);
      return;
    }
    const del = e.target.closest("[data-user-delete]");
    if (del) {
      handleDeleteUser(del.dataset.userDelete);
    }
  });
}

async function init() {
  bindEvents();
  initTtsVoices();
  try {
    await loadInitialData();
    updateApiIndicator();
    renderUserControls();
    initVocabControls();
    initGrammarModule();
    initWritingModule();
    initSpeakingModule();
    renderDashboard();
  } catch (err) {
    showBanner(`Fout bij opstarten: ${err.message}`, true);
  }
}

init();
