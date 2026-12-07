import { App, canUseAi } from "./state.js";
import {
  countWords,
  escapeHtml,
  formatTimer,
  insertAtCursor,
  normalizeFr,
  renderAccentBar,
  renderCategoryBadge,
  renderEvalBreakdown,
  shuffleArray,
} from "./utils.js";
import { runPrompt, scheduleSaveProgress } from "./api.js";

export const WRITING_MODES = [
  { id: "schrijven", label: "Schrijven (29% · 45 min)", minutes: 45, strict: false },
  { id: "interactie", label: "Schriftelijke interactie (29% · 45 min)", minutes: 45, strict: false },
  { id: "examen", label: "Strikte Examensimulatie (58% · 90 min)", minutes: 90, strict: true },
];

const WRITING_CRITERIA_MAX = {
  taakvoltooiing: 4,
  woordenschat: 3,
  grammatica: 4,
  tekststructuur: 3,
  register: 2,
  layout: 2,
  spelling_uitspraak: 2,
};

function getWritingModeObj(id = App.write.mode) {
  return WRITING_MODES.find((m) => m.id === id) || WRITING_MODES[0];
}

function showWriteError(msg) {
  const el = document.getElementById("write-error");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

export function initWritingModule() {
  const wfSel = document.getElementById("write-wf-select");
  wfSel.innerHTML = App.curriculum.woordvelden
    .map((wf) => `<option value="${wf.id}">${String(wf.nummer).padStart(2, "0")} · ${escapeHtml(wf.titel_nl)}</option>`)
    .join("");
  wfSel.value = App.write.wfId;

  const doelSel = document.getElementById("write-doel-select");
  doelSel.innerHTML = App.curriculum.communicatieve_doelen
    .map((d) => `<option value="${d.id}">${escapeHtml(d.naam)}</option>`)
    .join("");
  doelSel.value = App.write.doelId;

  if (App.progress.schrijfConcept?.mode) {
    App.write.mode = App.progress.schrijfConcept.mode;
    if (App.progress.schrijfConcept.wfId) {
      App.write.wfId = App.progress.schrijfConcept.wfId;
      wfSel.value = App.write.wfId;
    }
    if (App.progress.schrijfConcept.doelId) {
      App.write.doelId = App.progress.schrijfConcept.doelId;
      doelSel.value = App.write.doelId;
    }
  }
  renderWritingModeBar();
}

export function renderWritingModeBar() {
  const bar = document.getElementById("write-mode-bar");
  bar.innerHTML = WRITING_MODES.map(
    (m) => `<button type="button" class="mode-btn${m.id === App.write.mode ? " active" : ""}" data-write-mode="${m.id}" role="tab">${escapeHtml(m.label)}</button>`
  ).join("");
  const setupRow = document.getElementById("write-setup-row");
  const isExam = App.write.mode === "examen";
  setupRow.querySelectorAll(".drill-field").forEach((f) => f.classList.toggle("hidden", isExam));
  document.getElementById("btn-write-random").classList.toggle("hidden", isExam);
  document.getElementById("btn-write-generate").textContent = isExam
    ? "✨ Start nieuwe examensimulatie (2 opdrachten)"
    : "✨ Genereer opdracht";
}

export function stopWriteTimer() {
  if (App.write.timerId) {
    clearInterval(App.write.timerId);
    App.write.timerId = null;
  }
  App.write.timerRunning = false;
}

export function startWriteTimer() {
  const c = App.progress.schrijfConcept;
  if (!c) return;
  stopWriteTimer();
  App.write.timerRunning = true;
  App.write.timerId = setInterval(() => {
    const cur = App.progress.schrijfConcept;
    if (!cur) {
      stopWriteTimer();
      return;
    }
    if (cur.timerSecondsLeft > 0) {
      cur.timerSecondsLeft -= 1;
    } else {
      cur.timerOvertime = (cur.timerOvertime || 0) + 1;
    }
    const disp = document.getElementById("write-timer-display");
    if (disp) {
      const over = cur.timerSecondsLeft <= 0;
      disp.classList.toggle("overtime", over);
      disp.textContent = over
        ? `00:00 (tijd om · +${formatTimer(cur.timerOvertime || 0)})`
        : formatTimer(cur.timerSecondsLeft);
    }
    if (cur.timerSecondsLeft % 15 === 0) scheduleSaveProgress("writing");
  }, 1000);
}

export function pickRandomWritingPair() {
  const wfs = App.curriculum.woordvelden;
  const doelen = App.curriculum.communicatieve_doelen;
  const wf = wfs[Math.floor(Math.random() * wfs.length)];
  const doel = doelen[Math.floor(Math.random() * doelen.length)];
  App.write.wfId = wf.id;
  App.write.doelId = doel.id;
  document.getElementById("write-wf-select").value = wf.id;
  document.getElementById("write-doel-select").value = doel.id;
}

async function generateWritingTasksViaPrompt(mode) {
  const doelen = App.curriculum.communicatieve_doelen;
  const wfs = App.curriculum.woordvelden;

  if (mode === "examen") {
    const shuffledWf = shuffleArray(wfs);
    const shuffledDoel = shuffleArray(doelen);
    const wf1 = shuffledWf[0];
    const wf2 = shuffledWf[1];
    const d1 = shuffledDoel[0];
    const d2 = shuffledDoel[1];
    const words1 = shuffleArray(wf1.woorden).slice(0, 8).map((w) => w.fr).join(", ");
    const words2 = shuffleArray(wf2.woorden).slice(0, 8).map((w) => w.fr).join(", ");
    return runPrompt("writing.generate_exam", {
      wf1Titel: wf1.titel_nl,
      words1,
      d1Naam: d1.naam,
      d1Beschrijving: d1.beschrijving,
      wf2Titel: wf2.titel_nl,
      words2,
      d2Naam: d2.naam,
      d2Beschrijving: d2.beschrijving,
    });
  }

  const wf = wfs.find((w) => w.id === App.write.wfId) || wfs[0];
  const doel = doelen.find((d) => d.id === App.write.doelId) || doelen[0];
  const sampleWords = shuffleArray(wf.woorden).slice(0, 8).map((w) => w.fr).join(", ");
  const isInter = mode === "interactie";

  return runPrompt("writing.generate_single", {
    modeLabel: isInter ? "opdracht Schriftelijke Interactie (reageren op een bericht)" : "Schrijfopdracht",
    mode,
    wfTitelNl: wf.titel_nl,
    wfTitelFr: wf.titel_fr,
    sampleWords,
    doelNaam: doel.naam,
    doelBeschrijving: doel.beschrijving,
    tekstsoorten: doel.tekstsoorten.join(", "),
    bronInstructie: isInter
      ? `Schrijf een authentiek, kort inkomend Frans bericht (e-mail, uitnodiging of forumbericht van 55-90 woorden) in "brontekst" waarop de leerling in het Frans moet reageren.`
      : `Laat "brontekst" een lege string "".`,
  });
}

export async function generateWritingAssignment() {
  if (!canUseAi()) {
    showWriteError("Stel eerst je Gemini API-key in via Instellingen om examenopdrachten te genereren.");
    return;
  }
  const existing = App.progress.schrijfConcept;
  const hasUnfinishedDraft = existing && existing.texts?.some((t) => countWords(t) >= 15) && !existing.poging1;
  const hasMandatoryRevision = existing && existing.revising && !existing.strict && !existing.poging2;
  if (hasMandatoryRevision) {
    if (!confirm("Je zit nog in Stap 2 (Verbeteren & herschrijven). Wil je deze oefening echt afbreken zonder je tekst te verbeteren?")) {
      return;
    }
  } else if (hasUnfinishedDraft) {
    if (!confirm("Je hebt nog een niet-geëvalueerde tekst openstaan. Wil je die vervangen door een nieuwe opdracht?")) {
      return;
    }
  }

  stopWriteTimer();
  showWriteError("");
  App.write.loading = true;
  App.write.helperOpen = false;
  renderWritingModule();

  try {
    const mode = App.write.mode;
    const modeObj = getWritingModeObj(mode);
    const data = await generateWritingTasksViaPrompt(mode);
    const tasks = Array.isArray(data?.opdrachten) ? data.opdrachten : [];
    if (!tasks.length) throw new Error("Gemini gaf geen geldige opdracht terug. Probeer opnieuw.");

    const totalSec = modeObj.minutes * 60;
    App.progress.schrijfConcept = {
      id: `schr_${Date.now()}`,
      createdAt: new Date().toISOString(),
      mode,
      strict: modeObj.strict,
      wfId: App.write.wfId,
      doelId: App.write.doelId,
      tasks,
      texts: tasks.map(() => ""),
      scratchpads: tasks.map(() => ""),
      activeTaskIdx: 0,
      timerTotalSeconds: totalSec,
      timerSecondsLeft: totalSec,
      timerOvertime: 0,
      poging1: null,
      poging2: null,
      revising: false,
      archiveId: null,
    };
    scheduleSaveProgress("writing");
    startWriteTimer();
  } catch (err) {
    showWriteError(err.message);
  } finally {
    App.write.loading = false;
    renderWritingModule();
  }
}

async function evaluateSingleTask(task, text, prevEval = null) {
  const criteriaDefs = App.curriculum.examen.beoordelingscriteria;
  const criteriaLines = criteriaDefs
    .map((c) => `- ${c.id} (${c.naam}, max ${WRITING_CRITERIA_MAX[c.id] || 2}): ${c.rubric}`)
    .join("\n");

  const prevBlock = prevEval
    ? `\nDit is een VERBETERPOGING na eerdere feedback (vorige score: ${prevEval.totaalOp20}/20). Eerdere aandachtspunten: ${(prevEval.fouten || []).map((f) => f.citaat).join("; ")}. Beoordeel streng op de NIEUWE tekst (ook als die slechter is!) en benoem kort wat beter of slechter is.`
    : "";

  const res = await runPrompt("writing.evaluate", {
    taskType: task.type,
    taskTitel: task.titel,
    taskContext: task.context,
    bronBlock: task.brontekst ? `\nInkomend bericht: ${task.brontekst}` : "",
    taskRegister: task.register,
    taskRichtwoorden: task.richtwoorden,
    vereisten: (task.vereisten || []).join(" | "),
    wordCount: countWords(text),
    studentText: text.trim(),
    criteriaLines,
    prevBlock,
  });
  const rawCriteria = Array.isArray(res.criteria) ? res.criteria : [];
  const byId = new Map(rawCriteria.map((cr) => [String(cr.id || "").toLowerCase(), cr]));

  const normalizedCriteria = criteriaDefs.map((def) => {
    const max = WRITING_CRITERIA_MAX[def.id] || 2;
    const found = byId.get(def.id) || rawCriteria.find((cr) => String(cr.naam || "").toLowerCase().includes(def.naam.slice(0, 6).toLowerCase()));
    const rawScore = Number(found?.score);
    const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(max, Math.round(rawScore))) : 0;
    return {
      id: def.id,
      naam: def.naam,
      score,
      max,
      feedback: found?.feedback || "",
    };
  });

  const maxTotal = normalizedCriteria.reduce((s, cr) => s + cr.max, 0);
  const totaalOp20 = normalizedCriteria.reduce((s, cr) => s + cr.score, 0);
  const scorePct = Math.round((totaalOp20 / Math.max(1, maxTotal)) * 100);

  return {
    totaalOp20,
    scorePct,
    samenvatting: res.samenvatting || "",
    sterktes: Array.isArray(res.sterktes) ? res.sterktes : [],
    criteria: normalizedCriteria,
    fouten: Array.isArray(res.fouten) ? res.fouten : [],
  };
}

