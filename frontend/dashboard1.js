import {
  initializeApp,
  getApps
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged,
  signOut,
  setPersistence,
  browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

// =========================================
// FIREBASE CONFIGURATION
// =========================================

const firebaseConfig = {
  apiKey: "AIzaSyAbvVgUW6H3sJBY3Sng7JSCzyBFN1PxrnQ",
  authDomain: "login-98c26.firebaseapp.com",
  projectId: "login-98c26",
  storageBucket: "login-98c26.firebasestorage.app",
  messagingSenderId: "199892612420",
  appId: "1:199892612420:web:db0aeb5bd145f335955311"
};

const app = getApps().length
  ? getApps()[0]
  : initializeApp(firebaseConfig);

const auth = getAuth(app);

await setPersistence(auth, browserLocalPersistence);

const $ = id => document.getElementById(id);

let reports = [];
let humanizerHistory = [];
let activeFilter = "all";

const TURNITIN_COLOR = "#34d399";
const HUMANIZER_COLOR = "#a78bfa";

// =========================================
// GENERAL HELPERS
// =========================================

function dateLabel(value) {
  if (!value) return "Date unavailable";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Date unavailable";
  }

  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatNumber(value) {
  return (Number(value) || 0).toLocaleString("en-IN");
}

function formatPercentage(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) return "0%";

  const safe = Math.max(0, Math.min(100, number));

  return `${Number(safe.toFixed(2))}%`;
}

function setText(id, value) {
  const element = $(id);

  if (element) {
    element.textContent = value;
  }
}

