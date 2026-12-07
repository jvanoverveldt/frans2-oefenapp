export const LOCAL_FALLBACK_KEY = "frans2_progress_fallback_v1";
export const ACTIVE_USER_STORAGE_KEY = "frans2_active_user_v1";
export const FRENCH_ACCENTS = ["é", "è", "ê", "ë", "à", "â", "ç", "ù", "û", "ô", "î", "ï", "œ"];
export const LEITNER_HOURS = [0, 0, 24, 72, 240]; // box 2: 1d, box 3: 3d, box 4 (beheerst): 10d
export const PROMPT_DOMAINS = ["vocab", "grammar", "writing", "speaking", "reaction"];
export const SPEAKING_EVAL_DOMAINS = new Set(["monoloog", "gesprek", "reactiedrill"]);

export const STATUS_LABELS = {
  niet_gestart: "Niet gestart",
  oefenen: "Oefenen",
  beheerst: "Beheerst",
};

export const App = {
  curriculum: null,
  prompts: {},
  progress: null,
  config: { model: "gemini-3.5-flash-lite", hasKey: false, maskedKey: "", keySource: "none" },
  serverMode: true,
  activeUserId: "default",
  users: [],
  activeTab: "dashboard",
  wfFilter: "all",
  wfSearch: "",
  saveTimer: null,
  dirtyDomains: new Set(),
  dirtyShared: new Set(),
  saveFullPending: false,
  vocab: {
    view: "overview", // "overview" | "practice"
    scope: "wf01",
    group: "__all",
    wordType: "all", // "all" | "werkwoord"
    mode: "toets",
    hideMode: "none",
    listSearch: "",
    listFilter: "all",
    quizCount: 10,
    sentenceSource: "auto", // "auto" (AI if key configured, else local) | "ai" | "local"
    aiBatches: {},
    aiLoading: false,
    aiError: "",
    session: null,
  },
  write: {
    mode: "schrijven", // "schrijven" | "interactie" | "examen"
    wfId: "wf02",
    doelId: "informatie",
    helperOpen: false,
    loading: false,
    evaluating: false,
    timerId: null,
    timerRunning: false,
    openArchiveId: null,
  },
  speak: {
    mode: "reactiedrill", // "reactiedrill" | "monoloog" | "gesprek_oefen" | "gesprek_examen"
    wfId: "wf20",
    doelId: "vertellen",
    rdSource: "__free", // "__free" | template/custom set id
    rdUsage: "exact", // "exact" | "template"
    rdRegister: "mix", // "mix" | "tu" | "vous"
    rdCount: "5", // "5" | "8" | "10" | "all"
    rdManagerOpen: false,
    rdImporting: false,
    rdImportRaw: "",
    rdImportLabel: "",
    rdImportPreview: null, // [{ naam, instructie_nl, register, items, selected }]
    rdManualOpen: false,
    loading: false,
    busy: false,
    helperOpen: false,
    ttsEnabled: true,
    ttsRate: 0.95,
    timerId: null,
    timerRunning: false,
    recorder: null,
    recChunks: [],
    recStream: null,
    recStartMs: 0,
    recTickId: null,
    recSeconds: 0,
    recMode: null, // "monoloog" | "gesprek" | "reactie" | "reactie_uptake"
    reaction: null,
    monologue: null,
    dialogue: null,
    openArchiveId: null,
  },
  builtinReactionSets: [],
  grammar: {
    view: "overview", // "overview" | "practice"
    pillar: "__all",
    topicId: "gr01",
    mode: "ai_coach", // "ai_coach" | "basis" | "leerkracht"
    ruleCollapsed: false,
    exerciseType: "mix",
    count: 5,
    loading: false,
    evaluating: false,
    activeInputId: null,
    session: null,
    offlineSession: null,
  },
};

export function defaultProgress() {
  return {
    version: 3,
    updatedAt: null,
    woordvelden: {},
    grammatica: {},
    customGrammar: {},
    customReactionSets: [],
    grammaticaArchief: [],
    evaluaties: [],
    zwakkePunten: [],
    schrijfConcept: null,
  };
}

export function normalizeProgress(raw) {
  const base = defaultProgress();
  if (!raw || typeof raw !== "object") return base;
  return {
    version: Number(raw.version) || 3,
    updatedAt: raw.updatedAt || null,
    woordvelden: raw.woordvelden && typeof raw.woordvelden === "object" ? raw.woordvelden : {},
    grammatica: raw.grammatica && typeof raw.grammatica === "object" ? raw.grammatica : {},
    customGrammar: raw.customGrammar && typeof raw.customGrammar === "object" ? raw.customGrammar : {},
    customReactionSets: Array.isArray(raw.customReactionSets) ? raw.customReactionSets : [],
    grammaticaArchief: Array.isArray(raw.grammaticaArchief) ? raw.grammaticaArchief : [],
    evaluaties: Array.isArray(raw.evaluaties) ? raw.evaluaties : [],
    zwakkePunten: Array.isArray(raw.zwakkePunten) ? raw.zwakkePunten : [],
    schrijfConcept: raw.schrijfConcept && typeof raw.schrijfConcept === "object" ? raw.schrijfConcept : null,
  };
}

export function canUseAi() {
  return App.serverMode && App.config.hasKey;
}
