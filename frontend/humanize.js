
/* =========================================================
   PLAGX HUMANIZER — STUDYSOLUTIONS STREAMING
   Firebase 12.7.0
   Pricing: $0.10 per 1,000 words
========================================================= */

let humanizeInProgress = false;

const MIN_WORDS = 10;
const MAX_WORDS = 25000;

/* =========================================================
   HELPERS
========================================================= */

function countWords(text) {
  const value = String(text || "").trim();
  return value ? value.split(/\s+/u).length : 0;
}

function calculateCostCents(words) {
  return words > 0 ? Math.ceil(words / 100) : 0;
}

function formatUsd(cents) {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

function getElement(id) {
  return document.getElementById(id);
}

function showMessage(message) {
  const element = getElement("creditMessage");
  if (element) element.textContent = message || "";
}

function showActionMessage(message) {
  const element = getElement("outputActionMessage");
  if (element) element.textContent = message || "";
}

/* =========================================================
   OUTPUT DISPLAY
========================================================= */

function setResultMessage(message) {
  const box = getElement("resultBox");
  if (!box) return;

  box.replaceChildren();

  const placeholder = document.createElement("div");
  placeholder.className = "output-placeholder";

  const p = document.createElement("p");
  p.textContent = message;

  placeholder.append(p);
  box.append(placeholder);
}

function setOutputText(text) {
  const box = getElement("resultBox");
  if (!box) return;

  box.replaceChildren();

  const output = document.createElement("div");
  output.className = "humanized-text";
  output.textContent = text;

  box.append(output);

  const count = countWords(text);

  const wordCount = getElement("outputWordCount");

  if (wordCount) {
    wordCount.textContent = `${count.toLocaleString()} words`;
  }

  const actions = getElement("outputActions");

  if (actions) {
    actions.style.display = "flex";
  }
}

function setButton(disabled, label) {
  const button = getElement("humanizeButton");

  if (!button) return;

  button.disabled = disabled;
  button.textContent = label;
}

/* =========================================================
   BUTTON STATE & COST PREVIEW
========================================================= */

function updateHumanizeButton() {
  if (humanizeInProgress) return;

  const input = getElement("inputText");
  const balanceEl = getElement("humanizerCredits");
  const button = getElement("humanizeButton");

  if (!input || !balanceEl || !button) return;

  const words = countWords(input.value);
  const balanceCents = Number(balanceEl.dataset.balanceCents);
  const cost = calculateCostCents(words);

  if (!Number.isFinite(balanceCents)) {
    setButton(true, "Checking balance...");
  } else if (words < MIN_WORDS) {
    setButton(true, "✦ Humanize");
  } else if (words > MAX_WORDS) {
    setButton(true, "Maximum 25,000 words");
  } else if (balanceCents < cost) {
    setButton(true, "Insufficient balance");
  } else {
    setButton(false, "✦ Humanize");
  }
}

/* =========================================================
   FIREBASE AUTH
========================================================= */

function waitForFirebaseUser() {
  return new Promise((resolve, reject) => {
    const auth = window.auth;

    if (!auth) {
      return reject(
        new Error("Firebase Auth is not initialized.")
      );
    }

    if (auth.currentUser) {
      return resolve(auth.currentUser);
    }

    let unsubscribe;

    import("https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js")
      .then(({ onAuthStateChanged }) => {
        unsubscribe = onAuthStateChanged(
          auth,
          user => {
            if (unsubscribe) unsubscribe();

            if (user) {
              resolve(user);
            } else {
              reject(new Error("Please log in."));
            }
          },
          reject
        );
      })
      .catch(reject);
  });
}

async function getAuthToken() {
  const user = await waitForFirebaseUser();
  return user.getIdToken();
}

/* =========================================================
   API REQUEST
========================================================= */

async function apiFetch(url, options = {}) {
  const token = await getAuthToken();

  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    },
    credentials: "same-origin"
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data.error ||
      data.message ||
      `Request failed (${response.status})`
    );

    error.status = response.status;
    error.data = data;

    throw error;
  }

  return data;
}

/* =========================================================
   LOAD USER HUMANIZER BALANCE
========================================================= */

async function loadHumanizerCredits() {
  const element = getElement("humanizerCredits");

  try {
    const data = await apiFetch("/api/humanize/credits");

    const cents = Number(
      data.humanizerBalanceCents ?? 0
    );

    if (!Number.isFinite(cents) || cents < 0) {
      throw new Error("Invalid balance.");
    }

    if (element) {
      element.dataset.balanceCents = String(cents);
      element.textContent = formatUsd(cents);
    }

    updateCreditPreview();

    return cents;

  } catch (error) {
    console.error(
      "[Humanizer] Balance load failed:",
      error
    );

    if (element) {
      element.textContent = "Unavailable";
    }

    showMessage(error.message);

    setButton(true, "Balance unavailable");

    return null;
  }
}

