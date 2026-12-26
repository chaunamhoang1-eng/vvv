
import {
  getAuth,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

/* =====================================================
   CONFIGURATION
===================================================== */

const auth = getAuth();

const API = {
  status: "/api/user/status",
  reports: "/api/reports",
  upload: "/api/upload",
  account: "/api/account"
};

const PAGE_SIZE = 5;

let firebaseToken = null;
let currentPage = 1;
let totalReports = 0;
let totalPages = 1;
let refreshTimer = null;
let countdownTimer = null;
let isLoadingReports = false;

/* =====================================================
   HELPERS
===================================================== */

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

async function apiFetch(url, options = {}) {
  if (!firebaseToken) {
    throw new Error("Authentication token is not ready.");
  }

  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${firebaseToken}`
    },
    credentials: "same-origin"
  });

  const contentType = response.headers.get("content-type") || "";

  let data = {};

  if (contentType.includes("application/json")) {
    data = await response.json();
  } else {
    const message = await response.text();
    data = { message };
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

/* =====================================================
   CREDITS
===================================================== */

async function loadUserStatus() {
  const creditElements = [
    $("credits"),
    $("creditsMobile"),
    $("accCredits")
  ].filter(Boolean);

  try {
    const data = await apiFetch(API.status);

    const credits = Number(data.credits ?? 0);

    creditElements.forEach(element => {
      element.textContent = credits.toLocaleString("en-IN");
    });

    const email = $("accEmail");

    if (email && auth.currentUser?.email) {
      email.textContent = auth.currentUser.email;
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

    return credits;

  } catch (error) {
    console.error("Credit loading failed:", error);

    creditElements.forEach(element => {
      element.textContent = "Unavailable";
    });

    showToast("Unable to load credits. Please refresh.");

    return null;
  }
}

/* =====================================================
   REPORT FIELD HELPERS
===================================================== */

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

function getScore(report, type) {
  const candidates = type === "ai"
    ? [
        report.aiScore,
        report.aiPercentage,
        report.ai?.percentage,
        report.ai?.score,
        report.aiReport?.percentage,
        report.aiReport?.score,
        report.aiReport?.aiPercentage
      ]
    : [
        report.similarityScore,
        report.plagiarismScore,
        report.similarityPercentage,
        report.similarity?.percentage,
        report.similarity?.score,
        report.plagScore,
        report.plagReport?.percentage,
        report.plagReport?.score,
        report.plagReport?.similarity
      ];

  for (const value of candidates) {
    if (value === null || value === undefined || value === "") {
      continue;
    }

    const number = Number(
      typeof value === "object"
        ? value.percentage ?? value.score
        : value
    );

    if (Number.isFinite(number) && number >= 0 && number <= 100) {
      return Math.round(number);
    }
  }

  return null;
}

function hasReportFile(report, type) {
  const item = type === "ai"
    ? report.aiReport
    : report.plagReport;

  return Boolean(
    item?.storedName ||
    item?.url ||
    item?.fileUrl ||
    item?.downloadUrl
  );
}

function isReportCompleted(report) {
  const status = String(report.status || "").toLowerCase();

  return (
    status === "completed" ||
    status === "complete" ||
    status === "success" ||
    status === "finished"
  );
}

function isReportProcessing(report) {
  const status = String(report.status || "").toLowerCase();

  return (
    status === "pending" ||
    status === "processing" ||
    status === "queued" ||
    status === "submitted" ||
    status === "running"
  );
}

function getReportStatus(report) {
  if (report.status === "failed" || report.status === "error") {
    return "Failed";
  }

  if (
    isReportProcessing(report) ||
    (!hasReportFile(report, "ai") && !hasReportFile(report, "plag"))
  ) {
    return "Processing";
  }

  if (isReportCompleted(report)) {
    return "Completed";
  }

  if (
    hasReportFile(report, "ai") &&
    hasReportFile(report, "plag")
  ) {
    return "Completed";
  }

  return "Processing";
}

/* =====================================================
   REPORT CIRCLES
===================================================== */

function scoreCircle(score, label) {
  const available = score !== null && score !== undefined;

  const value = available
    ? Math.max(0, Math.min(100, Number(score)))
    : 0;

  return `
    <div class="plagx-score-group">
      <span class="plagx-score-label">${label}</span>

      <div
        class="plagx-score-circle ${available ? "has-score" : "empty"}"
        style="--score:${value}"
        title="${available ? `${value}%` : "Score processing"}"
      >
        <span>${available ? `${value}%` : "*%"}</span>
      </div>
    </div>
  `;
}

/* =====================================================
   VIEW REPORT
===================================================== */

function getReportURL(report, type) {
  const item = type === "ai"
    ? report.aiReport
    : report.plagReport;

  if (!item) return null;

  const url =
    item.url ||
    item.fileUrl ||
    item.downloadUrl;

  if (url) {
    return url;
  }

  // A storedName is not automatically a public URL.
  // Do not try opening a filename as if it were a URL.
  return null;
}

function viewReport(id, type) {
  const report = window.plagxReports?.find(
    item => String(getReportId(item)) === String(id)
  );

  if (!report) {
    showToast("Report not found.");
    return;
  }

  const url = getReportURL(report, type);

  if (!url) {
    showToast("Report URL is not available yet.");
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer");
}

/* =====================================================
   REPORT ROW
===================================================== */

function createReportRow(report) {
  const row = document.createElement("tr");
  row.className = "plagx-report-table-row";

  const id = getReportId(report);
  const filename = getFilename(report);
  const status = getReportStatus(report);

  const aiScore = getScore(report, "ai");
  const similarityScore = getScore(report, "similarity");

  const submitted = formatDate(
    report.createdAt || report.created_at || report.date
  );

  const aiReady = hasReportFile(report, "ai");
  const plagReady = hasReportFile(report, "plag");

  const completed = status === "Completed";

  const statusClass = {
    Processing: "processing",
    Completed: "completed",
    Failed: "failed"
  }[status] || "processing";

  const viewAvailable = aiReady || plagReady;

  row.innerHTML = `
    <td colspan="5">
      <div class="plagx-report-card">

        <div class="plagx-document">
          <div class="plagx-file-icon">
            <svg xmlns="http://www.w3.org/2000/svg"
              width="20" height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round">
              <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"></path>
              <path d="M14 2v4a2 2 0 0 0 2 2h4"></path>
              <path d="M10 9H8"></path>
              <path d="M16 13H8"></path>
              <path d="M16 17H8"></path>
            </svg>
          </div>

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
            data-view-id="${escapeHTML(id)}"
            ${viewAvailable ? "" : "disabled"}
          >
            <svg xmlns="http://www.w3.org/2000/svg"
              width="17" height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round">
              <path d="M15 3h6v6"></path>
              <path d="M10 14 21 3"></path>
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
            </svg>
            View
          </button>

          <button
            class="plagx-delete-button"
            type="button"
            data-delete-id="${escapeHTML(id)}"
            title="Delete report"
          >×</button>
        </div>

      </div>
    </td>
  `;

  const viewButton = row.querySelector("[data-view-id]");

  viewButton?.addEventListener("click", () => {
    const aiUrl = getReportURL(report, "ai");
    const plagUrl = getReportURL(report, "plag");

    const url = plagUrl || aiUrl;

    if (url) {
      window.open(url, "_blank", "noopener,noreferrer");
    } else {
      showToast("Report URL is not available.");
    }
  });

  row.querySelector("[data-delete-id]")?.addEventListener(
    "click",
    () => deleteReport(id)
  );

  return row;
}

/* =====================================================
   LOAD SUBMISSION HISTORY
===================================================== */

async function loadUserReports(page = currentPage) {
  if (isLoadingReports) return;

  const table = $("reportTable");

  if (!table) {
    console.error("Missing #reportTable in dashboard.html");
    return;
  }

  isLoadingReports = true;

  table.innerHTML = `
    <tr>
      <td colspan="5" class="loading-cell">
        Loading submissions...
      </td>
    </tr>
  `;

  try {
    const requestedPage = Math.max(1, Number(page) || 1);

    const data = await apiFetch(
      `${API.reports}?page=${requestedPage}&limit=${PAGE_SIZE}`
    );

    const reports = Array.isArray(data)
      ? data
      : Array.isArray(data.reports)
        ? data.reports
        : [];

    window.plagxReports = reports;

    totalReports = Number(
      data.total ?? data.count ?? reports.length
    );

    currentPage = Number(data.page) || requestedPage;

    totalPages = Math.max(
      1,
      Number(data.totalPages) ||
      Math.ceil(totalReports / PAGE_SIZE)
    );

    table.innerHTML = "";

    const count = $("historyCount");

    if (count) {
      count.textContent = `${totalReports} REPORT${totalReports === 1 ? "" : "S"}`;
    }

    if (!reports.length) {
      table.innerHTML = `
        <tr>
          <td colspan="5" class="loading-cell">
            No submissions found.
          </td>
        </tr>
      `;

      renderPagination();
      return;
    }

    reports.forEach(report => {
      table.appendChild(createReportRow(report));
    });

    renderPagination();

    // Keep checking while a report is being processed.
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

    table.innerHTML = `
      <tr>
        <td colspan="5" class="loading-cell">
          Unable to load submissions.
          Please refresh the page.
        </td>
      </tr>
    `;

    const count = $("historyCount");

    if (count) {
      count.textContent = "REPORTS UNAVAILABLE";
    }

  } finally {
    isLoadingReports = false;
  }
}

/* =====================================================
   PAGINATION
===================================================== */

function renderPagination() {
  const wrapper = $("paginationWrapper");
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

    info.textContent = `Showing ${start}–${end} of ${totalReports}`;
  }

  if (!pagination) return;

  pagination.innerHTML = "";

  if (wrapper) {
    wrapper.style.display = totalReports > PAGE_SIZE ? "flex" : "flex";
  }

  if (totalPages <= 1) return;

  const addButton = (label, page, disabled = false, active = false) => {
    const button = document.createElement("button");

    button.type = "button";
    button.className =
      `pagination-btn${active ? " active" : ""}`;

    button.textContent = label;
    button.disabled = disabled;

    button.addEventListener("click", () => {
      if (page === currentPage || disabled) return;
      loadUserReports(page);
    });

    pagination.appendChild(button);
  };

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

/* =====================================================
   AUTO REFRESH
===================================================== */

function startReportRefresh() {
  if (refreshTimer) return;

  refreshTimer = setInterval(async () => {
    await loadUserReports(currentPage);
    await loadUserStatus();
  }, 15000);
}

function stopReportRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

/* =====================================================
   UPLOAD
===================================================== */

function initUpload() {
  const form = $("uploadForm");
  const fileInput = $("fileInput");
  const fileName = $("selectedFileName");
  const dropZone = $("dropZone");
  const uploadButton = $("uploadButton");

  if (!form || !fileInput) {
    console.error("Upload form or file input not found.");
    return;
  }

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
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();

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

    if (uploadButton) {
      uploadButton.disabled = true;
      uploadButton.textContent = "Uploading...";
    }

    try {
      const formData = new FormData();
      formData.append("file", file);

      await apiFetch(API.upload, {
        method: "POST",
        body: formData
      });

      showToast("Document submitted. Processing started.");

      fileInput.value = "";

      if (fileName) {
        fileName.textContent = "No file selected";
      }

      currentPage = 1;

      await loadUserReports(1);
      await loadUserStatus();

      startReportRefresh();

    } catch (error) {
      console.error("Upload failed:", error);
      showToast(error.message || "Upload failed.");
    } finally {
      if (uploadButton) {
        uploadButton.disabled = false;
        uploadButton.innerHTML = 'Submit for analysis <span>→</span>';
      }
    }
  });
}

/* =====================================================
   DELETE REPORT
===================================================== */

async function deleteReport(id) {
  if (!id) return;

  if (!confirm("Are you sure you want to delete this report?")) {
    return;
  }

  try {
    await apiFetch(`/api/delete/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });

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

