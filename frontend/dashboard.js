
/* =========================================================
   PLAGX DASHBOARD - COMPLETE JAVASCRIPT
   Firebase 12.7.0
========================================================= */

import {
  initializeApp,
  getApps
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

/* =========================================================
   FIREBASE INITIALIZATION
========================================================= */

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

/* =========================================================
   CONFIGURATION
========================================================= */

const API = {
  status: "/api/user/status",
  reports: "/api/reports",
  upload: "/api/upload",
  account: "/api/account",
  delete: "/api/delete"
};

const PAGE_SIZE = 5;
const REFRESH_INTERVAL = 15000;

let firebaseToken = null;
let currentPage = 1;
let totalReports = 0;
let totalPages = 1;
let refreshTimer = null;
let isLoadingReports = false;
let isUploading = false;
let currentUser = null;

window.plagxReports = [];

/* =========================================================
   HELPERS
========================================================= */

const $ = id => document.getElementById(id);

function escapeHTML(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatDate(value) {
  if (!value) return "Date unavailable";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Date unavailable";
  }

  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function showToast(message) {
  let toast = document.querySelector(".plagx-toast");

  if (!toast) {
    toast = document.createElement("div");
    toast.className = "plagx-toast";
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(toast.hideTimer);

  toast.hideTimer = setTimeout(() => {
    toast.classList.remove("show");
  }, 3000);
}

/* =========================================================
   AUTHENTICATED API REQUEST
========================================================= */

async function apiFetch(url, options = {}) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("You are not logged in.");
  }

  let token = await user.getIdToken();

  async function sendRequest(authToken) {
    const headers = new Headers(options.headers || {});

    headers.set("Authorization", `Bearer ${authToken}`);

    return fetch(url, {
      ...options,
      headers,
      credentials: "same-origin"
    });
  }

  let response = await sendRequest(token);

  // Refresh expired Firebase token and retry once.
  if (response.status === 401) {
    token = await user.getIdToken(true);
    firebaseToken = token;

    response = await sendRequest(token);
  }

  const contentType = response.headers.get("content-type") || "";

  let data;

  if (contentType.includes("application/json")) {
    data = await response.json();
  } else {
    data = {
      message: await response.text()
    };
  }

  if (!response.ok) {
    throw new Error(
      data.message ||
      data.error ||
      `Request failed (${response.status})`
    );
  }

  return data;
}

/* =========================================================
   CREDITS
========================================================= */

async function loadUserStatus() {
  try {
    const data = await apiFetch(API.status);

    console.log("PLAGX USER STATUS:", data);

    const credits = Number(data.credits ?? 0);

    [
      "credits",
      "creditsMobile",
      "accCredits"
    ].forEach(id => {
      const element = $(id);

      if (element) {
        element.textContent = credits.toLocaleString("en-IN");
      }
    });

    const email = $("accEmail");

    if (email) {
      email.textContent =
        data.email ||
        currentUser?.email ||
        "—";
    }

    const expiry = $("expiryDate");

    if (expiry && data.expiresAt) {
      expiry.textContent = formatDate(data.expiresAt);
    }

    const uploadButton = $("uploadButton");

    if (uploadButton) {
      uploadButton.disabled = credits <= 0;
      uploadButton.title = credits <= 0
        ? "You do not have available credits."
        : "";
    }

    return data;

  } catch (error) {
    console.error("Credit loading failed:", error);

    [
      "credits",
      "creditsMobile",
      "accCredits"
    ].forEach(id => {
      const element = $(id);

      if (element) {
        element.textContent = "—";
      }
    });

    showToast("Unable to load credits.");

    return null;
  }
}

/* =========================================================
   REPORT FIELD HELPERS
========================================================= */

function getFilename(report) {
  return (
    report.filename ||
    report.originalFile?.filename ||
    report.fileName ||
    report.originalFilename ||
    "Untitled document"
  );
}

function getReportId(report) {
  return report._id || report.id || "";
}


function parsePercentage(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value === "object") {
    value =
      value.percentage ??
      value.score ??
      value.value ??
      value.result;
  }

  if (value === null || value === undefined || value === "") {
    return null;
  }

  const match = String(value).trim().match(/-?\d+(?:\.\d+)?/);

  if (!match) return null;

  const number = Number(match[0]);

  return Number.isFinite(number) && number >= 0 && number <= 100
    ? Math.round(number)
    : null;
}

