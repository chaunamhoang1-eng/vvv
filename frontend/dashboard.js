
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

let currentPage = 1;
const REPORTS_PER_PAGE = 5;
let totalPages = 1;
let currentUser = null;
let refreshInterval = null;

/* ======================================================
   HELPERS
====================================================== */

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function showToast(message) {
  const toast = document.createElement("div");

  toast.className = "toast-message";
  toast.textContent = message;

  document.body.appendChild(toast);

  requestAnimationFrame(() => {
    toast.style.opacity = "1";
  });

  setTimeout(() => {
    toast.style.opacity = "0";
    setTimeout(() => toast.remove(), 400);
  }, 3000);
}

function formatDate(dateValue) {
  if (!dateValue) return "—";

  const date = new Date(dateValue);

  if (Number.isNaN(date.getTime())) return "—";

  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/* ======================================================
   AUTHENTICATED API REQUEST
====================================================== */

async function apiRequest(url, options = {}) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("User is not logged in.");
  }

  let token = await user.getIdToken();

  const makeRequest = (authToken) => {
    const headers = new Headers(options.headers || {});

    headers.set("Authorization", `Bearer ${authToken}`);

    return fetch(url, {
      ...options,
      headers
    });
  };

  let response = await makeRequest(token);

  if (response.status === 401) {
    token = await user.getIdToken(true);
    response = await makeRequest(token);
  }

  return response;
}

/* ======================================================
   AUTH STATE
====================================================== */

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  currentUser = user;

  try {
    await user.getIdToken(true);

    await Promise.all([
      loadUserStatus(),
      loadUserReports(1)
    ]);

    startReportRefresh();

  } catch (error) {
    console.error("Dashboard initialization error:", error);
    showToast("Unable to load dashboard. Please refresh.");
  }
});

/* ======================================================
   LOAD CREDITS
====================================================== */

async function loadUserStatus() {
  try {
    const response = await apiRequest("/api/user/status");

    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || `Status error: ${response.status}`);
    }

    const data = await response.json();

    console.log("User status response:", data);

    const credits = Number(data.credits ?? 0);

    const creditsElement = $("credits");
    if (creditsElement) {
      creditsElement.textContent = credits;
    }

    const mobileCredits = $("creditsMobile");
    if (mobileCredits) {
      mobileCredits.textContent = credits;
    }

    const oldCreditItem = $("creditItem");
    if (oldCreditItem) {
      oldCreditItem.textContent = `Credits: ${credits}`;
    }

    const oldMobileItem = $("creditItemMobile");
    if (oldMobileItem) {
      oldMobileItem.textContent = `Credits: ${credits}`;
    }

    const accountCredits = $("accCredits");
    if (accountCredits) {
      accountCredits.textContent = credits;
    }

    const accountEmail = $("accEmail");
    if (accountEmail && currentUser) {
      accountEmail.textContent = currentUser.email || "—";
    }

    const expiryElement = $("expiryDate");

    if (expiryElement && data.expiresAt) {
      expiryElement.textContent = new Date(
        data.expiresAt
      ).toLocaleDateString("en-IN");
    }

    return data;

  } catch (error) {
    console.error("Credit loading failed:", error);
    showToast("Could not load credits.");
    throw error;
  }
}

/* ======================================================
   LOAD SUBMISSION HISTORY
====================================================== */