/* =====================================================
   ACCOUNT
===================================================== */

window.openAccount = async function () {
  $("accountPanel")?.classList.add("open");

  try {
    const data = await apiFetch(API.account);

    if ($("accEmail")) {
      $("accEmail").textContent =
        data.email || auth.currentUser?.email || "—";
    }

    if ($("accCredits")) {
      $("accCredits").textContent = data.credits ?? "—";
    }

  } catch (error) {
    console.error("Account loading failed:", error);
  }
};

window.closeAccount = function () {
  $("accountPanel")?.classList.remove("open");
};

/* =====================================================
   GLOBAL FUNCTIONS
===================================================== */

window.loadUserStatus = loadUserStatus;

window.redirectToPurchase = function () {
  window.location.href = "https://scanai.sell.app/";
};

window.viewReport = viewReport;

/* =====================================================
   AUTHENTICATION AND INITIALIZATION
===================================================== */

onAuthStateChanged(auth, async user => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  try {
    firebaseToken = await user.getIdToken();

    // Do not let a credit endpoint failure prevent reports loading.
    await Promise.allSettled([
      loadUserStatus(),
      loadUserReports(1)
    ]);

    initUpload();

  } catch (error) {
    console.error("Dashboard initialization failed:", error);
    showToast("Dashboard could not initialize. Please refresh.");
  }
});

