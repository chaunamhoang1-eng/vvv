
let humanizeInProgress = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const MIN_WORDS = 10;
const MAX_WORDS = 5000;
const POLL_INTERVAL_MS = 3000;
const MAX_POLL_ATTEMPTS = 40;

// $0.10 per 1,000 words = $0.01 per 100 words.
const PRICE_CENTS_PER_100_WORDS = 1;

function countWords(text) {
  const trimmed = String(text || "").trim();
  return trimmed ? trimmed.split(/\s+/u).length : 0;
}

function calculateCostCents(words) {
  return words > 0
    ? Math.ceil(words / 100) * PRICE_CENTS_PER_100_WORDS
    : 0;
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

function setResultMessage(message) {
  const box = getElement("resultBox");
  if (!box) return;

  box.replaceChildren();
  box.textContent = message;
}

function setHumanizeButtonState(disabled, text) {
  const button = getElement("humanizeButton");
  if (!button) return;

  button.disabled = disabled;
  button.textContent = text;
}

function getDisplayedBalanceCents() {
  const element = getElement("humanizerCredits");
  if (!element) return null;

  const value = element.dataset.balanceCents;

  if (value === undefined || value === "") return null;

  const cents = Number(value);
  return Number.isFinite(cents) && cents >= 0 ? cents : null;
}

function updateHumanizeButton() {
  const button = getElement("humanizeButton");
  const input = getElement("inputText");

  if (!button || !input || humanizeInProgress) return;

  const balanceCents = getDisplayedBalanceCents();
  const words = countWords(input.value);
  const costCents = calculateCostCents(words);

  if (balanceCents === null) {
    setHumanizeButtonState(true, "Checking Balance...");
  } else if (words < MIN_WORDS) {
    setHumanizeButtonState(true, "Humanize Text");
  } else if (words > MAX_WORDS) {
    setHumanizeButtonState(true, "Maximum 5,000 Words");
  } else if (balanceCents < costCents) {
    setHumanizeButtonState(true, "Insufficient Balance");
  } else {
    setHumanizeButtonState(false, "Humanize Text");
  }
}

// ================= FIREBASE AUTH =================

function waitForFirebaseUser() {
  return new Promise((resolve, reject) => {
    const auth = window.auth;

    if (!auth) {
      reject(new Error("Firebase Auth is not initialized."));
      return;
    }

    if (auth.currentUser) {
      resolve(auth.currentUser);
      return;
    }

    let unsubscribe;
    let settled = false;

    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      if (unsubscribe) unsubscribe();
      callback(value);
    };

    import("https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js")
      .then(({ onAuthStateChanged }) => {
        unsubscribe = onAuthStateChanged(
          auth,
          user => finish(resolve, user),
          error => finish(reject, error)
        );
      })
      .catch(error => finish(reject, error));
  });
}

async function getAuthToken() {
  const user = await waitForFirebaseUser();

  if (!user) {
    throw new Error("Please log in to use the Humanizer.");
  }

  return user.getIdToken();
}

