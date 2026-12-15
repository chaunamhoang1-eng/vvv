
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

// Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyAbvVgUW6H3sJBY3Sng7JSCzyBFN1PxrnQ",
  authDomain: "login-98c26.firebaseapp.com",
  projectId: "login-98c26",
  storageBucket: "login-98c26.firebasestorage.app",
  messagingSenderId: "199892612420",
  appId: "1:199892612420:web:db0aeb5bd145f335955311"
};

// Initialize Firebase
const app = getApps().length
  ? getApps()[0]
  : initializeApp(firebaseConfig);

const auth = getAuth(app);

await setPersistence(auth, browserLocalPersistence);

const $ = (id) => document.getElementById(id);

let reports = [];
let activeFilter = "all";

// Format date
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

// Authenticated API request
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

// Display empty activity message
function showEmpty(title, message) {
  $("activityList").innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">◷</div>
      <b>${title}</b>
      <p>${message}</p>
    </div>
  `;
}

// Render recent activity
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

// Load credits and reports
async function loadDashboard() {

  // Load credits
  try {
    const statusResponse = await authFetch("/api/user/status");

    if (statusResponse.ok) {
      const data = await statusResponse.json();

      const credits = Number(data.credits) || 0;

      $("creditCount").textContent =
        credits.toLocaleString();

      $("creditRing").textContent =
        credits.toLocaleString();

    } else {
      $("creditCount").textContent = "—";
      $("creditRing").textContent = "—";
    }

  } catch (error) {
    console.warn("Could not load PlagX usage:", error);

    $("creditCount").textContent = "—";
    $("creditRing").textContent = "—";
  }

  // Load recent reports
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

// Activity filter tabs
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

// Logout
$("logoutBtn").addEventListener("click", async () => {

  try {
    await signOut(auth);

    window.location.href = "/login.html";

  } catch (error) {
    console.error("Logout failed:", error);
  }

});

// Authentication check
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