export async function evaluateWritingSubmission() {
  const c = App.progress.schrijfConcept;
  if (!c) return;
  if (!canUseAi()) {
    showWriteError("Stel eerst je Gemini API-key in via Instellingen om je tekst te laten evalueren.");
    return;
  }

  for (let i = 0; i < c.tasks.length; i++) {
    if (countWords(c.texts[i]) < 15) {
      c.activeTaskIdx = i;
      renderWritingModule();
      showWriteError(`Schrijf minstens 15 woorden bij opdracht ${i + 1} voordat je laat evalueren.`);
      return;
    }
  }

  const isRevision = Boolean(c.poging1 && c.revising);
  if (isRevision) {
    const unchangedIdx = c.texts.findIndex(
      (t, i) => normalizeFr(t) === normalizeFr(c.poging1.teksten?.[i] || "")
    );
    if (unchangedIdx >= 0) {
      c.activeTaskIdx = unchangedIdx;
      renderWritingModule();
      showWriteError("Pas eerst minstens één verbeterpunt uit de feedback aan in je tekst voordat je opnieuw laat evalueren.");
      return;
    }
  }

  stopWriteTimer();
  showWriteError("");
  App.write.evaluating = true;
  renderWritingModule();

  try {
    const taskEvals = [];
    for (let i = 0; i < c.tasks.length; i++) {
      const prev = isRevision ? c.poging1.perOpdracht[i] : null;
      const ev = await evaluateSingleTask(c.tasks[i], c.texts[i], prev);
      taskEvals.push(ev);
    }

    const avgPct = Math.round(taskEvals.reduce((s, e) => s + e.scorePct, 0) / taskEvals.length);
    const avg20 = Math.round((taskEvals.reduce((s, e) => s + e.totaalOp20, 0) / taskEvals.length) * 10) / 10;
    const attemptSnapshot = {
      datum: new Date().toISOString(),
      scorePct: avgPct,
      totaalOp20: avg20,
      teksten: [...c.texts],
      perOpdracht: taskEvals,
    };

    if (!isRevision) {
      c.poging1 = attemptSnapshot;
      const needsRevision = !c.strict && (avgPct < 85 || taskEvals.some((ev) => (ev.fouten || []).length > 0));
      c.revising = needsRevision;
      c.revisionMandatory = needsRevision;
      const archiveId = c.id || `schr_${Date.now()}`;
      c.archiveId = archiveId;
      const subLabel = c.mode === "examen"
        ? "Strikte examensimulatie (58%)"
        : c.mode === "interactie"
          ? "Schriftelijke interactie (29%)"
          : "Schrijven (29%)";
      App.progress.evaluaties.push({
        id: archiveId,
        datum: attemptSnapshot.datum,
        domein: "schrijven",
        submodus: subLabel,
        titel: c.tasks.map((t) => t.titel).join(" + "),
        scorePct: avgPct,
        totaalOp20: avg20,
        opdrachten: c.tasks,
        poging1: attemptSnapshot,
        poging2: null,
        heeftVerbetering: false,
      });
    } else {
      c.poging2 = attemptSnapshot;
      c.revising = false;
      c.revisionMandatory = false;
      const entry = App.progress.evaluaties.find((e) => e.id === c.archiveId);
      if (entry) {
        entry.poging2 = attemptSnapshot;
        entry.heeftVerbetering = true;
        entry.verbeterdPct = avgPct;
      }
    }

    scheduleSaveProgress("writing");
  } catch (err) {
    showWriteError(err.message);
  } finally {
    App.write.evaluating = false;
    renderWritingModule();
  }
}