function getScore(report, type) {
  const candidates = type === "ai"
    ? [
        report.ai,
        report.aiScore,
        report.aiPercentage,
        report.aiDetection,
        report.aiReport?.percentage,
        report.aiReport?.score,
        report.aiReport?.aiPercentage,
        report.parts?.ai?.score,
        report.parts?.ai?.percentage,
        report.results?.ai?.score,
        report.results?.ai?.percentage,
        report.providerResponse?.ai,
        report.providerResponse?.parts?.ai?.score,
        report.result?.ai,
        report.response?.ai
      ]
    : [
        report.similarity,
        report.similarityScore,
        report.similarityPercentage,
        report.plagiarismScore,
        report.plagiarismPercentage,
        report.plagScore,
        report.plagReport?.percentage,
        report.plagReport?.score,
        report.plagReport?.similarity,
        report.parts?.similarity?.score,
        report.parts?.similarity?.percentage,
        report.results?.similarity?.score,
        report.results?.similarity?.percentage,
        report.providerResponse?.similarity,
        report.providerResponse?.parts?.similarity?.score,
        report.result?.similarity,
        report.response?.similarity
      ];

  for (const candidate of candidates) {
    const score = parsePercentage(candidate);

    if (score !== null) return score;
  }

  return null;
}


/* =========================================================
   DETECT UNKNOWN AI SCORE (*%)
========================================================= */

function hasUnknownAIStarScore(report) {
  const candidates = [
    report.ai,
    report.aiScore,
    report.aiPercentage,
    report.aiDetection,
    report.aiReport?.percentage,
    report.aiReport?.score,
    report.aiReport?.aiPercentage,
    report.parts?.ai?.score,
    report.parts?.ai?.percentage,
    report.results?.ai?.score,
    report.results?.ai?.percentage,
    report.providerResponse?.ai,
    report.providerResponse?.parts?.ai?.score,
    report.result?.ai,
    report.response?.ai
  ];

  return candidates.some(value => {
    if (typeof value === "object" && value !== null) {
      value =
        value.percentage ??
        value.score ??
        value.value ??
        value.result;
    }

    return typeof value === "string" && value.trim() === "*%";
  });
}

function getReportStatus(report) {
  const status = String(
    report.providerStatus ||
    report.status ||
    report.processingStatus ||
    "pending"
  ).toLowerCase();

  if (
    ["failed", "error", "cancelled", "canceled"].includes(status)
  ) {
    return "Failed";
  }

  if (
    [
      "pending",
      "processing",
      "queued",
      "submitted",
      "running",
      "in_progress"
    ].includes(status)
  ) {
    return "Processing";
  }

  if (
    [
      "completed",
      "complete",
      "success",
      "finished"
    ].includes(status)
  ) {
    return "Completed";
  }

  return "Processing";
}

/* =========================================================
   REPORT URLS
========================================================= */

function getReportURL(report, type) {
  const item = type === "ai"
    ? report.aiReport
    : report.plagReport;

  if (typeof item === "string" && /^https?:\/\//i.test(item)) {
    return item;
  }

  if (!item || typeof item !== "object") {
    return null;
  }

  const url =
    item.url ||
    item.fileUrl ||
    item.downloadUrl ||
    item.ufsUrl;

  if (url && /^https?:\/\//i.test(url)) {
    return url;
  }

  return null;
}

function getViewerURL(report) {
  const candidates = [
    report.viewerUrl,
    report.viewer_url,
    report.reportUrl,
    report.reportURL,
    report.aiReport?.url,
    report.plagReport?.url
  ];

  return candidates.find(
    value =>
      typeof value === "string" &&
      /^https?:\/\//i.test(value)
  ) || null;
}

