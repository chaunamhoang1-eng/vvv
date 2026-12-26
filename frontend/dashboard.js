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

/* FIREBASE INITIALIZATION */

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

/* CONFIGURATION */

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

/* HELPERS */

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

/* AUTHENTICATED API REQUEST */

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

/* CREDITS */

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

/* REPORT FIELD HELPERS */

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

/* SCORE PARSING */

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

/* REPORT URLS */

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
    report.viewer_url,
    report.viewerUrl,
    report.reportUrl,
    report.reportURL,
    report.providerResponse?.viewer_url,
    report.providerResponse?.viewerUrl,
    report.result?.viewer_url,
    report.response?.viewer_url,
    report.eliteWorks?.viewer_url,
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
