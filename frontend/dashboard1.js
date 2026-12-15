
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

const firebaseConfig = {
  apiKey: "AIzaSyAbvVvG6H3sJBY3Sng7JSCzyBFN1PxrnQ",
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

const $ = (id) => document.getElementById(id);

let reports = [];
let activeFilter = "all";

// ================= COLORS =================

const TURNITIN_COLOR = "#35C98A";
const HUMANIZER_COLOR = "#A78BFA";

// ================= HELPERS =================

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

  return `${Number(number.toFixed(2))}%`;
}

function setText(id, value) {
  const element = $(id);
  if (element) element.textContent = value;
}

// ================= AUTH FETCH =================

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

// ================= CIRCULAR PROGRESS =================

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

// ================= EMPTY ACTIVITY =================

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

// ================= RENDER ACTIVITY =================

function renderActivity() {
  const items =
    activeFilter === "humanizer" ? [] : reports;

  const list = $("activityList");

  if (!list) return;

  list.innerHTML = "";

  if (!items.length) {
    showEmpty(
      activeFilter === "humanizer"
        ? "Humanizer activity"
        : "No activity yet",

      activeFilter === "humanizer"
        ? "Open Humanizer to start working with text."
        : "Your completed and processing Turnitin submissions will appear here."
    );

    setText(
      "activityCount",
      activeFilter === "humanizer"
        ? "Humanizer workspace"
        : "0 recent reports"
    );

    return;
  }

  items.slice(0, 12).forEach(report => {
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
    date.textContent = dateLabel(report.createdAt);

    copy.append(name, date);

    const status = document.createElement("span");

    status.className =
      "status" +
      (["pending", "processing"].includes(report.status)
        ? " pending"
        : "");

    status.textContent = report.status || "Submitted";

    row.append(icon, copy, status);

    list.append(row);
  });

  setText(
    "activityCount",
    `${items.length} recent report${items.length === 1 ? "" : "s"}`
  );
}

// ================= LOAD USAGE =================

async function loadUsage() {
  try {
    const response = await authFetch("/api/user/status");

    if (!response.ok) {
      throw new Error(
        `Usage request failed (${response.status})`
      );
    }

    const data = await response.json();

    // ================= TURNITIN =================

    const turnitin = data.turnitin || {};

    const remainingCredits = Number(
      turnitin.remaining ?? data.credits ?? 0
    );

    const usedCredits = Number(
      turnitin.used ?? 0
    );

    const purchasedCredits = Number(
      turnitin.purchased ?? 0
    );

    const usedPercentage =
      turnitin.usedPercentage ??
      turnitin.percentage;

    setText(
      "creditCount",
      formatNumber(remainingCredits)
    );

    if (
      usedPercentage === null ||
      usedPercentage === undefined ||
      purchasedCredits <= 0
    ) {
      setText("creditRing", "—");

      setText(
        "turnitinUsageText",
        "Purchase credits to track usage"
      );

      updateRing(
        "turnitinRing",
        0,
        TURNITIN_COLOR
      );

    } else {
      const percentage = Math.max(
        0,
        Math.min(100, Number(usedPercentage) || 0)
      );

      setText(
        "creditRing",
        formatPercentage(percentage)
      );

      setText(
        "turnitinUsageText",
        `${formatNumber(usedCredits)} used of ${formatNumber(purchasedCredits)} credits`
      );

      // GREEN progress ring.
      updateRing(
        "turnitinRing",
        percentage,
        TURNITIN_COLOR
      );
    }

    // ================= HUMANIZER =================

    const humanizer = data.humanizer || {};

    const remainingWords = Number(
      humanizer.remainingWords ?? 0
    );

    const usedWords = Number(
      humanizer.usedWords ?? 0
    );

    const purchasedWords = Number(
      humanizer.purchasedWords ?? 0
    );

    const remainingPercentage =
      humanizer.remainingPercentage ??
      humanizer.percentage;

    setText(
      "humanizerWordsRemaining",
      formatNumber(remainingWords)
    );

    if (
      remainingPercentage === null ||
      remainingPercentage === undefined ||
      purchasedWords <= 0
    ) {
      setText(
        "humanizerPercentage",
        "—"
      );

      setText(
        "humanizerUsageText",
        "Purchase a package to track usage"
      );

      updateRing(
        "humanizerRing",
        0,
        HUMANIZER_COLOR
      );

    } else {
      const percentage = Math.max(
        0,
        Math.min(100, Number(remainingPercentage) || 0)
      );

      setText(
        "humanizerPercentage",
        `${Math.round(percentage)}%`
      );

      setText(
        "humanizerUsageText",
        `${formatNumber(usedWords)} used of ${formatNumber(purchasedWords)} words`
      );

      // PURPLE progress ring.
      updateRing(
        "humanizerRing",
        percentage,
        HUMANIZER_COLOR
      );
    }

  } catch (error) {
    console.warn(
      "Could not load usage:",
      error
    );

    setText("creditCount", "—");
    setText("creditRing", "—");

    setText("humanizerWordsRemaining", "—");
    setText("humanizerPercentage", "—");

    setText(
      "turnitinUsageText",
      "Usage unavailable"
    );

    setText(
      "humanizerUsageText",
      "Usage unavailable"
    );
  }
}

// ================= LOAD REPORTS =================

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

// ================= LOAD DASHBOARD =================

async function loadDashboard() {
  await Promise.all([
    loadUsage(),
    loadReports()
  ]);
}

// ================= ACTIVITY FILTERS =================

document.querySelectorAll(".tab").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(tab => {
      tab.classList.remove("active");
    });

    button.classList.add("active");

    activeFilter = button.dataset.filter;

    renderActivity();
  });
});

// ================= LOGOUT =================

const logoutButton = $("logoutBtn");

if (logoutButton) {
  logoutButton.addEventListener("click", async () => {
    try {
      await signOut(auth);

      window.location.href = "/login.html";

    } catch (error) {
      console.error(
        "Logout failed:",
        error
      );
    }
  });
}

// ================= AUTHENTICATION =================

onAuthStateChanged(auth, async user => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  const displayName = user.displayName
    ? user.displayName.split(" ")[0]
    : "";

  setText(
    "userName",
    displayName ? `, ${displayName}` : ""
  );

  await loadDashboard();
});
