
import {
  getAuth,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

/* =========================================
   CONFIGURATION
========================================= */

const auth = getAuth();

let firebaseToken = null;
let currentReportPage = 1;
const REPORTS_PER_PAGE = 5;
let totalReportCount = 0;
let totalReportPages = 1;

let refreshTimer = null;
let isLoadingReports = false;

const $ = (selector) => document.querySelector(selector);
const byId = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function showToast(message) {
  let toast = $(".toast-message");

  if (!toast) {
    toast = document.createElement("div");
    toast.className = "toast-message";
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    toast.classList.remove("show");
  }, 3000);
}

function authHeaders() {
  return {
    Authorization: `Bearer ${firebaseToken}`
  };
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...authHeaders(),
      ...(options.headers || {})
    }
  });

  if (!response.ok) {
    const message = await response.text().catch(() => "");
    throw new Error(message || `Request failed (${response.status})`);
  }

  return response;
}

/* =========================================
   AUTHENTICATION
========================================= */

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  try {
    firebaseToken = await user.getIdToken(true);

    await loadUserStatus();
    await loadUserReports(1);

    startBackgroundRefresh();
    attachUploadHandler();

  } catch (error) {
    console.error("Dashboard initialization:", error);
    showToast("Unable to load dashboard. Please refresh.");
  }
});

/* =========================================
   USER CREDITS
========================================= */

async function loadUserStatus() {
  try {
    const response = await apiRequest("/api/user/status");
    const data = await response.json();

    const credits = Number(data.credits ?? 0);

    if (byId("credits")) {
      byId("credits").textContent = credits;
    }

    if (byId("creditsMobile")) {
      byId("creditsMobile").textContent = credits;
    }

    if (byId("accCredits")) {
      byId("accCredits").textContent = credits;
    }

    const email = data.email || auth.currentUser?.email || "—";

    if (byId("accEmail")) {
      byId("accEmail").textContent = email;
    }

    const expiresAt = data.expiresAt;

    if (expiresAt && byId("expiryDate")) {
      byId("expiryDate").textContent =
        new Date(expiresAt).toLocaleDateString("en-IN");
    }

    const expired = expiresAt &&
      new Date(expiresAt).getTime() < Date.now();

    const submitButton = byId("uploadButton");

    if (submitButton) {
      submitButton.disabled = credits <= 0 || expired;
      submitButton.title = expired
        ? "Your plan has expired"
        : credits <= 0
          ? "You have no credits remaining"
          : "";
    }

    return data;

  } catch (error) {
    console.error("Credits loading failed:", error);
    showToast("Could not load credits.");
  }
}

window.loadUserStatus = loadUserStatus;

window.addEventListener("plagx:refresh-status", loadUserStatus);

/* =========================================
   FILE SELECTION AND DRAG/DROP
========================================= */

function initializeFileInput() {
  const input = byId("fileInput");
  const dropZone = byId("dropZone");
  const filename = byId("selectedFileName");

  if (!input) return;

  input.addEventListener("change", () => {
    const file = input.files?.[0];

    if (filename) {
      filename.textContent = file
        ? file.name
        : "No file selected";
    }
  });

  if (!dropZone) return;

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
    const file = event.dataTransfer?.files?.[0];

    if (!file) return;

    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;

    input.dispatchEvent(new Event("change", {
      bubbles: true
    }));
  });
}

/* =========================================
   UPLOAD DOCUMENT
========================================= */