async function authFetch(url) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("Not signed in");
  }

  const token = await user.getIdToken();

  return fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`
    }
  });
}

// =========================================
// GLOBAL DASHBOARD TRANSLATION
// =========================================

const LANGUAGE_STORAGE_KEY = "plagx_language";

const SUPPORTED_LANGUAGES = {
  en: "English",
  hi: "Hindi",
  es: "Spanish",
  fr: "French",
  de: "German",
  pt: "Portuguese",
  "zh-CN": "Chinese (Simplified)",
  "zh-TW": "Chinese (Traditional)",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  ru: "Russian",
  ar: "Arabic",
  nl: "Dutch",
  tr: "Turkish",
  bn: "Bengali"
};

let currentLanguage = "en";

let translationCache = {};

try {
  translationCache = JSON.parse(
    localStorage.getItem("plagx_translation_cache") || "{}"
  );
} catch (error) {
  console.warn("Translation cache could not be loaded.");
  translationCache = {};
}

const originalTextNodes = new Map();

function getOriginalText(node) {
  if (!originalTextNodes.has(node)) {
    originalTextNodes.set(node, node.textContent);
  }

  return originalTextNodes.get(node);
}

function shouldTranslateNode(node) {
  const parent = node.parentElement;

  if (!parent || !node.textContent.trim()) {
    return false;
  }

  if (parent.closest(
    "script, style, noscript, textarea, input, select, option, code, pre, svg"
  )) {
    return false;
  }

  if (parent.closest(
    "#profileEmail, #profileName, #profileAvatar, " +
    "#dropdownAvatar, #userName, #activityList, " +
    "#creditCount, #creditRing, #humanizerWordsRemaining, " +
    "#humanizerPercentage, #languagePicker"
  )) {
    return false;
  }

  return true;
}

async function translateText(text, targetLanguage) {
  if (targetLanguage === "en") return text;

  const cacheKey = `${targetLanguage}:${text}`;

  if (translationCache[cacheKey]) {
    return translationCache[cacheKey];
  }

  // API accepts a maximum of 450 UTF-8 bytes.
  const encoder = new TextEncoder();

  if (encoder.encode(text).length > 450) {
    return text;
  }

  const user = auth.currentUser;

  if (!user) return text;

  const token = await user.getIdToken();

  const response = await fetch("/api/translate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      text,
      sourceLanguage: "en",
      targetLanguage
    })
  });

  if (!response.ok) {
    throw new Error(`Translation failed: ${response.status}`);
  }

  const data = await response.json();

  if (!data.success || !data.translatedText) {
    throw new Error("Invalid translation response");
  }

  translationCache[cacheKey] = data.translatedText;

  localStorage.setItem(
    "plagx_translation_cache",
    JSON.stringify(translationCache)
  );

  return data.translatedText;
}

async function translateDashboard(language) {
  currentLanguage = language;

  if (language === "en") {
    for (const [node, original] of originalTextNodes) {
      if (node.isConnected) {
        node.textContent = original;
      }
    }

    return;
  }

  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT
  );

  const nodes = [];

  while (walker.nextNode()) {
    const node = walker.currentNode;

    if (shouldTranslateNode(node)) {
      nodes.push(node);
    }
  }

  // Limit concurrent API requests.
  const batchSize = 4;

  for (let i = 0; i < nodes.length; i += batchSize) {
    const batch = nodes.slice(i, i + batchSize);

    await Promise.all(
      batch.map(async node => {
        try {
          const original = getOriginalText(node);

          const translated = await translateText(
            original.trim(),
            language
          );

          if (node.isConnected) {
            node.textContent = translated;
          }
        } catch (error) {
          console.warn("Could not translate text:", error);
        }
      })
    );
  }
}

// =========================================
// HIDDEN LANGUAGE SELECTOR
// =========================================

function setupLanguageSelector() {
  const selector = $("languageSelect");

  if (!selector) {
    console.warn("Language selector not found in dashboard1.html");
    return;
  }

  const savedLanguage =
    localStorage.getItem(LANGUAGE_STORAGE_KEY) || "en";

  selector.value = savedLanguage;

  // Prevent duplicate listeners.
  if (selector.dataset.translationInitialized === "true") {
    return;
  }

  selector.dataset.translationInitialized = "true";

  selector.addEventListener("change", async () => {
    const selectedLanguage = selector.value;

    if (!SUPPORTED_LANGUAGES[selectedLanguage]) return;

    localStorage.setItem(
      LANGUAGE_STORAGE_KEY,
      selectedLanguage
    );

    await translateDashboard(selectedLanguage);
  });
}

// =========================================
// CUSTOM LANGUAGE DROPDOWN
// =========================================

function setupCustomLanguageMenu() {
  const picker = $("languagePicker");
  const trigger = $("languageTrigger");
  const menu = $("languageMenu");
  const selector = $("languageSelect");
  const selectedLabel = $("selectedLanguage");

  if (!picker || !trigger || !menu || !selector || !selectedLabel) {
    console.error(
      "Language dropdown elements missing. Check dashboard1.html IDs."
    );
    return;
  }

  // Prevent duplicate event listeners.
  if (picker.dataset.initialized === "true") {
    return;
  }

  picker.dataset.initialized = "true";

  const languageNames = {
    en: "US English",
    hi: "IN हिन्दी",
    es: "ES Español",
    fr: "FR Français",
    de: "DE Deutsch",
    pt: "BR Português",
    "zh-CN": "CN 简体中文",
    "zh-TW": "TW 繁體中文",
    it: "IT Italiano",
    ja: "JA 日本語",
    ko: "KO 한국어",
    ru: "RU Русский",
    ar: "AR العربية",
    nl: "NL Nederlands",
    tr: "TR Türkçe",
    bn: "BD বাংলা"
  };

  function updateMenu(language) {
    selectedLabel.textContent =
      languageNames[language] || "US English";

    menu.querySelectorAll("button[data-lang]").forEach(button => {
      const selected = button.dataset.lang === language;

      button.classList.toggle("selected", selected);

      button.setAttribute(
        "aria-pressed",
        String(selected)
      );
    });
  }

  function openMenu() {
    menu.hidden = false;
    menu.style.display = "block";

    trigger.setAttribute("aria-expanded", "true");
  }

  function closeMenu() {
    menu.hidden = true;
    menu.style.display = "none";

    trigger.setAttribute("aria-expanded", "false");
  }

  // OPEN / CLOSE LANGUAGE MENU
  trigger.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();

    if (menu.hidden || menu.style.display === "none") {
      openMenu();
    } else {
      closeMenu();
    }
  });

  // LANGUAGE SELECTION
  menu.querySelectorAll("button[data-lang]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();

      const language = button.dataset.lang;

      if (!SUPPORTED_LANGUAGES[language]) {
        return;
      }

      selector.value = language;

      updateMenu(language);
      closeMenu();

      // Trigger existing translation system.
      selector.dispatchEvent(
        new Event("change", { bubbles: true })
      );
    });
  });

  // CLOSE WHEN CLICKING OUTSIDE
  document.addEventListener("click", event => {
    if (!picker.contains(event.target)) {
      closeMenu();
    }
  });

  // CLOSE WITH ESCAPE
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      closeMenu();
    }
  });

  // RESTORE SAVED LANGUAGE
  const savedLanguage =
    localStorage.getItem(LANGUAGE_STORAGE_KEY) || "en";

  selector.value = savedLanguage;

  updateMenu(savedLanguage);
  closeMenu();
}

// =========================================
// PROFILE: AVATAR, EMAIL AND DROPDOWN
// =========================================

function setProfile(user) {
  const email = user.email || "No email available";

  // Avatar uses the first letter of the email.
  const firstLetter = user.email
    ? user.email.trim().charAt(0).toUpperCase()
    : "U";

  setText("profileAvatar", firstLetter);
  setText("dropdownAvatar", firstLetter);
  setText("profileEmail", email);

  // Use Firebase display name when available.
  const displayName = user.displayName
    ? user.displayName.trim()
    : email !== "No email available"
      ? email.split("@")[0]
      : "My Account";

  setText("profileName", displayName);

  // Welcome message.
  const firstName = user.displayName
    ? user.displayName.trim().split(/\s+/)[0]
    : "";

  setText(
    "userName",
    firstName ? `, ${firstName}` : ""
  );
}

// =========================================
// CLOSE PROFILE DROPDOWN
// =========================================

function closeProfileDropdown() {
  const wrapper = $("navProfile");
  const trigger = $("profileTrigger");

  if (wrapper) {
    wrapper.classList.remove("open");
  }

  if (trigger) {
    trigger.setAttribute("aria-expanded", "false");
  }
}

// =========================================
// SETUP PROFILE DROPDOWN
// =========================================

function setupProfileDropdown() {
  const trigger = $("profileTrigger");
  const dropdown = $("profileDropdown");
  const wrapper = $("navProfile");
  const logoutButton = $("profileLogout");

  if (!trigger || !dropdown || !wrapper) {
    console.error(
      "Profile dropdown elements not found. Check dashboard1.html."
    );
    return;
  }

  // Remove hidden attribute.
  // Visibility is controlled by CSS .open class.
  dropdown.hidden = false;

  wrapper.classList.remove("open");

  trigger.setAttribute("aria-expanded", "false");

  // OPEN / CLOSE MENU
  trigger.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();

    const isOpen = wrapper.classList.toggle("open");

    trigger.setAttribute(
      "aria-expanded",
      String(isOpen)
    );
  });

  // Prevent clicks inside dropdown from closing it.
  dropdown.addEventListener("click", event => {
    event.stopPropagation();
  });

  // CLOSE WHEN CLICKING OUTSIDE
  document.addEventListener("click", event => {
    if (!wrapper.contains(event.target)) {
      closeProfileDropdown();
    }
  });

  // CLOSE WITH ESCAPE KEY
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      closeProfileDropdown();
    }
  });

  // SIGN OUT
  if (logoutButton) {
    logoutButton.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();

      try {
        logoutButton.disabled = true;

        await signOut(auth);

        window.location.href = "/login.html";

      } catch (error) {
        console.error("Logout failed:", error);

        logoutButton.disabled = false;

        alert("Could not sign out. Please try again.");
      }
    });
  }
}

// =========================================
// CIRCULAR USAGE RING
// =========================================

function updateRing(elementId, percentage, color) {
  const ring = $(elementId);

  if (!ring) return;

  const value = Number(percentage);

  const safeValue = Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : 0;

  ring.style.setProperty(
    "--usage-percent",
    `${safeValue}%`
  );

  ring.style.setProperty(
    "--usage-color",
    color
  );
}

// =========================================
// ACTIVITY: TURNITIN + HUMANIZER
// =========================================

function getActivityDate(item) {
  return (
    item?.createdAt ||
    item?.created_at ||
    item?.completedAt ||
    item?.completed_at ||
    item?.timestamp ||
    item?.date ||
    null
  );
}

function getHumanizerWordCount(item) {
  const candidates = [
    item?.wordCount,
    item?.word_count,
    item?.words,
    item?.inputWordCount,
    item?.input_word_count,
    item?.metadata?.wordCount,
    item?.metadata?.word_count
  ];

  for (const value of candidates) {
    const number = Number(value);

    if (Number.isFinite(number) && number >= 0) {
      return Math.floor(number);
    }
  }

  // Fall back to counting words in stored input text, if available.
  const sourceText =
    item?.inputText ||
    item?.input_text ||
    item?.originalText ||
    item?.original_text ||
    item?.text ||
    "";

  return String(sourceText).trim()
    ? String(sourceText).trim().split(/\s+/).length
    : 0;
}

function showEmpty(title, message) {
  const list = $("activityList");

  if (!list) return;

  list.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">◷</div>
      <b>${title}</b>
      <p>${message}</p>
    </div>
  `;
}

