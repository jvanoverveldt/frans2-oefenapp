import { App, canUseAi } from "./state.js";
import { escapeHtml, formatTimer, renderCategoryBadge, scoreToCategory, shuffleArray } from "./utils.js";
import { runPrompt, scheduleSaveProgress } from "./api.js";
import { speakExaminer } from "./tts.js";
import { stopAudioRecording, stopSpeakTimer } from "./audio.js";
import { renderDashboard } from "./dashboard.js";

const reactionHooks = {
  onRender: () => {},
  onError: () => {},
};

export function setReactionCallbacks(hooks = {}) {
  Object.assign(reactionHooks, hooks);
}

export function getAllReactionSets() {
  const custom = (App.progress?.customReactionSets || []).map((s) => ({ ...s, builtin: false }));
  const builtin = (App.builtinReactionSets || []).map((s) => ({ ...s, builtin: true }));
  return [...custom, ...builtin];
}

export function getSelectedReactionSet() {
  if (!App.speak.rdSource || App.speak.rdSource === "__free") return null;
  return getAllReactionSets().find((s) => s.id === App.speak.rdSource) || null;
}

export function getSharedDrillPattern(rd) {
  if (!rd) return null;
  const rule = String(rd.patternRule || "").trim();
  if (rule) {
    return { title: rd.wfLabel || "Doelpatroon", rule };
  }
  const items = Array.isArray(rd.items) ? rd.items : [];
  if (items.length > 1) {
    const ctxs = items.map((it) => String(it?.context_nl || "").trim());
    if (ctxs[0] && ctxs.every((c) => c === ctxs[0])) {
      return { title: rd.wfLabel || "Doelpatroon", rule: ctxs[0] };
    }
  }
  return null;
}

export function populateReactionSourceSelect() {
  const sel = document.getElementById("speak-rd-source-select");
  if (!sel) return;
  const custom = App.progress?.customReactionSets || [];
  const builtin = App.builtinReactionSets || [];
  let html = `<option value="__free">Vrije B1-reactiedrill (AI)</option>`;
  if (custom.length) {
    html += `<optgroup label="📚 Mijn eigen voorbeeldreeksen">${custom
      .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.naam)} (${(s.items || []).length})</option>`)
      .join("")}</optgroup>`;
  }
  if (builtin.length) {
    html += `<optgroup label="🏠 Ingebouwde voorbeeldsets (Habiter)">${builtin
      .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.naam)} (${(s.items || []).length})</option>`)
      .join("")}</optgroup>`;
  }
  sel.innerHTML = html;
  const valid = App.speak.rdSource === "__free" || getAllReactionSets().some((s) => s.id === App.speak.rdSource);
  if (!valid) App.speak.rdSource = "__free";
  sel.value = App.speak.rdSource;
}

