import { App, FRENCH_ACCENTS, LEITNER_HOURS } from "./state.js";

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function scoreToCategory(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return { id: "onvoldoende", label: "Onvoldoende", rank: 0 };
  if (n < 45) return { id: "onvoldoende", label: "Onvoldoende", rank: 0 };
  if (n < 55) return { id: "bijna", label: "Bijna voldoende", rank: 1 };
  if (n < 70) return { id: "voldoende", label: "Voldoende", rank: 2 };
  if (n < 85) return { id: "goed", label: "Goed", rank: 3 };
  return { id: "excellent", label: "Excellent", rank: 4 };
}

export function renderCategoryBadge(pct, large = false) {
  const cat = scoreToCategory(pct);
  return `<span class="cat-badge${large ? " cat-badge-lg" : ""} cat-${cat.id}">${cat.label}</span>`;
}

export function renderStackedBar(masteredPct, inProgressPct, compact = false) {
  const m = Math.max(0, Math.min(100, Math.round(masteredPct)));
  const p = Math.max(0, Math.min(100 - m, Math.round(inProgressPct)));
  return `
    <div class="stacked-bar${compact ? " compact" : ""}" role="progressbar" aria-valuenow="${m}" aria-valuemin="0" aria-valuemax="100" title="Beheerst: ${m}% · Op weg: ${p}%">
      <div class="seg-mastered" style="width:${m}%"></div>
      <div class="seg-progress" style="width:${p}%"></div>
    </div>
  `;
}

export function renderBarLegend(masteredLabel, progressLabel) {
  return `
    <div class="bar-legend">
      <span><span class="legend-dot mastered"></span>${escapeHtml(masteredLabel)}</span>
      <span><span class="legend-dot progress"></span>${escapeHtml(progressLabel)}</span>
    </div>
  `;
}

