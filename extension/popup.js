"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const enabledToggle = document.getElementById("enabledToggle");
  const apiKeyInput = document.getElementById("apiKeyInput");
  const toggleVisibilityBtn = document.getElementById("toggleVisibilityBtn");
  const saveBtn = document.getElementById("saveBtn");
  const testBtn = document.getElementById("testBtn");
  const clearCacheBtn = document.getElementById("clearCacheBtn");
  const statusMsg = document.getElementById("statusMsg");
  const debugBox = document.getElementById("debugBox");

  function setStatus(text, isError = false) {
    statusMsg.textContent = text;
    statusMsg.classList.toggle("error", isError);
  }

  function renderDebugInfo(info) {
    if (!info) {
      debugBox.textContent = "Sin escaneos recientes.";
      return;
    }
    if (!info.ok && info.error) {
      debugBox.textContent = `[${info.time || ""}] Error: ${info.error}`;
      return;
    }
    const cacheTag = info.cached ? " (caché)" : "";
    const optPreview = info.opcion ? ` · "${info.opcion}"` : "";
    debugBox.textContent = `[${info.time || ""}] Veredicto: ${info.verdict}${cacheTag}${optPreview}`;
  }

  chrome.storage.local.get(
    { enabled: true, geminiApiKey: "", lastDebugInfo: null },
    (items) => {
      enabledToggle.checked = Boolean(items.enabled);
      apiKeyInput.value = items.geminiApiKey || "";
      renderDebugInfo(items.lastDebugInfo);
    }
  );

  enabledToggle.addEventListener("change", () => {
    const enabled = enabledToggle.checked;
    chrome.storage.local.set({ enabled }, () => {
      setStatus(enabled ? "Asistente activado." : "Asistente en pausa.");
    });
  });

  toggleVisibilityBtn.addEventListener("click", () => {
    const showing = apiKeyInput.type === "text";
    apiKeyInput.type = showing ? "password" : "text";
    toggleVisibilityBtn.textContent = showing ? "Ver" : "Ocultar";
  });

  saveBtn.addEventListener("click", () => {
    const geminiApiKey = apiKeyInput.value.trim();
    const enabled = enabledToggle.checked;

    if (!geminiApiKey) {
      setStatus("Introduce una API key válida.", true);
      return;
    }

    chrome.storage.local.set({ geminiApiKey, enabled }, () => {
      setStatus("Configuración guardada.");
    });
  });

  testBtn.addEventListener("click", () => {
    setStatus("Probando conexión con Gemini...");
    chrome.runtime.sendMessage({ type: "TEST_API_KEY" }, (response) => {
      if (chrome.runtime.lastError) {
        setStatus("Error interno del service worker.", true);
        return;
      }
      if (response?.ok) {
        const modelInfo = response.model ? ` [${response.model}]` : "";
        setStatus(`Conexión OK${modelInfo}: ${response.reply || "OK"}`);
      } else {
        setStatus(`Error: ${response?.error || "desconocido"}`, true);
      }
    });
  });

  clearCacheBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "CLEAR_CACHE" }, () => {
      if (chrome.runtime.lastError) {
        setStatus("No se pudo limpiar la caché.", true);
        return;
      }
      setStatus("Caché en memoria limpiada.");
    });
  });
});