/* =========================================================
   LIVE WORD COUNT & PRICE PREVIEW
========================================================= */

function updateCreditPreview() {
  const input = getElement("inputText");

  if (!input) return;

  const words = countWords(input.value);
  const cost = calculateCostCents(words);

  const wordEl = getElement("wordCount");
  const costEl = getElement("creditsRequired");

  if (wordEl) {
    wordEl.textContent = words.toLocaleString();
  }

  if (costEl) {
    costEl.textContent =
      words > MAX_WORDS
        ? "Maximum exceeded"
        : formatUsd(cost);
  }

  if (!humanizeInProgress) {
    if (!words) {
      showMessage("");
    } else if (words < MIN_WORDS) {
      showMessage(
        `Enter at least ${MIN_WORDS} words.`
      );
    } else if (words > MAX_WORDS) {
      showMessage(
        `Maximum ${MAX_WORDS.toLocaleString()} words per request.`
      );
    } else {
      showMessage(
        `${words.toLocaleString()} words · Estimated cost ${formatUsd(cost)}`
      );
    }
  }

  updateHumanizeButton();
}

/* =========================================================
   UPDATE BALANCE FROM STREAM EVENTS
========================================================= */

function updateBalanceFromEvent(event) {
  const cents =
    event?.plagx?.humanizerBalanceCents ??
    event?.plagx?.balanceCents;

  if (cents === undefined) return;

  const element = getElement("humanizerCredits");

  if (element) {
    element.dataset.balanceCents = String(cents);
    element.textContent = formatUsd(cents);
  }
}

/* =========================================================
   MAIN HUMANIZE FUNCTION
========================================================= */

async function humanizeText() {
  if (humanizeInProgress) return;

  const input = getElement("inputText");
  const shell = getElement("humanizerShell");
  const outputStatus = getElement("outputStatus");

  if (!input) return;

  const text = input.value.trim();
  const words = countWords(text);

  if (words < MIN_WORDS) {
    return showMessage(
      `Please enter at least ${MIN_WORDS} words.`
    );
  }

  if (words > MAX_WORDS) {
    return showMessage(
      `Maximum ${MAX_WORDS.toLocaleString()} words per request.`
    );
  }

  humanizeInProgress = true;

  setButton(true, "Humanizing...");

  showMessage("Connecting to StudySolutions...");
  showActionMessage("");

  // Show the second panel.
  shell?.classList.add("is-processing");

  if (outputStatus) {
    outputStatus.textContent = "Connecting...";
  }

  setResultMessage(
    "Your humanized text will appear here as paragraphs finish."
  );

  const paragraphs = [];

  let completedOutput = "";
  let requestStarted = false;

  try {
    const token = await getAuthToken();

    const response = await fetch("/api/humanize", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/x-ndjson"
      },
      body: JSON.stringify({
        text,
        stream: true
      })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(
        () => ({})
      );

      throw new Error(
        errorData.error ||
        `Humanization failed (${response.status})`
      );
    }

    if (!response.body) {
      throw new Error(
        "Streaming is not supported by this connection."
      );
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";

    /* -----------------------------------------
       PROCESS EACH NDJSON EVENT
    ----------------------------------------- */

    async function handleLine(line) {
      const trimmed = line.trim();

      if (!trimmed) return;

      const event = JSON.parse(trimmed);

      updateBalanceFromEvent(event);

      // Request accepted.
      if (event.type === "start") {
        requestStarted = true;

        if (outputStatus) {
          outputStatus.textContent = "Humanizing...";
        }

        showMessage(
          `Request accepted · Estimated cost ${formatUsd(
            calculateCostCents(words)
          )}`
        );
      }

      // Provider paragraph progress.
      else if (event.type === "progress") {
        if (outputStatus) {
          outputStatus.textContent =
            `Writing ${event.paragraphs} paragraphs...`;
        }
      }

      // Live paragraph output.
      else if (event.type === "paragraph") {
        if (
          Number.isInteger(event.index) &&
          typeof event.text === "string"
        ) {
          paragraphs[event.index] = event.text;
        }

        const liveText = paragraphs
          .filter(value => typeof value === "string")
          .join("\n\n");

        setOutputText(liveText);

        if (outputStatus) {
          outputStatus.textContent = "Writing...";
        }
      }

      // Completed document.
      else if (event.type === "done") {
        completedOutput =
          event.output ||
          paragraphs
            .filter(value => typeof value === "string")
            .join("\n\n");

        setOutputText(completedOutput);

        if (outputStatus) {
          outputStatus.textContent = "Completed";
        }

        showMessage(
          `Completed · ${formatUsd(
            calculateCostCents(words)
          )} charged`
        );
      }

      // Provider error.
      else if (event.type === "error") {
        throw new Error(
          event.error?.message ||
          event.message ||
          "Humanization failed."
        );
      }
    }

    /* -----------------------------------------
       READ STREAM
    ----------------------------------------- */

    while (true) {
      const { value, done } = await reader.read();

      if (done) break;

      buffer += decoder.decode(value, {
        stream: true
      });

      const lines = buffer.split("\n");

      buffer = lines.pop() || "";

      for (const line of lines) {
        await handleLine(line);
      }
    }

    buffer += decoder.decode();

    if (buffer.trim()) {
      await handleLine(buffer);
    }

    if (!completedOutput) {
      throw new Error(
        requestStarted
          ? "The stream ended before completion. Check History before retrying."
          : "No completed result received. Check History before retrying."
      );
    }

  } catch (error) {
    console.error(
      "[Humanizer] Failed:",
      error
    );

    if (outputStatus) {
      outputStatus.textContent = "Error";
    }

    showMessage(error.message);

    if (!completedOutput) {
      setResultMessage(error.message);
    }

  } finally {
    humanizeInProgress = false;

    await loadHumanizerCredits();

    updateCreditPreview();

    if (completedOutput) {
      setButton(false, "✦ Humanize");
    } else {
      setButton(
        false,
        "✦ Check History before retrying"
      );
    }
  }
}

