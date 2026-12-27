// humanize.js
let humanizeInProgress = false;

const MIN_WORDS = 10;
const MAX_WORDS = 25000;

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
  if (actions) actions.style.display = "flex";
}

function setButton(disabled, label) {
  const button = getElement("humanizeButton");
  if (!button) return;

  button.disabled = disabled;
  button.textContent = label;
}

function updateHumanizeButton() {
  if (humanizeInProgress) return;

  const input = getElement("inputText");
  const balanceEl = getElement("humanizerCredits");
  const button = getElement("humanizeButton");

  if (!input || !balanceEl || !button) return;

  const words = countWords(input.value);
  const balanceUsd = Number(balanceEl.dataset.balanceUsd);
  const costCents = calculateCostCents(words);
  const costUsd = costCents / 100;

  if (!Number.isFinite(balanceUsd)) {
    setButton(true, "Checking balance...");
  } else if (words < MIN_WORDS) {
    setButton(true, "✦ Humanize");
  } else if (words > MAX_WORDS) {
    setButton(true, "Maximum 25,000 words");
  } else if (balanceUsd + 0.000001 < costUsd) {
    setButton(true, "Insufficient balance");
  } else {
    setButton(false, "✦ Humanize");
  }
}

function waitForFirebaseUser() {
  return new Promise((resolve, reject) => {
    const auth = window.auth;

    if (!auth) {
      return reject(new Error("Firebase Auth is not initialized."));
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

            user
              ? resolve(user)
              : reject(new Error("Please log in."));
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

async function loadHumanizerCredits() {
  const element = getElement("humanizerCredits");

  try {
    const data = await apiFetch("/api/humanize/credits");

    const balanceUsd = Number(data.humanizerBalance ?? 0);

    if (!Number.isFinite(balanceUsd) || balanceUsd < 0) {
      throw new Error("Invalid balance.");
    }

    if (element) {
      element.dataset.balanceUsd = balanceUsd.toFixed(2);
      element.textContent = formatUsd(balanceUsd * 100);
    }

    updateCreditPreview();

    return balanceUsd;
  } catch (error) {
    console.error("[Humanizer] Balance load failed:", error);

    if (element) {
      element.textContent = "Unavailable";
    }

    showMessage(error.message);
    setButton(true, "Balance unavailable");

    return null;
  }
}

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
      showMessage(`Enter at least ${MIN_WORDS} words.`);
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

function updateBalanceFromEvent(event) {
  // The current backend streams provider events unchanged. If a future
  // backend event includes a dollar balance, accept that field only.
  const balanceUsd = event?.plagx?.humanizerBalance;
  if (balanceUsd === undefined) return;

  const value = Number(balanceUsd);
  if (!Number.isFinite(value) || value < 0) return;

  const element = getElement("humanizerCredits");
  if (element) {
    element.dataset.balanceUsd = value.toFixed(2);
    element.textContent = formatUsd(value * 100);
  }
}

async function humanizeText() {
  if (humanizeInProgress) return;

  const input = getElement("inputText");
  const button = getElement("humanizeButton");
  const shell = getElement("humanizerShell");
  const outputStatus = getElement("outputStatus");

  if (!input || !button) return;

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

  shell?.classList.add("is-processing");

  if (outputStatus) {
    outputStatus.textContent = "Connecting...";
  }

  setResultMessage(
    "Your humanized text will appear here as paragraphs finish."
  );

  const paragraphs = [];
  let completedOutput = "";
  let streamError = null;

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
      const errorData = await response.json().catch(() => ({}));

      throw new Error(
        errorData.error ||
        `Humanization request failed (${response.status})`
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

    async function handleLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;

      const event = JSON.parse(trimmed);

      updateBalanceFromEvent(event);

      if (event.type === "start") {
        if (outputStatus) {
          outputStatus.textContent = "Humanizing...";
        }

        showMessage(
          `Request accepted · Estimated cost ${formatUsd(
            calculateCostCents(words)
          )}`
        );
      } else if (event.type === "progress") {
        if (outputStatus) {
          outputStatus.textContent =
            `Writing ${event.paragraphs} paragraphs...`;
        }
      } else if (event.type === "paragraph") {
        paragraphs[event.index] = event.text;

        const liveText = paragraphs
          .filter(value => typeof value === "string")
          .join("\n\n");

        setOutputText(liveText);

        if (outputStatus) {
          outputStatus.textContent = "Writing...";
        }
      } else if (event.type === "done") {
        completedOutput =
          event.output ||
          paragraphs.filter(Boolean).join("\n\n");

        setOutputText(completedOutput);

        if (outputStatus) {
          outputStatus.textContent = "Completed";
        }

        showMessage(
          `Completed · ${formatUsd(calculateCostCents(words))} charged`
        );
      } else if (event.type === "error") {
        streamError =
          event.error?.message ||
          event.message ||
          "Humanization failed.";

        throw new Error(streamError);
      }
    }

    while (true) {
      const { value, done } = await reader.read();

      if (done) break;

      buffer += decoder.decode(value, { stream: true });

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

    if (!completedOutput && !streamError) {
      throw new Error(
        "The stream ended before a completed result was received. Check History before retrying."
      );
    }
  } catch (error) {
    console.error("[Humanizer] Failed:", error);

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

    if (!completedOutput) {
      setButton(
        false,
        "✦ Try again only after checking History"
      );
    }
  }
}

/* =========================================================
   HISTORY — USER-SCOPED THROUGH THE BACKEND
========================================================= */

let historyNextCursor = null;
let historyLoading = false;

function historyElements() {
  return {
    overlay: getElement("historyOverlay"),
    list: getElement("historyList"),
    message: getElement("historyMessage"),
    more: getElement("historyLoadMore")
  };
}

function getHistoryItems(data) {
  if (Array.isArray(data)) return data;

  return (
    data.results ||
    data.data ||
    data.items ||
    data.history ||
    []
  );
}

function formatHistoryDate(value) {
  if (!value) return "Date unavailable";

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : date.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
}

function openHistoryDialog() {
  const { overlay } = historyElements();

  if (!overlay) return;

  overlay.hidden = false;
  document.body.style.overflow = "hidden";

  loadHumanizerHistory(true);
}

function closeHistoryDialog() {
  const { overlay } = historyElements();

  if (!overlay) return;

  overlay.hidden = true;
  document.body.style.overflow = "";
}

function renderHistoryItems(items, append = false) {
  const { list } = historyElements();

  if (!list) return;

  if (!append) {
    list.replaceChildren();
  }

  if (!items.length && !append) {
    const empty = document.createElement("div");

    empty.className = "history-empty";
    empty.textContent = "No humanization history yet.";

    list.append(empty);
    return;
  }

  for (const item of items) {
    if (!item?.id) continue;

    const button = document.createElement("button");

    button.type = "button";
    button.className = "history-item";
    button.dataset.historyId = item.id;

    const title = document.createElement("span");

    title.className = "history-item-title";
    title.textContent = (
      item.input ||
      item.preview ||
      item.output ||
      "Humanized document"
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 85) || "Humanized document";

    const preview = document.createElement("span");

    preview.className = "history-item-preview";
    preview.textContent = (
      item.preview ||
      item.output ||
      item.input ||
      "Open to view this document."
    )
      .replace(/\s+/g, " ")
      .trim();

    const meta = document.createElement("span");
    meta.className = "history-item-meta";

    const date = document.createElement("span");

    date.textContent = formatHistoryDate(
      item.created_at || item.createdAt
    );

    const usage = document.createElement("span");

    const inputWords = item.usage?.input_words;

    usage.textContent =
      inputWords != null
        ? `${inputWords} input words`
        : "Humanized";

    meta.append(date, usage);
    button.append(title, preview, meta);
    list.append(button);
  }
}

async function loadHumanizerHistory(reset = false) {
  if (historyLoading) return;

  const { list, message, more } = historyElements();

  if (!list) return;

  historyLoading = true;

  if (reset) {
    historyNextCursor = null;
    list.replaceChildren();

    const loading = document.createElement("div");

    loading.className = "history-empty";
    loading.textContent = "Loading your history...";

    list.append(loading);
  }

  if (message) message.textContent = "Loading...";
  if (more) more.hidden = true;

  try {
    const params = new URLSearchParams({
      limit: "20"
    });

    if (!reset && historyNextCursor) {
      params.set("starting_after", historyNextCursor);
    }

    const data = await apiFetch(
      `/api/humanize/history?${params.toString()}`
    );

    const items = getHistoryItems(data);

    renderHistoryItems(items, !reset);

    historyNextCursor =
      data.next_cursor ||
      data.nextCursor ||
      data.pagination?.next_cursor ||
      (
        items.length === 20
          ? items[items.length - 1]?.id
          : null
      ) ||
      null;

    if (more) {
      more.hidden = !historyNextCursor;
    }

    if (message) {
      message.textContent = items.length
        ? `${items.length} report${items.length === 1 ? "" : "s"} loaded`
        : "Your history is empty";
    }
  } catch (error) {
    console.error("[Humanizer] History load failed:", error);

    if (reset) {
      list.replaceChildren();

      const failed = document.createElement("div");

      failed.className = "history-empty";
      failed.textContent =
        error.message || "Unable to load history.";

      list.append(failed);
    }

    if (message) {
      message.textContent = "Could not load history";
    }
  } finally {
    historyLoading = false;
  }
}

async function openHumanizerHistoryItem(id) {
  const { message } = historyElements();

  if (message) {
    message.textContent = "Opening report...";
  }

  try {
    const data = await apiFetch(
      `/api/humanize/history/${encodeURIComponent(id)}`
    );

    if (
      typeof data.input === "string" &&
      getElement("inputText")
    ) {
      getElement("inputText").value = data.input;
      updateCreditPreview();
    }

    const output =
      data.output ||
      data.original_output ||
      "";

    if (!output) {
      throw new Error(
        "This history item has no saved output."
      );
    }

    getElement("humanizerShell")?.classList.add(
      "is-processing"
    );

    setOutputText(output);

    const status = getElement("outputStatus");

    if (status) {
      status.textContent = "History";
    }

    closeHistoryDialog();

    showActionMessage(
      `Loaded previous report · ${formatHistoryDate(data.created_at)}`
    );

    document.getElementById("outputCard")?.scrollIntoView({
      behavior: "smooth",
      block: "nearest"
    });
  } catch (error) {
    console.error(
      "[Humanizer] Could not open history item:",
      error
    );

    if (message) {
      message.textContent = error.message;
    }
  }
}

function bindHistory() {
  getElement("historyButton")?.addEventListener(
    "click",
    openHistoryDialog
  );

  getElement("historyClose")?.addEventListener(
    "click",
    closeHistoryDialog
  );

  getElement("historyLoadMore")?.addEventListener(
    "click",
    () => loadHumanizerHistory(false)
  );

  getElement("historyOverlay")?.addEventListener(
    "click",
    event => {
      if (event.target?.id === "historyOverlay") {
        closeHistoryDialog();
      }
    }
  );

  getElement("historyList")?.addEventListener(
    "click",
    event => {
      const item = event.target.closest("[data-history-id]");

      if (item?.dataset.historyId) {
        openHumanizerHistoryItem(item.dataset.historyId);
      }
    }
  );

  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      closeHistoryDialog();
    }
  });
}

function bindOutputActions() {
  getElement("copyHumanizedBtn")?.addEventListener(
    "click",
    async () => {
      const output =
        getElement("resultBox")
          ?.querySelector(".humanized-text")
          ?.textContent || "";

      if (!output) return;

      try {
        await navigator.clipboard.writeText(output);
        showActionMessage("Copied to clipboard.");
      } catch {
        showActionMessage(
          "Copy failed. Please select the text and copy it."
        );
      }
    }
  );

  getElement("downloadHumanizedBtn")?.addEventListener(
    "click",
    () => {
      const output =
        getElement("resultBox")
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
      a.click();

      URL.revokeObjectURL(url);
    }
  );

  getElement("clearTextButton")?.addEventListener(
    "click",
    () => {
      const input = getElement("inputText");

      if (input) input.value = "";

      getElement("resultBox")?.replaceChildren();

      const actions = getElement("outputActions");
      if (actions) actions.style.display = "none";

      getElement("humanizerShell")?.classList.remove(
        "is-processing"
      );

      const status = getElement("outputStatus");
      if (status) status.textContent = "Waiting for input";

      const wordCount = getElement("outputWordCount");
      if (wordCount) wordCount.textContent = "0 words";

      updateCreditPreview();
    }
  );
}

window.humanizeText = humanizeText;
window.loadHumanizerCredits = loadHumanizerCredits;
window.updateCreditPreview = updateCreditPreview;
window.updateHumanizeButton = updateHumanizeButton;
window.getHumanizerWordCount = countWords;
window.getHumanizerCreditCost = calculateCostCents;

function initializeHumanizerUI() {
  const input = getElement("inputText");
  const button = getElement("humanizeButton");

  input?.addEventListener("input", updateCreditPreview);
  button?.addEventListener("click", humanizeText);

  bindOutputActions();
  bindHistory();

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