function renderWritingHelperPanel(concept, taskIdx) {
  const scratchHtml = `
    <div>
      <h4>Kladblad ${concept.strict ? "(enkel leeg kladblad — examenmodus)" : "/ Schrijfplan"}</h4>
      <textarea id="write-scratchpad" class="scratchpad-editor" spellcheck="false" placeholder="${concept.strict ? "Kernwoorden of structuur…" : "Inleiding:\nMidden (kernpunten):\nSlot:"}">${escapeHtml(concept.scratchpads[taskIdx] || "")}</textarea>
    </div>
  `;

  if (concept.strict) {
    return `<aside class="helper-panel">${scratchHtml}</aside>`;
  }

  const sig = App.curriculum.examen.signaalwoorden || {};
  const sigLabels = {
    chronologisch: "Volgorde",
    oorzaak_reden: "Oorzaak / reden",
    gevolg_conclusie: "Gevolg / besluit",
    tegenstelling_toegeving: "Tegenstelling",
    opsomming_toelichting: "Opsomming",
    voorwaarde_doel: "Voorwaarde / doel",
  };
  const sigHtml = Object.entries(sig).map(([k, arr]) => `
    <div class="connector-group">
      <strong>${sigLabels[k] || k}:</strong>
      <div class="connector-tags">
        ${arr.map((w) => `<button type="button" class="connector-tag" data-insert-connector="${escapeHtml(w)}">${escapeHtml(w)}</button>`).join("")}
      </div>
    </div>
  `).join("");

  const critChecklist = App.curriculum.examen.beoordelingscriteria
    .map((c) => `<li><strong>${escapeHtml(c.naam)}:</strong> ${escapeHtml(c.rubric)}</li>`)
    .join("");

  return `
    <aside class="helper-panel">
      ${scratchHtml}
      <div>
        <h4>Signaalwoorden (klik om in te voegen)</h4>
        ${sigHtml}
      </div>
      <div>
        <h4>Nalees-checklist (7 criteria)</h4>
        <ul class="req-list" style="font-size:0.8rem;color:var(--muted);">${critChecklist}</ul>
      </div>
    </aside>
  `;
}