/* =====================================================
   TOAST AND REPORT UI STYLES
===================================================== */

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
  padding:9px 0;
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
  color:#38bdf8;
  font-size:14px;
  font-weight:700;
}
.plagx-score-circle {
  --score:0;
  width:54px;
  height:54px;
  display:grid;
  place-items:center;
  flex-shrink:0;
  border-radius:50%;
  background:
    radial-gradient(circle at center,#17171e 62%,transparent 64%),
    conic-gradient(#38bdf8 calc(var(--score)*1%),#26313b 0);
  border:1px solid rgba(56,189,248,.25);
  box-shadow:0 0 0 4px rgba(56,189,248,.07);
  color:#38bdf8;
  font-size:13px;
  font-weight:700;
}
.plagx-score-circle.empty {
  background:
    radial-gradient(circle at center,#17171e 62%,transparent 64%),
    conic-gradient(#26313b 100%,#26313b 0);
  color:#8c91a0;
}
.plagx-report-status {
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:8px;
  min-width:112px;
  padding:11px 14px;
  border-radius:12px;
  font-size:13px;
  font-weight:700;
  white-space:nowrap;
}
.plagx-report-status.completed {
  color:#34d399;
  background:rgba(16,185,129,.12);
}
.plagx-report-status.processing {
  color:#fbbf24;
  background:rgba(245,158,11,.10);
}
.plagx-report-status.failed {
  color:#fb7185;
  background:rgba(244,63,94,.10);
}
.plagx-status-dot {
  width:8px;
  height:8px;
  border-radius:50%;
  background:currentColor;
}
.plagx-report-actions {
  display:flex;
  align-items:center;
  gap:9px;
}
.plagx-view-button,
.plagx-delete-button {
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:7px;
  min-height:40px;
  padding:0 13px;
  border:1px solid rgba(56,189,248,.35);
  border-radius:11px;
  color:#38bdf8;
  background:rgba(56,189,248,.06);
  font-size:14px;
  font-weight:650;
  cursor:pointer;
}
.plagx-view-button:hover {
  background:rgba(56,189,248,.14);
}
.plagx-view-button:disabled {
  opacity:.4;
  cursor:not-allowed;
}
.plagx-delete-button {
  min-width:38px;
  padding:0;
  border-color:#393943;
  color:#9699a5;
  background:transparent;
  font-size:20px;
}
.plagx-delete-button:hover {
  color:#fb7185;
  border-color:#fb7185;
}
.drag-active {
  border-color:#8b75ff !important;
  background:rgba(139,117,255,.08) !important;
}
@media(max-width:900px) {
  .plagx-report-card {
    grid-template-columns:1fr auto;
    gap:15px;
  }
  .plagx-score-area {
    grid-column:1/-1;
    grid-row:2;
    justify-content:flex-start;
  }
  .plagx-report-status {
    grid-column:1;
    grid-row:3;
    justify-self:start;
  }
  .plagx-report-actions {
    grid-column:2;
    grid-row:3;
    justify-self:end;
  }
}
@media(max-width:560px) {
  .plagx-report-card {
    padding:13px;
    gap:13px;
  }
  .plagx-document-info strong {
    max-width:220px;
  }
  .plagx-score-area {
    gap:13px;
    flex-wrap:wrap;
  }
  .plagx-score-group {
    gap:7px;
    font-size:12px;
  }
  .plagx-score-circle {
    width:46px;
    height:46px;
    font-size:12px;
  }
}
`;

document.head.appendChild(style);