function viewReport(id) {
  const report = window.plagxReports.find(
    item => String(getReportId(item)) === String(id)
  );

  if (!report) {
    showToast("Report not found.");
    return;
  }

  const url =
    getViewerURL(report) ||
    getReportURL(report, "plag") ||
    getReportURL(report, "ai");

  if (!url) {
    showToast("Report link is not available yet.");
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer");
}

/* =========================================================
   DOWNLOAD HIGHLIGHTED AI REPORT
========================================================= */

async function downloadHighlightedAIReport(id, button) {
  const report = window.plagxReports.find(
    item => String(getReportId(item)) === String(id)
  );

  if (!report) {
    showToast("Report not found.");
    return;
  }

  const reportURL = getReportURL(report, "ai");

  if (!reportURL) {
    showToast("AI report download link is not available.");
    return;
  }

  if (button?.disabled) return;

  const originalText = button?.innerHTML;

  try {
    if (button) {
      button.disabled = true;
      button.textContent = "Preparing PDF...";
    }

    const user = auth.currentUser;
    if (!user) throw new Error("Please log in again.");

    const token = await user.getIdToken();
    const downloadURL = new URL(reportURL);
    downloadURL.searchParams.set("highlights", "1");

    const headers = new Headers();
    if (downloadURL.origin === window.location.origin) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    const response = await fetch(downloadURL.toString(), {
      method: "GET",
      headers,
      credentials: downloadURL.origin === window.location.origin
        ? "same-origin"
        : "omit"
    });

    if (!response.ok) {
      throw new Error(`Download failed (${response.status})`);
    }

    const blob = await response.blob();
    if (!blob.size) throw new Error("The downloaded PDF is empty.");

    const highlightsApplied =
      String(response.headers.get("X-Highlights") || "").toLowerCase() === "applied";

    const filename = highlightsApplied
      ? "Report (highlights).pdf"
      : "Report.pdf";

    const blobURL = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobURL;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(blobURL), 1000);

    showToast(
      highlightsApplied
        ? "Highlighted PDF downloaded successfully."
        : "PDF downloaded, but highlights were not applied."
    );
  } catch (error) {
    console.error("Highlighted PDF download failed:", error);
    showToast(error.message || "Unable to download highlighted PDF.");
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = originalText;
    }
  }
}

/* =========================================================
   CIRCULAR SCORE INDICATORS
========================================================= */


function scoreCircle(score, label) {
  const available =
    score !== null &&
    score !== undefined &&
    Number.isFinite(Number(score));

  const value = available
    ? Math.max(0, Math.min(100, Number(score)))
    : 0;

  return `
    <div class="plagx-score-group">
      <span class="plagx-score-label">${label}</span>

      <div
        class="plagx-score-circle ${available ? "has-score" : "empty"}"
        style="--score:${value}"
        title="${available ? `${value}%` : "Score unavailable"}"
      >
        <span>${available ? `${value}%` : "—"}</span>
      </div>
    </div>
  `;
}


/* =========================================================
   DOCUMENT ICON
========================================================= */

function documentIcon() {
  return `
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"></path>
      <path d="M14 2v4a2 2 0 0 0 2 2h4"></path>
      <path d="M10 9H8"></path>
      <path d="M16 13H8"></path>
      <path d="M16 17H8"></path>
    </svg>
  `;
}

/* =========================================================
   EXTERNAL LINK ICON
========================================================= */

function externalLinkIcon() {
  return `
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M15 3h6v6"></path>
      <path d="M10 14 21 3"></path>
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
    </svg>
  `;
}

/* =========================================================
   CREATE REPORT ROW
========================================================= */