function renderWritingArchive() {
  const wrap = document.getElementById("write-archive");
  const countEl = document.getElementById("write-archive-count");
  const items = App.progress.evaluaties.filter((e) => e.domein === "schrijven").reverse();

  countEl.textContent = `${items.length} opgeslagen schrijfopdracht(en) — uitklapbaar met volledige tekst en 7-criteria feedback`;
  if (!items.length) {
    wrap.innerHTML = `<div class="card muted">Nog geen ingediende schrijfopdrachten. Genereer bovenaan je eerste opdracht!</div>`;
    return;
  }

  wrap.innerHTML = `<div class="archive-list">${items.map((item) => {
    const isOpen = App.write.openArchiveId === item.id;
    const catHtml = item.poging2
      ? `${renderCategoryBadge(item.poging1.scorePct)} → ${renderCategoryBadge(item.poging2.scorePct)}`
      : renderCategoryBadge(item.scorePct);

    const bodyTasks = (item.opdrachten || []).map((t, i) => {
      const p1Text = item.poging1?.teksten?.[i] || "";
      const p1Eval = item.poging1?.perOpdracht?.[i];
      const p2Text = item.poging2?.teksten?.[i] || "";
      const p2Eval = item.poging2?.perOpdracht?.[i];
      return `
        <div style="margin-top:0.9rem;">
          <h4 style="margin:0 0 0.35rem;">${item.opdrachten.length > 1 ? `Opdracht ${i + 1}: ` : ""}${escapeHtml(t.titel)}</h4>
          <p class="muted" style="margin:0 0 0.45rem;">${escapeHtml(t.context)}</p>
          ${t.brontekst ? `<div class="source-message"><span class="source-message-label">Inkomend bericht</span>${escapeHtml(t.brontekst)}</div>` : ""}
          <strong>Poging 1 ${p1Eval ? renderCategoryBadge(p1Eval.scorePct) : ""}</strong>
          <div class="archive-text-box">${escapeHtml(p1Text)}</div>
          ${p1Eval ? renderEvalBreakdown(p1Eval, null, "Poging 1") : ""}
          ${p2Eval ? `
            <div style="margin-top:0.85rem;">
              <strong>Verbeterpoging ${renderCategoryBadge(p2Eval.scorePct)}</strong>
              <div class="archive-text-box">${escapeHtml(p2Text)}</div>
              ${renderEvalBreakdown(p2Eval, p1Eval, "Verbeterpoging")}
            </div>
          ` : ""}
        </div>
      `;
    }).join('<hr class="divider" />');

    return `
      <details class="archive-item" data-archive-id="${escapeHtml(item.id)}"${isOpen ? " open" : ""}>
        <summary class="archive-summary">
          <div>
            <strong>${escapeHtml(item.titel)}</strong>
            <div class="muted">${new Date(item.datum).toLocaleDateString("nl-BE")} · ${escapeHtml(item.submodus || "Schrijven")}</div>
          </div>
          <div class="btn-row" style="gap:0.35rem;">${catHtml}</div>
        </summary>
        <div class="archive-body">${bodyTasks}</div>
      </details>
    `;
  }).join("")}</div>`;
}

