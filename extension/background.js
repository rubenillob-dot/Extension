"use strict";

const PRIMARY_MODEL = "gemini-3.8-flash";
const MODELS_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_CACHE_ENTRIES = 200;
const FALLBACK_CACHE_TTL_MS = 5 * 60 * 1000;

const responseCache = new Map();
let cachedFallbackModels = [];
let cachedFallbackTimestamp = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildGenerateEndpoint(modelName) {
  const cleanName = modelName.replace(/^models\//, "");
  return `${MODELS_ENDPOINT}/${encodeURIComponent(cleanName)}:generateContent`;
}

function buildCacheKey(contexto, opcion) {
  return `${contexto}\n---\n${opcion}`;
}

function setCacheEntry(key, verdict) {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  } else if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) {
      responseCache.delete(oldestKey);
    }
  }
  responseCache.set(key, verdict);
}

function parseVerdict(rawText) {
  if (!rawText || typeof rawText !== "string") {
    return "NONE";
  }
  const cleaned = rawText.trim().toUpperCase();
  if (cleaned === "TRUE" || cleaned === "FALSE" || cleaned === "NONE") {
    return cleaned;
  }
  const match = cleaned.match(/\b(TRUE|FALSE|NONE)\b/);
  return match ? match[1] : "NONE";
}

function buildPrompt(contexto, opcion) {
  return [
    "Analiza la siguiente pregunta y contexto extraídos de un cuestionario web.",
    "Fíjate en la opción señalada por el cursor del usuario.",
    "Responde ÚNICAMENTE con la palabra TRUE si esa opción es la correcta, FALSE si es incorrecta, o NONE si no hay ninguna pregunta clara o el texto no corresponde a una opción.",
    "",
    `CONTEXTO:\n${contexto}`,
    "",
    `OPCIÓN SEÑALADA:\n${opcion}`,
  ].join("\n");
}

function saveDebugInfo(info) {
  if (!chrome?.storage?.local?.set) {
    return;
  }
  try {
    chrome.storage.local.set({
      lastDebugInfo: {
        time: new Date().toLocaleTimeString(),
        ...info,
      },
    });
  } catch (_) {
    // Ignora errores de escritura de diagnóstico.
  }
}