async function loadUserReports(page = currentPage) {
  const table = $("reportTable");

  if (!table) {
    console.error("reportTable element not found in HTML.");
    return;
  }

  currentPage = page;

  table.innerHTML = `
    <tr>
      <td colspan="5" class="loading-cell">
        Loading submissions...
      </td>
    </tr>
  `;

  try {
    const response = await apiRequest(
      `/api/reports?page=${currentPage}&limit=${REPORTS_PER_PAGE}`
    );

    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || `Reports error: ${response.status}`);
    }

    const result = await response.json();

    console.log("Reports API response:", result);

    const reports = Array.isArray(result)
      ? result
      : Array.isArray(result.reports)
        ? result.reports
        : [];

    totalPages = Math.max(
      1,
      Number(result.totalPages || 1)
    );

    const totalCount = Number(
      result.total ?? result.totalCount ?? reports.length
    );

    renderReports(reports);
    renderPagination(totalCount);

  } catch (error) {
    console.error("Submission history loading failed:", error);

    table.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          Could not load submissions.
          <button type="button" onclick="loadUserReports(1)">
            Retry
          </button>
        </td>
      </tr>
    `;

    const info = $("paginationInfo");
    if (info) info.textContent = "Showing 0–0 of 0";

    throw error;
  }
}

/* ======================================================
   REPORT FIELD HELPERS
====================================================== */

function getReportName(report) {
  return (
    report.filename ||
    report.originalName ||
    report.fileName ||
    report.name ||
    "Untitled document"
  );
}

function getReportDate(report) {
  return (
    report.createdAt ||
    report.submittedAt ||
    report.completedAt ||
    report.date ||
    null
  );
}

function getReportScore(report, type) {
  const possibleValues = type === "ai"
    ? [
        report.aiPercentage,
        report.aiScore,
        report.aiDetection,
        report.aiReport?.percentage,
        report.aiReport?.score,
        report.aiReport?.aiPercentage
      ]
    : [
        report.similarity,
        report.similarityPercentage,
        report.plagiarismPercentage,
        report.plagiarismScore,
        report.plagReport?.percentage,
        report.plagReport?.score,
        report.plagReport?.similarity
      ];

  const value = possibleValues.find(
    item => item !== undefined && item !== null && item !== ""
  );

  if (value === undefined) return null;

  return String(value).includes("%")
    ? String(value)
    : `${value}%`;
}

/* ======================================================
   REPORT URL HELPERS
====================================================== */

function getReportUrl(reportData) {
  if (!reportData) return null;

  const possibleUrls = [
    reportData.storedName,
    reportData.url,
    reportData.fileUrl,
    reportData.downloadUrl
  ];

  for (const value of possibleUrls) {
    if (typeof value !== "string" || !value.trim()) {
      continue;
    }

    try {
      const parsed = new URL(value);

      // Only allow HTTP/HTTPS report URLs.
      if (
        parsed.protocol === "https:" ||
        parsed.protocol === "http:"
      ) {
        return parsed.href;
      }
    } catch {
      continue;
    }
  }

  return null;
}

function isReportCompleted(report, type) {
  const reportData = type === "ai"
    ? report.aiReport
    : report.plagReport;

  return Boolean(getReportUrl(reportData));
}

/* ======================================================
   OPEN REPORT
====================================================== */

function openReport(reportId, type) {
  const report = document.querySelector(
    `[data-report-id="${CSS.escape(reportId)}"]`
  );

  if (!report) {
    showToast("Report information not found.");
    return;
  }

  const url = type === "ai"
    ? report.dataset.aiUrl
    : report.dataset.similarityUrl;

  if (!url) {
    showToast("Report PDF is not available.");
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer");
}

/* ======================================================
   RENDER REPORTS
====================================================== */

function renderReports(reports) {
  const table = $("reportTable");

  if (!table) return;

  if (!reports.length) {
    table.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          No submissions found.
        </td>
      </tr>
    `;

    return;
  }

  table.innerHTML = reports.map(report => {
    const id = String(report._id || report.id || "");

    const safeId = escapeHtml(id);
    const name = escapeHtml(getReportName(report));
    const date = escapeHtml(formatDate(getReportDate(report)));

    const aiReport = report.aiReport || {};
    const plagReport = report.plagReport || {};

    const aiUrl = getReportUrl(aiReport);
    const similarityUrl = getReportUrl(plagReport);

    const aiCompleted = Boolean(aiUrl);
    const plagCompleted = Boolean(similarityUrl);

    const aiScore = getReportScore(report, "ai");
    const plagScore = getReportScore(report, "plag");

    const aiText = aiScore || (
      aiCompleted ? "Completed" : "Pending"
    );

    const similarityText = plagScore || (
      plagCompleted ? "Completed" : "Pending"
    );

    const overallCompleted = aiCompleted && plagCompleted;

    return `
      <tr
        data-report-id="${safeId}"
        data-ai-url="${escapeHtml(aiUrl || "")}"
        data-similarity-url="${escapeHtml(similarityUrl || "")}"
      >

        <td class="document-cell" title="${name}">
          ${name}
        </td>

        <td>
          <span class="report-status ${aiCompleted ? "completed" : "pending"}">
            ${escapeHtml(aiText)}
          </span>
        </td>

        <td>
          <span class="report-status ${plagCompleted ? "completed" : "pending"}">
            ${escapeHtml(similarityText)}
          </span>
        </td>

        <td>${date}</td>

        <td class="report-actions">

          ${
            aiCompleted
              ? `
                <button
                  type="button"
                  class="report-download-btn"
                  onclick="openReport('${safeId}', 'ai')"
                >
                  View AI Report
                </button>
              `
              : `
                <span class="report-status pending">
                  AI Pending
                </span>
              `
          }

          ${
            plagCompleted
              ? `
                <button
                  type="button"
                  class="report-download-btn"
                  onclick="openReport('${safeId}', 'similarity')"
                >
                  View Similarity
                </button>
              `
              : `
                <span class="report-status pending">
                  Similarity Pending
                </span>
              `
          }

          ${
            overallCompleted
              ? ""
              : `
                <span class="report-status pending">
                  Processing
                </span>
              `
          }

        </td>
      </tr>
    `;
  }).join("");
}

