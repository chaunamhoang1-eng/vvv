
import {
  getAuth,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

/* ======================================================
   INITIALIZATION
====================================================== */

const auth = getAuth();

let firebaseToken = null;
let autoRefreshInterval = null;
let reportExpiryInterval = null;

let currentReportPage = 1;
const REPORTS_PER_PAGE = 5;

let totalReportPages = 1;
let totalReportCount = 0;

let isUploading = false;

/* ======================================================
   TOAST
====================================================== */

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

/* ======================================================
   TOAST AND LEGACY STYLES
====================================================== */

const toastStyle = document.createElement("style");

toastStyle.textContent = `
.toast-message {
  position: fixed;
  bottom: 25px;
  right: 25px;
  background: #167bb0;
  color: white;
  padding: 12px 18px;
  border-radius: 9px;
  font-size: 14px;
  box-shadow: 0 4px 15px rgba(0,0,0,.25);
  opacity: 0;
  transition: opacity .3s ease;
  z-index: 99999;
}
`;

document.head.appendChild(toastStyle);

/* ======================================================
   HELPERS
====================================================== */

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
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

  return Math.min(100, Math.max(0, number));
}

function formatPercentage(value) {
  const number = getPercentage(value);

  return number === null
    ? "—"
    : `${number}%`;
}

function formatDate(date) {
  if (!date) return "—";

  const parsed = new Date(date);

  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }

  return parsed.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function getReportSimilarity(order) {
  return (
    order.similarity ??
    order.plagiarism ??
    order.plagReport?.percentage ??
    null
  );
}

function getReportAI(order) {
  return (
    order.ai ??
    order.aiReport?.percentage ??
    null
  );
}

function getViewerUrl(order) {
  return (
    order.viewerUrl ||
    order.viewer_url ||
    order.providerViewerUrl ||
    null
  );
}

function getExpiryDate(order) {
  return (
    order.reportsExpiresAt ||
    order.reports?.expires_at ||
    order.expiresAt ||
    order.expires_at ||
    null
  );
}

function isValidHttpUrl(value) {
  if (!value) return false;

  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" ||
      url.protocol === "http:"
    );
  } catch {
    return false;
  }
}

function getReportStatus(order) {
  return String(
    order.providerStatus ||
    order.status ||
    "pending"
  ).toLowerCase();
}

function isReportExpired(order) {
  const expiry = getExpiryDate(order);

  if (!expiry) return false;

  const time = new Date(expiry).getTime();

  return (
    Number.isFinite(time) &&
    Date.now() >= time
  );
}

function isReportProcessing(order) {
  const status = getReportStatus(order);

  return [
    "pending",
    "processing",
    "queued",
    "submitted"
  ].includes(status);
}

/* ======================================================
   AUTHENTICATION
====================================================== */

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }

  try {
    firebaseToken = await user.getIdToken(true);

    await checkPurchaseAndInit();

    attachUploadHandler();
    attachFileInputEvents();

  } catch (error) {
    console.error("Dashboard initialization failed:", error);
    showToast("Dashboard initialization failed");
  }
});

/* ======================================================
   AUTH HEADERS
====================================================== */

function getAuthHeaders() {
  return {
    Authorization: `Bearer ${firebaseToken}`
  };
}

/* ======================================================
   USER STATUS / CREDITS
====================================================== */

async function checkPurchaseAndInit() {
  try {
    const response = await fetch("/api/user/status", {
      headers: getAuthHeaders()
    });

    if (!response.ok) {
      throw new Error("Status request failed");
    }

    const data = await response.json();

    updateCreditDisplay(data.credits ?? 0);

    const expiresAt = data.expiresAt || null;

    const planExpired =
      expiresAt &&
      new Date(expiresAt).getTime() < Date.now();

    if (
      Number(data.credits ?? 0) <= 0 ||
      planExpired
    ) {
      lockUploadOnly(Boolean(planExpired));
    } else {
      unlockUpload();
    }

    await loadUserReports(1);

    window.loadUserStatus = loadUserStatus;

  } catch (error) {
    console.error("Status check failed:", error);
  }
}