function createReportRow(report) {
  const row = document.createElement("tr");
  row.className = "plagx-report-table-row";

  const id = getReportId(report);
  const filename = getFilename(report);
  const status = getReportStatus(report);
  const aiScore = getScore(report, "ai");
  const similarityScore = getScore(report, "similarity");

  const showHighlightedDownload =
    hasUnknownAIStarScore(report) &&
    status === "Completed" &&
    Boolean(getReportURL(report, "ai"));

  // Studio opens with this submission selected. The Studio page should
  // read reportId from the query string and load the flagged text securely.
  const showStudioButton =
    status === "Completed" &&
    Boolean(id) &&
    Boolean(getReportURL(report, "ai"));

  const submitted = formatDate(
    report.createdAt || report.created_at || report.date
  );

  const statusClass = {
    Processing: "processing",
    Completed: "completed",
    Failed: "failed"
  }[status];

  const viewAvailable = Boolean(
    getViewerURL(report) ||
    getReportURL(report, "plag") ||
    getReportURL(report, "ai")
  );

  row.innerHTML = `
    <td colspan="5">
      <div class="plagx-report-card">
        <div class="plagx-document">
          <div class="plagx-file-icon">${documentIcon()}</div>
          <div class="plagx-document-info">
            <strong title="${escapeHTML(filename)}">
              ${escapeHTML(filename)}
            </strong>
            <span>${escapeHTML(submitted)}</span>
          </div>
        </div>

        <div class="plagx-score-area">
          ${scoreCircle(similarityScore, "Similarity")}
          ${scoreCircle(aiScore, "AI")}
        </div>

        <div class="plagx-report-status ${statusClass}">
          <span class="plagx-status-dot"></span>
          ${status}
        </div>

        <div class="plagx-report-actions">
          <button
            class="plagx-view-button"
            type="button"
            ${viewAvailable ? "" : "disabled"}
            title="${viewAvailable ? "Open report" : "Report link not available"}"
          >
            ${externalLinkIcon()}
            View
          </button>

          ${showStudioButton ? `
            <button
              class="plagx-studio-button"
              type="button"
              title="Open flagged text in PlagX Studio"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m15 4 5 5"/><path d="M4 20l4.5-1 11-11a2.12 2.12 0 0 0-3-3l-11 11L4 20Z"/><path d="m13.5 5.5 5 5"/>
              </svg>
              Open in Studio
            </button>
          ` : ""}

          ${showHighlightedDownload ? `
            <button
              class="plagx-highlight-button"
              type="button"
              title="Download AI report with highlighted flagged text"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <path d="m7 10 5 5 5-5"/>
                <path d="M12 15V3"/>
              </svg>
              Download Highlighted PDF
            </button>
          ` : ""}

          <button
            class="plagx-delete-button"
            type="button"
            title="Delete report"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M3 6h18"></path>
              <path d="M8 6V4h8v2"></path>
              <path d="m19 6-1 14H6L5 6"></path>
              <path d="M10 11v5"></path>
              <path d="M14 11v5"></path>
            </svg>
          </button>
        </div>
      </div>
    </td>
  `;

  row.querySelector(".plagx-view-button")
    ?.addEventListener("click", () => {
      if (viewAvailable) viewReport(id);
      else showToast("Report link is not available yet.");
    });

  row.querySelector(".plagx-studio-button")
    ?.addEventListener("click", () => {
      const studioURL = `/studio?reportId=${encodeURIComponent(id)}`;
      window.location.href = studioURL;
    });

  row.querySelector(".plagx-highlight-button")
    ?.addEventListener("click", event => {
      downloadHighlightedAIReport(id, event.currentTarget);
    });

  row.querySelector(".plagx-delete-button")
    ?.addEventListener("click", () => deleteReport(id));

  return row;
}

/* =========================================================
   LOAD SUBMISSION HISTORY
========================================================= */

