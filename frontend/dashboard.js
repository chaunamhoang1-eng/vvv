
import {
  initializeApp,
  getApps
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

/* ======================================================
   FIREBASE
====================================================== */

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

/* ======================================================
   CONFIGURATION
====================================================== */

const REPORTS_PER_PAGE = 5;

let currentReportPage = 1;
let totalReportPages = 1;
let totalReportCount = 0;

let currentReports = [];
let firebaseToken = null;
let autoRefreshInterval = null;
let isUploading = false;

/* ======================================================
   DOM HELPERS
====================================================== */

const $ = id => document.getElementById(id);

const reportTable = $("reportTable");

/* ======================================================
   TOAST
====================================================== */

function showToast(message) {
  const toast = document.createElement("div");

  toast.className = "toast-message";
  toast.textContent = message;

  Object.assign(toast.style, {
    position: "fixed",
    bottom: "25px",
    right: "25px",
    zIndex: "99999",
    padding: "13px 20px",
    borderRadius: "10px",
    background: "#242434",
    color: "#fff",
    border: "1px solid #45455c",
    boxShadow: "0 8px 30px #0005"
  });

  document.body.appendChild(toast);

  setTimeout(() => toast.remove(), 3000);
}

/* ======================================================
   FIREBASE TOKEN
====================================================== */

async function getFirebaseToken(forceRefresh = false) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("User is not authenticated.");
  }

  firebaseToken = await user.getIdToken(forceRefresh);

  return firebaseToken;
}

/* ======================================================
   AUTHENTICATED FETCH
====================================================== */

async function authFetch(url, options = {}) {
  const token = await getFirebaseToken();

  const headers = new Headers(options.headers || {});

  headers.set("Authorization", `Bearer ${token}`);

  return fetch(url, {
    ...options,
    headers
  });
}

/* ======================================================
   SAFE HELPERS
====================================================== */

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function getPercentage(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(
    String(value).replace("%", "").trim()
  );

  if (!Number.isFinite(number)) {
    return null;
  }

  return Math.max(0, Math.min(100, number));
}

function formatPercentage(value) {
  const percentage = getPercentage(value);

  return percentage === null
    ? "—"
    : `${percentage}%`;
}

function formatDate(date) {
  if (!date) return "—";

  const parsed = new Date(date);

  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }

  return parsed.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/* ======================================================
   CREDITS
====================================================== */

function updateCredits(value) {
  const credits = Number(value);

  const display = Number.isFinite(credits)
    ? credits.toLocaleString("en-IN")
    : "—";

  if ($("credits")) {
    $("credits").textContent = display;
  }

  if ($("creditsMobile")) {
    $("creditsMobile").textContent = display;
  }

  if ($("accCredits")) {
    $("accCredits").textContent = display;
  }
}

async function loadUserStatus() {
  try {
    const response = await authFetch("/api/user/status");

    if (!response.ok) {
      throw new Error(
        `User status failed: ${response.status}`
      );
    }

    const data = await response.json();

    console.log("User status response:", data);

    // Existing backend response uses data.credits.
    updateCredits(data.credits);

    if ($("accEmail") && auth.currentUser) {
      $("accEmail").textContent =
        auth.currentUser.email || "—";
    }

    return data;

  } catch (error) {
    console.error("Credits loading error:", error);
    updateCredits(null);
    return null;
  }
}

/* ======================================================
   REPORT SCORE EXTRACTION
   Supports both EliteWorks response fields and
   saved Order model report fields.
====================================================== */

function getAIScore(report) {
  return (
    report.aiReport?.percentage ??
    report.ai ??
    report.parts?.ai?.score ??
    null
  );
}

function getSimilarityScore(report) {
  return (
    report.plagReport?.percentage ??
    report.similarity ??
    report.parts?.similarity?.score ??
    null
  );
}