async function loadUserStatus() {
  if (!firebaseToken) return;

  try {
    const response = await fetch("/api/user/status", {
      headers: getAuthHeaders()
    });

    if (!response.ok) {
      throw new Error("Unable to refresh credits");
    }

    const data = await response.json();

    updateCreditDisplay(data.credits ?? 0);

    showToast("Credits refreshed");

  } catch (error) {
    console.error("Credit refresh failed:", error);
    showToast("Unable to refresh credits");
  }
}

function updateCreditDisplay(credits) {
  const value = String(credits ?? 0);

  const elements = [
    "credits",
    "creditsMobile",
    "accCredits"
  ];

  elements.forEach(id => {
    const element = document.getElementById(id);

    if (element) {
      element.textContent = value;
    }
  });
}

/* ======================================================
   UPLOAD LOCK
====================================================== */

function lockUploadOnly(isExpired) {
  const section = document.getElementById("upload");

  if (!section) return;

  const existingForm = document.getElementById("uploadForm");

  if (existingForm) {
    existingForm.querySelectorAll("input, button").forEach(el => {
      el.disabled = true;
    });
  }

  let message = document.getElementById("uploadLockedMessage");

  if (!message) {
    message = document.createElement("div");
    message.id = "uploadLockedMessage";
    message.className = "upload-locked-message";

    section.appendChild(message);
  }

  message.innerHTML = `
    <h3>Upload Locked 🔒</h3>
    <p>
      ${isExpired
        ? "Your plan has expired."
        : "You need available credits to upload documents."}
    </p>
    <button type="button" class="upload-btn" id="purchasePlanButton">
      Purchase Plan →
    </button>
  `;

  document.getElementById("purchasePlanButton")
    ?.addEventListener("click", redirectToPurchase);
}

/* ======================================================
   UNLOCK UPLOAD
====================================================== */

function unlockUpload() {
  const lockedMessage = document.getElementById(
    "uploadLockedMessage"
  );

  lockedMessage?.remove();

  const form = document.getElementById("uploadForm");

  if (!form) return;

  form.querySelectorAll("input, button").forEach(el => {
    el.disabled = false;
  });

  attachUploadHandler();
}

/* ======================================================
   FILE INPUT / DRAG AND DROP
====================================================== */

function attachFileInputEvents() {
  const fileInput = document.getElementById("fileInput");
  const dropZone = document.getElementById("dropZone");
  const selectedName = document.getElementById("selectedFileName");

  if (!fileInput) return;

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];

    if (selectedName) {
      selectedName.textContent = file
        ? file.name
        : "No file selected";
    }

    if (fileInput.files.length > 1) {
      alert("Please upload one file at a time.");
      fileInput.value = "";

      if (selectedName) {
        selectedName.textContent = "No file selected";
      }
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

    fileInput.files = transfer.files;
    fileInput.dispatchEvent(new Event("change", {
      bubbles: true
    }));
  });
}

/* ======================================================
   UPLOAD HANDLER
====================================================== */