async function fetchModelOnce(apiKey, modelName, promptText) {
  const response = await fetch(buildGenerateEndpoint(modelName), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: promptText }],
        },
      ],
      generationConfig: {
        temperature: 0.0,
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    const err = new Error(`HTTP ${response.status}: ${errorText.slice(0, 200)}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  // En modelos con pensamiento, evita parsear bloques `thought: true`.
  const answerParts = parts.filter((part) => !part.thought);
  const effectiveParts = answerParts.length > 0 ? answerParts : parts;
  return effectiveParts.map((part) => part.text || "").join(" ");
}

async function getFallbackModels(apiKey) {
  const now = Date.now();
  if (cachedFallbackModels.length > 0 && now - cachedFallbackTimestamp < FALLBACK_CACHE_TTL_MS) {
    return cachedFallbackModels;
  }

  try {
    const response = await fetch(MODELS_ENDPOINT, {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
    });
    if (!response.ok) {
      return [];
    }
    const data = await response.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const candidates = models
      .filter((m) => {
        const methods = m?.supportedGenerationMethods || [];
        const name = (m?.name || "").toLowerCase();
        return (
          methods.includes("generateContent") &&
          !name.includes("embedding") &&
          !name.includes("imagen") &&
          !name.includes("tts") &&
          !name.includes("audio") &&
          !name.includes("robotics") &&
          name !== `models/${PRIMARY_MODEL}`
        );
      })
      .map((m) => m.name.replace(/^models\//, ""));

    // Prioriza modelos rápidos (flash / lite / hydrogen / neon) frente a modelos pesados.
    candidates.sort((a, b) => {
      const score = (name) => {
        const lower = name.toLowerCase();
        if (lower.includes("flash-lite") || lower.includes("lite")) return 0;
        if (lower.includes("flash")) return 1;
        if (lower.includes("hydrogen") || lower.includes("neon")) return 2;
        return 3;
      };
      return score(a) - score(b);
    });

    cachedFallbackModels = candidates.slice(0, 4);
    cachedFallbackTimestamp = now;
    return cachedFallbackModels;
  } catch (_) {
    return [];
  }
}

async function callGeminiWithFallback(apiKey, promptText) {
  try {
    const text = await fetchModelOnce(apiKey, PRIMARY_MODEL, promptText);
    return { text, model: PRIMARY_MODEL };
  } catch (err) {
    const retryable = err?.status === 503 || err?.status === 429 || err?.status === 500;
    if (retryable) {
      await sleep(500);
      try {
        const text = await fetchModelOnce(apiKey, PRIMARY_MODEL, promptText);
        return { text, model: PRIMARY_MODEL };
      } catch (retryErr) {
        err = retryErr;
      }
    }

    if (err?.status === 503 || err?.status === 404 || err?.status === 429) {
      const fallbacks = await getFallbackModels(apiKey);
      for (const fallbackModel of fallbacks) {
        try {
          const text = await fetchModelOnce(apiKey, fallbackModel, promptText);
          return { text, model: fallbackModel };
        } catch (_) {
          // Prueba el siguiente modelo disponible.
        }
      }
    }

    throw err;
  }
}

async function queryGemini(apiKey, contexto, opcion) {
  const { text, model } = await callGeminiWithFallback(apiKey, buildPrompt(contexto, opcion));
  return { verdict: parseVerdict(text), model };
}

async function handleAnalyzeOption(message) {
  const opcion = (message?.opcion || "").trim();
  const contexto = (message?.contexto || "").trim();

  if (!opcion) {
    return { ok: true, verdict: "NONE", cached: false };
  }

  const { geminiApiKey, enabled = true } = await chrome.storage.local.get({
    geminiApiKey: "",
    enabled: true,
  });

  if (!enabled) {
    return { ok: true, verdict: "NONE", cached: false };
  }

  const apiKey = (geminiApiKey || "").trim();
  if (!apiKey) {
    const errMsg = "Falta GEMINI_API_KEY en el popup";
    saveDebugInfo({ ok: false, verdict: "NONE", opcion: opcion.slice(0, 70), error: errMsg });
    return { ok: false, verdict: "NONE", error: errMsg };
  }

  const cacheKey = buildCacheKey(contexto, opcion);
  if (responseCache.has(cacheKey)) {
    const cachedVerdict = responseCache.get(cacheKey);
    saveDebugInfo({ ok: true, verdict: cachedVerdict, cached: true, opcion: opcion.slice(0, 70), error: "" });
    return { ok: true, verdict: cachedVerdict, cached: true };
  }

  const { verdict, model } = await queryGemini(apiKey, contexto, opcion);
  if (verdict === "TRUE" || verdict === "FALSE") {
    setCacheEntry(cacheKey, verdict);
  }
  saveDebugInfo({
    ok: true,
    verdict,
    cached: false,
    model,
    opcion: opcion.slice(0, 70),
    error: "",
  });
  return { ok: true, verdict, cached: false, model };
}

async function handleTestApiKey() {
  const { geminiApiKey = "" } = await chrome.storage.local.get({ geminiApiKey: "" });
  const apiKey = geminiApiKey.trim();
  if (!apiKey) {
    return { ok: false, error: "Introduce y guarda primero una API key." };
  }
  const { text, model } = await callGeminiWithFallback(
    apiKey,
    "Responde únicamente con la palabra OK."
  );
  return { ok: true, reply: text.trim().slice(0, 40), model };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "ANALYZE_OPTION") {
    handleAnalyzeOption(message)
      .then((result) => sendResponse(result))
      .catch((error) => {
        console.error("[QuizAssistant] Error al consultar Gemini:", error);
        saveDebugInfo({
          ok: false,
          verdict: "NONE",
          opcion: (message?.opcion || "").slice(0, 70),
          error: error.message,
        });
        sendResponse({ ok: false, verdict: "NONE", error: error.message });
      });
    return true;
  }

  if (message?.type === "TEST_API_KEY") {
    handleTestApiKey()
      .then((result) => sendResponse(result))
      .catch((error) => {
        sendResponse({ ok: false, error: error.message });
      });
    return true;
  }

  if (message?.type === "CLEAR_CACHE") {
    responseCache.clear();
    cachedFallbackModels = [];
    cachedFallbackTimestamp = 0;
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