function getViewerURL(report) {
  const url =
    report.viewer_url ||
    report.viewerUrl ||
    report.providerViewerUrl ||
    null;

  if (!url) return null;

  try {
    const parsed = new URL(url);

    if (!["https:", "http:"].includes(parsed.protocol)) {
      return null;
    }

    return parsed.href;
  } catch {
    return null;
  }
}

/* ======================================================
   REPORT STATUS
====================================================== */

function getStatus(report) {
  const status = String(
    report.providerStatus ||
    report.status ||
    "pending"
  ).toLowerCase();

  if (status === "completed") return "Completed";
  if (status === "partial") return "Partial";
  if (status === "failed") return "Failed";
  if (status === "timeout") return "Timeout";
  if (status === "expired") return "Expired";
  if (status === "processing") return "Processing";

  return "Pending";
}

/* ======================================================
   REPORT ROW
====================================================== */

function createScoreHTML(value, type) {
  const percentage = getPercentage(value);

  if (percentage === null) {
    return `<span class="score-empty">—</span>`;
  }

  const color = type === "ai"
    ? "#a78bfa"
    : "#38bdf8";

  return `
    <span class="score-value" style="color:${color}">
      ${percentage}%
    </span>
  `;
}

function renderReports(reports) {
  if (!reportTable) return;

  reportTable.innerHTML = "";

  if (!Array.isArray(reports) || reports.length === 0) {
    reportTable.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          No reports found.
        </td>
      </tr>
    `;

    return;
  }

  reports.forEach(report => {
    const row = document.createElement("tr");

    row.className = "report-row";
    row.dataset.reportId = report._id || "";

    const filename = escapeHTML(
      report.filename || "Untitled document"
    );

    const aiScore = getAIScore(report);
    const similarityScore = getSimilarityScore(report);
    const status = getStatus(report);
    const viewerURL = getViewerURL(report);

    const isCompleted = status === "Completed";

    const viewButton = viewerURL
      ? `
        <button
          type="button"
          class="view-btn"
          data-view-url="${escapeHTML(viewerURL)}"
        >
          ↗ View
        </button>
      `
      : `
        <button
          type="button"
          class="view-btn"
          disabled
          title="Viewer link is not available"
        >
          View
        </button>
      `;

    row.innerHTML = `
      <td data-label="Document">
        <div class="report-document">
          <span class="document-icon">▤</span>
          <div class="document-info">
            <strong title="${filename}">${filename}</strong>
            <small>${formatDate(report.createdAt)}</small>
          </div>
        </div>
      </td>

      <td data-label="AI">
        ${createScoreHTML(aiScore, "ai")}
      </td>

      <td data-label="Similarity">
        ${createScoreHTML(similarityScore, "similarity")}
      </td>

      <td data-label="Status">
        <span class="report-status ${status.toLowerCase()}">
          ${status}
        </span>
      </td>

      <td data-label="Actions">
        <div class="report-actions">
          ${viewButton}
        </div>
      </td>
    `;

    reportTable.appendChild(row);
  });
}

/* ======================================================
   VIEW REPORT
   Prefer EliteWorks viewer_url.
====================================================== */

reportTable?.addEventListener("click", event => {
  const button = event.target.closest("[data-view-url]");

  if (!button) return;

  const url = button.dataset.viewUrl;

  if (!url) return;

  try {
    const parsed = new URL(url);

    if (!["https:", "http:"].includes(parsed.protocol)) {
      showToast("Invalid report URL.");
      return;
    }

    window.open(parsed.href, "_blank", "noopener,noreferrer");

  } catch {
    showToast("Unable to open report.");
  }
});

/* ======================================================
   PAGINATION
====================================================== */

function renderPagination() {
  const wrapper = $("paginationWrapper");
  const pagination = $("pagination");
  const info = $("paginationInfo");

  if (!wrapper) return;

  const start = totalReportCount === 0
    ? 0
    : ((currentReportPage - 1) * REPORTS_PER_PAGE) + 1;

  const end = Math.min(
    currentReportPage * REPORTS_PER_PAGE,
    totalReportCount
  );

  if (info) {
    info.textContent =
      `Showing ${start}–${end} of ${totalReportCount}`;
  }

  if (!pagination) return;

  pagination.innerHTML = "";

  if (totalReportPages <= 1) return;

  function addButton(label, page, disabled = false, active = false) {
    const button = document.createElement("button");

    button.type = "button";
    button.textContent = label;
    button.disabled = disabled;

    button.className = active
      ? "page-btn active"
      : "page-btn";

    button.addEventListener("click", () => {
      loadReports(page);
    });

    pagination.appendChild(button);
  }

  addButton(
    "←",
    currentReportPage - 1,
    currentReportPage === 1
  );

  for (let page = 1; page <= totalReportPages; page++) {
    if (
      page === 1 ||
      page === totalReportPages ||
      Math.abs(page - currentReportPage) <= 2
    ) {
      addButton(
        String(page),
        page,
        false,
        page === currentReportPage
      );
    } else if (
      page === currentReportPage - 3 ||
      page === currentReportPage + 3
    ) {
      const dots = document.createElement("span");
      dots.textContent = "…";
      pagination.appendChild(dots);
    }
  }

  addButton(
    "→",
    currentReportPage + 1,
    currentReportPage === totalReportPages
  );
}

/* ======================================================
   LOAD REPORTS
====================================================== */

async function loadReports(page = 1, options = {}) {
  if (!reportTable) return;

  const safePage = Math.max(1, Number(page) || 1);

  if (!options.silent) {
    reportTable.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          Loading submissions...
        </td>
      </tr>
    `;
  }

  try {
    const response = await authFetch(
      `/api/reports?page=${safePage}&limit=${REPORTS_PER_PAGE}`
    );

    if (response.status === 401) {
      throw new Error("Authentication failed. Please sign in again.");
    }

    if (!response.ok) {
      const message = await response.text();

      throw new Error(
        `Reports request failed (${response.status}): ${message}`
      );
    }

    const data = await response.json();

    console.log("Reports response:", data);

    if (!Array.isArray(data.reports)) {
      throw new Error("Invalid reports response: reports array missing.");
    }

    currentReports = data.reports;

    totalReportCount = Number(data.total) || 0;

    totalReportPages = Math.max(
      1,
      Number(data.totalPages) || 1
    );

    currentReportPage = Math.min(
      safePage,
      totalReportPages
    );

    renderReports(currentReports);
    renderPagination();

    if ($("historyCount")) {
      $("historyCount").textContent =
        `${totalReportCount} REPORT${totalReportCount === 1 ? "" : "S"}`;
    }

    return data;

  } catch (error) {
    console.error("Reports loading error:", error);

    reportTable.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          Unable to load submissions.
          <br><br>
          <button
            type="button"
            class="view-btn"
            id="retryReports"
          >
            Try again
          </button>
        </td>
      </tr>
    `;

    $("retryReports")?.addEventListener("click", () => {
      loadReports(currentReportPage);
    });

    return null;
  }
}

/* ======================================================
   UPLOAD
====================================================== */

function initializeUpload() {
  const form = $("uploadForm");
  const fileInput = $("fileInput");
  const button = $("uploadButton");
  const selectedFile = $("selectedFileName");
  const dropZone = $("dropZone");

  if (!form || !fileInput) return;

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];

    if (selectedFile) {
      selectedFile.textContent = file
        ? file.name
        : "No file selected";
    }
  });

  if (dropZone) {
    ["dragenter", "dragover"].forEach(eventName => {
      dropZone.addEventListener(eventName, event => {
        event.preventDefault();
        dropZone.classList.add("drag-active");
      });
    });

    ["dragleave", "drop"].forEach(eventName => {
      dropZone.addEventListener(eventName, event => {
        event.preventDefault();
        dropZone.classList.remove("drag-active");
      });
    });

    dropZone.addEventListener("drop", event => {
      const files = event.dataTransfer?.files;

      if (files?.length) {
        fileInput.files = files;
        fileInput.dispatchEvent(new Event("change"));
      }
    });
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();

    if (isUploading) return;

    const file = fileInput.files?.[0];

    if (!file) {
      showToast("Please select a document.");
      return;
    }

    const allowedExtensions = [".doc", ".docx", ".txt"];

    const extension = "." + file.name.split(".").pop().toLowerCase();

    if (!allowedExtensions.includes(extension)) {
      showToast("Please upload DOC, DOCX or TXT.");
      return;
    }

    const formData = new FormData(form);

    isUploading = true;

    if (button) {
      button.disabled = true;
      button.textContent = "Uploading...";
    }

    try {
      const response = await authFetch("/api/upload", {
        method: "POST",
        body: formData
      });

      const data = await response.json().catch(() => ({}));

      console.log("Upload response:", data);

      if (!response.ok) {
        throw new Error(
          data.message ||
          data.error ||
          `Upload failed (${response.status})`
        );
      }

      showToast("Document submitted successfully!");

      form.reset();

      if (selectedFile) {
        selectedFile.textContent = "No file selected";
      }

      currentReportPage = 1;

      await Promise.all([
        loadReports(1),
        loadUserStatus()
      ]);

    } catch (error) {
      console.error("Upload error:", error);
      showToast(error.message || "Upload failed.");
    } finally {
      isUploading = false;

      if (button) {
        button.disabled = false;
        button.innerHTML = 'Submit for analysis <span>→</span>';
      }
    }
  });
}

/* ======================================================
   AUTO REFRESH
====================================================== */

function startAutoRefresh() {
  if (autoRefreshInterval) {
    clearInterval(autoRefreshInterval);
  }

  autoRefreshInterval = setInterval(async () => {
    await loadReports(currentReportPage, {
      silent: true
    });

    await loadUserStatus();
  }, 15000);
}

/* ======================================================
   ACCOUNT PANEL
====================================================== */

window.openAccount = function () {
  $("accountPanel")?.classList.add("open");

  if ($("accEmail") && auth.currentUser) {
    $("accEmail").textContent =
      auth.currentUser.email || "—";
  }
};

window.closeAccount = function () {
  $("accountPanel")?.classList.remove("open");
};

/* ======================================================
   MOBILE DRAWER
====================================================== */

window.openDrawer = function () {
  $("mobileDrawer")?.classList.add("open");
  $("overlay")?.classList.add("show");
};

window.closeDrawer = function () {
  $("mobileDrawer")?.classList.remove("open");
  $("overlay")?.classList.remove("show");
};

/* ======================================================
   PURCHASE
====================================================== */

window.redirectToPurchase = function () {
  window.location.href = "https://unlocks.sell.app/";
};

/* ======================================================
   LOGOUT
====================================================== */

window.logout = async function () {
  try {
    if (autoRefreshInterval) {
      clearInterval(autoRefreshInterval);
    }

    await signOut(auth);

    window.location.href = "/login.html";

  } catch (error) {
    console.error("Logout error:", error);
    showToast("Unable to sign out.");
  }
};

/* ======================================================
   GLOBAL REFRESH
====================================================== */

window.loadUserStatus = loadUserStatus;
window.loadReports = loadReports;

/* ======================================================
   AUTH STATE
====================================================== */

onAuthStateChanged(auth, async user => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  console.log("Firebase authenticated:", user.email);

  try {
    await getFirebaseToken(true);

    await loadUserStatus();

    await loadReports(1);

    initializeUpload();

    startAutoRefresh();

  } catch (error) {
    console.error("Dashboard initialization error:", error);

    showToast("Dashboard could not be initialized.");
  }
});

/* ======================================================
   CLEANUP
====================================================== */

window.addEventListener("beforeunload", () => {
  if (autoRefreshInterval) {
    clearInterval(autoRefreshInterval);
  }
});