function attachUploadHandler() {
  const form = document.getElementById("uploadForm");

  if (!form || form.dataset.handlerAttached === "true") {
    return;
  }

  form.dataset.handlerAttached = "true";

  form.addEventListener("submit", async event => {
    event.preventDefault();

    if (isUploading) return;

    const fileInput = document.getElementById("fileInput");
    const file = fileInput?.files?.[0];

    if (!file) {
      showToast("Please select a document");
      return;
    }

    isUploading = true;

    const button = document.getElementById("uploadButton");

    if (button) {
      button.disabled = true;
      button.textContent = "Uploading...";
    }

    try {
      const formData = new FormData();

      formData.append("file", file);

      const response = await fetch("/api/upload", {
        method: "POST",
        headers: getAuthHeaders(),
        body: formData
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          data.message ||
          data.error ||
          "Upload failed"
        );
      }

      showToast("⏳ Document uploaded. Processing started.");

      fileInput.value = "";

      const selectedName = document.getElementById(
        "selectedFileName"
      );

      if (selectedName) {
        selectedName.textContent = "No file selected";
      }

      await loadUserReports(currentReportPage);

      startAutoRefresh();

      loadUserStatus();

    } catch (error) {
      console.error("Upload failed:", error);
      showToast(error.message || "Upload failed");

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
    try {
      const response = await fetch(
        `/api/reports?page=${currentReportPage}&limit=${REPORTS_PER_PAGE}`,
        {
          headers: getAuthHeaders()
        }
      );

      if (!response.ok) return;

      const data = await response.json();

      const reports = Array.isArray(data)
        ? data
        : data.reports || [];

      const hasProcessing = reports.some(isReportProcessing);

      if (!hasProcessing) {
        clearInterval(autoRefreshInterval);
        autoRefreshInterval = null;

        await loadUserReports(currentReportPage);

        showToast("✅ Report processing updated");
      }

    } catch (error) {
      console.error("Auto refresh failed:", error);
    }
  }, 10000);
}

/* ======================================================
   LOAD USER REPORTS
====================================================== */

async function loadUserReports(page = currentReportPage) {
  if (!firebaseToken) return;

  try {
    const requestedPage = Math.max(
      1,
      Number(page) || 1
    );

    const response = await fetch(
      `/api/reports?page=${requestedPage}&limit=${REPORTS_PER_PAGE}`,
      {
        headers: getAuthHeaders()
      }
    );

    if (!response.ok) {
      throw new Error("Failed to load reports");
    }

    const data = await response.json();

    const reports = Array.isArray(data)
      ? data
      : data.reports || [];

    currentReportPage = Number(data.page) || requestedPage;

    totalReportCount = Number(data.total) || reports.length;

    totalReportPages = Math.max(
      1,
      Number(data.totalPages) ||
      Math.ceil(totalReportCount / REPORTS_PER_PAGE)
    );

    const table = document.getElementById("reportTable");

    if (!table) return;

    table.innerHTML = "";

    const countElement = document.getElementById("historyCount");

    if (countElement) {
      countElement.textContent = `${totalReportCount} REPORTS`;
    }

    if (!reports.length) {
      table.innerHTML = `
        <tr>
          <td colspan="5" class="loading-cell">
            No reports available yet.
          </td>
        </tr>
      `;

      renderPagination();

      if (reportExpiryInterval) {
        clearInterval(reportExpiryInterval);
        reportExpiryInterval = null;
      }

      return;
    }

    reports.forEach(addReportRow);

    renderPagination();

    startReportExpiryCountdown();

  } catch (error) {
    console.error("Load reports failed:", error);

    const table = document.getElementById("reportTable");

    if (table) {
      table.innerHTML = `
        <tr>
          <td colspan="5" class="loading-cell">
            Unable to load reports. Please refresh.
          </td>
        </tr>
      `;
    }
  }
}

/* ======================================================
   PAGINATION
====================================================== */

function renderPagination() {
  const pagination = document.getElementById("pagination");
  const info = document.getElementById("paginationInfo");

  if (!pagination) return;

  pagination.innerHTML = "";

  const total = Math.max(0, totalReportCount);
  const totalPages = Math.max(1, totalReportPages);

  const current = Math.min(
    Math.max(1, currentReportPage),
    totalPages
  );

  if (info) {
    const start = total
      ? ((current - 1) * REPORTS_PER_PAGE) + 1
      : 0;

    const end = Math.min(
      current * REPORTS_PER_PAGE,
      total
    );

    info.textContent = `Showing ${start}–${end} of ${total}`;
  }

  if (total <= REPORTS_PER_PAGE) return;

  function addButton(label, page, options = {}) {
    const button = document.createElement("button");

    button.type = "button";
    button.textContent = label;

    button.className =
      `pagination-btn${options.active ? " active" : ""}`;

    button.disabled = Boolean(options.disabled);

    button.addEventListener("click", () => {
      if (button.disabled || page === currentReportPage) return;

      currentReportPage = page;

      loadUserReports(page);

      window.scrollTo({
        top: 0,
        behavior: "smooth"
      });
    });

    pagination.appendChild(button);
  }

  addButton("‹", current - 1, {
    disabled: current <= 1
  });

  const pages = [];

  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) {
      pages.push(i);
    }
  } else {
    pages.push(1);

    if (current > 4) pages.push("...");

    for (
      let i = Math.max(2, current - 1);
      i <= Math.min(totalPages - 1, current + 1);
      i++
    ) {
      pages.push(i);
    }

    if (current < totalPages - 3) pages.push("...");

    pages.push(totalPages);
  }

  pages.forEach(page => {
    if (page === "...") {
      const dots = document.createElement("span");
      dots.className = "pagination-dots";
      dots.textContent = "…";
      pagination.appendChild(dots);
      return;
    }

    addButton(String(page), page, {
      active: page === current
    });
  });

  addButton("›", current + 1, {
    disabled: current >= totalPages
  });
}

