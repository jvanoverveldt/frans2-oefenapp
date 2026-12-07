import { App, STATUS_LABELS } from "./state.js";
import {
  computeExamWeightedProgress,
  computeGrMetrics,
  computeWfMetrics,
  escapeHtml,
  getDomainStats,
  getReactionDrillStats,
  renderBarLegend,
  renderCategoryBadge,
  renderStackedBar,
  scoreToCategory,
} from "./utils.js";

export function renderDashboard() {
  if (!App.curriculum || !App.progress) return;
  const wfList = App.curriculum.woordvelden;
  const grAll = App.curriculum.grammatica.flatMap((p) => p.onderdelen);

  const wfStats = wfList.map((wf) => ({ wf, m: computeWfMetrics(wf) }));
  const wfMastered = wfStats.filter((x) => x.m.status === "beheerst").length;
  const totalWords = wfStats.reduce((s, x) => s + x.m.total, 0);
  const totalWordsMastered = wfStats.reduce((s, x) => s + x.m.mastered, 0);
  const totalWordsInProgress = wfStats.reduce((s, x) => s + x.m.inProgress, 0);
  const totalWordsDue = wfStats.reduce((s, x) => s + x.m.due, 0);
  const wfBarMastered = Math.round((totalWordsMastered / Math.max(1, totalWords)) * 100);
  const wfBarProgress = Math.round((totalWordsInProgress / Math.max(1, totalWords)) * 100);

  const grStats = grAll.map((g) => computeGrMetrics(g.id));
  const grMastered = grStats.filter((m) => m.status === "beheerst").length;
  const grPracticing = grStats.filter((m) => m.status === "oefenen").length;
  const grBarMastered = Math.round((grMastered / Math.max(1, grAll.length)) * 100);
  const grBarProgress = Math.round((grPracticing / Math.max(1, grAll.length)) * 100);

  const rd = getReactionDrillStats();
  const rdFooter = rd.sessions
    ? `Laatste reeks: <strong>${scoreToCategory(rd.lastScore).label}</strong> · Gem.: <strong>${scoreToCategory(rd.avgScore).label}</strong>`
    : "Luister & reageer vlot in 1 zin (tu/vous)";

  document.getElementById("dashboard-base-cards").innerHTML = `
    <div class="exam-card">
      <div class="exam-card-top">
        <h3>Woordenschat (23 woordvelden)</h3>
        <span class="weight-pill">${totalWords} woorden</span>
      </div>
      ${renderStackedBar(wfBarMastered, wfBarProgress)}
      ${renderBarLegend(`Beheerst: ${totalWordsMastered} (${wfMastered}/23 velden)`, `Op weg: ${totalWordsInProgress}`)}
      <div class="exam-footer">
        <span class="muted">${totalWordsDue > 0 ? `↻ ${totalWordsDue} klaar voor herhaling` : "3× foutloos NL → FR = Beheerst"}</span>
        <button class="btn btn-primary btn-sm" type="button" data-goto-tab="vocab">Naar Woordenschat →</button>
      </div>
    </div>
    <div class="exam-card">
      <div class="exam-card-top">
        <h3>Grammatica (4 pijlers)</h3>
        <span class="weight-pill">${grAll.length} onderdelen</span>
      </div>
      ${renderStackedBar(grBarMastered, grBarProgress)}
      ${renderBarLegend(`Beheerst: ${grMastered}/${grAll.length}`, `Op weg: ${grPracticing}/${grAll.length}`)}
      <div class="exam-footer">
        <span class="muted">2 dagen niveau Goed = Beheerst</span>
        <button class="btn btn-primary btn-sm" type="button" data-goto-tab="grammar">Naar Grammatica →</button>
      </div>
    </div>
    <div class="exam-card">
      <div class="exam-card-top">
        <h3>Reactiedrill (1 zin)</h3>
        <span class="weight-pill">${rd.sessions} ${rd.sessions === 1 ? "reeks" : "reeksen"} · ${rd.totalItems} zinnen</span>
      </div>
      ${renderStackedBar(rd.goodPct, rd.repeatedPct)}
      ${renderBarLegend(`Meteen Goed: ${rd.firstTryGood}/${rd.totalItems}`, `Herhaald: ${rd.repeatedCount}`)}
      <div class="exam-footer">
        <span class="muted">${rdFooter}</span>
        <button class="btn btn-primary btn-sm" type="button" data-goto-tab="spreken" data-goto-speak-mode="reactiedrill">Naar Reactiedrill →</button>
      </div>
    </div>
  `;

  const examProg = computeExamWeightedProgress();
  document.getElementById("dashboard-exam-overall").innerHTML = `
    <div class="stage-toolbar" style="margin-bottom:0.35rem;">
      <div>
        <strong>Algemene examenvoorbereiding</strong>
        <span class="muted"> (gewogen: Schrijven 58% · Gesprek 30% · Monoloog 8%)</span>
      </div>
      <span class="score-badge">${examProg.masteredPct}% beheerst${examProg.inProgressPct ? ` · ${examProg.inProgressPct}% op weg` : ""}</span>
    </div>
    ${renderStackedBar(examProg.masteredPct, examProg.inProgressPct)}
    ${renderBarLegend(`Beheerst (3× Goed): ${examProg.masteredPct}%`, `Op weg (top-3 scores): ${examProg.inProgressPct}%`)}
  `;

  const w = App.curriculum.examen.weging;
  const domains = [
    { key: "schrijven", title: "Schrijven & Interactie", weight: `${w.schrijven}%`, desc: "29% schrijven + 29% schriftelijke interactie · 90 min (2 opdrachten)", tab: "schrijven" },
    { key: "gesprek", title: "Mondeling Gesprek", weight: `${w.gesprek}%`, desc: "15 min voorbereiding (kladblad) + 10 min examengesprek", tab: "spreken", speakMode: "gesprek_oefen" },
    { key: "monoloog", title: "Spreken — Monoloog", weight: `${w.monoloog}%`, desc: "Thuisopdracht · voorbereiding + Franse monoloog", tab: "spreken", speakMode: "monoloog" },
  ];

  document.getElementById("dashboard-exam-cards").innerHTML = domains.map((d) => {
    const st = getDomainStats(d.key);
    const scoreLine = st.count
      ? `Laatste: <strong>${scoreToCategory(st.lastScore).label}</strong> · Gem.: <strong>${scoreToCategory(st.avgScore).label}</strong> (${st.count}× geoefend)`
      : "Nog niet geoefend";
    return `
      <div class="exam-card">
        <div class="exam-card-top">
          <h3>${d.title}</h3>
          <span class="weight-pill">${d.weight}</span>
        </div>
        <div class="exam-meta">${d.desc}</div>
        ${renderStackedBar(st.masteredPct, st.inProgressPct, true)}
        <div class="wf-progress-meta">
          <span><strong>${Math.min(3, st.goodCount)} / 3</strong> keer niveau Goed</span>
          <span>${scoreLine}</span>
        </div>
        <div class="exam-footer">
          <span class="status-pill status-${st.status}">${STATUS_LABELS[st.status]}</span>
          <button class="btn btn-secondary btn-sm" type="button" data-goto-tab="${d.tab}" ${d.speakMode ? `data-goto-speak-mode="${d.speakMode}"` : ""}>Oefen →</button>
        </div>
      </div>
    `;
  }).join("");

  const historyEl = document.getElementById("dashboard-history");
  const recent = [...App.progress.evaluaties].reverse().slice(0, 8);
  if (!recent.length) {
    historyEl.innerHTML = `<p class="muted" style="margin:0;">Nog geen AI-evaluaties opgeslagen. Zodra je schrijf- of spreekopdrachten maakt, verschijnen je evaluaties hier automatisch.</p>`;
  } else {
    historyEl.innerHTML = `<div class="history-list">${recent.map((e) => {
      const catBadge = e.poging2
        ? `${renderCategoryBadge(e.poging1.scorePct)} → ${renderCategoryBadge(e.poging2.scorePct)}`
        : renderCategoryBadge(e.scorePct);
      const clickable = e.id && (e.domein === "schrijven" || e.domein === "monoloog" || e.domein === "gesprek" || e.domein === "reactiedrill");
      return `
      <div class="history-row${clickable ? " clickable" : ""}" ${clickable ? `data-open-eval="${escapeHtml(e.id)}" data-open-eval-domain="${escapeHtml(e.domein)}"` : ""}>
        <div>
          <strong>${escapeHtml(e.titel || e.domein)}</strong>
          <div class="muted">${new Date(e.datum).toLocaleDateString("nl-BE")} · ${escapeHtml(e.submodus || e.domein)}${e.heeftVerbetering ? " · inclusief verbeterpoging" : ""}</div>
        </div>
        <div class="btn-row" style="gap:0.35rem;">${catBadge}</div>
      </div>
    `;
    }).join("")}</div>`;
  }
}