export function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function normalizeFr(str) {
  return String(str || "")
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function stripAccents(str) {
  return normalizeFr(str)
    .replace(/œ/g, "oe")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function stripLeadingArticle(str) {
  return normalizeFr(str).replace(/^(?:une|un|des|les|le|la|l')\s*/i, "").trim();
}

export function hasRequiredArticle(rawFr) {
  return expandAcceptedVariants(rawFr).some((v) => stripLeadingArticle(v) !== v);
}

export function expandAcceptedVariants(rawFr) {
  const cleaned = String(rawFr || "")
    .replace(/\((?:Frankrijk|België|Zwitserland|m|f|pl|mv|ev|informeel|formeel|ook [^)]+|bijv\.? [^)]+)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  const variants = new Set();
  const add = (v) => {
    const n = normalizeFr(v);
    if (n) variants.add(n);
  };

  for (const seg of cleaned.split(/\s*\/\s*/)) {
    const s = seg.trim();
    if (!s) continue;
    add(s);
    if (/\(e\)/i.test(s)) {
      add(s.replace(/\(e\)/gi, ""));
      add(s.replace(/\(e\)/gi, "e"));
    }
    const paren = s.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
    if (paren) {
      add(paren[1]);
      add(paren[2]);
    }
    add(s.replace(/\([^)]*\)/g, ""));
  }
  return [...variants];
}

export function checkVocabTypedAnswer(given, expectedFr) {
  const g = normalizeFr(given);
  if (!g) return "empty";
  const variants = expandAcceptedVariants(expectedFr);
  for (const v of variants) {
    if (g === v) return "exact";
  }
  const gNoAcc = stripAccents(g);
  for (const v of variants) {
    if (gNoAcc === stripAccents(v)) return "accent";
  }
  for (const v of variants) {
    const bare = stripLeadingArticle(v);
    if (bare && bare !== v) {
      if (g === bare || gNoAcc === stripAccents(bare)) return "article";
    }
  }
  return "wrong";
}

export function checkClozeAnswer(given, expected) {
  const g = normalizeFr(given);
  const e = normalizeFr(expected);
  if (!g) return "empty";
  if (g === e) return "exact";
  if (stripAccents(g) === stripAccents(e)) return "accent";
  return "wrong";
}

export function renderAccentBar(targetInputId = "vocab-answer-input") {
  return `<div class="accent-bar" aria-label="Franse accenten">${FRENCH_ACCENTS.map(
    (ch) => `<button type="button" class="accent-btn" data-accent="${ch}" data-accent-target="${targetInputId}" tabindex="-1">${ch}</button>`
  ).join("")}</div>`;
}

export function insertAtCursor(input, text) {
  if (!input) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = input.value.slice(0, start) + text + input.value.slice(end);
  input.focus();
  input.setSelectionRange(start + text.length, start + text.length);
}

export function renderMasteryDots(box) {
  const labels = ["Nieuw", "Fout (herhalen)", "1/3 goed (herhaal +1d)", "2/3 goed (herhaal +3d)", "Beheerst (3/3)"];
  const filledSteps = box >= 2 ? box - 1 : 0;
  const dots = [1, 2, 3].map((step) => {
    let cls = "mastery-dot";
    if (box === 1 && step === 1) cls += " weak";
    else if (box >= 4) cls += " mastered";
    else if (step <= filledSteps) cls += " filled";
    return `<span class="${cls}"></span>`;
  }).join("");
  return `<span class="mastery-dots" title="${labels[box] || "Nieuw"}">${dots}</span>`;
}

export function isVocabVerb(word) {
  return word?.woordsoort === "werkwoord";
}

export function findMatchingWordForGat(wfId, gat) {
  const wf = App.curriculum?.woordvelden?.find((w) => w.id === wfId);
  if (!wf || !gat) return null;
  const g = stripAccents(gat);
  for (const w of wf.woorden) {
    for (const v of expandAcceptedVariants(w.fr)) {
      const bare = stripAccents(stripLeadingArticle(v));
      if (bare === g || stripAccents(v) === g) return w.fr;
    }
  }
  return null;
}

export function renderPrevFeedbackBar(fb) {
  if (!fb) return "";
  const cls = fb.kind === "exact" ? "ok" : (fb.kind === "accent" || fb.kind === "article") ? "warn" : "error";
  let title = "";
  if (fb.kind === "exact") {
    title = `✓ Juist: ${escapeHtml(fb.expected)}`;
  } else if (fb.kind === "accent") {
    title = `Bijna (accentfout — komt terug): `;
  } else if (fb.kind === "article") {
    title = `Bijna (lidwoord vergeten — komt terug): `;
  } else {
    title = `Fout (komt terug): `;
  }

  const wrongSnippet = fb.kind !== "exact" && fb.given
    ? `<span class="prev-wrong-strike">${escapeHtml(fb.given)}</span>→ `
    : "";

  const detailLine = fb.kind === "exact"
    ? (fb.sub ? `<span class="muted">${escapeHtml(fb.sub)}</span>` : "")
    : `<div>${wrongSnippet}<strong>${escapeHtml(fb.expected)}</strong>${fb.sub ? ` <span class="muted">(${escapeHtml(fb.sub)})</span>` : ""}</div>`;

  return `
    <div class="prev-feedback ${cls}" role="status" aria-live="polite">
      <div class="prev-feedback-detail">
        <strong>${title}</strong>
        ${detailLine}
      </div>
      <button type="button" class="mini-icon-btn" data-speak="${escapeHtml(fb.speakText || fb.expected)}" title="Luister uitspraak" tabindex="-1">🔊</button>
    </div>
  `;
}

export function countWords(text) {
  const cleaned = String(text || "").trim();
  return cleaned ? cleaned.split(/\s+/).length : 0;
}

export function formatTimer(sec) {
  const abs = Math.max(0, Math.floor(sec));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function renderEvalBreakdown(evalObj, prevEval = null, titlePrefix = "") {
  const growthHtml = prevEval
    ? (() => {
        const c1 = scoreToCategory(prevEval.scorePct);
        const c2 = scoreToCategory(evalObj.scorePct);
        const improved = evalObj.scorePct > prevEval.scorePct;
        const label = c1.id !== c2.id
          ? `${c1.label} → ${c2.label}`
          : improved
            ? `Verbeterd binnen ${c2.label}`
            : `Zelfde niveau (${c2.label})`;
        return `<span class="growth-pill${improved ? " up" : ""}">${label}</span>`;
      })()
    : "";

  const critHtml = evalObj.criteria.map((cr) => {
    const crPct = Math.round(((Number(cr.score) || 0) / Math.max(1, Number(cr.max) || 4)) * 100);
    return `
    <div class="crit-card">
      <div class="crit-top">
        <span>${escapeHtml(cr.naam || cr.id)}</span>
        ${renderCategoryBadge(crPct)}
      </div>
      <p class="crit-fb">${escapeHtml(cr.feedback)}</p>
    </div>
  `;
  }).join("");

  const foutenHtml = evalObj.fouten.length
    ? `<div class="mistakes-list">${evalObj.fouten.map((f) => `
        <div class="mistake-item">
          <div><span class="mistake-quote">${escapeHtml(f.citaat)}</span> <span class="muted">(${escapeHtml(f.type)})</span></div>
          <div style="margin-top:0.25rem;">${escapeHtml(f.uitleg)}</div>
          ${f.tip ? `<div class="muted" style="margin-top:0.15rem;"><strong>Tip:</strong> ${escapeHtml(f.tip)}</div>` : ""}
        </div>
      `).join("")}</div>`
    : `<p class="muted">Geen grote taalfouten opgemerkt.</p>`;

  return `
    <div class="eval-card">
      <div class="eval-header">
        <div>
          <h3 style="margin:0;">${titlePrefix ? `${escapeHtml(titlePrefix)} · ` : ""}Beoordeling (7 examencriteria)</h3>
          <p class="muted" style="margin:0.25rem 0 0;">${escapeHtml(evalObj.samenvatting)}</p>
        </div>
        <div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">
          ${growthHtml}
          ${renderCategoryBadge(evalObj.scorePct, true)}
        </div>
      </div>
      ${evalObj.sterktes.length ? `<p style="margin:0 0 0.75rem;font-size:0.9rem;"><strong>Sterke punten:</strong> ${evalObj.sterktes.map(escapeHtml).join(" · ")}</p>` : ""}
      <div class="criteria-grid">${critHtml}</div>
      <h4 style="margin:0.5rem 0 0.35rem;font-size:0.94rem;">Belangrijkste verbeterpunten (om zelf op te lossen)</h4>
      ${foutenHtml}
    </div>
  `;
}

/* ---------- Leitner & Voortgangsstatistieken ---------- */

export function ensureWfBucket(wfId) {
  if (!App.progress.woordvelden[wfId] || typeof App.progress.woordvelden[wfId] !== "object") {
    App.progress.woordvelden[wfId] = { words: {}, lastPracticed: null };
  }
  if (!App.progress.woordvelden[wfId].words || typeof App.progress.woordvelden[wfId].words !== "object") {
    App.progress.woordvelden[wfId].words = {};
  }
  return App.progress.woordvelden[wfId];
}

export function getWordState(wfId, frWord) {
  const w = App.progress.woordvelden[wfId]?.words?.[frWord];
  if (!w) {
    return { box: 0, seen: 0, correct: 0, wrong: 0, streak: 0, nextReview: null, lastSeen: null };
  }
  return {
    box: Number(w.box) || 0,
    seen: Number(w.seen) || 0,
    correct: Number(w.correct) || 0,
    wrong: Number(w.wrong) || 0,
    streak: Number(w.streak) || 0,
    nextReview: w.nextReview || null,
    lastSeen: w.lastSeen || null,
  };
}

export function isWordDue(ws, nowMs = Date.now()) {
  if (ws.box <= 0) return false;
  if (ws.box === 1) return true;
  if (!ws.nextReview) return true;
  return Date.parse(ws.nextReview) <= nowMs;
}

export function updateWordMastery(wfId, frWord, outcome, now = Date.now()) {
  const bucket = ensureWfBucket(wfId);
  const cur = getWordState(wfId, frWord);
  const nowIso = new Date(now).toISOString();

  let { box, correct, wrong, streak, nextReview } = cur;
  const seen = cur.seen + 1;

  if (outcome === "exact") {
    correct += 1;
    streak += 1;
    if (box <= 1) {
      box = 2;
      nextReview = new Date(now + LEITNER_HOURS[2] * 3600 * 1000).toISOString();
    } else if (isWordDue(cur, now)) {
      box = Math.min(4, box + 1);
      nextReview = new Date(now + LEITNER_HOURS[box] * 3600 * 1000).toISOString();
    }
  } else {
    wrong += 1;
    streak = 0;
    box = 1;
    nextReview = nowIso;
  }

  bucket.words[frWord] = {
    box,
    seen,
    correct,
    wrong,
    streak,
    nextReview,
    lastSeen: nowIso,
  };
  bucket.lastPracticed = nowIso;
  return bucket.words[frWord];
}

export function computeWfMetrics(wf) {
  const nowMs = Date.now();
  const total = wf.woorden.length;
  let started = 0;
  let mastered = 0;
  let inProgress = 0;
  let weak = 0;
  let due = 0;
  let sumCorrect = 0;
  let sumWrong = 0;

  for (const w of wf.woorden) {
    const ws = getWordState(wf.id, w.fr);
    if (ws.seen > 0) started += 1;
    if (ws.box >= 4) mastered += 1;
    else if (ws.box >= 2) inProgress += 1;
    if (ws.box === 1) weak += 1;
    if (isWordDue(ws, nowMs)) due += 1;
    sumCorrect += ws.correct;
    sumWrong += ws.wrong;
  }

  const attempts = sumCorrect + sumWrong;
  const accuracy = attempts > 0 ? Math.round((sumCorrect / attempts) * 100) : null;
  const masteredPct = total > 0 ? Math.round((mastered / total) * 100) : 0;

  let status = "niet_gestart";
  if (started > 0 || attempts > 0) {
    status = masteredPct >= 80 && (accuracy === null || accuracy >= 80) ? "beheerst" : "oefenen";
  }

  return { total, started, mastered, inProgress, masteredPct, weak, due, attempts, accuracy, status };
}

export function computeGrMetrics(id) {
  const raw = App.progress.grammatica[id] || {};
  const sessions = Array.isArray(raw.sessions) ? raw.sessions : [];
  const offlineCount = Number(raw.offlineCount) || 0;
  const attempts = sessions.length + offlineCount;
  const goodDays = new Set(sessions.filter((s) => Number(s.scorePct) >= 75).map((s) => s.dayKey));
  const lastScore = sessions.length ? sessions[sessions.length - 1].scorePct : null;
  const weakPoints = Array.isArray(raw.weakPoints) ? raw.weakPoints : [];

  let status = "niet_gestart";
  if (attempts > 0) {
    status = goodDays.size >= 2 ? "beheerst" : "oefenen";
  }
  return {
    status,
    score: lastScore,
    attempts,
    aiSessions: sessions.length,
    goodDaysCount: goodDays.size,
    weakPoints,
  };
}

export function evalSlotCredit(scorePct) {
  const cat = scoreToCategory(scorePct);
  if (cat.id === "excellent" || cat.id === "goed") return 1;
  if (cat.id === "voldoende") return 2 / 3;
  if (cat.id === "bijna") return 1 / 3;
  return 0;
}

export function getDomainStats(domain) {
  const list = App.progress.evaluaties.filter((e) => e.domein === domain);
  if (!list.length) {
    return { status: "niet_gestart", count: 0, goodCount: 0, lastScore: null, avgScore: null, masteredPct: 0, inProgressPct: 0 };
  }
  const scores = list.map((e) => Number(e.scorePct)).filter((n) => Number.isFinite(n));
  const goodCount = scores.filter((s) => s >= 70).length;
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  const last = scores.length ? scores[scores.length - 1] : null;
  const mastered = goodCount >= 3;
  const status = mastered ? "beheerst" : "oefenen";

  const top3Credits = [...scores]
    .sort((a, b) => b - a)
    .slice(0, 3)
    .reduce((sum, s) => sum + evalSlotCredit(s), 0);
  const progressPct = Math.round((top3Credits / 3) * 100);

  const masteredPct = mastered ? 100 : 0;
  const inProgressPct = mastered ? 0 : Math.min(99, progressPct);
  return { status, count: list.length, goodCount, lastScore: last, avgScore: avg, masteredPct, inProgressPct };
}

export function computeExamWeightedProgress() {
  const w = App.curriculum.examen.weging;
  const parts = [
    { key: "schrijven", weight: w.schrijven, stats: getDomainStats("schrijven") },
    { key: "gesprek", weight: w.gesprek, stats: getDomainStats("gesprek") },
    { key: "monoloog", weight: w.monoloog, stats: getDomainStats("monoloog") },
  ];
  const totalWeight = parts.reduce((s, p) => s + p.weight, 0);
  let masteredW = 0;
  let progressW = 0;
  for (const p of parts) {
    masteredW += (p.weight * p.stats.masteredPct) / 100;
    progressW += (p.weight * p.stats.inProgressPct) / 100;
  }
  const masteredPct = Math.round((masteredW / totalWeight) * 100);
  const inProgressPct = Math.min(100 - masteredPct, Math.round((progressW / totalWeight) * 100));
  return { masteredPct, inProgressPct, totalWeight, parts };
}

export function getReactionDrillStats() {
  const drills = (App.progress?.evaluaties || []).filter((e) => e.domein === "reactiedrill");
  const sessions = drills.length;
  const totalItems = drills.reduce((s, d) => s + Number(d.totalCount || (d.items || []).length || 0), 0);
  const firstTryGood = drills.reduce((s, d) => s + Number(d.firstTryGoodCount || 0), 0);
  const repeatedCount = Math.max(0, totalItems - firstTryGood);
  const goodPct = totalItems ? Math.round((firstTryGood / totalItems) * 100) : 0;
  const repeatedPct = totalItems ? Math.min(100 - goodPct, Math.round((repeatedCount / totalItems) * 100)) : 0;
  const lastScore = sessions ? Number(drills[sessions - 1].scorePct || 0) : null;
  const avgScore = sessions ? Math.round(drills.reduce((s, d) => s + Number(d.scorePct || 0), 0) / sessions) : null;
  return { sessions, totalItems, firstTryGood, repeatedCount, goodPct, repeatedPct, lastScore, avgScore };
}
