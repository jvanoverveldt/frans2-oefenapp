import { App, STATUS_LABELS, canUseAi } from "./state.js";
import {
  checkClozeAnswer,
  checkVocabTypedAnswer,
  computeWfMetrics,
  escapeHtml,
  findMatchingWordForGat,
  getWordState,
  hasRequiredArticle,
  insertAtCursor,
  isVocabVerb,
  isWordDue,
  normalizeFr,
  renderAccentBar,
  renderBarLegend,
  renderMasteryDots,
  renderPrevFeedbackBar,
  renderStackedBar,
  shuffleArray,
  updateWordMastery,
} from "./utils.js";
import { runPrompt, scheduleSaveProgress } from "./api.js";
import { speakFrench } from "./tts.js";

export const VOCAB_MODES = [
  { id: "toets", label: "Woordentoets (NL → FR)", render: renderVocabQuiz },
  { id: "invul", label: "Invuloefening (Zinnen)", render: renderVocabCloze },
  { id: "zinsbouw", label: "Zinsbouw-puzzel", render: renderVocabBuilder },
  { id: "lijst", label: "Woordenlijst", render: renderVocabList },
];

export function getSelectedVocabFields() {
  const all = App.curriculum.woordvelden;
  if (App.vocab.scope === "__mix_all") return all;
  if (App.vocab.scope === "__mix_due") {
    const withDue = all.filter((wf) => computeWfMetrics(wf).due > 0);
    return withDue.length ? withDue : all;
  }
  if (App.vocab.scope === "__mix_todo") {
    const todo = all.filter((wf) => computeWfMetrics(wf).status !== "beheerst");
    return todo.length ? todo : all;
  }
  const single = all.find((w) => w.id === App.vocab.scope);
  return single ? [single] : [all[0]];
}

export function getVocabGroupsForScope() {
  if (App.vocab.scope.startsWith("__mix")) return [];
  const wf = getSelectedVocabFields()[0];
  const groups = [];
  const seen = new Set();
  for (const w of wf.woorden) {
    if (w.groep && !seen.has(w.groep)) {
      seen.add(w.groep);
      groups.push(w.groep);
    }
  }
  return groups;
}

export function getVocabBasePool() {
  const fields = getSelectedVocabFields();
  let pool = fields.flatMap((wf) =>
    wf.woorden.map((w) => ({ ...w, wfId: wf.id, wfTitel: wf.titel_nl }))
  );
  if (!App.vocab.scope.startsWith("__mix") && App.vocab.group !== "__all") {
    const sub = pool.filter((w) => w.groep === App.vocab.group);
    if (sub.length) pool = sub;
  }
  return pool;
}

export function getVocabWordPool() {
  const pool = getVocabBasePool();
  if (App.vocab.wordType === "werkwoord") {
    return pool.filter(isVocabVerb);
  }
  return pool;
}

export function selectPriorityWords(pool, limit) {
  const nowMs = Date.now();
  const scored = pool.map((w) => {
    const ws = getWordState(w.wfId, w.fr);
    let priority = 3;
    if (ws.box === 1) priority = 0;
    else if (isWordDue(ws, nowMs)) priority = 1;
    else if (ws.box === 0) priority = 2;
    const lastMs = ws.lastSeen ? Date.parse(ws.lastSeen) : 0;
    return { w, priority, lastMs, rand: Math.random() };
  });
  scored.sort((a, b) => a.priority - b.priority || a.lastMs - b.lastMs || a.rand - b.rand);
  return scored.slice(0, limit).map((x) => x.w);
}

function getBatchCacheKey() {
  return `${App.vocab.scope}::${App.vocab.group}::${App.vocab.wordType}`;
}

function shouldUseAiSentences() {
  if (App.vocab.sentenceSource === "local") return false;
  if (App.vocab.sentenceSource === "ai") return true;
  return canUseAi();
}

function getFilteredLocalSentences() {
  const fields = getSelectedVocabFields();
  const allLocal = fields.flatMap((wf) =>
    wf.voorbeelden.map((vb) => ({ ...vb, wfId: wf.id, wfTitel: wf.titel_nl }))
  );
  if (App.vocab.wordType !== "werkwoord") return allLocal;
  return allLocal.filter((vb) => {
    const wf = fields.find((f) => f.id === vb.wfId);
    if (!wf) return false;
    const matchedFr = findMatchingWordForGat(wf.id, vb.gat);
    const matchedObj = matchedFr ? wf.woorden.find((w) => w.fr === matchedFr) : null;
    return isVocabVerb(matchedObj);
  });
}

function getActiveSentencePool() {
  const key = getBatchCacheKey();
  if (shouldUseAiSentences() && App.vocab.aiBatches[key]?.length) {
    return App.vocab.aiBatches[key];
  }
  return getFilteredLocalSentences();
}

function ensureAiBatchIfAuto() {
  const key = getBatchCacheKey();
  if (shouldUseAiSentences() && canUseAi() && !App.vocab.aiBatches[key] && !App.vocab.aiLoading && !App.vocab.aiError) {
    generateAiVocabSentences();
  }
}

