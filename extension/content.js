(() => {
  "use strict";

  const INDICATOR_ID = "__qa-pixel-indicator";
  const DWELL_MS = 700;
  const MAX_CONTEXT_CHARS = 2500;
  const MAX_OPTION_CHARS = 600;
  const MIN_CONTEXT_DELTA = 30;

  const STATE_COLORS = {
    idle: "#2B2B2B",
    scanning: "#FFD600",
    correct: "#00E676",
    incorrect: "#FF1744",
    disabled: "transparent",
  };

  let isEnabled = true;
  let lastX = 0;
  let lastY = 0;
  let dwellTimer = null;
  let activeRequestId = 0;
  let lastScannedElement = null;

  function ensureIndicator() {
    let el = document.getElementById(INDICATOR_ID);
    if (!el) {
      el = document.createElement("div");
      el.id = INDICATOR_ID;
      el.style.cssText = [
        "position: fixed",
        "top: 0",
        "left: 0",
        "width: 6px",
        "height: 6px",
        "margin: 0",
        "padding: 0",
        "border: 0",
        "display: block",
        "visibility: visible",
        "opacity: 1",
        "transition: none",
        "filter: none",
        "color-scheme: only light",
        "forced-color-adjust: none",
        "background-image: none",
        "z-index: 2147483647",
        "pointer-events: none",
        `background-color: ${isEnabled ? STATE_COLORS.idle : STATE_COLORS.disabled}`,
      ].join(" !important; ") + " !important;";
      (document.documentElement || document.body).appendChild(el);
    }
    return el;
  }

  function setIndicatorState(state) {
    const el = ensureIndicator();
    const color = STATE_COLORS[state] || STATE_COLORS.idle;
    el.style.setProperty("background-color", color, "important");
  }

  function normalizeText(text) {
    // Conserva saltos de línea e indentación (clave en preguntas con código Python).
    return (text || "")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function extractOptionElement(target) {
    if (!target || target.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }

    // Soporte específico para cuestionarios Moodle (EducaMadrid): cada fila de opción en .answer.
    const moodleOption = target.closest(
      ".que .answer .r0, .que .answer .r1, .que .answer > div, .que .answer tr"
    );
    if (moodleOption) {
      const moodleText = normalizeText(moodleOption.innerText || moodleOption.textContent);
      if (moodleText && moodleText.length <= MAX_OPTION_CHARS) {
        return moodleOption;
      }
    }

    // Si el cursor está sobre un radio/checkbox, busca su label o contenedor cercano.
    if (target.tagName === "INPUT") {
      if (target.id) {
        const escapedId = CSS.escape ? CSS.escape(target.id) : target.id;
        const linkedLabel = document.querySelector(`label[for="${escapedId}"]`);
        if (linkedLabel && normalizeText(linkedLabel.innerText)) {
          return linkedLabel;
        }
      }
      const wrappingLabel = target.closest("label, [role='radio'], [role='checkbox'], [role='option'], li");
      if (wrappingLabel && normalizeText(wrappingLabel.innerText)) {
        return wrappingLabel;
      }
    }

    let current = target;
    let text = normalizeText(current.innerText || current.textContent);

    // Si es un elemento vacío (ej. un icono o span decorativo), sube a un contenedor interactivo cercano.
    if (!text) {
      const candidate = current.closest("label, button, a, li, [role='radio'], [role='checkbox'], [role='option']");
      if (candidate) {
        current = candidate;
        text = normalizeText(current.innerText || current.textContent);
      }
    }

    if (!text || text.length > MAX_OPTION_CHARS) {
      return null;
    }

    return current;
  }

  function buildContextAroundElement(optionEl, optionText) {
    // En Moodle, limita el contexto al bloque .que de la pregunta actual para no mezclar otras preguntas.
    const moodleQuestion = optionEl.closest(".que");
    if (moodleQuestion) {
      const formulation = moodleQuestion.querySelector(".formulation") || moodleQuestion;
      const questionText = normalizeText(formulation.innerText || formulation.textContent);
      if (questionText) {
        return questionText.slice(0, MAX_CONTEXT_CHARS);
      }
    }

    let bestContext = "";
    let current = optionEl.parentElement;

    while (current && current !== document.documentElement) {
      const candidateText = normalizeText(current.innerText || current.textContent);
      if (candidateText.length > optionText.length) {
        if (candidateText.length <= MAX_CONTEXT_CHARS) {
          bestContext = candidateText;
        } else {
          // Si este padre supera el límite y aún no tenemos suficiente contexto, recorta alrededor de la opción.
          if (bestContext.length < optionText.length + MIN_CONTEXT_DELTA) {
            const idx = candidateText.indexOf(optionText);
            if (idx >= 0) {
              const start = Math.max(0, idx - Math.floor(MAX_CONTEXT_CHARS / 2));
              bestContext = candidateText.slice(start, start + MAX_CONTEXT_CHARS);
            } else {
              bestContext = candidateText.slice(0, MAX_CONTEXT_CHARS);
            }
          }
          break;
        }
      }
      if (current === document.body) {
        break;
      }
      current = current.parentElement;
    }

    return bestContext || optionText;
  }

  function triggerScanAt(x, y, force = false) {
    if (!isEnabled) {
      return;
    }

    const rawEl = document.elementFromPoint(x, y);
    // En cuestionarios Moodle, evita disparar automáticamente sobre el enunciado o la barra lateral.
    if (!force && rawEl && rawEl.closest(".que .qtext, .que .info, .submitbtns")) {
      return;
    }
    const optionEl = extractOptionElement(rawEl);
    if (!optionEl) {
      return;
    }

    if (!force && optionEl === lastScannedElement) {
      return;
    }

    const opcion = normalizeText(optionEl.innerText || optionEl.textContent);
    if (!opcion) {
      return;
    }

    const contexto = buildContextAroundElement(optionEl, opcion);
    lastScannedElement = optionEl;

    const requestId = ++activeRequestId;
    setIndicatorState("scanning");

    chrome.runtime.sendMessage(
      {
        type: "ANALYZE_OPTION",
        opcion,
        contexto,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          if (requestId === activeRequestId) {
            setIndicatorState(isEnabled ? "idle" : "disabled");
          }
          return;
        }

        if (requestId !== activeRequestId || !isEnabled) {
          return;
        }

        if (response && response.ok === false && response.error) {
          console.warn("[QuizAssistant]", response.error);
        }

        const verdict = response && response.verdict ? response.verdict : "NONE";
        if (verdict === "TRUE") {
          setIndicatorState("correct");
        } else if (verdict === "FALSE") {
          setIndicatorState("incorrect");
        } else {
          setIndicatorState("idle");
        }
      }
    );
  }

  function onMouseMove(event) {
    lastX = event.clientX;
    lastY = event.clientY;

    if (!isEnabled) {
      return;
    }

    const hoveredEl = document.elementFromPoint(lastX, lastY);
    if (lastScannedElement && (!hoveredEl || !lastScannedElement.contains(hoveredEl))) {
      // Permite volver a escanear si se sale de la opción actual.
      lastScannedElement = null;
    }

    if (dwellTimer !== null) {
      clearTimeout(dwellTimer);
    }

    dwellTimer = setTimeout(() => {
      dwellTimer = null;
      triggerScanAt(lastX, lastY, false);
    }, DWELL_MS);
  }

  function onKeyDown(event) {
    if (!isEnabled) {
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "q") {
      if (dwellTimer !== null) {
        clearTimeout(dwellTimer);
        dwellTimer = null;
      }
      triggerScanAt(lastX, lastY, true);
    }
  }

  function loadInitialState() {
    ensureIndicator();
    chrome.storage.local.get({ enabled: true }, (items) => {
      isEnabled = Boolean(items.enabled);
      setIndicatorState(isEnabled ? "idle" : "disabled");
    });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.enabled) {
      return;
    }
    isEnabled = Boolean(changes.enabled.newValue);
    if (!isEnabled && dwellTimer !== null) {
      clearTimeout(dwellTimer);
      dwellTimer = null;
    }
    lastScannedElement = null;
    activeRequestId++;
    setIndicatorState(isEnabled ? "idle" : "disabled");
  });

  document.addEventListener("mousemove", onMouseMove, { passive: true });
  document.addEventListener("keydown", onKeyDown, true);

  loadInitialState();
})();
