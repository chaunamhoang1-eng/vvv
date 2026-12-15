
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

const $ = (id) => document.getElementById(id);

let reports = [];
let activeFilter = "all";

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

// Update circular progress ring.
function updateRing(elementId, percentage, color) {
  const ring = $(elementId);

  if (!ring) return;

  const value = Number(percentage);

  if (!Number.isFinite(value)) {
    ring.style.setProperty("--usage-percent", "0%");
    return;
  }

  const safeValue = Math.max(0, Math.min(100, value));

  ring.style.setProperty(
    "--usage-percent",
    `${safeValue}%`
  );

  if (color) {
    ring.style.setProperty("--usage-color", color);
  }
}

function showEmpty(title, message) {
  $("activityList").innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">◷</div>
      <b>${title}</b>
      <p>${message}</p>
    </div>
  `;
}

function renderActivity() {
  const items = activeFilter === "humanizer" ? [] : reports;

  $("activityList").innerHTML = "";

  if (!items.length) {
    showEmpty(
      activeFilter === "humanizer"
        ? "Humanizer activity"
        : "No activity yet",
      activeFilter === "humanizer"
        ? "Open Humanizer to start working with text."
        : "Your completed and processing Turnitin submissions will appear here."
    );

    $("activityCount").textContent =
      activeFilter === "humanizer"
        ? "Humanizer workspace"
        : "0 recent reports";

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

    $("activityList").append(row);
  });

  $("activityCount").textContent =
    `${items.length} recent report${items.length === 1 ? "" : "s"}`;
}

// Load usage information.
async function loadUsage() {
  try {
    const response = await authFetch("/api/user/status");

    if (!response.ok) {
      throw new Error(`Usage request failed (${response.status})`);
    }

    const data = await response.json();

    // ================= TURNITIN =================

    const turnitin = data.turnitin || {};

    const turnitinCredits = Number(
      turnitin.remaining ?? data.credits ?? 0
    );

    $("creditCount").textContent =
      formatNumber(turnitinCredits);

    if (turnitin.percentage === null ||
        turnitin.percentage === undefined) {
      $("creditRing").textContent = "—";
      $("turnitinUsageText").textContent =
        "Purchase credits to track usage";

      updateRing("turnitinRing", 0, "#38bdf8");
    } else {
      const percentage = Number(turnitin.percentage);

      $("creditRing").textContent =
        `${percentage}%`;

      $("turnitinUsageText").textContent =
        `${formatNumber(turnitin.used)} used of ${formatNumber(turnitin.purchased)} credits`;

      updateRing("turnitinRing", percentage, "#38bdf8");
    }

    // ================= HUMANIZER =================

    const humanizer = data.humanizer || {};

    const remainingWords = Number(
      humanizer.remainingWords || 0
    );

    const usedWords = Number(
      humanizer.usedWords || 0
    );

    const purchasedWords = Number(
      humanizer.purchasedWords || 0
    );

    $("humanizerWordsRemaining").textContent =
      formatNumber(remainingWords);

    if (
      humanizer.percentage === null ||
      humanizer.percentage === undefined
    ) {
      $("humanizerPercentage").textContent = "—";

      $("humanizerUsageText").textContent =
        "Purchase a package to track usage";

      updateRing("humanizerRing", 0, "#a78bfa");

    } else {
      const percentage = Number(humanizer.percentage);

      $("humanizerPercentage").textContent =
        `${percentage}%`;

      $("humanizerUsageText").textContent =
        `${formatNumber(usedWords)} used of ${formatNumber(purchasedWords)} words`;

      updateRing("humanizerRing", percentage, "#a78bfa");
    }

  } catch (error) {
    console.warn("Could not load usage:", error);

    $("creditCount").textContent = "—";
    $("creditRing").textContent = "—";

    $("humanizerWordsRemaining").textContent = "—";
    $("humanizerPercentage").textContent = "—";

    $("turnitinUsageText").textContent = "Usage unavailable";
    $("humanizerUsageText").textContent = "Usage unavailable";
  }
}

// Load recent reports.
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
    console.warn("Could not load recent reports:", error);

    showEmpty(
      "Activity unavailable",
      "Please open Turnitin Reports to view your report history."
    );

    $("activityCount").textContent =
      "Could not load reports";
  }
}

async function loadDashboard() {
  await Promise.all([
    loadUsage(),
    loadReports()
  ]);
}

// Activity filters.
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

// Logout.
$("logoutBtn").addEventListener("click", async () => {
  try {
    await signOut(auth);
    window.location.href = "/login.html";
  } catch (error) {
    console.error("Logout failed:", error);
  }
});

// Authentication.
onAuthStateChanged(auth, async user => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  const displayName = user.displayName
    ? user.displayName.split(" ")[0]
    : "";

  $("userName").textContent =
    displayName ? `, ${displayName}` : "";

  await loadDashboard();
});