// ================= API REQUESTS =================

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

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error(`Invalid server response (${response.status}).`);
  }

  if (!response.ok) {
    const error = new Error(
      data.error || data.message || `Request failed (${response.status}).`
    );

    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

// ================= USD BALANCE =================

function readBalanceCents(data) {
  if (data.humanizerBalanceCents !== undefined) {
    return Number(data.humanizerBalanceCents);
  }

  if (data.humanizerBalanceUsd !== undefined) {
    return Math.round(Number(data.humanizerBalanceUsd) * 100);
  }

  return NaN;
}

async function loadHumanizerBalance() {
  const element = getElement("humanizerCredits");

  try {
    const data = await apiFetch("/api/humanize/credits", {
      method: "GET"
    });

    const balanceCents = readBalanceCents(data);

    if (!Number.isSafeInteger(balanceCents) || balanceCents < 0) {
      throw new Error("Invalid Humanizer balance returned by server.");
    }

    if (element) {
      element.dataset.balanceCents = String(balanceCents);
      element.textContent = formatUsd(balanceCents);
    }

    updateCreditPreview();
    return balanceCents;

  } catch (error) {
    console.error("[Humanizer] Balance loading failed:", error);

    if (element) {
      element.textContent = "Unavailable";
      delete element.dataset.balanceCents;
    }

    setHumanizeButtonState(true, "Balance Unavailable");
    showMessage(error.message || "Unable to load Humanizer balance.");

    return null;
  }
}

// Keep the old function name available for existing HTML.
async function loadHumanizerCredits() {
  return loadHumanizerBalance();
}

// ================= WORD / COST PREVIEW =================

function updateCreditPreview() {
  const input = getElement("inputText");
  const wordElement = getElement("wordCount");
  const costElement = getElement("creditsRequired");

  if (!input) return;

  const words = countWords(input.value);
  const costCents = calculateCostCents(words);
  const balanceCents = getDisplayedBalanceCents();

  if (wordElement) {
    wordElement.textContent = words.toLocaleString();
  }

  if (costElement) {
    costElement.textContent = words > MAX_WORDS
      ? "Maximum exceeded"
      : formatUsd(costCents);
  }

  updateHumanizeButton();

  if (humanizeInProgress) return;

  if (words === 0) {
    showMessage("");
  } else if (words < MIN_WORDS) {
    showMessage(`Enter at least ${MIN_WORDS} words to continue.`);
  } else if (words > MAX_WORDS) {
    showMessage(`Maximum ${MAX_WORDS.toLocaleString()} words per request.`);
  } else if (balanceCents !== null && balanceCents < costCents) {
    showMessage(
      `This text costs ${formatUsd(costCents)}, but your balance is ${formatUsd(balanceCents)}.`
    );
  } else {
    showMessage(
      `${words.toLocaleString()} words · Estimated cost: ${formatUsd(costCents)}`
    );
  }
}

// ================= RENDER OUTPUT =================

function renderHumanizedOutput(text, wordCount, costCents) {
  const resultBox = getElement("resultBox");
  if (!resultBox) return;

  resultBox.replaceChildren();

  const heading = document.createElement("h3");
  heading.className = "output-heading";
  heading.textContent = "Humanized Output:";

  const output = document.createElement("div");
  output.className = "humanized-text";
  output.style.whiteSpace = "pre-wrap";
  output.style.overflowWrap = "anywhere";
  output.textContent = text;

  const usage = document.createElement("p");
  usage.className = "output-usage";
  usage.textContent =
    `Words submitted: ${Number(wordCount).toLocaleString()} · Amount charged: ${formatUsd(costCents)}`;

  resultBox.append(heading, output, usage);
  showActionMessage("");

  const actions = getElement("outputActions");
  if (actions) actions.style.display = "flex";
}

// ================= HUMANIZE REQUEST =================

async function humanizeText() {
  if (humanizeInProgress) return;

  const input = getElement("inputText");
  const toneSelect = getElement("toneSelect");
  const button = getElement("humanizeButton");

  if (!input || !toneSelect || !button) {
    console.error("[Humanizer] Required UI elements are missing.");
    showMessage("Humanizer page is missing required elements.");
    return;
  }

  const text = input.value.trim();
  const tone = toneSelect.value;
  const wordCount = countWords(text);

  if (wordCount < MIN_WORDS) {
    showMessage(`Please enter at least ${MIN_WORDS} words.`);
    return;
  }

  if (wordCount > MAX_WORDS) {
    showMessage(`Maximum ${MAX_WORDS.toLocaleString()} words per request.`);
    return;
  }

  humanizeInProgress = true;
  button.disabled = true;
  button.textContent = "Submitting...";

  showActionMessage("");
  setResultMessage("Checking login and USD balance...");

  try {
    console.log("[Humanizer] Checking balance");

    const balanceData = await apiFetch("/api/humanize/credits", {
      method: "GET"
    });

    const balanceCents = readBalanceCents(balanceData);
    const estimatedCostCents = calculateCostCents(wordCount);

    if (!Number.isSafeInteger(balanceCents) || balanceCents < 0) {
      throw new Error("The server returned an invalid USD balance.");
    }

    const balanceElement = getElement("humanizerCredits");

    if (balanceElement) {
      balanceElement.dataset.balanceCents = String(balanceCents);
      balanceElement.textContent = formatUsd(balanceCents);
    }

    if (balanceCents < estimatedCostCents) {
      showMessage(
        `This request costs ${formatUsd(estimatedCostCents)}, but you have ${formatUsd(balanceCents)}.`
      );

      setResultMessage("Insufficient Humanizer balance.");
      return;
    }

    setResultMessage(`Submitting ${wordCount.toLocaleString()} words...`);

    console.log("[Humanizer] Sending POST /api/humanize");

    const data = await apiFetch("/api/humanize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, tone })
    });

    if (data.jobId == null) {
      throw new Error("The server did not return a job ID.");
    }

    const jobId = data.jobId;
    const chargedCents = Number(
      data.costCents ?? estimatedCostCents
    );

    showMessage(
      `Job accepted. ${formatUsd(chargedCents)} charged.`
    );

    setResultMessage("Humanizing your text. Please wait...");

    for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
      await sleep(POLL_INTERVAL_MS);

      const job = await apiFetch(
        `/api/humanize/jobs/${encodeURIComponent(jobId)}`,
        { method: "GET" }
      );

      const status = String(job.status || "").toLowerCase();

      if (["done", "completed", "succeeded", "success"].includes(status)) {
        const outputText =
          typeof job.text === "string" ? job.text :
          typeof job.resultText === "string" ? job.resultText : "";

        if (!outputText) {
          setResultMessage(
            "The job completed, but no output text was returned."
          );
          return;
        }

        const finalCostCents = Number(
          job.costCents ??
          data.costCents ??
          estimatedCostCents
        );

        renderHumanizedOutput(
          outputText,
          job.wordCount ?? wordCount,
          finalCostCents
        );

        showMessage("Humanization completed successfully.");

        await loadHumanizerBalance();
        return;
      }

      if (["failed", "error", "cancelled", "canceled"].includes(status)) {
        throw new Error(
          job.error || job.errorMessage || "Humanization failed."
        );
      }

      const percent = job.progress?.percent;

      setResultMessage(
        typeof percent === "number"
          ? `Processing... ${percent}%`
          : "Humanizing your text. Please wait..."
      );
    }

    setResultMessage(
      "Processing is taking longer than expected. Check job status before submitting again."
    );

  } catch (error) {
    console.error("[Humanizer] Request failed:", error);

    setResultMessage(`Error: ${error.message}`);
    showMessage(error.message || "An unexpected error occurred.");

    if (error.data) {
      const serverBalance = readBalanceCents(error.data);

      if (Number.isSafeInteger(serverBalance) && serverBalance >= 0) {
        const element = getElement("humanizerCredits");

        if (element) {
          element.dataset.balanceCents = String(serverBalance);
          element.textContent = formatUsd(serverBalance);
        }
      }
    }

  } finally {
    humanizeInProgress = false;

    const balanceCents = await loadHumanizerBalance();

    if (balanceCents === null) {
      setHumanizeButtonState(true, "Balance Unavailable");
    } else {
      updateCreditPreview();
    }
  }
}