async function loadUserReports(page = currentPage, options = {}) {
  if (isLoadingReports) return;

  const table = $("reportTable");

  if (!table) {
    console.error("Missing #reportTable in dashboard.html");
    return;
  }

  isLoadingReports = true;

  if (!options.silent) {
    table.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          Loading submissions...
        </td>
      </tr>
    `;
  }

  try {
    const requestedPage = Math.max(1, Number(page) || 1);

    const data = await apiFetch(
      `${API.reports}?page=${requestedPage}&limit=${PAGE_SIZE}`
    );

    console.log("PLAGX REPORTS RESPONSE:", data);

    const reports = Array.isArray(data)
      ? data
      : Array.isArray(data.reports)
        ? data.reports
        : Array.isArray(data.orders)
          ? data.orders
          : [];

    window.plagxReports = reports;

    totalReports = Number(
      data.total ??
      data.totalCount ??
      data.count ??
      reports.length
    );

    currentPage = Number(data.page) || requestedPage;

    totalPages = Math.max(
      1,
      Number(data.totalPages) ||
      Math.ceil(totalReports / PAGE_SIZE)
    );

    const count = $("historyCount");

    if (count) {
      count.textContent =
        `${totalReports} REPORT${totalReports === 1 ? "" : "S"}`;
    }

    table.innerHTML = "";

    if (!reports.length) {
      table.innerHTML = `
        <tr>
          <td colspan="5" class="loading-cell">
            No submissions found.
          </td>
        </tr>
      `;

      renderPagination();
      stopReportRefresh();
      return;
    }

    reports.forEach(report => {
      table.appendChild(createReportRow(report));
    });

    renderPagination();

    const hasProcessing = reports.some(
      report => getReportStatus(report) === "Processing"
    );

    if (hasProcessing) {
      startReportRefresh();
    } else {
      stopReportRefresh();
    }

  } catch (error) {
    console.error("Submission history loading failed:", error);

    if (!options.silent) {
      table.innerHTML = `
        <tr>
          <td colspan="5" class="loading-cell">
            Unable to load submissions.
            <button type="button" id="retryReports">
              Retry
            </button>
          </td>
        </tr>
      `;

      $("retryReports")?.addEventListener("click", () => {
        loadUserReports(1);
      });
    }

    const count = $("historyCount");

    if (count) {
      count.textContent = "REPORTS UNAVAILABLE";
    }

  } finally {
    isLoadingReports = false;
  }
}

/* =========================================================
   PAGINATION
========================================================= */

function renderPagination() {
  const info = $("paginationInfo");
  const pagination = $("pagination");

  if (info) {
    const start = totalReports
      ? ((currentPage - 1) * PAGE_SIZE) + 1
      : 0;

    const end = Math.min(
      currentPage * PAGE_SIZE,
      totalReports
    );

    info.textContent =
      `Showing ${start}–${end} of ${totalReports}`;
  }

  if (!pagination) return;

  pagination.innerHTML = "";

  const addButton = (
    label,
    page,
    disabled = false,
    active = false
  ) => {
    const button = document.createElement("button");

    button.type = "button";
    button.className =
      `pagination-btn${active ? " active" : ""}`;

    button.textContent = label;
    button.disabled = disabled;

    button.addEventListener("click", () => {
      if (!disabled && page !== currentPage) {
        loadUserReports(page);
      }
    });

    pagination.appendChild(button);
  };

  if (totalPages <= 1) return;

  addButton("‹", currentPage - 1, currentPage <= 1);

  for (let page = 1; page <= totalPages; page++) {
    if (
      totalPages > 7 &&
      page !== 1 &&
      page !== totalPages &&
      Math.abs(page - currentPage) > 1
    ) {
      if (page === 2 || page === totalPages - 1) {
        const dots = document.createElement("span");
        dots.textContent = "…";
        pagination.appendChild(dots);
      }

      continue;
    }

    addButton(
      String(page),
      page,
      false,
      page === currentPage
    );
  }

  addButton("›", currentPage + 1, currentPage >= totalPages);
}

/* =========================================================
   AUTOMATIC REPORT REFRESH
========================================================= */

function startReportRefresh() {
  if (refreshTimer) return;

  refreshTimer = setInterval(async () => {
    if (document.hidden || !auth.currentUser) return;

    await loadUserReports(currentPage, { silent: true });
    await loadUserStatus();

  }, REFRESH_INTERVAL);
}

function stopReportRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && auth.currentUser) {
    loadUserReports(currentPage, { silent: true });
    loadUserStatus();
  }
});

/* =========================================================
   FILE INPUT AND DRAG & DROP
========================================================= */

/* =========================================================
   REPORT SETTINGS
========================================================= */

function getReportSettings() {
  const getChecked = id =>
    document.getElementById(id)?.checked ?? false;

  const getNumber = id => {
    const value = Number(document.getElementById(id)?.value ?? 0);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  };

  return {
    bibliography: getChecked("excludeBibliography"),
    quotes: getChecked("excludeQuotes"),
    citations: getChecked("excludeCitations"),

    abstract: getChecked("excludeAbstract"),
    methods: getChecked("excludeMethods"),

    check_internet: getChecked("checkInternet"),
    check_publications: getChecked("checkPublications"),
    check_student_papers: false,

    min_match_words: getNumber("minMatchWords"),
    min_source_words: getNumber("minSourceWords"),
    min_source_percent: Math.min(
      100,
      getNumber("minSourcePercent")
    )
  };
}

function initUpload() {
  const form = $("uploadForm");
  const fileInput = $("fileInput");
  const fileName = $("selectedFileName");
  const dropZone = $("dropZone");

  if (!form || !fileInput) {
    console.error("Upload form or file input not found.");
    return;
  }

  // Prevent duplicate event listeners.
  if (form.dataset.initialized === "true") return;

  form.dataset.initialized = "true";

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];

    if (fileName) {
      fileName.textContent = file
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

        fileInput.dispatchEvent(
          new Event("change", { bubbles: true })
        );
      }
    });
  }

  /* =======================================================
     SUBMIT DOCUMENT
  ======================================================= */

  form.addEventListener("submit", async event => {
    event.preventDefault();

    if (isUploading) return;

    const file = fileInput.files?.[0];

    if (!file) {
      showToast("Please select a document first.");
      return;
    }

    const allowed = /\.(doc|docx|txt|pdf)$/i.test(file.name);

    if (!allowed) {
      showToast("Please upload a DOC, DOCX, TXT or PDF file.");
      return;
    }

    const uploadButton = $("uploadButton");

    isUploading = true;

    if (uploadButton) {
      uploadButton.disabled = true;
      uploadButton.textContent = "Uploading...";
    }

    try {
     
const formData = new FormData();

formData.append("file", file);

// Include selected report settings.
const exclusions = getReportSettings();

formData.append(
  "exclusions",
  JSON.stringify(exclusions)
);

console.log("PLAGX REPORT SETTINGS:", exclusions);

const result = await apiFetch(API.upload, {
  method: "POST",
  body: formData
});


      console.log("PLAGX UPLOAD RESPONSE:", result);

      showToast("Document submitted. Processing started.");

      fileInput.value = "";

      if (fileName) {
        fileName.textContent = "No file selected";
      }

      currentPage = 1;

      await loadUserStatus();
      await loadUserReports(1);

      startReportRefresh();

    } catch (error) {
      console.error("Upload failed:", error);
      showToast(error.message || "Upload failed.");

    } finally {
      isUploading = false;

      if (uploadButton) {
        uploadButton.disabled = false;
        uploadButton.innerHTML =
          'Submit for analysis <span>→</span>';
      }
    }
  });
}

/* =========================================================
   DELETE REPORT
========================================================= */

async function deleteReport(id) {
  if (!id) return;

  if (!confirm("Are you sure you want to delete this report?")) {
    return;
  }

  try {
    await apiFetch(
      `${API.delete}/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );

    showToast("Report deleted.");

    if (
      currentPage > 1 &&
      totalReports - 1 <= (currentPage - 1) * PAGE_SIZE
    ) {
      currentPage--;
    }

    await loadUserReports(currentPage);

  } catch (error) {
    console.error("Delete failed:", error);
    showToast(error.message || "Unable to delete report.");
  }
}