/* ======================================================
   SCORE CIRCLE
====================================================== */

function createScoreHTML(label, value, type) {
  const percentage = getPercentage(value);

  const display = percentage === null
    ? "—"
    : `${percentage}%`;

  const progress = percentage === null
    ? 0
    : percentage;

  return `
    <div class="px-score ${type}">
      <span class="px-score-label">${label}</span>

      <span
        class="px-score-ring"
        style="--pct:${progress}"
        title="${label}: ${display}"
      >
        <b>${display}</b>
      </span>
    </div>
  `;
}

/* ======================================================
   REPORT ROW
====================================================== */

function addReportRow(order) {
  const row = document.createElement("tr");

  row.className = "px-report-row";
  row.dataset.orderId = order._id || "";

  const filename = escapeHtml(
    order.filename || "Untitled document"
  );

  const aiScore = getReportAI(order);
  const similarityScore = getReportSimilarity(order);

  const viewerUrl = getViewerUrl(order);

  const expiryDate = getExpiryDate(order);
  const expired = isReportExpired(order);

  const status = getReportStatus(order);

  const processing = isReportProcessing(order);

  let statusHTML = "";

  if (expired) {
    statusHTML = `
      <span class="px-status expired">
        <i></i>
        Expired
      </span>
    `;
  } else if (processing) {
    statusHTML = `
      <span class="px-status processing">
        <i></i>
        Processing
      </span>
    `;
  } else if (
    status === "failed" ||
    status === "timeout"
  ) {
    statusHTML = `
      <span class="px-status failed">
        <i></i>
        Failed
      </span>
    `;
  } else {
    statusHTML = `
      <span class="px-status">
        <i></i>
        Completed
      </span>
    `;
  }

  const canView =
    !expired &&
    isValidHttpUrl(viewerUrl);

  const viewHTML = canView
    ? `
      <button
        type="button"
        class="px-view-btn"
        data-view-url="${escapeHtml(viewerUrl)}"
        title="Open Turnitin report">
        ↗ View
      </button>
    `
    : `
      <button
        type="button"
        class="px-view-btn"
        disabled
        title="${expired ? "Report expired" : "Viewer link unavailable"}">
        ↗ View
      </button>
    `;

  const dateText = formatDate(order.createdAt);

  row.innerHTML = `
    <td colspan="5">
      <div class="px-report-card">

        <div class="px-document">
          <span class="px-file-icon">▤</span>

          <div class="px-doc-copy">
            <strong title="${filename}">
              ${filename}
            </strong>

            <small>${escapeHtml(dateText)}</small>
          </div>
        </div>

        ${createScoreHTML("Similarity", similarityScore, "similarity")}

        ${createScoreHTML("AI", aiScore, "ai")}

        ${statusHTML}

        ${viewHTML}

        <button
          type="button"
          class="px-delete-btn"
          data-delete-id="${escapeHtml(order._id || "")}"
          title="Delete report">
          🗑
        </button>

      </div>
    </td>
  `;

  /* VIEW BUTTON */

  const viewButton = row.querySelector("[data-view-url]");

  if (viewButton) {
    viewButton.addEventListener("click", () => {
      const url = viewButton.dataset.viewUrl;

      if (isValidHttpUrl(url)) {
        window.open(
          url,
          "_blank",
          "noopener,noreferrer"
        );
      }
    });
  }

  /* DELETE BUTTON */

  const deleteButton = row.querySelector("[data-delete-id]");

  if (deleteButton) {
    deleteButton.addEventListener("click", () => {
      deleteReport(deleteButton.dataset.deleteId);
    });
  }

  const table = document.getElementById("reportTable");

  if (table) {
    table.appendChild(row);
  }
}

/* ======================================================
   REPORT EXPIRY REFRESH
====================================================== */