function attachUploadHandler() {
  const form = byId("uploadForm");

  if (!form || form.dataset.handlerAttached === "true") {
    return;
  }

  form.dataset.handlerAttached = "true";

  initializeFileInput();

  form.addEventListener("submit", async event => {
    event.preventDefault();

    const input = byId("fileInput");
    const button = byId("uploadButton");
    const file = input?.files?.[0];

    if (!file) {
      showToast("Please select a document first.");
      return;
    }

    const allowed = /\.(pdf|doc|docx|txt)$/i.test(file.name);

    if (!allowed) {
      showToast("Only PDF, DOC, DOCX and TXT files are supported.");
      return;
    }

    const MAX_SIZE = 25 * 1024 * 1024;

    if (file.size > MAX_SIZE) {
      showToast("Maximum file size is 25 MB.");
      return;
    }

    const originalText = button?.innerHTML;

    try {
      if (button) {
        button.disabled = true;
        button.innerHTML = "Uploading...";
      }

      const formData = new FormData();
      formData.append("file", file);

      const response = await apiRequest("/api/upload", {
        method: "POST",
        body: formData
      });

      const result = await response.json().catch(() => ({}));

      console.log("Upload response:", result);

      showToast("Document submitted. Processing started.");

      form.reset();

      if (byId("selectedFileName")) {
        byId("selectedFileName").textContent = "No file selected";
      }

      currentReportPage = 1;

      await loadUserStatus();
      await loadUserReports(1);

      startBackgroundRefresh();

    } catch (error) {
      console.error("Upload failed:", error);
      showToast(error.message || "Upload failed.");
    } finally {
      if (button) {
        button.disabled = false;
        button.innerHTML = originalText || 'Submit for analysis <span>→</span>';
      }
    }
  });
}

/* =========================================
   SCORE NORMALIZATION
========================================= */

function getPercentage(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value === "object") {
    value = value.percentage ?? value.score ?? value.value;
  }

  if (value === null || value === undefined || value === "") {
    return null;
  }

  const match = String(value).match(/-?\d+(?:\.\d+)?/);

  if (!match) return null;

  const number = Number(match[0]);

  if (!Number.isFinite(number)) return null;

  return Math.max(0, Math.min(100, number));
}

function getReportScores(report) {
  const ai = getPercentage(
    report.ai ??
    report.aiPercentage ??
    report.ai_percentage ??
    report.aiReport?.percentage ??
    report.aiReport?.score ??
    report.results?.ai?.percentage ??
    report.results?.ai
  );

  const similarity = getPercentage(
    report.similarity ??
    report.similarityPercentage ??
    report.similarity_percentage ??
    report.plagPercentage ??
    report.plagReport?.percentage ??
    report.plagReport?.score ??
    report.results?.similarity?.percentage ??
    report.results?.similarity
  );

  return { ai, similarity };
}

/* =========================================
   REPORT STATUS
========================================= */

function getReportStatus(report, scores) {
  const status = String(
    report.status ||
    report.providerStatus ||
    report.provider_status ||
    ""
  ).toLowerCase();

  if (["failed", "error", "timeout", "cancelled"].includes(status)) {
    return {
      text: "Failed",
      className: "failed"
    };
  }

  const completed = [
    "completed",
    "complete",
    "success",
    "partial"
  ].includes(status);

  if (completed) {
    return {
      text: "Completed",
      className: "completed"
    };
  }

  if (scores.ai !== null && scores.similarity !== null) {
    return {
      text: "Completed",
      className: "completed"
    };
  }

  const expiry = report.reportsExpiresAt ||
    report.reports?.expires_at ||
    report.expiresAt;

  if (expiry && new Date(expiry).getTime() < Date.now()) {
    return {
      text: "Expired",
      className: "expired"
    };
  }

  return {
    text: "Processing",
    className: "processing"
  };
}

/* =========================================
   CIRCULAR SCORE UI
========================================= */

function scoreCircle(label, value, type) {
  const known = value !== null;
  const percentage = known ? value : 0;

  return `
    <div class="px-score ${type}">
      <span class="px-score-label">${label}</span>

      <span
        class="px-score-ring ${known ? "has-score" : "no-score"}"
        style="--pct:${percentage}"
        role="img"
        aria-label="${label}: ${known ? percentage + "%" : "Pending"}"
      >
        <b>${known ? percentage + "%" : "*%"}</b>
      </span>
    </div>
  `;
}

/* =========================================
   DATE FORMAT
========================================= */

function formatSubmittedDate(date) {
  if (!date) return "";

  const parsed = new Date(date);

  if (Number.isNaN(parsed.getTime())) return "";

  return parsed.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  });
}

/* =========================================
   VIEW URL
========================================= */

function getViewUrl(report) {
  return report.viewerUrl ||
    report.viewer_url ||
    report.viewerURL ||
    report.aiReport?.url ||
    report.plagReport?.url ||
    report.aiReport?.storedName ||
    report.plagReport?.storedName ||
    null;
}