function renderTurnitinActivity(report) {
  const row = document.createElement("a");

  row.className = "activity-item";
  row.href = "/dashboard.html";

  const icon = document.createElement("span");

  icon.className = "activity-icon";
  icon.textContent = "↗";

  const copy = document.createElement("span");

  copy.className = "activity-copy";

  const name = document.createElement("b");

  name.textContent =
    report.filename ||
    report.originalName ||
    "Turnitin document";

  const date = document.createElement("small");

  date.textContent = dateLabel(getActivityDate(report));

  copy.append(name, date);

  const status = document.createElement("span");

  status.className =
    "status" +
    (["pending", "processing"].includes(
      String(report.status || "").toLowerCase()
    ) ? " pending" : "");

  status.textContent = report.status || "Submitted";

  row.append(icon, copy, status);

  return row;
}

function renderHumanizerActivity(item) {
  const row = document.createElement("a");

  row.className = "activity-item";
  row.href = "/humanize-history.html";

  const icon = document.createElement("span");

  icon.className = "activity-icon humanizer-activity-icon";
  icon.textContent = "✦";

  const copy = document.createElement("span");

  copy.className = "activity-copy";

  const words = getHumanizerWordCount(item);

  const title = document.createElement("b");

  title.textContent =
    `Humanized ${formatNumber(words)} words`;

  const date = document.createElement("small");

  date.textContent = dateLabel(getActivityDate(item));

  copy.append(title, date);

  row.append(icon, copy);

  return row;
}