export function initVocabControls() {
  const select = document.getElementById("vocab-wf-select");
  const wfOpts = App.curriculum.woordvelden
    .map((wf) => `<option value="${wf.id}">${String(wf.nummer).padStart(2, "0")} · ${escapeHtml(wf.titel_nl)} (${wf.woorden.length})</option>`)
    .join("");
  select.innerHTML = `
    <optgroup label="Slimme herhaling">
      <option value="__mix_due">Herhaal · Vervallen &amp; moeilijke woorden</option>
      <option value="__mix_todo">Mix · Nog niet beheerste woordvelden</option>
      <option value="__mix_all">Mix · Alle 23 woordvelden</option>
    </optgroup>
    <optgroup label="Per woordveld (23)">
      ${wfOpts}
    </optgroup>
  `;
  select.value = App.vocab.scope;

  const modeBar = document.getElementById("vocab-mode-bar");
  modeBar.innerHTML = VOCAB_MODES.map(
    (m) => `<button type="button" class="mode-btn${m.id === App.vocab.mode ? " active" : ""}" data-vocab-mode="${m.id}" role="tab">${escapeHtml(m.label)}</button>`
  ).join("");

  populateVocabGroups();
  populateVocabWordTypes();
  renderVocabMeta();
}

export function populateVocabWordTypes() {
  const sel = document.getElementById("vocab-pos-select");
  if (!sel || !App.curriculum) return;
  const base = getVocabBasePool();
  const verbCount = base.filter(isVocabVerb).length;
  sel.innerHTML = `
    <option value="all">Alle woorden (${base.length})</option>
    <option value="werkwoord">Enkel werkwoorden (${verbCount})</option>
  `;
  if (!["all", "werkwoord"].includes(App.vocab.wordType)) App.vocab.wordType = "all";
  sel.value = App.vocab.wordType;
}

export function populateVocabGroups() {
  const wrap = document.getElementById("vocab-group-wrap");
  const sel = document.getElementById("vocab-group-select");
  const groups = getVocabGroupsForScope();
  if (!groups.length) {
    wrap.classList.add("hidden");
    App.vocab.group = "__all";
    populateVocabWordTypes();
    return;
  }
  wrap.classList.remove("hidden");
  const wf = getSelectedVocabFields()[0];
  sel.innerHTML = `<option value="__all">Alle deelthema's (${wf.woorden.length})</option>` +
    groups.map((g) => {
      const cnt = wf.woorden.filter((w) => w.groep === g).length;
      return `<option value="${escapeHtml(g)}">${escapeHtml(g)} (${cnt})</option>`;
    }).join("");
  if (!groups.includes(App.vocab.group)) App.vocab.group = "__all";
  sel.value = App.vocab.group;
  populateVocabWordTypes();
}

export function renderVocabMeta() {
  const wrap = document.getElementById("vocab-wf-meta");
  if (!wrap || !App.curriculum) return;
  if (App.vocab.scope.startsWith("__mix") || App.vocab.wordType === "werkwoord") {
    const pool = getVocabWordPool();
    const due = pool.filter((w) => isWordDue(getWordState(w.wfId, w.fr))).length;
    const label = App.vocab.wordType === "werkwoord" ? "werkwoorden" : "woorden";
    wrap.innerHTML = `<span class="muted">${pool.length} ${label}</span>${due ? `<span class="due-badge">↻ ${due} te herhalen</span>` : ""}`;
    return;
  }
  const wf = App.curriculum.woordvelden.find((w) => w.id === App.vocab.scope);
  if (!wf) return;
  const m = computeWfMetrics(wf);
  wrap.innerHTML = `
    <span class="status-pill status-${m.status}">${STATUS_LABELS[m.status]}</span>
    <span class="score-badge">${m.mastered}/${m.total} beheerst</span>
    ${m.due > 0 ? `<span class="due-badge">↻ ${m.due} te herhalen</span>` : ""}
  `;
}

