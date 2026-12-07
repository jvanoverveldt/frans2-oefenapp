import assert from "node:assert/strict";
import { App, defaultProgress } from "../frans2_oefenapp/js/state.js";
import {
  checkClozeAnswer,
  checkVocabTypedAnswer,
  computeExamWeightedProgress,
  evalSlotCredit,
  expandAcceptedVariants,
  getDomainStats,
  isVocabVerb,
  scoreToCategory,
  updateWordMastery,
} from "../frans2_oefenapp/js/utils.js";
import { parseGeminiJsonSafe, renderPromptTemplate } from "../frans2_oefenapp/js/api.js";
import { getSharedDrillPattern } from "../frans2_oefenapp/js/reaction.js";

// 1. scoreToCategory thresholds
assert.equal(scoreToCategory(0).id, "onvoldoende");
assert.equal(scoreToCategory(44).id, "onvoldoende");
assert.equal(scoreToCategory(45).id, "bijna");
assert.equal(scoreToCategory(54).id, "bijna");
assert.equal(scoreToCategory(55).id, "voldoende");
assert.equal(scoreToCategory(69).id, "voldoende");
assert.equal(scoreToCategory(70).id, "goed");
assert.equal(scoreToCategory(84).id, "goed");
assert.equal(scoreToCategory(85).id, "excellent");
assert.equal(scoreToCategory(100).id, "excellent");
assert.equal(scoreToCategory(Number.NaN).id, "onvoldoende");

// 2. expandAcceptedVariants & vocab/cloze checking
const variants = expandAcceptedVariants("le voisin / la voisine");
assert.deepEqual(variants, ["le voisin", "la voisine"]);
const empVariants = expandAcceptedVariants("l'employé(e)");
assert.ok(empVariants.includes("l'employé") && empVariants.includes("l'employée"));
const synVariants = expandAcceptedVariants("le portable (le gsm)");
assert.ok(synVariants.includes("le portable") && synVariants.includes("le gsm"));

assert.equal(checkVocabTypedAnswer("le voisin", "le voisin / la voisine"), "exact");
assert.equal(checkVocabTypedAnswer("  L’EMPLOYÉE ", "l'employé(e)"), "exact");
assert.equal(checkVocabTypedAnswer("l'employee", "l'employé(e)"), "accent");
assert.equal(checkVocabTypedAnswer("voisin", "le voisin"), "article");
assert.equal(checkVocabTypedAnswer("le chat", "le voisin"), "wrong");
assert.equal(checkVocabTypedAnswer("   ", "le voisin"), "empty");

assert.equal(checkClozeAnswer("était", "était"), "exact");
assert.equal(checkClozeAnswer("etait", "était"), "accent");
assert.equal(checkClozeAnswer("sera", "était"), "wrong");
assert.equal(checkClozeAnswer("", "était"), "empty");

// 3. Leitner updateWordMastery
App.progress = defaultProgress();
const t0 = Date.UTC(2026, 0, 1, 10, 0, 0);
const w1 = updateWordMastery("wf01", "la maison", "exact", t0);
assert.equal(w1.box, 2);
assert.equal(w1.streak, 1);

// Practicing before nextReview keeps box at 2
const t1 = t0 + 1 * 3600 * 1000;
const w1Early = updateWordMastery("wf01", "la maison", "exact", t1);
assert.equal(w1Early.box, 2);
assert.equal(w1Early.correct, 2);

// Practicing once due advances box 2 -> 3 -> 4
const tDue2 = t0 + 25 * 3600 * 1000;
const w2 = updateWordMastery("wf01", "la maison", "exact", tDue2);
assert.equal(w2.box, 3);
const tDue3 = tDue2 + 73 * 3600 * 1000;
const w3 = updateWordMastery("wf01", "la maison", "exact", tDue3);
assert.equal(w3.box, 4);

// Mistake resets to box 1 and zeroes streak
const wErr = updateWordMastery("wf01", "la maison", "wrong", tDue3 + 1000);
assert.equal(wErr.box, 1);
assert.equal(wErr.streak, 0);
assert.equal(wErr.wrong, 1);