function renderActivity() {
  const list = $("activityList");

  if (!list) return;

  list.innerHTML = "";

  let items = [];

  if (activeFilter === "turnitin") {
    items = reports.map(item => ({
      type: "turnitin",
      item,
      date: getActivityDate(item)
    }));

  } else if (activeFilter === "humanizer") {
    items = humanizerHistory.map(item => ({
      type: "humanizer",
      item,
      date: getActivityDate(item)
    }));

  } else {
    items = [
      ...reports.map(item => ({
        type: "turnitin",
        item,
        date: getActivityDate(item)
      })),

      ...humanizerHistory.map(item => ({
        type: "humanizer",
        item,
        date: getActivityDate(item)
      }))
    ];
  }

  // Sort both activity types by newest date.
  items.sort((a, b) => {
    const aTime = a.date
      ? new Date(a.date).getTime()
      : 0;

    const bTime = b.date
      ? new Date(b.date).getTime()
      : 0;

    return bTime - aTime;
  });

  if (!items.length) {
    const isHumanizer = activeFilter === "humanizer";

    showEmpty(
      isHumanizer
        ? "Humanizer activity"
        : "No activity yet",

      isHumanizer
        ? "Your completed Humanizer requests will appear here."
        : "Your recent Turnitin and Humanizer activity will appear here."
    );

    setText(
      "activityCount",
      isHumanizer
        ? "Humanizer workspace"
        : "0 recent activities"
    );

    return;
  }

  items.slice(0, 12).forEach(entry => {
    const row = entry.type === "humanizer"
      ? renderHumanizerActivity(entry.item)
      : renderTurnitinActivity(entry.item);

    list.append(row);
  });

  const count = items.length;

  setText(
    "activityCount",
    `${count} recent activit${count === 1 ? "y" : "ies"}`
  );
}

// =========================================
// LOAD TURNITIN AND HUMANIZER USAGE
// =========================================