/* =========================================
   REPORT CARD
========================================= */

function createReportCard(report) {
  const row = document.createElement("tr");

  row.className = "px-report-row";
  row.dataset.orderId = report._id || "";

  const filename = escapeHtml(
    report.filename ||
    report.originalName ||
    report.fileName ||
    "Untitled document"
  );

  const date = escapeHtml(formatSubmittedDate(
    report.createdAt ||
    report.created_at ||
    report.submittedAt
  ));

  const scores = getReportScores(report);
  const status = getReportStatus(report, scores);
  const viewUrl = getViewUrl(report);

  const safeViewUrl = viewUrl ? escapeHtml(viewUrl) : "";

  const viewButton = viewUrl
    ? `<button class="px-view-btn" type="button" data-view-url="${safeViewUrl}">
         <svg viewBox="0 0 24 24" aria-hidden="true">
           <path d="M14 3h7v7"></path>
           <path d="M10 14 21 3"></path>
           <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
         </svg>
         View
       </button>`
    : `<button class="px-view-btn" type="button" disabled>View</button>`;

  row.innerHTML = `
    <td colspan="5">
      <div class="px-report-card">

        <div class="px-document">
          <span class="px-file-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 3.5h7l5 5V20a1 1 0 0 1-1 1H7a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2Z"></path>
              <path d="M14 3.5V9h5"></path>
              <path d="M8.5 13h7"></path>
              <path d="M8.5 16.5h7"></path>
            </svg>
          </span>

          <span class="px-doc-copy">
            <strong title="${filename}">${filename}</strong>
            <small>${date}</small>
          </span>
        </div>

        ${scoreCircle("Similarity", scores.similarity, "similarity")}

        ${scoreCircle("AI", scores.ai, "ai")}

        <span class="px-status ${status.className}">
          <i></i>${status.text}
        </span>

        ${viewButton}

        <button
          class="px-delete-btn"
          type="button"
          data-delete-id="${escapeHtml(report._id || "")}"
          title="Delete report"
          aria-label="Delete report"
        >⌫</button>

      </div>
    </td>
  `;

  const view = row.querySelector("[data-view-url]");

  view?.addEventListener("click", () => {
    const url = view.dataset.viewUrl;

    if (url) {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  });

  const deleteButton = row.querySelector("[data-delete-id]");

  deleteButton?.addEventListener("click", () => {
    window.deleteReport(deleteButton.dataset.deleteId);
  });

  return row;
}

/* =========================================
   LOAD SUBMISSION HISTORY
========================================= */

async function loadUserReports(page = currentReportPage) {
  if (!firebaseToken || isLoadingReports) return;

  isLoadingReports = true;

  const table = byId("reportTable");

  if (!table) {
    isLoadingReports = false;
    console.error("reportTable element not found.");
    return;
  }

  try {
    const requestedPage = Math.max(1, Number(page) || 1);

    const response = await apiRequest(
      `/api/reports?page=${requestedPage}&limit=${REPORTS_PER_PAGE}`
    );

    const data = await response.json();

    console.log("Reports response:", data);

    const reports = Array.isArray(data)
      ? data
      : Array.isArray(data.reports)
        ? data.reports
        : [];

    currentReportPage = Number(data.page) || requestedPage;
    totalReportCount = Number(data.total ?? data.count ?? reports.length);

    totalReportPages = Math.max(
      1,
      Number(data.totalPages) ||
      Math.ceil(totalReportCount / REPORTS_PER_PAGE)
    );

    table.innerHTML = "";

    if (byId("historyCount")) {
      byId("historyCount").textContent =
        `${totalReportCount} REPORTS`;
    }

    if (!reports.length) {
      table.innerHTML = `
        <tr>
          <td colspan="5" class="loading-cell">
            No submissions yet. Upload a document to get started.
          </td>
        </tr>
      `;

      renderPagination();
      return;
    }

    reports.forEach(report => {
      table.appendChild(createReportCard(report));
    });

    renderPagination();

  } catch (error) {
    console.error("Submission history error:", error);

    table.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          Unable to load submissions. Please refresh.
        </td>
      </tr>
    `;

  } finally {
    isLoadingReports = false;
  }
}

window.loadUserReports = loadUserReports;

/* =========================================
   PAGINATION
========================================= */

function renderPagination() {
  const pagination = byId("pagination");
  const info = byId("paginationInfo");

  if (!pagination) return;

  pagination.innerHTML = "";

  if (info) {
    if (!totalReportCount) {
      info.textContent = "Showing 0–0 of 0";
    } else {
      const start = (currentReportPage - 1) * REPORTS_PER_PAGE + 1;
      const end = Math.min(
        currentReportPage * REPORTS_PER_PAGE,
        totalReportCount
      );

      info.textContent =
        `Showing ${start}–${end} of ${totalReportCount}`;
    }
  }

  if (totalReportPages <= 1) return;

  function addButton(label, page, disabled = false, active = false) {
    const button = document.createElement("button");

    button.type = "button";
    button.className = `pagination-btn ${active ? "active" : ""}`;
    button.textContent = label;
    button.disabled = disabled;

    button.addEventListener("click", () => {
      if (!disabled) loadUserReports(page);
    });

    pagination.appendChild(button);
  }

  addButton("‹", currentReportPage - 1, currentReportPage <= 1);

  for (let page = 1; page <= totalReportPages; page++) {
    if (
      totalReportPages > 7 &&
      page !== 1 &&
      page !== totalReportPages &&
      Math.abs(page - currentReportPage) > 1
    ) {
      if (page === 2 || page === totalReportPages - 1) {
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
      page === currentReportPage
    );
  }

  addButton(
    "›",
    currentReportPage + 1,
    currentReportPage >= totalReportPages
  );
}

/* =========================================
   BACKGROUND REFRESH
========================================= */

function startBackgroundRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);

  refreshTimer = setInterval(async () => {
    try {
      await loadUserReports(currentReportPage);
      await loadUserStatus();
    } catch (error) {
      console.error("Background refresh:", error);
    }
  }, 15000);
}

/* =========================================
   DELETE REPORT
========================================= */

window.deleteReport = async function(id) {
  if (!id) return;

  if (!confirm("Are you sure you want to delete this report?")) {
    return;
  }

  try {
    await apiRequest(`/api/delete/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });

    showToast("Report deleted.");

    if (
      currentReportPage > 1 &&
      totalReportCount - 1 <=
        (currentReportPage - 1) * REPORTS_PER_PAGE
    ) {
      currentReportPage--;
    }

    await loadUserReports(currentReportPage);

  } catch (error) {
    console.error("Delete report:", error);
    showToast("Unable to delete report.");
  }
};