// 4. evalSlotCredit, getDomainStats & computeExamWeightedProgress
assert.equal(evalSlotCredit(90), 1);
assert.equal(evalSlotCredit(75), 1);
assert.equal(evalSlotCredit(60), 2 / 3);
assert.equal(evalSlotCredit(50), 1 / 3);
assert.equal(evalSlotCredit(20), 0);

App.curriculum = {
  examen: { weging: { schrijven: 58, gesprek: 30, monoloog: 8 } },
};
App.progress = defaultProgress();
App.progress.evaluaties = [
  { domein: "schrijven", scorePct: 75 },
  { domein: "schrijven", scorePct: 80 },
  { domein: "schrijven", scorePct: 88 },
  { domein: "gesprek", scorePct: 60 },
  { domein: "monoloog", scorePct: 70 },
];
const schrStats = getDomainStats("schrijven");
assert.equal(schrStats.status, "beheerst");
assert.equal(schrStats.masteredPct, 100);
assert.equal(schrStats.inProgressPct, 0);

const gesprStats = getDomainStats("gesprek");
assert.equal(gesprStats.status, "oefenen");
assert.equal(gesprStats.masteredPct, 0);
assert.equal(gesprStats.inProgressPct, Math.round(((2 / 3) / 3) * 100));

const weighted = computeExamWeightedProgress();
assert.equal(weighted.totalWeight, 96);
assert.equal(weighted.masteredPct, Math.round((58 / 96) * 100));

// 5. parseGeminiJsonSafe
assert.deepEqual(parseGeminiJsonSafe('{"ok":true,"score":8}'), { ok: true, score: 8 });
assert.deepEqual(parseGeminiJsonSafe('```json\n{"a":[1,2,]}\n```'), { a: [1, 2] });
assert.deepEqual(parseGeminiJsonSafe('Hier is het resultaat:\n[{"vraagNr": 1, "oordeel": "juist"},]\nSucces!'), [
  { vraagNr: 1, oordeel: "juist" },
]);
assert.deepEqual(parseGeminiJsonSafe('{"txt":"hello\u0007world"}'), { txt: "hello world" });
assert.throws(() => parseGeminiJsonSafe("geen geldige json"));

// 6. renderPromptTemplate
const rendered = renderPromptTemplate("Thema: {{thema}}\n\n\nExtra: {{extra}}\nAantal: {{count}}", {
  thema: "Habiter",
  extra: undefined,
  count: 5,
});
assert.equal(rendered, "Thema: Habiter\n\nExtra: \nAantal: 5");

// 7. getSharedDrillPattern
assert.deepEqual(
  getSharedDrillPattern({
    wfLabel: "Habiter — Ontkenning",
    patternRule: "Antwoord ontkennend met ne… pas.",
    items: [{ context_nl: "Hint 1" }, { context_nl: "Hint 2" }],
  }),
  { title: "Habiter — Ontkenning", rule: "Antwoord ontkennend met ne… pas." }
);
assert.deepEqual(
  getSharedDrillPattern({
    wfLabel: "Manuele reeks",
    patternRule: "",
    items: [{ context_nl: "Gebruik ne… jamais." }, { context_nl: "Gebruik ne… jamais." }],
  }),
  { title: "Manuele reeks", rule: "Gebruik ne… jamais." }
);
assert.equal(
  getSharedDrillPattern({
    wfLabel: "Vrije reeks",
    patternRule: "",
    items: [{ context_nl: "Opdracht A" }, { context_nl: "Opdracht B" }],
  }),
  null
);

// 8. isVocabVerb
assert.equal(isVocabVerb({ fr: "parler", nl: "spreken", woordsoort: "werkwoord" }), true);
assert.equal(isVocabVerb({ fr: "le livre", nl: "het boek" }), false);
assert.equal(isVocabVerb(null), false);

console.log("logic_test.mjs: ALL TESTS PASSED");