export function renderVocabOverview() {
  const wfList = App.curriculum.woordvelden;
  const wfStats = wfList.map((wf) => ({
    wf,
    m: computeWfMetrics(wf),
    verbs: wf.woorden.filter(isVocabVerb).length,
  }));
  const totalWords = wfStats.reduce((s, x) => s + x.m.total, 0);
  const totalMastered = wfStats.reduce((s, x) => s + x.m.mastered, 0);
  const totalInProgress = wfStats.reduce((s, x) => s + x.m.inProgress, 0);
  const totalDue = wfStats.reduce((s, x) => s + x.m.due, 0);
  const totalVerbs = wfStats.reduce((s, x) => s + x.verbs, 0);
  const fieldsMastered = wfStats.filter((x) => x.m.status === "beheerst").length;
  const mPct = Math.round((totalMastered / Math.max(1, totalWords)) * 100);
  const pPct = Math.round((totalInProgress / Math.max(1, totalWords)) * 100);

  document.getElementById("vocab-overall-card").innerHTML = `
    <div class="stage-toolbar" style="margin-bottom:0.35rem;">
      <div>
        <strong>Algemene voortgang Woordenschat</strong>
        <span class="muted"> · ${totalMastered} / ${totalWords} woorden beheerst (${fieldsMastered}/23 woordvelden)</span>
      </div>
      <div class="btn-row">
        ${totalDue > 0 ? `<button type="button" class="btn btn-primary btn-sm" data-open-wf="__mix_due">↻ Herhaal vervallen (${totalDue})</button>` : ""}
        <button type="button" class="btn btn-secondary btn-sm" data-open-verbs="1">⚡ Oefen werkwoorden (${totalVerbs})</button>
        <button type="button" class="btn btn-secondary btn-sm" data-open-wf="__mix_all">Mix · Alle 23 velden</button>
      </div>
    </div>
    ${renderStackedBar(mPct, pPct)}
    ${renderBarLegend(`Beheerst (3× foutloos): ${totalMastered}`, `Op weg (1–2× foutloos): ${totalInProgress}`)}
  `;

  document.getElementById("vocab-list-summary").textContent =
    `${fieldsMastered} beheerst · ${wfStats.filter((x) => x.m.status === "oefenen").length} bezig · klik op Oefen om te starten`;

  const q = App.wfSearch.trim().toLowerCase();
  const filtered = wfStats.filter(({ wf, m }) => {
    if (App.wfFilter !== "all" && m.status !== App.wfFilter) return false;
    if (q && !wf.titel_nl.toLowerCase().includes(q) && !wf.titel_fr.toLowerCase().includes(q)) return false;
    return true;
  });

  document.getElementById("vocab-wf-list").innerHTML = filtered.length
    ? filtered.map(({ wf, m, verbs }) => {
        const rowMPct = Math.round((m.mastered / Math.max(1, m.total)) * 100);
        const rowPPct = Math.round((m.inProgress / Math.max(1, m.total)) * 100);
        return `
          <div class="list-row">
            <div class="list-row-main">
              <span class="wf-num">${String(wf.nummer).padStart(2, "0")}</span>
              <div class="list-row-titles">
                <div class="list-row-title">${escapeHtml(wf.titel_nl)}</div>
                <div class="list-row-sub">${escapeHtml(wf.titel_fr)}</div>
              </div>
            </div>
            <div class="list-row-bar">
              ${renderStackedBar(rowMPct, rowPPct, true)}
              <div class="list-row-bar-meta">
                <span>${m.mastered}/${m.total} beheerst${m.inProgress ? ` · +${m.inProgress} op weg` : ""}${verbs ? ` · ${verbs} werkwoorden` : ""}</span>
                ${m.due > 0 ? `<span class="due-badge">↻ ${m.due}</span>` : ""}
              </div>
            </div>
            <div class="list-row-actions">
              <span class="status-pill status-${m.status}">${STATUS_LABELS[m.status]}</span>
              <button class="btn btn-primary btn-sm" type="button" data-open-wf="${wf.id}">Oefen</button>
            </div>
          </div>
        `;
      }).join("")
    : `<div class="card muted">Geen woordvelden gevonden voor deze filter.</div>`;
}

export function renderVocabTab() {
  if (!App.curriculum) return;
  const ov = document.getElementById("vocab-overview-view");
  const pr = document.getElementById("vocab-practice-view");
  const isPractice = App.vocab.view === "practice";
  ov.classList.toggle("hidden", isPractice);
  pr.classList.toggle("hidden", !isPractice);
  if (isPractice) {
    renderVocabStage();
  } else {
    renderVocabOverview();
  }
}

export function openVocabField(wfId, wordType = "all") {
  App.vocab.scope = wfId;
  App.vocab.group = "__all";
  App.vocab.wordType = wordType;
  App.vocab.view = "practice";
  App.vocab.session = null;
  App.vocab.aiError = "";
  const select = document.getElementById("vocab-wf-select");
  if (select) select.value = wfId;
  populateVocabGroups();
  populateVocabWordTypes();
  renderVocabTab();
}

export function setVocabMode(modeId) {
  App.vocab.mode = modeId;
  App.vocab.session = null;
  App.vocab.aiError = "";
  document.querySelectorAll("#vocab-mode-bar .mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.vocabMode === modeId);
  });
  renderVocabStage();
}

export function renderVocabStage() {
  if (!App.curriculum) return;
  renderVocabMeta();
  const mode = VOCAB_MODES.find((m) => m.id === App.vocab.mode) || VOCAB_MODES[0];
  mode.render(document.getElementById("vocab-stage"));
}

async function generateAiVocabSentences() {
  const pool = getVocabWordPool();
  if (!pool.length) return;
  const targets = selectPriorityWords(pool, Math.min(7, pool.length));
  const scopeLabel = App.vocab.scope.startsWith("__mix")
    ? "Gemengde B1 woordenschat"
    : getSelectedVocabFields()[0].titel_nl;

  App.vocab.aiLoading = true;
  App.vocab.aiError = "";
  renderVocabStage();

  try {
    const wordLines = targets.map((w) => `- ${w.fr} (${w.nl})`).join("\n");
    const parsed = await runPrompt("vocab.sentences", {
      scopeLabel,
      count: targets.length,
      total: targets.length * 2,
      wordLines,
    });
    if (!Array.isArray(parsed)) throw new Error("Onverwacht antwoordformaat van Gemini.");

    const byLower = new Map(targets.map((t) => [t.fr.toLowerCase(), t]));
    const valid = [];
    for (const item of parsed) {
      if (!item || typeof item.fr !== "string" || typeof item.nl !== "string" || typeof item.gat !== "string") continue;
      if (!item.fr.includes(item.gat)) continue;
      const matched = byLower.get(String(item.targetWord || "").toLowerCase()) || targets[valid.length % targets.length];
      valid.push({
        fr: item.fr.trim(),
        nl: item.nl.trim(),
        gat: item.gat.trim(),
        wfId: matched.wfId,
        wfTitel: matched.wfTitel,
        targetWord: matched.fr,
        isAi: true,
      });
    }
    if (!valid.length) throw new Error("Geen geldige zinnen ontvangen. Probeer opnieuw.");

    App.vocab.aiBatches[getBatchCacheKey()] = valid;
    App.vocab.sentenceSource = "ai";
    App.vocab.session = null;
  } catch (err) {
    App.vocab.aiError = err.message;
  } finally {
    App.vocab.aiLoading = false;
    renderVocabStage();
  }
}