function startReportExpiryCountdown() {
  if (reportExpiryInterval) {
    clearInterval(reportExpiryInterval);
  }

  reportExpiryInterval = setInterval(() => {
    const rows = document.querySelectorAll(
      ".px-report-row"
    );

    let needsReload = false;

    rows.forEach(row => {
      // Expiry is evaluated using the date returned by the API.
      // Reload when it passes so the Expired badge is updated.
      const orderId = row.dataset.orderId;

      if (!orderId) return;

      const expiryElement = row.querySelector(
        "[data-report-expires]"
      );

      if (!expiryElement) return;

      const expiry = new Date(
        expiryElement.dataset.reportExpires
      ).getTime();

      if (Number.isFinite(expiry) && Date.now() >= expiry) {
        needsReload = true;
      }
    });

    if (needsReload) {
      loadUserReports(currentReportPage);
    }
  }, 60000);
}

/* ======================================================
   PURCHASE HISTORY
====================================================== */

window.openPurchaseHistory = () => {
  window.open(
    "/purchase-history.html",
    "_blank",
    "noopener,noreferrer"
  );
};

/* ======================================================
   VIEW FILE - LEGACY SUPPORT
====================================================== */

window.viewFile = url => {
  if (!isValidHttpUrl(url)) {
    showToast("Invalid report URL");
    return;
  }

  window.open(
    url,
    "_blank",
    "noopener,noreferrer"
  );
};

/* ======================================================
   DELETE REPORT
   Existing API endpoint retained.
====================================================== */

window.deleteReport = async id => {
  if (!id) return;

  if (!confirm("Delete this report?")) {
    return;
  }

  try {
    const response = await fetch(
      `/api/delete/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: getAuthHeaders()
      }
    );

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));

      throw new Error(
        data.message ||
        data.error ||
        "Delete failed"
      );
    }

    if (
      currentReportPage > 1 &&
      totalReportCount > 0 &&
      (totalReportCount - 1) <=
        ((currentReportPage - 1) * REPORTS_PER_PAGE)
    ) {
      currentReportPage--;
    }

    await loadUserReports(currentReportPage);

    showToast("Report deleted");

  } catch (error) {
    console.error("Delete report failed:", error);
    showToast(error.message || "Failed to delete report");
  }
};

/* ======================================================
   ACCOUNT PANEL
====================================================== */

window.openAccount = async () => {
  const panel = document.getElementById("accountPanel");

  if (!panel) return;

  panel.classList.add("open");

  try {
    const response = await fetch("/api/account", {
      headers: getAuthHeaders()
    });

    if (!response.ok) {
      throw new Error("Account request failed");
    }

    const data = await response.json();

    const emailElement = document.getElementById("accEmail");

    if (emailElement) {
      emailElement.textContent =
        data.email ||
        auth.currentUser?.email ||
        "—";
    }

    updateCreditDisplay(data.credits ?? 0);

  } catch (error) {
    console.error("Account loading failed:", error);
  }
};

window.closeAccount = () => {
  document.getElementById("accountPanel")
    ?.classList.remove("open");
};

/* ======================================================
   MOBILE DRAWER
====================================================== */

window.openDrawer = () => {
  document.getElementById("mobileDrawer")
    ?.classList.add("open");

  document.getElementById("overlay")
    ?.classList.add("show");
};

window.closeDrawer = () => {
  document.getElementById("mobileDrawer")
    ?.classList.remove("open");

  document.getElementById("overlay")
    ?.classList.remove("show");
};

/* ======================================================
   PURCHASE REDIRECT
====================================================== */

window.redirectToPurchase = () => {
  window.location.href = "https://scanai.sell.app/";
};

/* ======================================================
   HUMANIZER
====================================================== */

window.openHumanizer = () => {
  window.location.href = "/humanize";
};

/* ======================================================
   LOGOUT
====================================================== */

window.logout = async () => {
  try {
    await signOut(auth);

    window.location.href = "/login.html";

  } catch (error) {
    console.error("Logout failed:", error);
    showToast("Logout failed");
  }
};

/* ======================================================
   INITIALIZE GLOBAL HELPERS
====================================================== */

window.loadUserReports = loadUserReports;
window.loadUserStatus = loadUserStatus;