export function renderWritingModule() {
  if (!App.curriculum) return;
  renderWritingModeBar();
  renderWritingArchive();

  const ws = document.getElementById("write-workspace");
  if (App.write.loading) {
    ws.innerHTML = `<div class="card empty-module"><p class="muted">✨ Realistische B1-examenopdracht wordt gegenereerd…</p></div>`;
    return;
  }

  const c = App.progress.schrijfConcept;
  if (!c || !c.tasks?.length) {
    ws.innerHTML = `
      <div class="card empty-module">
        <h3>Klaar om te schrijven?</h3>
        <p class="muted">Kies bovenaan een schrijfmodus (Schrijven, Schriftelijke interactie of Strikte Examensimulatie) en klik op <strong>Genereer opdracht</strong>. Je concept wordt tijdens het typen automatisch op de server bewaard.</p>
      </div>
    `;
    return;
  }

  const idx = Math.min(c.activeTaskIdx || 0, c.tasks.length - 1);
  const task = c.tasks[idx];
  const text = c.texts[idx] || "";
  const wc = countWords(text);
  const over = c.timerSecondsLeft <= 0;
  const tools = App.curriculum.examen.hulpmiddelen || [];
  const showHelper = c.strict || App.write.helperOpen;
  const activeEvalAttempt = c.poging2 || c.poging1;
  const showEditor = !activeEvalAttempt || c.revising;

  const taskTabsHtml = c.tasks.length > 1
    ? `<div class="write-task-tabs">${c.tasks.map((t, i) => `
        <button type="button" class="mode-btn${i === idx ? " active" : ""}" data-write-task-idx="${i}">
          Opdracht ${i + 1}: ${t.type === "interactie" ? "Interactie" : "Schrijven"} (${countWords(c.texts[i])} w.)
        </button>
      `).join("")}</div>`
    : "";

  const topbarHtml = `
    <div class="write-topbar">
      <div class="timer-box">
        <span id="write-timer-display" class="timer-display${over ? " overtime" : ""}">
          ${over ? `00:00 (tijd om · +${formatTimer(c.timerOvertime || 0)})` : formatTimer(c.timerSecondsLeft)}
        </span>
        <button type="button" class="btn btn-secondary btn-sm" data-write-action="toggle-timer">
          ${App.write.timerRunning ? "Pauzeer" : "Start timer"}
        </button>
        <button type="button" class="btn btn-secondary btn-sm" data-write-action="reset-timer">Reset</button>
        <span class="muted" style="font-size:0.78rem;">(indicatief)</span>
      </div>
      <div class="btn-row">
        ${c.strict
          ? `<span class="exam-strict-badge">Strikte examenmodus · geen oefenhulp</span>`
          : `<button type="button" class="btn btn-secondary btn-sm" data-write-action="toggle-helper">${App.write.helperOpen ? "Verberg oefenhulp" : "Oefenhulp (kladblad & signaalwoorden)"}</button>`
        }
        ${tools.map((tl) => `<a class="btn btn-secondary btn-sm tool-link" href="${escapeHtml(tl.url)}" target="_blank" rel="noopener noreferrer">📖 ${escapeHtml(tl.naam)} ↗</a>`).join("")}
      </div>
    </div>
  `;

  const promptCardHtml = `
    <div class="prompt-card">
      <div class="prompt-meta">
        <span class="weight-pill">${task.type === "interactie" ? "Schriftelijke interactie (29%)" : "Schrijven (29%)"}</span>
        ${task.thema ? `<span class="chip chip-sm">${escapeHtml(task.thema)}</span>` : ""}
        ${task.register ? `<span class="chip chip-sm">Register: ${escapeHtml(task.register)}</span>` : ""}
        ${task.richtwoorden ? `<span class="chip chip-sm">Richtlengte: ${escapeHtml(task.richtwoorden)} woorden</span>` : ""}
      </div>
      <h3>${escapeHtml(task.titel)}</h3>
      <p style="margin:0 0 0.5rem;">${escapeHtml(task.context)}</p>
      ${task.ontvanger ? `<div class="muted"><strong>Ontvanger:</strong> ${escapeHtml(task.ontvanger)}</div>` : ""}
      ${task.brontekst ? `<div class="source-message"><span class="source-message-label">Inkomend bericht (om op te reageren)</span>${escapeHtml(task.brontekst)}</div>` : ""}
      ${task.vereisten?.length ? `<ul class="req-list">${task.vereisten.map((v) => `<li>${escapeHtml(v)}</li>`).join("")}</ul>` : ""}
    </div>
  `;

  const stepperHtml = !c.strict
    ? (() => {
        const step = !c.poging1 ? 1 : c.revising ? 2 : 3;
        return `
          <div class="write-stepper" aria-label="Voortgang schrijfopdracht">
            <span class="step-pill ${step > 1 ? "done" : "active"}">${step > 1 ? "✓ " : ""}1. Eerste versie schrijven</span>
            <span class="step-sep">→</span>
            <span class="step-pill ${step === 2 ? "active" : step > 2 ? "done" : ""}">${step > 2 ? "✓ " : ""}2. Verbeteren &amp; herschrijven</span>
            <span class="step-sep">→</span>
            <span class="step-pill ${step === 3 ? "done" : ""}">${step === 3 ? "✓ " : ""}3. Afgerond</span>
          </div>
        `;
      })()
    : "";

  const revisionGuideHtml = c.revising && c.poging1?.perOpdracht?.[idx]
    ? (() => {
        const p1 = c.poging1.perOpdracht[idx];
        const fouten = p1.fouten || [];
        return `
          <div class="card" style="margin-bottom:1rem;border-color:#f59e0b;background:var(--warn-soft);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.45rem;">
              <strong>✏️ Stap 2: Verbeter je tekst op basis van de feedback</strong>
              ${renderCategoryBadge(p1.scorePct)}
            </div>
            <p class="muted" style="margin:0 0 0.55rem;color:#78350f;">Los de onderstaande aandachtspunten zelf op in je tekst hieronder en dien je verbeterde versie in om de oefening af te ronden.</p>
            ${fouten.length ? `<div class="mistakes-list" style="margin-bottom:0;">
              ${fouten.map((f) => `
                <div class="mistake-item" style="background:#fff;">
                  <span class="mistake-quote">${escapeHtml(f.citaat)}</span> — ${escapeHtml(f.uitleg)}
                  ${f.tip ? ` <span class="muted">(Tip: ${escapeHtml(f.tip)})</span>` : ""}
                </div>
              `).join("")}
            </div>` : `<p class="muted" style="margin:0;">Verfijn je zinsbouw, woordenschat of structuur op basis van de 7-criteria feedback hieronder.</p>`}
          </div>
        `;
      })()
    : "";

  const editorBlockHtml = showEditor
    ? `
      <div class="card">
        <label for="write-editor" style="display:block;font-weight:700;font-size:0.9rem;margin-bottom:0.45rem;">
          ${c.revising ? "Verbeterde Franse tekst (Stap 2)" : "Jouw Franse tekst"} <span class="muted" style="font-weight:400;">(spellingcontrole uitgeschakeld zoals op examen)</span>
        </label>
        <textarea id="write-editor" class="write-editor" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" placeholder="Schrijf hier je Franse tekst…">${escapeHtml(text)}</textarea>
        ${renderAccentBar("write-editor")}
        <div class="editor-footer">
          <span id="write-word-count" class="word-counter${wc >= 110 ? " in-range" : ""}">
            ${wc} woorden${task.richtwoorden ? ` (richtlijn: ${escapeHtml(task.richtwoorden)})` : ""}
          </span>
          <div class="btn-row">
            ${c.revising && !c.revisionMandatory ? `<button type="button" class="btn btn-secondary" data-write-action="cancel-revise">Annuleer verbeteren</button>` : ""}
            <button type="button" class="btn btn-primary" data-write-action="evaluate" ${App.write.evaluating ? "disabled" : ""}>
              ${App.write.evaluating ? "Evalueren met 7 criteria…" : c.revising ? "✓ Dien verbeterde tekst in" : c.tasks.length > 1 ? "Evalueer beide opdrachten" : "Evalueer tekst (Stap 1)"}
            </button>
          </div>
        </div>
      </div>
    `
    : `
      <div class="card">
        <div class="stage-toolbar" style="margin-bottom:0.5rem;">
          <strong>${c.poging2 ? "✓ Afgeronde verbeterde tekst" : "Ingediende tekst"} (${wc} woorden)</strong>
          <div class="btn-row">
            ${!c.poging2 && c.strict ? `<button type="button" class="btn btn-secondary btn-sm" data-write-action="start-revise">✏️ Nabespreken &amp; verbeteren</button>` : ""}
            <button type="button" class="btn btn-primary btn-sm" data-write-action="clear-concept">✨ Nieuwe opdracht</button>
          </div>
        </div>
        <div class="archive-text-box" style="margin:0;">${escapeHtml(text)}</div>
      </div>
    `;

  let evalBlockHtml = "";
  if (activeEvalAttempt) {
    const curTaskEval = activeEvalAttempt.perOpdracht?.[idx];
    const prevTaskEval = c.poging2 ? c.poging1?.perOpdracht?.[idx] : null;
    if (curTaskEval) {
      evalBlockHtml = renderEvalBreakdown(curTaskEval, prevTaskEval, c.poging2 ? "Verbeterpoging" : "Poging 1");
    }
  }

  ws.innerHTML = `
    ${stepperHtml}
    ${topbarHtml}
    ${taskTabsHtml}
    <div class="write-grid${showHelper ? " with-helper" : ""}">
      <div>
        ${promptCardHtml}
        ${revisionGuideHtml}
        ${editorBlockHtml}
        ${evalBlockHtml}
      </div>
      ${showHelper ? renderWritingHelperPanel(c, idx) : ""}
    </div>
  `;
}