function renderSentenceSourceBar() {
  const key = getBatchCacheKey();
  const aiCount = App.vocab.aiBatches[key]?.length || 0;
  const localCount = getFilteredLocalSentences().length;
  const usingAi = shouldUseAiSentences() && aiCount > 0;

  let statusText = `Lokale cursus (${localCount} voorbeeldzinnen)`;
  if (App.vocab.aiLoading) statusText = "✨ Verse AI-zinnen (2 per woord) worden opgehaald…";
  else if (usingAi) statusText = `✨ AI-batch (${aiCount} verse zinnen · 2 per woord op maat van je voortgang)`;

  return `
    <div class="ai-batch-bar">
      <div><strong>Bron zinnen:</strong> ${statusText}</div>
      <div class="btn-row">
        <button type="button" class="chip${!usingAi ? " active" : ""}" data-sent-source="local">Lokaal (${localCount})</button>
        ${aiCount > 0 ? `<button type="button" class="chip${usingAi ? " active" : ""}" data-sent-source="ai">✨ AI-batch (${aiCount})</button>` : ""}
        <button type="button" class="btn btn-primary btn-sm" data-ai-batch="generate" ${App.vocab.aiLoading || !canUseAi() ? "disabled" : ""} title="${canUseAi() ? "Haal een nieuwe batch van 2 zinnen per woord op" : "Stel eerst je Gemini API-key in bij Instellingen"}">
          ${App.vocab.aiLoading ? "Laden…" : aiCount ? "✨ Nieuwe AI-batch" : "✨ Haal AI-zinnen op"}
        </button>
      </div>
    </div>
    ${App.vocab.aiError ? `<div class="banner error">${escapeHtml(App.vocab.aiError)} (Valt terug op lokale zinnen.)</div>` : ""}
  `;
}

function startQuizSession() {
  const pool = getVocabWordPool();
  const selected = selectPriorityWords(pool, Math.min(App.vocab.quizCount, pool.length));
  App.vocab.session = {
    type: "toets",
    queue: selected.map((word) => ({ word, isRetry: false, firstRecorded: false })),
    initialTotal: selected.length,
    firstCorrect: 0,
    firstPartial: 0,
    firstWrong: 0,
    retriesCompleted: 0,
    prevFeedback: null,
    done: false,
  };
}

function renderEmptyVerbFilterHtml(prefix = "") {
  const msg = App.vocab.wordType === "werkwoord"
    ? "Geen werkwoorden gevonden in dit woordveld of deze subselectie."
    : "Geen woorden beschikbaar in deze selectie.";
  const actions = App.vocab.wordType === "werkwoord"
    ? `<div class="btn-row" style="margin-top:0.65rem;">
         <button type="button" class="btn btn-primary btn-sm" data-vocab-action="all-verbs">⚡ Alle werkwoorden (23 velden)</button>
         <button type="button" class="btn btn-secondary btn-sm" data-vocab-action="reset-wordtype">Toon alle woorden</button>
       </div>`
    : "";
  return `${prefix}<div class="card muted">${msg}${actions}</div>`;
}