/* =========================================================
   ACCOUNT PANEL
========================================================= */

window.openAccount = async function () {
  $("accountPanel")?.classList.add("open");

  if ($("accEmail")) {
    $("accEmail").textContent =
      auth.currentUser?.email || "—";
  }

  try {
    const data = await apiFetch(API.account);

    if ($("accEmail")) {
      $("accEmail").textContent =
        data.email ||
        auth.currentUser?.email ||
        "—";
    }

    if ($("accCredits")) {
      $("accCredits").textContent =
        data.credits ?? "—";
    }

  } catch (error) {
    console.error("Account loading failed:", error);
  }
};

window.closeAccount = function () {
  $("accountPanel")?.classList.remove("open");
};

/* =========================================================
   MOBILE DRAWER
========================================================= */

window.openDrawer = function () {
  $("mobileDrawer")?.classList.add("open");
  $("overlay")?.classList.add("show");
};

window.closeDrawer = function () {
  $("mobileDrawer")?.classList.remove("open");
  $("overlay")?.classList.remove("show");
};

/* =========================================================
   PURCHASE
========================================================= */

window.redirectToPurchase = function () {
  window.location.href = "https://scanai.sell.app/";
};

/* =========================================================
   LOGOUT
========================================================= */

window.logout = async function () {
  try {
    stopReportRefresh();

    await signOut(auth);

    window.location.href = "/login.html";

  } catch (error) {
    console.error("Logout failed:", error);
    showToast("Unable to sign out.");
  }
};

/* =========================================================
   GLOBAL FUNCTIONS
========================================================= */

window.loadUserStatus = loadUserStatus;
window.loadUserReports = loadUserReports;
window.viewReport = viewReport;

/* =========================================================
   FIREBASE AUTHENTICATION
========================================================= */

let authInitialized = false;