function chunkTeacherText(raw, maxLen = 3400) {
  const lines = String(raw || "").split(/\r?\n/);
  const chunks = [];
  let buf = "";
  for (const line of lines) {
    if (buf.length + line.length + 1 > maxLen && buf.trim()) {
      chunks.push(buf.trim());
      buf = line;
    } else {
      buf = buf ? `${buf}\n${line}` : line;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

export async function importReactionSetsFromText() {
  if (!canUseAi()) {
    reactionHooks.onError("Stel eerst je Gemini API-key in via Instellingen om ruwe tekst automatisch op te splitsen (of gebruik 'Manueel toevoegen' zonder AI).");
    return;
  }
  const rawEl = document.getElementById("rd-import-raw");
  const labelEl = document.getElementById("rd-import-label");
  const raw = (rawEl ? rawEl.value : App.speak.rdImportRaw || "").trim();
  const label = (labelEl ? labelEl.value : App.speak.rdImportLabel || "").trim();
  App.speak.rdImportRaw = raw;
  App.speak.rdImportLabel = label;

  if (raw.length < 20) {
    reactionHooks.onError("Plak eerst een stuk voorbeeldtekst met minstens een paar vragen en antwoorden.");
    return;
  }

  reactionHooks.onError("");
  App.speak.rdImporting = true;
  App.speak.rdImportPreview = null;
  reactionHooks.onRender();

  try {
    const chunks = chunkTeacherText(raw, 3400);
    const mergedByKey = new Map();

    for (let ci = 0; ci < chunks.length; ci++) {
      const res = await runPrompt("reaction.import_split", {
        labelInstruction: label
          ? `Overkoepelend thema/label van de leerkracht: "${label}". Gebruik dit als voorvoegsel in elke reeksnaam (bv. "${label} — ...").`
          : `Geef elke reeks een duidelijke korte titel (bv. "Thema — Patroon").`,
        chunkIndex: ci + 1,
        chunkTotal: chunks.length,
        chunkText: chunks[ci],
      });
      const list = Array.isArray(res?.reeksen) ? res.reeksen : [];
      for (const s of list) {
        const cleanItems = (Array.isArray(s.items) ? s.items : [])
          .map((it) => ({
            prompt_fr: String(it.prompt_fr || "").trim(),
            model_fr: String(it.model_fr || "").trim(),
            context_nl: String(it.context_nl || s.instructie_nl || "Reageer volgens het patroon.").trim(),
            register: String(it.register || "").toLowerCase().includes("vous") ? "vous" : "tu",
          }))
          .filter((it) => it.prompt_fr && it.model_fr);
        if (!cleanItems.length) continue;

        const naam = String(s.naam || `${label || "Eigen reeks"} — Patroon`).trim();
        const key = naam.toLowerCase();
        if (mergedByKey.has(key)) {
          mergedByKey.get(key).items.push(...cleanItems);
        } else {
          mergedByKey.set(key, {
            naam,
            instructie_nl: String(s.instructie_nl || "Reageer vlot in 1 zin volgens het gevraagde patroon.").trim(),
            register: ["tu", "vous", "mix"].includes(String(s.register || "").toLowerCase())
              ? String(s.register).toLowerCase()
              : "mix",
            items: cleanItems,
            selected: true,
          });
        }
      }
    }

    const detected = [...mergedByKey.values()];
    if (!detected.length) {
      throw new Error("Geen duidelijke oefenparen herkend in de tekst. Controleer of er zowel vragen/zinnen als voorbeeldantwoorden in staan.");
    }
    App.speak.rdImportPreview = detected;
  } catch (err) {
    reactionHooks.onError(err.message);
  } finally {
    App.speak.rdImporting = false;
    reactionHooks.onRender();
  }
}

export function saveImportedReactionSets() {
  const preview = App.speak.rdImportPreview;
  if (!Array.isArray(preview) || !preview.length) return;
  const chosen = preview.filter((s) => s.selected && s.items?.length);
  if (!chosen.length) {
    reactionHooks.onError("Vink minstens 1 reeks aan om op te slaan.");
    return;
  }
  const now = Date.now();
  const saved = chosen.map((s, idx) => ({
    id: `cust_rd_${now}_${idx}`,
    naam: s.naam.trim() || `Eigen reeks ${idx + 1}`,
    categorie: "Eigen voorbeeldset",
    instructie_nl: s.instructie_nl.trim() || "Reageer vlot in 1 Franse zin volgens het patroon.",
    register: s.register || "mix",
    builtin: false,
    items: s.items,
  }));

  App.progress.customReactionSets = [...saved, ...(App.progress.customReactionSets || [])];
  App.speak.rdImportPreview = null;
  App.speak.rdImportRaw = "";
  App.speak.rdImportLabel = "";
  App.speak.rdSource = saved[0].id;
  App.speak.rdUsage = "exact";
  scheduleSaveProgress("shared:custom_reaction_sets");
  populateReactionSourceSelect();
  reactionHooks.onRender();
}

export function saveManualReactionSet() {
  const titleEl = document.getElementById("rd-manual-title");
  const instrEl = document.getElementById("rd-manual-instr");
  const linesEl = document.getElementById("rd-manual-lines");
  const naam = (titleEl?.value || "").trim();
  const instructie_nl = (instrEl?.value || "").trim() || "Reageer vlot in 1 Franse zin volgens het voorbeeld.";
  const rawLines = (linesEl?.value || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  if (!naam) {
    reactionHooks.onError("Geef eerst een titel op voor je oefenreeks.");
    return;
  }
  const items = [];
  for (const line of rawLines) {
    const parts = line.split(/\s*(?:\|\||=>|->|\t)\s*/);
    if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) {
      const prompt_fr = parts[0].trim();
      const model_fr = parts[1].trim();
      const isVous = /\b(vous|votre|vos)\b/i.test(prompt_fr);
      items.push({
        prompt_fr,
        model_fr,
        context_nl: instructie_nl,
        register: isVous ? "vous" : "tu",
      });
    }
  }
  if (!items.length) {
    reactionHooks.onError("Zet per regel één oefening in de vorm: Franse vraag || Modelantwoord (of met ->).");
    return;
  }

  const newSet = {
    id: `cust_rd_${Date.now()}`,
    naam,
    categorie: "Eigen voorbeeldset",
    instructie_nl,
    register: "mix",
    builtin: false,
    items,
  };
  App.progress.customReactionSets = [newSet, ...(App.progress.customReactionSets || [])];
  App.speak.rdSource = newSet.id;
  App.speak.rdUsage = "exact";
  App.speak.rdManualOpen = false;
  reactionHooks.onError("");
  scheduleSaveProgress("shared:custom_reaction_sets");
  populateReactionSourceSelect();
  reactionHooks.onRender();
}

export function deleteCustomReactionSet(setId) {
  if (!confirm("Deze eigen voorbeeldreeks verwijderen?")) return;
  App.progress.customReactionSets = (App.progress.customReactionSets || []).filter((s) => s.id !== setId);
  if (App.speak.rdSource === setId) App.speak.rdSource = "__free";
  scheduleSaveProgress("shared:custom_reaction_sets");
  populateReactionSourceSelect();
  reactionHooks.onRender();
}

export function startExactReactionSet(setObj) {
  stopSpeakTimer();
  stopAudioRecording();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  reactionHooks.onError("");

  const pool = shuffleArray(setObj.items || []);
  if (!pool.length) {
    reactionHooks.onError("Deze reeks bevat geen oefenzinnen.");
    return;
  }
  const desired = App.speak.rdCount === "all" ? pool.length : Math.min(pool.length, Number(App.speak.rdCount) || 5);
  const picked = pool.slice(0, desired);

  const items = picked.map((q) => ({
    prompt_fr: String(q.prompt_fr || "").trim(),
    expected_fr: String(q.model_fr || "").trim(),
    pattern_rule: setObj.instructie_nl || "",
    context_nl: String(q.context_nl || setObj.instructie_nl || "Reageer vlot in 1 Franse zin.").trim(),
    doel_nl: setObj.naam,
    register: String(q.register || "").toLowerCase().includes("vous") ? "vous" : "tu",
    starters: [],
    textRevealed: false,
    startersOpen: false,
    attempt1: null,
    attempt2: null,
    uptakeTries: 0,
    completed: false,
  }));

  App.speak.rdManagerOpen = false;
  App.speak.reaction = {
    id: `rd_${Date.now()}`,
    wfLabel: setObj.naam,
    doelLabel: "Exacte voorbeeldreeks",
    patternRule: setObj.instructie_nl || "",
    sourceMode: "exact",
    registerPref: setObj.register || "mix",
    count: items.length,
    items,
    idx: 0,
    prevFeedback: null,
    lastInputMode: null,
    finished: false,
    saved: false,
  };

  reactionHooks.onRender();
  if (App.speak.ttsEnabled) speakExaminer(items[0].prompt_fr);
}

export async function generateReactionDrill() {
  const selectedSet = getSelectedReactionSet();
  if (selectedSet && App.speak.rdUsage === "exact") {
    startExactReactionSet(selectedSet);
    return;
  }

  if (!canUseAi()) {
    reactionHooks.onError("Stel eerst je Gemini API-key in via Instellingen.");
    return;
  }
  stopSpeakTimer();
  stopAudioRecording();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  reactionHooks.onError("");
  App.speak.rdManagerOpen = false;
  App.speak.loading = true;
  reactionHooks.onRender();

  try {
    const wfs = App.curriculum.woordvelden;
    const doelen = App.curriculum.communicatieve_doelen;
    const rawCount = Number(App.speak.rdCount);
    const count = rawCount === 10 ? 10 : rawCount === 8 ? 8 : 5;
    const reg = App.speak.rdRegister || "mix";

    let themaSpec = "";
    let wfLabel = "Slimme mix";
    if (App.speak.wfId === "__mix") {
      const picked = shuffleArray(wfs).slice(0, Math.min(5, count));
      themaSpec = `Varieer over deze alledaagse thema's: ${picked.map((w) => w.titel_nl).join(", ")}.`;
    } else {
      const wf = wfs.find((w) => w.id === App.speak.wfId) || wfs[0];
      wfLabel = wf.titel_nl;
      const sample = shuffleArray(wf.woorden).slice(0, 10).map((w) => w.fr).join(", ");
      themaSpec = `Thema: ${wf.titel_nl} (${wf.titel_fr}). Gebruik actief woordenschat uit dit thema, bv.: ${sample}.`;
    }

    const regSpec =
      reg === "tu"
        ? `Gebruik uitsluitend het informele register ("tu").`
        : reg === "vous"
          ? `Gebruik uitsluitend het formele register ("vous").`
          : `Wissel duidelijk af tussen informeel ("tu") en formeel ("vous") register.`;

    let res = null;
    let doelLabel = "Mix van doelen";
    let patternRule = "";

    if (selectedSet && App.speak.rdUsage === "template") {
      doelLabel = `${selectedSet.naam} (variant)`;
      patternRule = selectedSet.instructie_nl || "";
      const samplePairs = shuffleArray(selectedSet.items || [])
        .slice(0, 5)
        .map((it, i) => `${i + 1}. Prikkel: "${it.prompt_fr}" -> Doelantwoord: "${it.model_fr}"`)
        .join("\n");

      res = await runPrompt("reaction.generate_template", {
        count,
        setNaam: selectedSet.naam,
        setInstructie: selectedSet.instructie_nl,
        samplePairs,
        themaSpec,
        regSpec,
      });
    } else {
      let doelSpec = "";
      if (App.speak.doelId === "__mix") {
        doelSpec = `Varieer over de communicatieve doelen: ${doelen.map((d) => d.naam).join(", ")}.`;
      } else {
        const doel = doelen.find((d) => d.id === App.speak.doelId) || doelen[0];
        doelLabel = doel.naam;
        doelSpec = `Communicatief doel: ${doel.naam}.`;
      }

      res = await runPrompt("reaction.generate_free", {
        count,
        themaSpec,
        doelSpec,
        regSpec,
      });
    }
    const rawItems = Array.isArray(res?.vragen) ? res.vragen : [];
    if (!rawItems.length) throw new Error("Geen reactievragen ontvangen. Probeer opnieuw.");

    const items = rawItems.slice(0, count).map((q) => ({
      prompt_fr: String(q.prompt_fr || "").trim(),
      expected_fr: String(q.expected_fr || "").trim(),
      pattern_rule: patternRule,
      context_nl: String(q.context_nl || patternRule || "Reageer gepast in 1 volledige Franse zin.").trim(),
      doel_nl: String(q.doel_nl || doelLabel).trim(),
      register: String(q.register || "").toLowerCase().includes("vous") ? "vous" : "tu",
      starters: Array.isArray(q.starters) ? q.starters.slice(0, 2).map((s) => String(s).trim()).filter(Boolean) : [],
      textRevealed: false,
      startersOpen: false,
      attempt1: null,
      attempt2: null,
      uptakeTries: 0,
      completed: false,
    })).filter((q) => q.prompt_fr);

    if (!items.length) throw new Error("Ongeldige vragen ontvangen. Probeer opnieuw.");

    App.speak.reaction = {
      id: `rd_${Date.now()}`,
      wfLabel: selectedSet ? `${selectedSet.naam} · ${wfLabel}` : wfLabel,
      doelLabel,
      patternRule,
      sourceMode: selectedSet ? "template" : "free",
      registerPref: reg,
      count: items.length,
      items,
      idx: 0,
      prevFeedback: null,
      lastInputMode: null,
      finished: false,
      saved: false,
    };

    reactionHooks.onRender();
    if (App.speak.ttsEnabled) speakExaminer(items[0].prompt_fr);
  } catch (err) {
    reactionHooks.onError(err.message);
  } finally {
    App.speak.loading = false;
    reactionHooks.onRender();
  }
}

export async function submitReactionAnswer({ audioBase64 = null, audioMime = null, typedText = "" }) {
  const rd = App.speak.reaction;
  if (!rd || rd.finished || App.speak.busy) return;
  const item = rd.items[rd.idx];
  if (!item || item.attempt1) return;
  if (!audioBase64 && !typedText.trim()) return;

  rd.lastInputMode = audioBase64 ? "audio" : "tekst";
  rd.prevFeedback = null;
  let shouldAutoAdvance = false;

  reactionHooks.onError("");
  App.speak.busy = true;
  reactionHooks.onRender();

  try {
    const patternContext = item.pattern_rule || item.expected_fr
      ? `PATROONDRILL — extra strikt controleren!\nDoelpatroon: ${item.pattern_rule || item.context_nl}\n${item.expected_fr ? `Richtantwoord (referentie): "${item.expected_fr}"` : ""}\nControleer nadrukkelijk of de leerling het gevraagde patroon echt correct toepast (juiste ontkenning/de/d'/voornaamwoorden/tijd/register). Kleine geldige variaties (bv. mannelijk/vrouwelijk accord of een ander logisch woord dat het patroon correct gebruikt) zijn ook goed.`
      : "";

    const res = await runPrompt(
      "reaction.evaluate_answer",
      {
        promptFr: item.prompt_fr,
        contextNl: item.context_nl,
        registerLabel: item.register === "vous" ? "formeel (vous)" : "informeel (tu)",
        registerCode: item.register,
        patternContext,
        inputInstruction: audioBase64
          ? `Beoordeel de bijgevoegde Franse audio-reactie van de leerling. Transcribeer letterlijk wat ze zei.`
          : `Beoordeel de getypte Franse reactie (tekst-fallback): "${typedText.trim()}".`,
      },
      audioBase64 ? { audioBase64, audioMime } : {}
    );

    const rr = Math.max(0, Math.min(4, Math.round(Number(res.reactie_register ?? 0))));
    const taal = Math.max(0, Math.min(4, Math.round(Number(res.taal ?? 0))));
    const uv = Math.max(0, Math.min(2, Math.round(Number(res.uitspraak_vlotheid ?? 0))));
    const scorePct = Math.round(((rr + taal + uv) / 10) * 100);
    const tips = Array.isArray(res.tips) ? res.tips.slice(0, 2).map((t) => String(t).trim()).filter(Boolean) : [];
    const transcript = String(res.transcript || typedText || "(onverstaanbare audio)").trim();
    const modelRecast = String(res.model_recast || item.expected_fr || transcript).trim();
    const needsRepeat = scorePct < 70 || rr < 3 || taal < 3;

    item.textRevealed = true;
    item.attempt1 = {
      transcript,
      reactie_register: rr,
      taal,
      uitspraak_vlotheid: uv,
      scorePct,
      tips,
      modelRecast,
      needsRepeat,
      inputMode: audioBase64 ? "audio" : "tekst",
    };
    if (!needsRepeat) {
      item.completed = true;
      rd.prevFeedback = {
        kind: "ok",
        scorePct,
        promptFr: item.prompt_fr,
        transcript,
        modelRecast,
        wasUptake: false,
      };
      shouldAutoAdvance = true;
    }
  } catch (err) {
    reactionHooks.onError(err.message);
  } finally {
    App.speak.busy = false;
    if (shouldAutoAdvance) {
      advanceReactionDrill();
    } else {
      reactionHooks.onRender();
    }
  }
}

export async function submitReactionUptake({ audioBase64 = null, audioMime = null, typedText = "" }) {
  const rd = App.speak.reaction;
  if (!rd || rd.finished || App.speak.busy) return;
  const item = rd.items[rd.idx];
  if (!item || !item.attempt1 || !item.attempt1.needsRepeat) return;
  if (!audioBase64 && !typedText.trim()) return;

  rd.lastInputMode = audioBase64 ? "audio" : "tekst";
  let shouldAutoAdvance = false;

  reactionHooks.onError("");
  App.speak.busy = true;
  reactionHooks.onRender();

  try {
    const res = await runPrompt(
      "reaction.evaluate_uptake",
      {
        promptFr: item.prompt_fr,
        registerCode: item.register,
        modelRecast: item.attempt1.modelRecast,
        inputInstruction: audioBase64
          ? `De leerling sprak haar verbeterde zin opnieuw in via de bijgevoegde audio. Transcribeer letterlijk wat ze zei en controleer of ze nu een correcte, verstaanbare B1-versie van de verbeterde zin heeft uitgesproken (kleine eigen variatie die grammaticaal juist is, is prima).`
          : `De leerling gaf deze verbeterde zin (tekst-fallback): "${typedText.trim()}". Controleer of de fouten nu opgelost zijn.`,
      },
      audioBase64 ? { audioBase64, audioMime } : {}
    );

    item.uptakeTries = (item.uptakeTries || 0) + 1;
    const scorePct = Math.max(0, Math.min(100, Math.round(Number(res.scorePct ?? (res.passed ? 80 : 50)))));
    const passed = Boolean(res.passed) || scorePct >= 70;
    const transcript = String(res.transcript || typedText || "(onverstaanbare audio)").trim();
    item.attempt2 = {
      transcript,
      scorePct,
      passed,
      feedback: String(res.feedback || (passed ? "Goed herhaald! De zin klinkt nu natuurlijk." : "Nog niet helemaal juist — luister even en probeer nog 1 keer.")).trim(),
      inputMode: audioBase64 ? "audio" : "tekst",
    };

    if (passed) {
      item.completed = true;
      rd.prevFeedback = {
        kind: "uptake_ok",
        scorePct,
        promptFr: item.prompt_fr,
        transcript,
        modelRecast: item.attempt1.modelRecast,
        wasUptake: true,
      };
      shouldAutoAdvance = true;
    } else if (item.uptakeTries >= 2) {
      item.completed = true;
    }
  } catch (err) {
    reactionHooks.onError(err.message);
  } finally {
    App.speak.busy = false;
    if (shouldAutoAdvance) {
      advanceReactionDrill();
    } else {
      reactionHooks.onRender();
    }
  }
}

export function advanceReactionDrill() {
  const rd = App.speak.reaction;
  if (!rd || rd.finished) return;
  const item = rd.items[rd.idx];
  if (!item?.completed) return;

  if (rd.idx + 1 < rd.items.length) {
    rd.idx += 1;
    reactionHooks.onRender();
    if (App.speak.ttsEnabled) speakExaminer(rd.items[rd.idx].prompt_fr);
  } else {
    finishReactionDrill();
  }
}

export function finishReactionDrill() {
  const rd = App.speak.reaction;
  if (!rd || rd.saved) return;
  rd.finished = true;
  rd.saved = true;

  const totalCount = rd.items.length;
  const firstTryGoodCount = rd.items.filter((it) => it.attempt1 && !it.attempt1.needsRepeat).length;
  const repeatedCount = totalCount - firstTryGoodCount;
  const avgPct = Math.round(
    rd.items.reduce((s, it) => s + Number(it.attempt1?.scorePct || 0), 0) / Math.max(1, totalCount)
  );
  const allTips = rd.items.flatMap((it) => it.attempt1?.tips || []).slice(0, 6);

  const entry = {
    id: rd.id,
    datum: new Date().toISOString(),
    domein: "reactiedrill",
    submodus: rd.sourceMode === "exact" ? "Reactiedrill (vaste reeks)" : rd.sourceMode === "template" ? "Reactiedrill (sjabloon)" : "Reactiedrill (1 zin)",
    titel: `Reactiedrill · ${rd.wfLabel} (${totalCount} zinnen)`,
    scorePct: avgPct,
    firstTryGoodCount,
    repeatedCount,
    totalCount,
    heeftVerbetering: repeatedCount > 0,
    items: rd.items.map((it) => ({
      prompt_fr: it.prompt_fr,
      context_nl: it.context_nl,
      register: it.register,
      transcript1: it.attempt1?.transcript || "",
      scorePct1: it.attempt1?.scorePct ?? 0,
      tips: it.attempt1?.tips || [],
      modelRecast: it.attempt1?.modelRecast || "",
      transcript2: it.attempt2?.transcript || "",
      scorePct2: it.attempt2?.scorePct ?? null,
    })),
  };

  App.progress.evaluaties.push(entry);
  if (allTips.length) {
    App.progress.zwakkePunten = [...new Set([...allTips.slice(0, 2), ...(App.progress.zwakkePunten || [])])].slice(0, 12);
  }
  scheduleSaveProgress(["speaking", "meta"]);
  renderDashboard();
  reactionHooks.onRender();
}

export function renderReactionSetsManagerHtml() {
  const allSets = getAllReactionSets();
  const preview = App.speak.rdImportPreview;

  const previewHtml = Array.isArray(preview) && preview.length
    ? `
      <div class="rd-import-preview-card" style="margin-top:0.8rem;">
        <div class="stage-toolbar">
          <strong>✨ ${preview.length} oefenreeks(en) herkend — controleer &amp; sla op</strong>
          <button type="button" class="btn btn-secondary btn-sm" data-speak-action="cancel-rd-import">Annuleren</button>
        </div>
        ${preview.map((s, idx) => `
          <div class="rd-set-card">
            <label style="display:flex;align-items:center;gap:0.5rem;font-weight:600;">
              <input type="checkbox" data-rd-preview-check="${idx}" ${s.selected ? "checked" : ""} />
              <input type="text" class="input input-sm" data-rd-preview-title="${idx}" value="${escapeHtml(s.naam)}" style="flex:1;" />
              <span class="weight-pill">${s.items.length} zinnen</span>
            </label>
            <input type="text" class="input input-sm" data-rd-preview-instr="${idx}" value="${escapeHtml(s.instructie_nl)}" placeholder="Korte instructie voor leerling" />
            <div class="muted" style="font-size:0.84rem;">Voorbeeld: « ${escapeHtml(s.items[0]?.prompt_fr || "")} » → <em>${escapeHtml(s.items[0]?.model_fr || "")}</em></div>
          </div>
        `).join("")}
        <div class="btn-row">
          <button type="button" class="btn btn-primary" data-speak-action="save-rd-import">💾 Opslaan in mijn reeksen</button>
        </div>
      </div>
    `
    : "";

  const manualHtml = App.speak.rdManualOpen
    ? `
      <div class="rd-import-preview-card" style="margin-top:0.75rem;">
        <strong>✍️ Manueel 1 reeks toevoegen (zonder AI)</strong>
        <input id="rd-manual-title" class="input" type="text" placeholder="Titel, bv. Reizen — Ontkenning met ne… jamais" />
        <input id="rd-manual-instr" class="input" type="text" placeholder="Korte opdracht voor de leerling, bv. Antwoord met ne… jamais." />
        <textarea id="rd-manual-lines" class="input" rows="5" placeholder="Eén oefening per regel:&#10;Tu prends souvent le train ? || Non, je ne prends jamais le train.&#10;Vous voyagez souvent en avion ? || Non, nous ne voyageons jamais en avion."></textarea>
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-sm" data-speak-action="save-rd-manual">💾 Reeks opslaan</button>
          <button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-rd-manual">Sluiten</button>
        </div>
      </div>
    `
    : "";

  const setsHtml = allSets.map((s) => `
    <div class="rd-set-card">
      <div class="stage-toolbar">
        <div>
          <strong>${escapeHtml(s.naam)}</strong>
          <span class="weight-pill" style="margin-left:0.35rem;">${(s.items || []).length} zinnen</span>
          <span class="chip chip-sm" style="margin-left:0.35rem;">${s.builtin ? "Voorbeeldset" : "Eigen reeks"}</span>
        </div>
        <div class="btn-row" style="gap:0.35rem;">
          <button type="button" class="btn btn-primary btn-sm" data-rd-run-exact="${escapeHtml(s.id)}">🎙️ Oefen exact</button>
          <button type="button" class="btn btn-secondary btn-sm" data-rd-use-tpl="${escapeHtml(s.id)}">✨ Variant op ander thema</button>
          ${!s.builtin ? `<button type="button" class="btn btn-ghost-danger btn-sm" data-rd-del-set="${escapeHtml(s.id)}" title="Verwijder reeks">🗑️</button>` : ""}
        </div>
      </div>
      <div class="muted" style="font-size:0.88rem;">${escapeHtml(s.instructie_nl || "")}</div>
      <details style="font-size:0.86rem;">
        <summary class="muted" style="cursor:pointer;">Bekijk alle ${(s.items || []).length} voorbeeldzinnen</summary>
        <div style="margin-top:0.45rem;display:flex;flex-direction:column;gap:0.3rem;">
          ${(s.items || []).map((it, i) => `<div><strong>${i + 1}.</strong> ${escapeHtml(it.prompt_fr)} <span class="muted">→</span> <em>${escapeHtml(it.model_fr)}</em></div>`).join("")}
        </div>
      </details>
    </div>
  `).join("");

  return `
    <div class="card" style="margin-bottom:1rem;">
      <div class="stage-toolbar" style="margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0;">📚 Eigen voorbeeldoefeningen &amp; spreekpatronen</h3>
          <p class="muted" style="margin:0.2rem 0 0;">Plak een oefenblad van de leerkracht om automatisch losse spreekreeksen te maken — zowel om <strong>exact</strong> in te spreken als om als <strong>sjabloon</strong> op een ander woordveld toe te passen.</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="close-rd-manager">✕ Sluiten</button>
      </div>

      <div class="form-group" style="margin-bottom:0.6rem;">
        <label for="rd-import-label">Thema of bronlabel (optioneel)</label>
        <input id="rd-import-label" class="input" type="text" value="${escapeHtml(App.speak.rdImportLabel || "")}" placeholder="bv. Habiter, Les voyages, Huiswerk week 4…" />
      </div>
      <div class="form-group" style="margin-bottom:0.6rem;">
        <label for="rd-import-raw">Plak hier voorbeeldoefeningen (vraag + antwoord of zinnenblad)</label>
        <textarea id="rd-import-raw" class="input" rows="5" placeholder="Plak gewoon de tekst uit Word, Google Docs of een bericht van de leerkracht…">${escapeHtml(App.speak.rdImportRaw || "")}</textarea>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-primary" data-speak-action="run-rd-import" ${App.speak.rdImporting ? "disabled" : ""}>${App.speak.rdImporting ? "✨ Oefenreeksen herkennen…" : "✨ Herken &amp; splits in oefenreeksen"}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-rd-manual">✍️ Manueel toevoegen (zonder AI)</button>
      </div>

      ${previewHtml}
      ${manualHtml}

      <hr class="divider" />
      <h4 style="margin:0 0 0.6rem;">Beschikbare oefenreeksen (${allSets.length})</h4>
      <div class="rd-set-list">${setsHtml}</div>
    </div>
  `;
}

export function renderReactionDrillWorkspace(ws) {
  const managerHtml = App.speak.rdManagerOpen ? renderReactionSetsManagerHtml() : "";
  const rd = App.speak.reaction;
  if (!rd) {
    const selectedSet = getSelectedReactionSet();
    const introCard = selectedSet
      ? `
        <div class="card empty-module">
          <h3>${escapeHtml(selectedSet.naam)}</h3>
          <p class="muted" style="max-width:640px;margin:0.35rem auto;">${escapeHtml(selectedSet.instructie_nl)}</p>
          <p class="muted" style="font-size:0.86rem;">${App.speak.rdUsage === "exact" ? `Modus: <strong>Exacte voorbeeldzinnen</strong> (${(selectedSet.items || []).length} zinnen beschikbaar · geen generatie-tokens nodig).` : `Modus: <strong>Sjabloon</strong> — genereert gloednieuwe zinnen in dit patroon voor het gekozen woordveld.`}</p>
          <div class="btn-row" style="justify-content:center;margin-top:0.8rem;">
            <button type="button" class="btn btn-primary" data-speak-action="start-rd">${App.speak.rdUsage === "exact" ? "▶ Start vaste reeks" : "✨ Genereer varianten"}</button>
            <button type="button" class="btn btn-secondary" data-speak-action="open-rd-manager">📚 Bekijk / voeg voorbeelden toe</button>
          </div>
        </div>
      `
      : `
        <div class="card empty-module">
          <h3>Reactiedrill — vlot reageren in 1 zin</h3>
          <p class="muted">Tussenstap vóór het volledige examengesprek: kies een <strong>vrije B1-reactiedrill</strong> of een <strong>patroonreeks</strong> (bv. <em>Habiter</em> of eigen leerkracht-voorbeelden), luister eerst zonder tekst, reageer in <strong>1 volledige zin</strong> en herhaal verbeterde zinnen meteen vlot hardop.</p>
          <div class="btn-row" style="justify-content:center;margin-top:0.8rem;">
            <button type="button" class="btn btn-primary" data-speak-action="start-rd">✨ Start reactiedrill</button>
            <button type="button" class="btn btn-secondary" data-speak-action="open-rd-manager">📚 Eigen voorbeelden &amp; Habiter-reeksen (${getAllReactionSets().length})</button>
          </div>
        </div>
      `;
    ws.innerHTML = `${managerHtml}${introCard}`;
    return;
  }

  if (rd.finished) {
    const total = rd.items.length;
    const goodFirst = rd.items.filter((it) => it.attempt1 && !it.attempt1.needsRepeat).length;
    const avgPct = Math.round(rd.items.reduce((s, it) => s + Number(it.attempt1?.scorePct || 0), 0) / Math.max(1, total));
    const itemsHtml = rd.items.map((it, i) => `
      <div class="rd-summary-item">
        <div class="stage-toolbar">
          <strong>${i + 1}. ${escapeHtml(it.doel_nl)} · <span class="muted">${it.register === "vous" ? "formeel (vous)" : "informeel (tu)"}</span></strong>
          <div class="btn-row" style="gap:0.35rem;">
            ${renderCategoryBadge(it.attempt1?.scorePct ?? 0)}
            ${it.attempt2 ? `<span>→</span>${renderCategoryBadge(it.attempt2.scorePct)}` : ""}
          </div>
        </div>
        <div class="muted"><strong>Vraag:</strong> ${escapeHtml(it.prompt_fr)}</div>
        <div><strong>Jouw 1e reactie:</strong> ${escapeHtml(it.attempt1?.transcript || "")}</div>
        ${it.attempt1?.modelRecast ? `<div><strong>Modelzin:</strong> ${escapeHtml(it.attempt1.modelRecast)} <button type="button" class="btn btn-secondary btn-sm" style="margin-left:0.35rem;" data-speak-examiner="${escapeHtml(it.attempt1.modelRecast)}">🔊</button></div>` : ""}
        ${it.attempt2 ? `<div class="muted"><strong>Herhaling:</strong> ${escapeHtml(it.attempt2.transcript)}</div>` : ""}
      </div>
    `).join("");

    ws.innerHTML = `
      ${managerHtml}
      <div class="card">
        <div class="stage-toolbar">
          <div>
            <h3 style="margin:0;">Reeks voltooid!</h3>
            <p class="muted" style="margin:0.2rem 0 0;"><strong>${goodFirst} / ${total}</strong> reacties meteen op niveau Goed · opgeslagen in je Spreekarchief</p>
          </div>
          ${renderCategoryBadge(avgPct, true)}
        </div>
        <div style="margin-top:0.85rem;">${itemsHtml}</div>
        <div class="btn-row" style="margin-top:1rem;">
          <button type="button" class="btn btn-primary" data-speak-action="start-rd">✨ Nieuwe reactiedrill</button>
          <button type="button" class="btn btn-secondary" data-speak-action="clear-rd">Sluiten</button>
        </div>
      </div>
    `;
    return;
  }

  const item = rd.items[rd.idx];
  const pct = Math.round(((rd.idx + (item.completed ? 1 : 0)) / rd.items.length) * 100);
  const isRecMain = App.speak.recMode === "reactie";
  const isRecUptake = App.speak.recMode === "reactie_uptake";
  const regLabel = item.register === "vous" ? "Formeel (vous)" : "Informeel (tu)";
  const sharedPattern = getSharedDrillPattern(rd);

  const patternFrameHtml = sharedPattern
    ? `
      <div class="rd-pattern-frame">
        <div class="rd-pattern-label">🎯 Doelpatroon voor deze reeks</div>
        <div class="rd-pattern-text">${escapeHtml(sharedPattern.rule)}</div>
      </div>
    `
    : "";

  const prevFb = rd.prevFeedback;
  const prevFeedbackHtml = prevFb
    ? `
      <div class="rd-prev-ok" role="status">
        <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
          <span>✅ <strong>${prevFb.wasUptake ? "Goed herhaald!" : "Sterke reactie!"}</strong></span>
          <span>« ${escapeHtml(prevFb.transcript)} »</span>
          ${
            prevFb.modelRecast && prevFb.modelRecast.toLowerCase() !== prevFb.transcript.toLowerCase()
              ? `<span class="muted">· Model: <em>« ${escapeHtml(prevFb.modelRecast)} »</em></span> <button type="button" class="mini-icon-btn" data-speak-examiner="${escapeHtml(prevFb.modelRecast)}" title="Beluister modelzin">🔊</button>`
              : ""
          }
        </div>
        ${renderCategoryBadge(prevFb.scorePct)}
      </div>
    `
    : "";

  const doelBadge = item.doel_nl && item.doel_nl.trim() !== String(rd.wfLabel || "").trim()
    ? `<span class="muted" style="margin-left:0.45rem;">${escapeHtml(item.doel_nl)}</span>`
    : "";

  const itemHintClean = String(item.context_nl || "").trim();
  const showItemHint = Boolean(itemHintClean) && (!sharedPattern || itemHintClean.toLowerCase() !== sharedPattern.rule.toLowerCase());

  const audioBoxHtml = `
    <div class="rd-audio-box">
      ${showItemHint ? `<div class="rd-item-hint"><strong>Opdracht:</strong> ${escapeHtml(itemHintClean)}</div>` : ""}
      <div class="btn-row">
        <button type="button" class="btn btn-primary btn-sm" data-speak-action="replay-rd-normal">🔊 Luister opnieuw</button>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="replay-rd-slow">🐢 Trager</button>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-rd-text">${item.textRevealed ? "🙈 Verberg vraagtekst" : "👁️ Toon vraagtekst"}</button>
        ${item.starters.length ? `<button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-rd-starters">💡 Reactiestarters</button>` : ""}
      </div>
      ${item.textRevealed ? `<div class="rd-prompt-text">« ${escapeHtml(item.prompt_fr)} »</div>` : `<div class="muted" style="font-size:0.86rem;">Luister eerst goed naar de Franse vraag. Klik enkel op <em>Toon vraagtekst</em> als je het niet verstond.</div>`}
      ${item.startersOpen && item.starters.length ? `<div class="rd-starters">${item.starters.map((s) => `<span class="rd-starter-chip">${escapeHtml(s)}</span>`).join("")}</div>` : ""}
    </div>
  `;

  let bodyHtml = "";
  if (!item.attempt1) {
    bodyHtml = `
      <div style="margin-top:0.95rem;">
        <div class="btn-row" style="align-items:center;">
          ${
            isRecMain
              ? `<button type="button" class="btn btn-danger" data-speak-action="stop-rec">⏹️ Stop &amp; beoordeel</button>
                 <span class="rec-indicator"><span class="rec-dot"></span> Opname bezig · <span id="speak-rec-timer">${formatTimer(App.speak.recSeconds)} / 00:30</span></span>`
              : `<button type="button" class="btn btn-primary" data-speak-action="start-rec-rd" ${App.speak.busy ? "disabled" : ""}>🎙️ Spreek je reactie in (1 zin)</button>
                 <label class="btn btn-secondary btn-sm file-label">📎 Audio uploaden<input id="rd-audio-upload" type="file" accept="audio/*" capture="microphone" hidden /></label>`
          }
        </div>
        <div class="btn-row" style="align-items:stretch;margin-top:0.75rem;">
          <input id="rd-text-input" class="input" type="text" spellcheck="false" autocomplete="off" placeholder="Of typ hier je 1 Franse reactiezin en druk op Enter…" style="flex:1;" ${App.speak.busy ? "disabled" : ""} />
          <button type="button" class="btn btn-secondary" data-speak-action="send-rd-text" ${App.speak.busy ? "disabled" : ""}>Verstuur ↵</button>
        </div>
        ${App.speak.busy ? `<p class="muted" style="margin-top:0.65rem;">✨ Je reactie wordt beluisterd en beoordeeld…</p>` : ""}
      </div>
    `;
  } else {
    const a1 = item.attempt1;
    const tipsHtml = a1.tips.length
      ? `<ul style="margin:0.45rem 0 0;padding-left:1.2rem;">${a1.tips.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`
      : "";

    const a2 = item.attempt2;
    const uptakeHtml = `
      <div class="rd-uptake-box">
        <div class="stage-toolbar">
          <strong>🔁 Verplichte herhaalstap: zeg de verbeterde zin 1× vlot hardop</strong>
          ${a2 ? renderCategoryBadge(a2.scorePct) : ""}
        </div>
        <div class="rd-model-sentence">« ${escapeHtml(a1.modelRecast)} »</div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary btn-sm" data-speak-action="speak-rd-model">🔊 Beluister modelzin</button>
          <button type="button" class="btn btn-secondary btn-sm" data-speak-action="speak-rd-model-slow">🐢 Trager</button>
        </div>
        ${
          !item.completed
            ? `
              <div class="btn-row" style="align-items:center;">
                ${
                  isRecUptake
                    ? `<button type="button" class="btn btn-danger" data-speak-action="stop-rec">⏹️ Stop &amp; controleer herhaling</button>
                       <span class="rec-indicator"><span class="rec-dot"></span> Opname bezig · <span id="speak-rec-timer">${formatTimer(App.speak.recSeconds)} / 00:30</span></span>`
                    : `<button type="button" class="btn btn-primary" data-speak-action="start-rec-rd-uptake" ${App.speak.busy ? "disabled" : ""}>🎙️ Spreek verbeterde zin in</button>
                       <label class="btn btn-secondary btn-sm file-label">📎 Audio uploaden<input id="rd-uptake-upload" type="file" accept="audio/*" capture="microphone" hidden /></label>`
                }
              </div>
              <div class="btn-row" style="align-items:stretch;">
                <input id="rd-uptake-input" class="input" type="text" spellcheck="false" autocomplete="off" placeholder="Of typ de verbeterde zin hier en druk op Enter…" style="flex:1;" ${App.speak.busy ? "disabled" : ""} />
                <button type="button" class="btn btn-secondary" data-speak-action="send-rd-uptake-text" ${App.speak.busy ? "disabled" : ""}>Controleer ↵</button>
              </div>
              ${App.speak.busy ? `<p class="muted" style="margin:0;">✨ Herhaling wordt gecontroleerd…</p>` : ""}
            `
            : ""
        }
        ${a2 ? `<div class="muted"><strong>Jouw herhaling:</strong> « ${escapeHtml(a2.transcript)} » — ${escapeHtml(a2.feedback)}</div>` : ""}
      </div>
    `;

    bodyHtml = `
      <div style="margin-top:0.95rem;">
        <div class="stage-toolbar">
          <div><strong>Jouw reactie:</strong> « ${escapeHtml(a1.transcript)} »</div>
          ${renderCategoryBadge(a1.scorePct, true)}
        </div>
        <div class="btn-row" style="margin-top:0.45rem;gap:0.4rem;">
          <span class="chip chip-sm">Patroon &amp; register: ${scoreToCategory(Math.round((a1.reactie_register / 4) * 100)).label}</span>
          <span class="chip chip-sm">Taal: ${scoreToCategory(Math.round((a1.taal / 4) * 100)).label}</span>
          <span class="chip chip-sm">Uitspraak/vlotheid: ${scoreToCategory(Math.round((a1.uitspraak_vlotheid / 2) * 100)).label}</span>
        </div>
        ${tipsHtml}
        ${uptakeHtml}
        ${item.completed ? `
          <div class="btn-row" style="margin-top:0.9rem;justify-content:flex-end;">
            <button type="button" class="btn btn-primary" data-speak-action="next-rd">${rd.idx + 1 < rd.items.length ? "Volgende vraag → (Enter)" : "Bekijk resultaat → (Enter)"}</button>
          </div>
        ` : ""}
      </div>
    `;
  }

  ws.innerHTML = `
    ${managerHtml}
    <div class="rd-focus-shell">
      ${patternFrameHtml}
      <div class="card rd-focus-card">
        <div class="stacked-bar compact" style="margin-bottom:0.75rem;">
          <div class="seg-mastered" style="width:${pct}%;"></div>
        </div>
        <div class="stage-toolbar" style="margin-bottom:0.75rem;">
          <div>
            <span class="weight-pill">Vraag ${rd.idx + 1} / ${rd.items.length}</span>
            <span class="weight-pill" style="margin-left:0.35rem;">${regLabel}</span>
            ${doelBadge}
          </div>
          <div class="btn-row" style="gap:0.4rem;">
            <button type="button" class="btn btn-secondary btn-sm" data-speak-action="toggle-tts">${App.speak.ttsEnabled ? "🔊 Auto-stem: aan" : "🔇 Auto-stem: uit"}</button>
            <button type="button" class="btn btn-secondary btn-sm" data-speak-action="clear-rd">✕ Stop reeks</button>
          </div>
        </div>
        ${prevFeedbackHtml}
        ${audioBoxHtml}
        ${bodyHtml}
        <div class="rd-shortcut-bar">Enter: spreek / verstuur / volgende · Spatie: opnemen &amp; stoppen</div>
      </div>
    </div>
  `;

  if (rd.lastInputMode === "tekst" && !App.speak.busy) {
    const focusId = !item.attempt1 ? "rd-text-input" : !item.completed ? "rd-uptake-input" : null;
    if (focusId) document.getElementById(focusId)?.focus();
  }
}