/* =========================================================
   COPY OUTPUT
========================================================= */

function bindOutputActions() {
  getElement("copyHumanizedBtn")?.addEventListener(
    "click",
    async () => {
      const output = getElement("resultBox")
        ?.querySelector(".humanized-text")
        ?.textContent || "";

      if (!output) return;

      try {
        await navigator.clipboard.writeText(output);

        showActionMessage("Copied to clipboard.");

      } catch {
        showActionMessage(
          "Copy failed. Please select and copy the text."
        );
      }
    }
  );

  /* =======================================================
     DOWNLOAD OUTPUT
  ======================================================= */

  getElement("downloadHumanizedBtn")?.addEventListener(
    "click",
    () => {
      const output = getElement("resultBox")
        ?.querySelector(".humanized-text")
        ?.textContent || "";

      if (!output) return;

      const blob = new Blob(
        [output],
        { type: "text/plain;charset=utf-8" }
      );

      const url = URL.createObjectURL(blob);

      const a = document.createElement("a");

      a.href = url;
      a.download = "plagx-humanized.txt";

      document.body.appendChild(a);
      a.click();
      a.remove();

      URL.revokeObjectURL(url);
    }
  );

  /* =======================================================
     CLEAR INPUT
  ======================================================= */

  getElement("clearTextButton")?.addEventListener(
    "click",
    () => {
      const input = getElement("inputText");

      if (input) {
        input.value = "";
      }

      getElement("resultBox")?.replaceChildren();

      const actions = getElement("outputActions");

      if (actions) {
        actions.style.display = "none";
      }

      getElement("humanizerShell")
        ?.classList.remove("is-processing");

      if (getElement("outputStatus")) {
        getElement("outputStatus").textContent =
          "Waiting for input";
      }

      if (getElement("outputWordCount")) {
        getElement("outputWordCount").textContent =
          "0 words";
      }

      showActionMessage("");

      updateCreditPreview();
    }
  );
}

/* =========================================================
   GLOBAL FUNCTIONS
========================================================= */

window.humanizeText = humanizeText;
window.loadHumanizerCredits = loadHumanizerCredits;
window.updateCreditPreview = updateCreditPreview;
window.updateHumanizeButton = updateHumanizeButton;

window.getHumanizerWordCount = countWords;
window.getHumanizerCreditCost = calculateCostCents;

/* =========================================================
   INITIALIZATION
========================================================= */

function initializeHumanizerUI() {
  const input = getElement("inputText");
  const button = getElement("humanizeButton");

  input?.addEventListener(
    "input",
    updateCreditPreview
  );

  button?.addEventListener(
    "click",
    humanizeText
  );

  bindOutputActions();

  updateCreditPreview();

  loadHumanizerCredits();
}

if (document.readyState === "loading") {
  document.addEventListener(
    "DOMContentLoaded",
    initializeHumanizerUI,
    { once: true }
  );
} else {
  initializeHumanizerUI();
}