export function handleWritingWorkspaceClick(e) {
  const c = App.progress.schrijfConcept;
  const accBtn = e.target.closest("[data-accent]");
  if (accBtn) {
    const el = document.getElementById(accBtn.dataset.accentTarget);
    insertAtCursor(el, accBtn.dataset.accent);
    if (el && el.id === "write-editor" && c) {
      c.texts[c.activeTaskIdx || 0] = el.value;
      scheduleSaveProgress("writing");
    }
    return;
  }

  const connBtn = e.target.closest("[data-insert-connector]");
  if (connBtn && c) {
    const el = document.getElementById("write-editor");
    if (el) {
      insertAtCursor(el, `${connBtn.dataset.insertConnector} `);
      c.texts[c.activeTaskIdx || 0] = el.value;
      const wcEl = document.getElementById("write-word-count");
      if (wcEl) wcEl.textContent = `${countWords(el.value)} woorden`;
      scheduleSaveProgress("writing");
    }
    return;
  }

  const taskBtn = e.target.closest("[data-write-task-idx]");
  if (taskBtn && c) {
    c.activeTaskIdx = Number(taskBtn.dataset.writeTaskIdx);
    renderWritingModule();
    return;
  }

  const actBtn = e.target.closest("[data-write-action]");
  if (!actBtn || !c) return;
  const act = actBtn.dataset.writeAction;
  if (act === "toggle-timer") {
    if (App.write.timerRunning) stopWriteTimer();
    else startWriteTimer();
    renderWritingModule();
  } else if (act === "reset-timer") {
    stopWriteTimer();
    c.timerSecondsLeft = c.timerTotalSeconds;
    c.timerOvertime = 0;
    scheduleSaveProgress("writing");
    renderWritingModule();
  } else if (act === "toggle-helper") {
    App.write.helperOpen = !App.write.helperOpen;
    renderWritingModule();
  } else if (act === "evaluate") {
    evaluateWritingSubmission();
  } else if (act === "start-revise") {
    c.revising = true;
    renderWritingModule();
  } else if (act === "cancel-revise") {
    c.revising = false;
    renderWritingModule();
  } else if (act === "clear-concept") {
    stopWriteTimer();
    App.progress.schrijfConcept = null;
    scheduleSaveProgress("writing");
    renderWritingModule();
  }
}