// ================= INITIALIZATION =================

window.humanizeText = humanizeText;
window.loadHumanizerBalance = loadHumanizerBalance;
window.loadHumanizerCredits = loadHumanizerCredits;
window.updateCreditPreview = updateCreditPreview;
window.updateHumanizeButton = updateHumanizeButton;
window.getHumanizerWordCount = countWords;
window.getHumanizerCostCents = calculateCostCents;

// Compatibility alias for existing scripts.
window.getHumanizerCreditCost = calculateCostCents;

function initializeHumanizerUI() {
  const input = getElement("inputText");
  const button = getElement("humanizeButton");
  const refreshButton = getElement("refreshCreditsButton");

  if (input && !input.dataset.humanizerInputBound) {
    input.dataset.humanizerInputBound = "true";
    input.addEventListener("input", updateCreditPreview);
  }

  if (button && !button.dataset.humanizerClickBound) {
    button.dataset.humanizerClickBound = "true";

    button.addEventListener("click", async () => {
      console.log("[Humanizer] Button clicked");

      try {
        await humanizeText();
      } catch (error) {
        console.error("[Humanizer] Click handler failed:", error);
        showMessage(error.message || "Humanization failed.");
      }
    });
  }

  if (refreshButton && !refreshButton.dataset.humanizerRefreshBound) {
    refreshButton.dataset.humanizerRefreshBound = "true";

    refreshButton.addEventListener("click", async () => {
      refreshButton.disabled = true;

      try {
        await loadHumanizerBalance();
      } finally {
        refreshButton.disabled = false;
      }
    });
  }

  updateCreditPreview();
  loadHumanizerBalance();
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