onAuthStateChanged(auth, async user => {
  if (!user) {
    stopReportRefresh();
    firebaseToken = null;
    currentUser = null;

    window.location.href = "/login.html";
    return;
  }

  if (authInitialized) return;

  authInitialized = true;
  currentUser = user;

  console.log("Firebase authenticated:", user.email);

  try {
    firebaseToken = await user.getIdToken(true);

    // Load credits and reports independently.
    // One failure must not block the other.
    await Promise.allSettled([
      loadUserStatus(),
      loadUserReports(1)
    ]);

    initUpload();

    console.log("PlagX dashboard initialized.");

  } catch (error) {
    console.error("Dashboard initialization failed:", error);

    showToast("Dashboard could not initialize. Please refresh.");

  }
});

/* =========================================================
   REPORT UI STYLES
========================================================= */

const style = document.createElement("style");

style.textContent = `

.plagx-toast {
  position:fixed;
  bottom:24px;
  right:24px;
  z-index:99999;
  padding:13px 19px;
  background:#171923;
  color:#fff;
  border:1px solid #303342;
  border-radius:12px;
  opacity:0;
  transform:translateY(10px);
  transition:.2s ease;
  pointer-events:none;
}

.plagx-toast.show {
  opacity:1;
  transform:translateY(0);
}

.plagx-report-table-row > td {
  padding:8px 0;
  border:0;
}

.plagx-report-card {
  min-height:82px;
  display:grid;
  grid-template-columns:minmax(250px,1fr) auto auto auto;
  align-items:center;
  gap:24px;
  padding:13px 18px;
  background:#17171e;
  border:1px solid #30303b;
  border-radius:18px;
  transition:border-color .2s ease,background .2s ease;
}

.plagx-report-card:hover {
  border-color:#414451;
  background:#191a23;
}

.plagx-document {
  min-width:0;
  display:flex;
  align-items:center;
  gap:14px;
}

.plagx-file-icon {
  width:44px;
  height:44px;
  flex-shrink:0;
  display:grid;
  place-items:center;
  color:#38bdf8;
  background:rgba(56,189,248,.09);
  border:1px solid rgba(56,189,248,.18);
  border-radius:13px;
}

.plagx-document-info {
  min-width:0;
  display:flex;
  flex-direction:column;
  gap:4px;
}

.plagx-document-info strong {
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
  color:#f1f1f5;
  font-size:14px;
  font-weight:650;
}

.plagx-document-info span {
  color:#858897;
  font-size:12px;
}

.plagx-score-area {
  display:flex;
  align-items:center;
  gap:22px;
}

.plagx-score-group {
  display:flex;
  align-items:center;
  gap:10px;
}

.plagx-score-label {
  color:#38bdf8;
  font-size:14px;
  font-weight:650;
}

.plagx-score-circle {
  --score:0;
  width:54px;
  height:54px;
  flex-shrink:0;
  display:grid;
  place-items:center;
  position:relative;
  border-radius:50%;
  background:
    conic-gradient(
      #38bdf8 calc(var(--score) * 1%),
      #25303b 0
    );
  box-shadow:
    0 0 0 3px rgba(56,189,248,.10),
    inset 0 0 0 2px #17171e;
}

.plagx-score-circle::before {
  content:"";
  position:absolute;
  inset:5px;
  border-radius:50%;
  background:#17171e;
}

.plagx-score-circle span {
  position:relative;
  z-index:1;
  color:#38bdf8;
  font-size:12px;
  font-weight:700;
}

.plagx-score-circle.empty {
  background:
    conic-gradient(
      #26313b 0deg,
      #26313b 360deg
    );
}

.plagx-score-circle.empty span {
  color:#38bdf8;
}

.plagx-report-status {
  min-width:112px;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:8px;
  padding:11px 15px;
  border-radius:12px;
  font-size:13px;
  font-weight:700;
  white-space:nowrap;
}

.plagx-status-dot {
  width:9px;
  height:9px;
  border-radius:50%;
  background:currentColor;
}

.plagx-report-status.processing {
  color:#f59e0b;
  background:rgba(245,158,11,.10);
  border:1px solid rgba(245,158,11,.17);
}

.plagx-report-status.processing .plagx-status-dot {
  animation:plagxPulse 1.4s infinite;
}

.plagx-report-status.completed {
  color:#34d399;
  background:rgba(16,185,129,.12);
  border:1px solid rgba(16,185,129,.16);
}

.plagx-report-status.failed {
  color:#fb7185;
  background:rgba(244,63,94,.10);
  border:1px solid rgba(244,63,94,.17);
}

.plagx-report-actions {
  display:flex;
  align-items:center;
  gap:10px;
}

.plagx-view-button {
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:8px;
  min-width:88px;
  height:42px;
  padding:0 14px;
  color:#38bdf8;
  background:transparent;
  border:1px solid #343b49;
  border-radius:11px;
  font-size:14px;
  font-weight:650;
  cursor:pointer;
  transition:.2s ease;
}

.plagx-view-button:hover:not(:disabled) {
  background:rgba(56,189,248,.10);
  border-color:#38bdf8;
}

.plagx-view-button:disabled {
  opacity:.35;
  cursor:not-allowed;
}


/* =========================================================
   PLAGX STUDIO BUTTON
========================================================= */

.plagx-studio-button {
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:8px;
  min-height:42px;
  padding:0 14px;
  color:#34d399;
  background:rgba(16,185,129,.10);
  border:1px solid rgba(16,185,129,.30);
  border-radius:11px;
  font-size:13px;
  font-weight:650;
  cursor:pointer;
  white-space:nowrap;
  transition:.2s ease;
}

.plagx-studio-button:hover {
  color:#fff;
  background:#059669;
  border-color:#059669;
}

/* =========================================================
   HIGHLIGHTED PDF DOWNLOAD BUTTON
========================================================= */

.plagx-highlight-button {
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:8px;
  min-height:42px;
  padding:0 14px;
  color:#a78bfa;
  background:rgba(139,92,246,.10);
  border:1px solid rgba(139,92,246,.30);
  border-radius:11px;
  font-size:13px;
  font-weight:650;
  cursor:pointer;
  white-space:nowrap;
  transition:.2s ease;
}

.plagx-highlight-button:hover:not(:disabled) {
  color:#fff;
  background:#7655e9;
  border-color:#7655e9;
}

.plagx-highlight-button:disabled {
  opacity:.55;
  cursor:wait;
}

.plagx-delete-button {
  width:42px;
  height:42px;
  display:grid;
  place-items:center;
  color:#858897;
  background:#20212a;
  border:1px solid #34343e;
  border-radius:11px;
  cursor:pointer;
  transition:.2s ease;
}

.plagx-delete-button:hover {
  color:#fb7185;
  border-color:#fb7185;
  background:rgba(244,63,94,.10);
}

@keyframes plagxPulse {
  0%,100% { opacity:1; }
  50% { opacity:.35; }
}

.pagination-btn {
  min-width:34px;
  height:34px;
  margin:0 3px;
  color:#a1a1aa;
  background:#191a23;
  border:1px solid #34343e;
  border-radius:8px;
  cursor:pointer;
}

.pagination-btn.active {
  color:#fff;
  background:#7655e9;
  border-color:#7655e9;
}

.pagination-btn:disabled {
  opacity:.35;
  cursor:not-allowed;
}

@media(max-width:1000px) {
  .plagx-report-card {
    grid-template-columns:minmax(180px,1fr) auto;
    gap:15px;
  }

  .plagx-score-area {
    justify-content:flex-end;
  }

  .plagx-report-status {
    justify-self:start;
  }

  .plagx-report-actions {
    justify-self:end;
  }
}

@media(max-width:650px) {
  .plagx-report-card {
    grid-template-columns:1fr;
    gap:14px;
    padding:14px;
  }

  .plagx-document-info strong {
    white-space:normal;
    overflow-wrap:anywhere;
  }

  .plagx-score-area {
    justify-content:flex-start;
    gap:18px;
  }

  .plagx-score-circle {
    width:48px;
    height:48px;
  }

  .plagx-report-status {
    justify-self:start;
  }

  .plagx-report-actions {
    justify-self:stretch;
  }

  .plagx-view-button {
    flex:1;
  }

  .plagx-highlight-button {
    flex:1 1 100%;
    width:100%;
  }

  .plagx-delete-button {
    flex-shrink:0;
  }

  .plagx-toast {
    left:16px;
    right:16px;
    bottom:16px;
    text-align:center;
  }
}

`;

document.head.appendChild(style);

/* =========================================================
   REFRESH BUTTON EVENT
========================================================= */

window.addEventListener("plagx:refresh-status", () => {
  loadUserStatus();
});

/* =========================================================
   CLEANUP
========================================================= */

window.addEventListener("beforeunload", () => {
  stopReportRefresh();
});