function renderVocabQuiz(container) {
  if (!App.vocab.session || App.vocab.session.type !== "toets") startQuizSession();
  const s = App.vocab.session;

  if (!s.queue.length && !s.done) {
    container.innerHTML = renderEmptyVerbFilterHtml();
    return;
  }

  const controlsHtml = `
    <div class="stage-toolbar">
      <span class="muted">Actief <strong>NL → FR</strong> · typ en druk op <strong>Enter</strong> (leeg = weet ik niet)</span>
      <div class="filter-group">
        ${[10, 15, 20].map((n) => `<button type="button" class="chip${App.vocab.quizCount === n ? " active" : ""}" data-quiz-count="${n}">${n} woorden</button>`).join("")}
      </div>
    </div>
  `;

  if (s.done) {
    const pct = Math.round(((s.firstCorrect + s.firstPartial * 0.5) / Math.max(1, s.initialTotal)) * 100);
    container.innerHTML = `
      <div class="card exercise-card">
        ${controlsHtml}
        ${renderPrevFeedbackBar(s.prevFeedback)}
        <div class="summary-box">
          <h3>Reeks voltooid!</h3>
          <div class="summary-score">${pct}%</div>
          <p class="muted">
            Eerste poging: <strong>${s.firstCorrect}</strong> juist · <strong>${s.firstPartial}</strong> accent/lidwoord · <strong>${s.firstWrong}</strong> fout
            ${s.retriesCompleted ? `<br>Extra ingeprent in herhalingslus: <strong>${s.retriesCompleted}×</strong>` : ""}
          </p>
          <p class="muted">Voortgang en Leitner-herhaaldata automatisch opgeslagen.</p>
          <div class="btn-row" style="justify-content:center;margin-top:1rem;">
            <button type="button" class="btn btn-primary" data-quiz-action="restart">Volgende reeks (${App.vocab.quizCount} woorden)</button>
            <button type="button" class="btn btn-secondary" data-vocab-mode="invul">Oefen nu in zinnen →</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const cur = s.queue[0];
  const ws = getWordState(cur.word.wfId, cur.word.fr);
  const needsArt = hasRequiredArticle(cur.word.fr);

  container.innerHTML = `
    <div class="card exercise-card">
      ${controlsHtml}
      ${renderPrevFeedbackBar(s.prevFeedback)}
      <div class="exercise-progress">
        <span>Nog <strong>${s.queue.length}</strong> te gaan${cur.word.groep ? ` · ${escapeHtml(cur.word.groep)}` : ""}</span>
        <span style="display:inline-flex;align-items:center;gap:0.5rem;">
          ${cur.isRetry ? `<span class="retry-badge">↻ Inprent-herhaling</span>` : ""}
          ${renderMasteryDots(ws.box)}
        </span>
      </div>
      <div class="quiz-prompt-box">
        <div class="quiz-prompt-label">Typ in het Frans</div>
        <div class="quiz-prompt-word">${escapeHtml(cur.word.nl)}</div>
        ${needsArt ? `<span class="prompt-hint-pill">met lidwoord</span>` : ""}
        ${App.vocab.scope.startsWith("__mix") ? `<div class="muted" style="margin-top:0.25rem;">${escapeHtml(cur.word.wfTitel)}</div>` : ""}
      </div>
      <input id="vocab-answer-input" class="quiz-input" type="text" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" placeholder="Typ het Franse woord en druk op Enter…" />
      ${renderAccentBar("vocab-answer-input")}
      <div class="btn-row" style="justify-content:space-between;">
        <div class="btn-row">
          <button type="button" class="btn btn-primary" data-quiz-action="submit">Controleer &amp; volgende ↵</button>
          <button type="button" class="btn btn-secondary" data-quiz-action="skip" tabindex="-1">Weet ik niet</button>
        </div>
        <span class="kbd-hint">↵ Enter = controleer &amp; meteen volgende</span>
      </div>
    </div>
  `;

  const inp = document.getElementById("vocab-answer-input");
  if (inp) inp.focus();
}

export function submitQuizInstant(forceSkip = false) {
  const s = App.vocab.session;
  if (!s || s.type !== "toets" || s.done || !s.queue.length) return;
  const inp = document.getElementById("vocab-answer-input");
  const given = forceSkip ? "" : (inp ? inp.value.trim() : "");
  const cur = s.queue.shift();
  const kind = !given ? "wrong" : checkVocabTypedAnswer(given, cur.word.fr);

  if (!cur.firstRecorded) {
    cur.firstRecorded = true;
    if (kind === "exact") s.firstCorrect += 1;
    else if (kind === "accent" || kind === "article") s.firstPartial += 1;
    else s.firstWrong += 1;
    updateWordMastery(cur.word.wfId, cur.word.fr, kind);
    scheduleSaveProgress("vocab");
  } else if (kind === "exact") {
    s.retriesCompleted += 1;
  }

  if (kind !== "exact") {
    const insertAt = Math.min(s.queue.length, Math.max(2, s.queue.length));
    s.queue.splice(insertAt, 0, { word: cur.word, isRetry: true, firstRecorded: true });
  }

  s.prevFeedback = {
    kind,
    given,
    expected: cur.word.fr,
    sub: cur.word.nl,
    speakText: cur.word.fr,
  };

  if (!s.queue.length) s.done = true;
  renderVocabStage();
}

function startClozeSession() {
  const pool = shuffleArray(getActiveSentencePool());
  const items = pool.slice(0, Math.min(12, pool.length));
  App.vocab.session = {
    type: "invul",
    queue: items.map((item) => ({ item, isRetry: false, recorded: false })),
    initialTotal: items.length,
    points: 0,
    prevFeedback: null,
    done: false,
  };
}

function renderVocabCloze(container) {
  ensureAiBatchIfAuto();
  if (!App.vocab.session || App.vocab.session.type !== "invul") startClozeSession();
  const s = App.vocab.session;
  const sourceBar = renderSentenceSourceBar();

  if (App.vocab.aiLoading) {
    container.innerHTML = `${sourceBar}<div class="card empty-module"><p class="muted">Verse B1-voorbeeldzinnen (2 per woord) worden klaargezet…</p></div>`;
    return;
  }

  if (!s.queue.length && !s.done) {
    container.innerHTML = renderEmptyVerbFilterHtml(sourceBar);
    return;
  }

  if (s.done) {
    const pct = Math.round((s.points / Math.max(1, s.initialTotal)) * 100);
    container.innerHTML = `
      ${sourceBar}
      <div class="card exercise-card">
        ${renderPrevFeedbackBar(s.prevFeedback)}
        <div class="summary-box">
          <h3>Invuloefening voltooid!</h3>
          <div class="summary-score">${pct}%</div>
          <p class="muted">Eerste poging: ${s.points} / ${s.initialTotal} · Woordvoortgang automatisch bijgewerkt</p>
          <div class="btn-row" style="justify-content:center;margin-top:1rem;">
            <button type="button" class="btn btn-primary" data-cloze-action="restart">Nieuwe reeks</button>
            <button type="button" class="btn btn-secondary" data-vocab-mode="zinsbouw">Oefen zinsbouw →</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const cur = s.queue[0];
  const item = cur.item;
  const gapIdx = item.fr.indexOf(item.gat);
  const before = gapIdx >= 0 ? item.fr.slice(0, gapIdx) : "";
  const after = gapIdx >= 0 ? item.fr.slice(gapIdx + item.gat.length) : "";

  container.innerHTML = `
    ${sourceBar}
    <div class="card exercise-card">
      ${renderPrevFeedbackBar(s.prevFeedback)}
      <div class="exercise-progress">
        <span>Nog <strong>${s.queue.length}</strong> zin(nen)${item.isAi ? " · ✨ AI-zin" : ""}</span>
        <span>${cur.isRetry ? `<span class="retry-badge">↻ Herhaalzin</span>` : `Score: ${s.points} / ${s.initialTotal}`}</span>
      </div>
      <div class="muted">Vertaling (hint): <strong>${escapeHtml(item.nl)}</strong></div>
      <div class="cloze-sentence">
        ${escapeHtml(before)}<input id="cloze-answer" class="cloze-input" type="text" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" placeholder="…" />${escapeHtml(after)}
      </div>
      ${renderAccentBar("cloze-answer")}
      <div class="btn-row" style="justify-content:space-between;">
        <div class="btn-row">
          <button type="button" class="btn btn-primary" data-cloze-action="submit">Controleer &amp; volgende ↵</button>
          <button type="button" class="btn btn-secondary" data-cloze-action="skip" tabindex="-1">Weet ik niet</button>
        </div>
        <span class="kbd-hint">↵ Enter = controleer &amp; meteen volgende</span>
      </div>
    </div>
  `;

  const inp = document.getElementById("cloze-answer");
  if (inp) inp.focus();
}

export function submitClozeInstant(forceSkip = false) {
  const s = App.vocab.session;
  if (!s || s.type !== "invul" || s.done || !s.queue.length) return;
  const inp = document.getElementById("cloze-answer");
  const given = forceSkip ? "" : (inp ? inp.value.trim() : "");
  const cur = s.queue.shift();
  const item = cur.item;
  const kind = !given ? "wrong" : checkClozeAnswer(given, item.gat);

  if (!cur.recorded) {
    cur.recorded = true;
    const pts = kind === "exact" ? 1 : kind === "accent" ? 0.5 : 0;
    s.points += pts;
    const linkedWord = item.targetWord || findMatchingWordForGat(item.wfId, item.gat);
    if (linkedWord) {
      updateWordMastery(item.wfId, linkedWord, kind);
      scheduleSaveProgress("vocab");
    }
  }

  if (kind !== "exact") {
    s.queue.push({ item, isRetry: true, recorded: true });
  }

  s.prevFeedback = {
    kind,
    given,
    expected: item.gat,
    sub: item.fr,
    speakText: item.fr,
  };

  if (!s.queue.length) s.done = true;
  renderVocabStage();
}

function splitSentenceForBuilder(fr) {
  const m = fr.trim().match(/^(.*?)([.?!])$/);
  const body = m ? m[1] : fr.trim();
  const punct = m ? m[2] : "";
  const tokens = body.split(/\s+/).filter(Boolean);
  let bank = tokens.map((word, idx) => ({ id: idx, word }));
  if (bank.length > 1) {
    for (let tries = 0; tries < 6; tries++) {
      bank = shuffleArray(bank);
      if (bank.some((t, i) => t.word !== tokens[i])) break;
    }
  }
  return { tokens, punct, bank };
}

function startBuilderSession() {
  const pool = shuffleArray(getActiveSentencePool());
  const items = pool.slice(0, Math.min(8, pool.length)).map((item) => ({
    ...item,
    ...splitSentenceForBuilder(item.fr),
  }));
  App.vocab.session = {
    type: "zinsbouw",
    items,
    idx: 0,
    selected: [],
    points: 0,
    usedHint: false,
    answered: false,
    wasCorrect: false,
    done: false,
  };
}

function renderVocabBuilder(container) {
  ensureAiBatchIfAuto();
  if (!App.vocab.session || App.vocab.session.type !== "zinsbouw") startBuilderSession();
  const s = App.vocab.session;
  const sourceBar = renderSentenceSourceBar();

  if (App.vocab.aiLoading) {
    container.innerHTML = `${sourceBar}<div class="card empty-module"><p class="muted">Verse B1-voorbeeldzinnen (2 per woord) worden klaargezet…</p></div>`;
    return;
  }

  if (!s.items.length) {
    container.innerHTML = renderEmptyVerbFilterHtml(sourceBar);
    return;
  }

  if (s.done) {
    const pct = Math.round((s.points / Math.max(1, s.items.length)) * 100);
    container.innerHTML = `
      ${sourceBar}
      <div class="card summary-box">
        <h3>Zinsbouw-puzzel voltooid!</h3>
        <div class="summary-score">${pct}%</div>
        <p class="muted">${s.points} van ${s.items.length} zinnen zelfstandig correct gebouwd</p>
        <div class="btn-row" style="justify-content:center;margin-top:1rem;">
          <button type="button" class="btn btn-primary" data-builder-action="restart">Nieuwe puzzels</button>
          <button type="button" class="btn btn-secondary" data-vocab-mode="toets">Terug naar Woordentoets</button>
        </div>
      </div>
    `;
    return;
  }

  const item = s.items[s.idx];
  const usedIds = new Set(s.selected.map((t) => t.id));

  let feedbackHtml = "";
  if (s.answered) {
    feedbackHtml = `
      <div class="feedback-box ${s.wasCorrect ? "ok" : "error"}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;">
          <div>
            ${s.wasCorrect ? "<strong>Perfect gebouwd!</strong>" : "<strong>Nog niet de juiste volgorde.</strong> Correcte zin:"}
            <div>${escapeHtml(item.fr)}</div>
          </div>
          <button type="button" class="mini-icon-btn" data-speak="${escapeHtml(item.fr)}" title="Luister zin">🔊</button>
        </div>
      </div>
    `;
  }

  container.innerHTML = `
    ${sourceBar}
    <div class="card exercise-card">
      <div class="exercise-progress">
        <span>Puzzel ${s.idx + 1} van ${s.items.length}${item.isAi ? " · ✨ AI-zin" : ""}</span>
        <span>Score: ${s.points} / ${s.items.length}</span>
      </div>
      <div class="muted">Bouw de Franse zin voor: <strong>${escapeHtml(item.nl)}</strong></div>
      <div class="builder-zone${s.selected.length ? " has-items" : ""}">
        ${s.selected.length
          ? s.selected.map((t, pos) => `<button type="button" class="word-tile selected" data-builder-remove="${pos}" ${s.answered ? "disabled" : ""}>${escapeHtml(t.word)}</button>`).join("")
          : `<span class="muted">Klik op de woordkaarten hieronder om de zin samen te stellen…</span>`
        }
        ${item.punct ? `<span style="font-weight:800;font-size:1.1rem;margin-left:0.2rem;">${escapeHtml(item.punct)}</span>` : ""}
      </div>
      <div class="builder-bank">
        ${item.bank.map((t) => `<button type="button" class="word-tile" data-builder-pick="${t.id}" ${usedIds.has(t.id) || s.answered ? "disabled" : ""}>${escapeHtml(t.word)}</button>`).join("")}
      </div>
      <div class="btn-row">
        ${!s.answered ? `
          <button type="button" class="btn btn-primary" data-builder-action="check" ${s.selected.length !== item.tokens.length ? "disabled" : ""}>Controleer</button>
          <button type="button" class="btn btn-secondary" data-builder-action="hint">Hint</button>
          <button type="button" class="btn btn-secondary" data-builder-action="clear">Wis</button>
        ` : `
          <button type="button" class="btn btn-primary" data-builder-action="next">${s.idx + 1 < s.items.length ? "Volgende puzzel →" : "Bekijk resultaat"}</button>
        `}
      </div>
      ${feedbackHtml}
    </div>
  `;
}

function renderVocabList(container) {
  const words = getVocabWordPool();
  const hide = App.vocab.hideMode;
  const q = App.vocab.listSearch.trim().toLowerCase();
  const lf = App.vocab.listFilter;

  const filtered = words.filter((w) => {
    const ws = getWordState(w.wfId, w.fr);
    if (lf === "nieuw" && ws.box !== 0) return false;
    if (lf === "herhalen" && !(ws.box === 1 || isWordDue(ws))) return false;
    if (lf === "opweg" && !(ws.box >= 2 && ws.box < 4)) return false;
    if (lf === "beheerst" && ws.box < 4) return false;
    if (q && !w.fr.toLowerCase().includes(q) && !w.nl.toLowerCase().includes(q)) return false;
    return true;
  });

  const shown = filtered.slice(0, 150);

  container.innerHTML = `
    <div class="card">
      <div class="stage-toolbar">
        <div class="toolbar">
          <input id="vocab-list-search" class="input input-sm" type="search" value="${escapeHtml(App.vocab.listSearch)}" placeholder="Zoek woord…" />
          <div class="filter-group">
            <button type="button" class="chip${lf === "all" ? " active" : ""}" data-list-filter="all">Alle (${words.length})</button>
            <button type="button" class="chip${lf === "nieuw" ? " active" : ""}" data-list-filter="nieuw">Nieuw</button>
            <button type="button" class="chip${lf === "herhalen" ? " active" : ""}" data-list-filter="herhalen">Herhalen</button>
            <button type="button" class="chip${lf === "opweg" ? " active" : ""}" data-list-filter="opweg">Op weg</button>
            <button type="button" class="chip${lf === "beheerst" ? " active" : ""}" data-list-filter="beheerst">Beheerst</button>
          </div>
        </div>
        <div class="filter-group">
          <button type="button" class="chip${hide === "none" ? " active" : ""}" data-hide="none">Toon alles</button>
          <button type="button" class="chip${hide === "fr" ? " active" : ""}" data-hide="fr">Verberg Frans</button>
          <button type="button" class="chip${hide === "nl" ? " active" : ""}" data-hide="nl">Verberg NL</button>
        </div>
      </div>
      <div class="word-table">
        ${shown.length ? shown.map((w) => {
          const ws = getWordState(w.wfId, w.fr);
          return `
            <div class="word-row${ws.box === 1 ? " is-hard" : ""}">
              <div class="word-pair">
                <span class="word-fr${hide === "fr" ? " word-blurred" : ""}" data-reveal="1">${escapeHtml(w.fr)}</span>${isVocabVerb(w) && App.vocab.wordType !== "werkwoord" ? ` <span class="chip chip-sm">werkwoord</span>` : ""}
                <span class="word-nl${hide === "nl" ? " word-blurred" : ""}" data-reveal="1">${escapeHtml(w.nl)}</span>
              </div>
              <div class="word-row-actions">
                ${renderMasteryDots(ws.box)}
                <button type="button" class="mini-icon-btn" data-speak="${escapeHtml(w.fr)}" title="Luister uitspraak">🔊</button>
              </div>
            </div>
          `;
        }).join("") : `<p class="muted">Geen woorden gevonden voor deze filter.</p>`}
      </div>
      ${filtered.length > shown.length ? `<p class="muted" style="margin-top:0.75rem;">Eerste ${shown.length} van ${filtered.length} woorden getoond. Gebruik het deelthema- of zoekfilter om te verfijnen.</p>` : ""}
    </div>
  `;
}

export function handleVocabStageClick(e) {
  const speakBtn = e.target.closest("[data-speak]");
  if (speakBtn) {
    e.stopPropagation();
    speakFrench(speakBtn.dataset.speak);
    return;
  }

  const modeJump = e.target.closest("[data-vocab-mode]");
  if (modeJump) {
    setVocabMode(modeJump.dataset.vocabMode);
    return;
  }

  const vAct = e.target.closest("[data-vocab-action]");
  if (vAct) {
    if (vAct.dataset.vocabAction === "all-verbs") {
      openVocabField("__mix_all", "werkwoord");
    } else if (vAct.dataset.vocabAction === "reset-wordtype") {
      App.vocab.wordType = "all";
      const posSel = document.getElementById("vocab-pos-select");
      if (posSel) posSel.value = "all";
      App.vocab.session = null;
      App.vocab.aiError = "";
      renderVocabStage();
    }
    return;
  }

  const srcBtn = e.target.closest("[data-sent-source]");
  if (srcBtn) {
    App.vocab.sentenceSource = srcBtn.dataset.sentSource;
    App.vocab.session = null;
    renderVocabStage();
    return;
  }

  if (e.target.closest("[data-ai-batch]")) {
    generateAiVocabSentences();
    return;
  }

  const accBtn = e.target.closest("[data-accent]");
  if (accBtn) {
    insertAtCursor(document.getElementById(accBtn.dataset.accentTarget), accBtn.dataset.accent);
    return;
  }

  const qCount = e.target.closest("[data-quiz-count]");
  if (qCount) {
    App.vocab.quizCount = Number(qCount.dataset.quizCount);
    startQuizSession();
    renderVocabStage();
    return;
  }

  const qAct = e.target.closest("[data-quiz-action]");
  if (qAct && App.vocab.session?.type === "toets") {
    const act = qAct.dataset.quizAction;
    if (act === "restart") {
      startQuizSession();
      renderVocabStage();
    } else if (act === "submit") {
      submitQuizInstant(false);
    } else if (act === "skip") {
      submitQuizInstant(true);
    }
    return;
  }

  const clozeAct = e.target.closest("[data-cloze-action]");
  if (clozeAct && App.vocab.session?.type === "invul") {
    const act = clozeAct.dataset.clozeAction;
    if (act === "restart") {
      startClozeSession();
      renderVocabStage();
    } else if (act === "submit") {
      submitClozeInstant(false);
    } else if (act === "skip") {
      submitClozeInstant(true);
    }
    return;
  }

  const pickBtn = e.target.closest("[data-builder-pick]");
  if (pickBtn && App.vocab.session?.type === "zinsbouw" && !App.vocab.session.answered) {
    const s = App.vocab.session;
    const id = Number(pickBtn.dataset.builderPick);
    const tok = s.items[s.idx].bank.find((t) => t.id === id);
    if (tok && !s.selected.some((x) => x.id === id)) {
      s.selected.push(tok);
      renderVocabStage();
    }
    return;
  }

  const remBtn = e.target.closest("[data-builder-remove]");
  if (remBtn && App.vocab.session?.type === "zinsbouw" && !App.vocab.session.answered) {
    App.vocab.session.selected.splice(Number(remBtn.dataset.builderRemove), 1);
    renderVocabStage();
    return;
  }

  const builderAct = e.target.closest("[data-builder-action]");
  if (builderAct && App.vocab.session?.type === "zinsbouw") {
    const s = App.vocab.session;
    const item = s.items[s.idx];
    const act = builderAct.dataset.builderAction;
    if (act === "restart") {
      startBuilderSession();
    } else if (act === "clear") {
      s.selected = [];
    } else if (act === "hint") {
      s.usedHint = true;
      const nextWord = item.tokens[s.selected.length];
      if (nextWord) {
        const usedIds = new Set(s.selected.map((t) => t.id));
        const match = item.bank.find((t) => !usedIds.has(t.id) && t.word === nextWord);
        if (match) s.selected.push(match);
      }
    } else if (act === "check") {
      const built = s.selected.map((t) => t.word).join(" ");
      s.wasCorrect = normalizeFr(built) === normalizeFr(item.tokens.join(" "));
      s.answered = true;
      if (s.wasCorrect && !s.usedHint) s.points += 1;
      const linkedWord = item.targetWord || findMatchingWordForGat(item.wfId, item.gat);
      if (linkedWord) {
        updateWordMastery(item.wfId, linkedWord, s.wasCorrect && !s.usedHint ? "exact" : "wrong");
        scheduleSaveProgress("vocab");
      }
    } else if (act === "next") {
      if (s.idx + 1 < s.items.length) {
        s.idx += 1;
        s.selected = [];
        s.usedHint = false;
        s.answered = false;
      } else {
        s.done = true;
      }
    }
    renderVocabStage();
    return;
  }

  const hideBtn = e.target.closest("[data-hide]");
  if (hideBtn) {
    App.vocab.hideMode = hideBtn.dataset.hide;
    renderVocabStage();
    return;
  }

  const lfBtn = e.target.closest("[data-list-filter]");
  if (lfBtn) {
    App.vocab.listFilter = lfBtn.dataset.listFilter;
    renderVocabStage();
    return;
  }

  const revealEl = e.target.closest("[data-reveal]");
  if (revealEl && revealEl.classList.contains("word-blurred")) {
    revealEl.classList.toggle("revealed");
  }
}
