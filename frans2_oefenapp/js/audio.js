import { App } from "./state.js";
import { formatTimer } from "./utils.js";

const audioHooks = {
  onRender: () => {},
  onError: () => {},
  onDialogueAudio: async () => {},
  onReactionAudio: async () => {},
  onReactionUptakeAudio: async () => {},
};

export function registerAudioCallbacks(hooks = {}) {
  Object.assign(audioHooks, hooks);
}

export function stopSpeakTimer() {
  if (App.speak.timerId) {
    clearInterval(App.speak.timerId);
    App.speak.timerId = null;
  }
  App.speak.timerRunning = false;
}

export function startSpeakTimer(targetObj) {
  if (!targetObj) return;
  stopSpeakTimer();
  App.speak.timerRunning = true;
  App.speak.timerId = setInterval(() => {
    if (targetObj.timerSecondsLeft > 0) {
      targetObj.timerSecondsLeft -= 1;
    } else {
      targetObj.timerOvertime = (targetObj.timerOvertime || 0) + 1;
    }
    const disp = document.getElementById("speak-timer-display");
    if (disp) {
      const over = targetObj.timerSecondsLeft <= 0;
      disp.classList.toggle("overtime", over);
      disp.textContent = over
        ? `00:00 (tijd om · +${formatTimer(targetObj.timerOvertime || 0)})`
        : formatTimer(targetObj.timerSecondsLeft);
    }
  }, 1000);
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error("Kon audio niet inlezen."));
    reader.readAsDataURL(blob);
  });
}

export function pickAudioMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  const prefs = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return prefs.find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
}

export function cleanupRecorder() {
  if (App.speak.recTickId) {
    clearInterval(App.speak.recTickId);
    App.speak.recTickId = null;
  }
  if (App.speak.recStream) {
    App.speak.recStream.getTracks().forEach((t) => t.stop());
    App.speak.recStream = null;
  }
  App.speak.recorder = null;
  App.speak.recMode = null;
}

export async function startAudioRecording(mode) {
  if (App.speak.recorder || App.speak.busy) return;
  audioHooks.onError("");
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();

  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    audioHooks.onError("Microfoonopname wordt op deze pagina/browser niet ondersteund (mogelijk door HTTP zonder HTTPS). Gebruik 'Audio uploaden' of de tekstinvoer hieronder.");
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = pickAudioMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    App.speak.recStream = stream;
    App.speak.recorder = recorder;
    App.speak.recChunks = [];
    App.speak.recMode = mode;
    App.speak.recStartMs = Date.now();
    App.speak.recSeconds = 0;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) App.speak.recChunks.push(ev.data);
    };

    recorder.onstop = async () => {
      const rawMime = (recorder.mimeType || mimeType || "audio/webm").split(";")[0];
      const blob = new Blob(App.speak.recChunks, { type: rawMime });
      const durationSec = Math.max(1, Math.round((Date.now() - App.speak.recStartMs) / 1000));
      const finishedMode = App.speak.recMode;
      cleanupRecorder();

      if (blob.size < 400) {
        audioHooks.onError("De opname was te kort of stil. Probeer opnieuw te spreken.");
        audioHooks.onRender();
        return;
      }

      try {
        const base64 = await blobToBase64(blob);
        if (finishedMode === "monoloog" && App.speak.monologue) {
          if (App.speak.monologue.audioUrl) URL.revokeObjectURL(App.speak.monologue.audioUrl);
          App.speak.monologue.audioBase64 = base64;
          App.speak.monologue.audioMime = rawMime;
          App.speak.monologue.audioUrl = URL.createObjectURL(blob);
          App.speak.monologue.audioSec = durationSec;
          App.speak.monologue.audioDirty = true;
          audioHooks.onRender();
        } else if (finishedMode === "gesprek" && App.speak.dialogue) {
          await audioHooks.onDialogueAudio({ audioBase64: base64, audioMime: rawMime });
        } else if (finishedMode === "reactie" && App.speak.reaction) {
          await audioHooks.onReactionAudio({ audioBase64: base64, audioMime: rawMime });
        } else if (finishedMode === "reactie_uptake" && App.speak.reaction) {
          await audioHooks.onReactionUptakeAudio({ audioBase64: base64, audioMime: rawMime });
        }
      } catch (err) {
        audioHooks.onError(err.message);
        audioHooks.onRender();
      }
    };

    recorder.start(250);
    const maxSec = mode === "monoloog" ? 180 : mode === "gesprek" ? 90 : 30;
    App.speak.recTickId = setInterval(() => {
      App.speak.recSeconds = Math.floor((Date.now() - App.speak.recStartMs) / 1000);
      const el = document.getElementById("speak-rec-timer");
      if (el) el.textContent = `${formatTimer(App.speak.recSeconds)} / ${formatTimer(maxSec)}`;
      if (App.speak.recSeconds >= maxSec) stopAudioRecording();
    }, 500);
    audioHooks.onRender();
  } catch (err) {
    cleanupRecorder();
    audioHooks.onError(`Geen toegang tot microfoon (${err.name || "geweigerd"}). Gebruik 'Audio uploaden' of de tekstinvoer.`);
    audioHooks.onRender();
  }
}

export function stopAudioRecording() {
  if (App.speak.recorder && App.speak.recorder.state !== "inactive") {
    App.speak.recorder.stop();
  }
}

export async function handleAudioFileUpload(file, mode) {
  if (!file) return;
  audioHooks.onError("");
  if (file.size > 9 * 1024 * 1024) {
    audioHooks.onError("Audiobestand is te groot (max. 9 MB).");
    return;
  }
  const mime = (file.type || "audio/mp4").split(";")[0];
  try {
    const base64 = await blobToBase64(file);
    if (mode === "monoloog" && App.speak.monologue) {
      if (App.speak.monologue.audioUrl) URL.revokeObjectURL(App.speak.monologue.audioUrl);
      App.speak.monologue.audioBase64 = base64;
      App.speak.monologue.audioMime = mime;
      App.speak.monologue.audioUrl = URL.createObjectURL(file);
      App.speak.monologue.audioSec = null;
      App.speak.monologue.audioDirty = true;
      audioHooks.onRender();
    } else if (mode === "gesprek" && App.speak.dialogue) {
      await audioHooks.onDialogueAudio({ audioBase64: base64, audioMime: mime });
    } else if (mode === "reactie" && App.speak.reaction) {
      await audioHooks.onReactionAudio({ audioBase64: base64, audioMime: mime });
    } else if (mode === "reactie_uptake" && App.speak.reaction) {
      await audioHooks.onReactionUptakeAudio({ audioBase64: base64, audioMime: mime });
    }
  } catch (err) {
    audioHooks.onError(err.message);
  }
}