/* ======================================================
   PAGINATION
====================================================== */

function renderPagination(totalCount) {
  const info = $("paginationInfo");
  const pagination = $("pagination");
  const wrapper = $("paginationWrapper");

  const start = totalCount === 0
    ? 0
    : ((currentPage - 1) * REPORTS_PER_PAGE) + 1;

  const end = Math.min(
    currentPage * REPORTS_PER_PAGE,
    totalCount
  );

  if (info) {
    info.textContent = `Showing ${start}–${end} of ${totalCount}`;
  }

  if (!pagination) return;

  if (wrapper) {
    wrapper.style.display = totalCount > REPORTS_PER_PAGE
      ? "flex"
      : "block";
  }

  if (totalPages <= 1) {
    pagination.innerHTML = "";
    return;
  }

  let html = "";

  html += `
    <button
      type="button"
      ${currentPage <= 1 ? "disabled" : ""}
      onclick="changeReportPage(${currentPage - 1})"
    >
      Previous
    </button>
  `;

  for (let page = 1; page <= totalPages; page++) {
    html += `
      <button
        type="button"
        class="${page === currentPage ? "active" : ""}"
        onclick="changeReportPage(${page})"
      >
        ${page}
      </button>
    `;
  }

  html += `
    <button
      type="button"
      ${currentPage >= totalPages ? "disabled" : ""}
      onclick="changeReportPage(${currentPage + 1})"
    >
      Next
    </button>
  `;

  pagination.innerHTML = html;
}

async function changeReportPage(page) {
  if (page < 1 || page > totalPages) return;

  try {
    await loadUserReports(page);
  } catch (error) {
    console.error("Pagination failed:", error);
  }
}

/* ======================================================
   UPLOAD
====================================================== */

const uploadForm = $("uploadForm");

if (uploadForm) {
  uploadForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const fileInput = $("fileInput");
    const uploadButton = $("uploadButton");
    const file = fileInput?.files?.[0];

    if (!file) {
      showToast("Please select a document first.");
      return;
    }

    const allowedExtensions = /\.(doc|docx|txt)$/i;

    if (!allowedExtensions.test(file.name)) {
      showToast("Only DOC, DOCX and TXT files are supported.");
      return;
    }

    const originalButtonText = uploadButton?.innerHTML;

    if (uploadButton) {
      uploadButton.disabled = true;
      uploadButton.textContent = "Uploading...";
    }

    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await apiRequest("/api/upload", {
        method: "POST",
        body: formData
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error ||
          result.message ||
          "Upload failed."
        );
      }

      showToast("Document uploaded. Processing started.");

      uploadForm.reset();

      const selectedFile = $("selectedFileName");

      if (selectedFile) {
        selectedFile.textContent = "No file selected";
      }

      await Promise.all([
        loadUserStatus(),
        loadUserReports(1)
      ]);

      startReportRefresh();

    } catch (error) {
      console.error("Upload error:", error);
      showToast(error.message || "Upload failed.");

    } finally {
      if (uploadButton) {
        uploadButton.disabled = false;

        uploadButton.innerHTML =
          originalButtonText ||
          'Submit for analysis <span>→</span>';
      }
    }
  });
}

/* ======================================================
   FILE PICKER DISPLAY
====================================================== */

const fileInput = $("fileInput");

if (fileInput) {
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    const selectedFile = $("selectedFileName");

    if (selectedFile) {
      selectedFile.textContent = file
        ? file.name
        : "No file selected";
    }
  });
}

/* ======================================================
   AUTO REFRESH
====================================================== */

function startReportRefresh() {
  if (refreshInterval) {
    clearInterval(refreshInterval);
  }

  refreshInterval = setInterval(async () => {
    try {
      await loadUserReports(currentPage);
      await loadUserStatus();

    } catch (error) {
      console.error("Automatic refresh failed:", error);
    }
  }, 15000);
}

/* ======================================================
   LOGOUT
====================================================== */

async function logout() {
  try {
    if (refreshInterval) {
      clearInterval(refreshInterval);
    }

    await signOut(auth);

    window.location.href = "/login.html";

  } catch (error) {
    console.error("Logout failed:", error);
    showToast("Logout failed. Please try again.");
  }
}

/* ======================================================
   GLOBAL FUNCTIONS
====================================================== */

window.loadUserStatus = loadUserStatus;
window.loadUserReports = loadUserReports;
window.changeReportPage = changeReportPage;
window.openReport = openReport;
window.logout = logout;