/* =========================================
   ACCOUNT
========================================= */

window.openAccount = async function() {
  byId("accountPanel")?.classList.add("open");

  try {
    const response = await apiRequest("/api/account");
    const data = await response.json();

    if (byId("accEmail")) {
      byId("accEmail").textContent =
        data.email || auth.currentUser?.email || "—";
    }

    if (byId("accCredits")) {
      byId("accCredits").textContent = data.credits ?? 0;
    }

  } catch (error) {
    console.error("Account:", error);
  }
};

window.closeAccount = function() {
  byId("accountPanel")?.classList.remove("open");
};

/* =========================================
   DRAWER
========================================= */

window.openDrawer = function() {
  byId("mobileDrawer")?.classList.add("open");
  byId("overlay")?.classList.add("show");
};

window.closeDrawer = function() {
  byId("mobileDrawer")?.classList.remove("open");
  byId("overlay")?.classList.remove("show");
};

/* =========================================
   PURCHASE / HUMANIZER
========================================= */

window.redirectToPurchase = function() {
  window.location.href = "https://scanai.sell.app/";
};

window.openHumanizer = function() {
  window.location.href = "/humanize";
};

/* =========================================
   LOGOUT
========================================= */

window.logout = async function() {
  try {
    if (refreshTimer) clearInterval(refreshTimer);

    await signOut(auth);

    window.location.href = "/login.html";

  } catch (error) {
    console.error("Logout:", error);
    showToast("Unable to sign out.");
  }
};

/* =========================================
   INITIALIZE
========================================= */

console.log("PlagX dashboard.js loaded.");