async function loadUsage() {
  // -------- TURNITIN --------
  try {
    const response = await authFetch("/api/user/status");

    if (!response.ok) {
      throw new Error(`Usage request failed (${response.status})`);
    }

    const data = await response.json();

    const turnitin = data.turnitin || {};

    const remainingCredits = Number(
      turnitin.remaining ?? data.credits ?? 0
    );

    const usedCredits = Number(turnitin.used ?? 0);

    const purchasedCredits = Number(turnitin.purchased ?? 0);

    const usedPercentage =
      turnitin.usedPercentage ?? turnitin.percentage;

    setText("creditCount", formatNumber(remainingCredits));

    if (purchasedCredits <= 0) {
      setText("creditRing", "0%");
      setText("turnitinUsageText", "Purchase credits to track usage");

      updateRing("turnitinRing", 0, TURNITIN_COLOR);

    } else {
      const percentage = Number.isFinite(Number(usedPercentage))
        ? Math.max(0, Math.min(100, Number(usedPercentage)))
        : 0;

      setText("creditRing", formatPercentage(percentage));

      setText(
        "turnitinUsageText",
        `${formatNumber(usedCredits)} used of ${formatNumber(purchasedCredits)} credits`
      );

      updateRing("turnitinRing", percentage, TURNITIN_COLOR);
    }

  } catch (error) {
    console.warn("Could not load Turnitin usage:", error);

    setText("creditCount", "0");
    setText("creditRing", "0%");
    setText("turnitinUsageText", "Usage unavailable");

    updateRing("turnitinRing", 0, TURNITIN_COLOR);
  }

  // -------- HUMANIZER USD WALLET --------
  // This endpoint is independent of /api/user/status.
  // A wallet error must not affect Turnitin credits.
  try {
    const response = await authFetch("/api/humanize/credits");

    if (!response.ok) {
      throw new Error(
        `Humanizer balance request failed (${response.status})`
      );
    }

    const data = await response.json();

    const balanceUsd = Number(data.humanizerBalance ?? 0);

    const availableWords = Number(
      data.availableWords ?? Math.floor(balanceUsd * 10000)
    );

    if (
      !Number.isFinite(balanceUsd) || balanceUsd < 0 ||
      !Number.isFinite(availableWords) || availableWords < 0
    ) {
      throw new Error("Invalid Humanizer wallet response");
    }

    setText(
      "humanizerWordsRemaining",
      formatNumber(availableWords)
    );

    // The ring represents whether wallet funds are available.
    const hasBalance = balanceUsd > 0;

    setText(
      "humanizerPercentage",
      hasBalance ? "100%" : "0%"
    );

    setText(
      "humanizerUsageText",
      hasBalance
        ? `$${balanceUsd.toFixed(2)} wallet balance · approximately ${formatNumber(availableWords)} words available`
        : "Add funds to your Humanizer wallet"
    );

    updateRing(
      "humanizerRing",
      hasBalance ? 100 : 0,
      HUMANIZER_COLOR
    );

  } catch (error) {
    console.warn("Could not load Humanizer wallet:", error);

    setText("humanizerWordsRemaining", "—");
    setText("humanizerPercentage", "—");
    setText("humanizerUsageText", "Balance unavailable");

    updateRing("humanizerRing", 0, HUMANIZER_COLOR);
  }
}

// =========================================
// LOAD HUMANIZER HISTORY
// =========================================

async function loadHumanizerHistory() {
  try {
    const response = await authFetch(
      "/api/humanize/history?limit=12"
    );

    if (!response.ok) {
      throw new Error(
        `Humanizer history request failed (${response.status})`
      );
    }

    const data = await response.json();

    // Support common response formats.
    humanizerHistory = Array.isArray(data.history)
      ? data.history
      : Array.isArray(data.items)
        ? data.items
        : Array.isArray(data.reports)
          ? data.reports
          : Array.isArray(data.results)
            ? data.results
            : Array.isArray(data)
              ? data
              : [];

    renderActivity();

  } catch (error) {
    console.warn(
      "Could not load Humanizer history:",
      error
    );

    humanizerHistory = [];

    renderActivity();
  }
}

// =========================================
// LOAD RECENT REPORTS
// =========================================

async function loadReports() {
  try {
    const response = await authFetch(
      "/api/reports?page=1&limit=12"
    );

    if (!response.ok) {
      throw new Error(
        `Reports request failed (${response.status})`
      );
    }

    const data = await response.json();

    reports = Array.isArray(data.reports)
      ? data.reports
      : Array.isArray(data)
        ? data
        : [];

    renderActivity();

  } catch (error) {
    console.warn(
      "Could not load recent reports:",
      error
    );

    showEmpty(
      "Activity unavailable",
      "Please open Turnitin Reports to view your report history."
    );

    setText(
      "activityCount",
      "Could not load reports"
    );
  }
}

// =========================================
// LOAD DASHBOARD
// =========================================

async function loadDashboard() {
  await Promise.all([
    loadUsage(),
    loadReports(),
    loadHumanizerHistory()
  ]);
}

// =========================================
// ACTIVITY FILTERS
// =========================================

document.querySelectorAll(".tab").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(tab => {
      tab.classList.remove("active");
    });

    button.classList.add("active");

    activeFilter = button.dataset.filter || "all";

    renderActivity();
  });
});

// =========================================
// AUTHENTICATION
// =========================================

// Initialize profile dropdown once.
setupProfileDropdown();

// Check Firebase login state.
onAuthStateChanged(auth, async user => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  // Populate profile with Firebase user details.
  setProfile(user);

  // Load dashboard data.
  await loadDashboard();

  // Initialize hidden selector.
  setupLanguageSelector();

  // Initialize visible custom dropdown.
  setupCustomLanguageMenu();

  // Restore previously selected language.
  const savedLanguage =
    localStorage.getItem(LANGUAGE_STORAGE_KEY) || "en";

  if (savedLanguage !== "en") {
    await translateDashboard(savedLanguage);
  }
});
