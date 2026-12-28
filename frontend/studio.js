import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";
import { getAuth, onAuthStateChanged, getIdToken } from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyAbvVgUW6H3sJBY3Sng7JSCzyBFN1PxrnQ",
  authDomain: "login-98c26.firebaseapp.com",
  projectId: "login-98c26",
  storageBucket: "login-98c26.firebasestorage.app",
  messagingSenderId: "199892612420",
  appId: "1:199892612420:web:db0aeb5bd145f335955311"
};

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);
const params = new URLSearchParams(window.location.search);
const orderId = params.get("orderId");
const $ = id => document.getElementById(id);
let reportBlobUrl = null;

function toast(message) {
  const el = $("studioToast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => el.classList.remove("show"), 3500);
}

function setLoading(message) {
  $("loadMessage").textContent = message;
  $("workspaceStatus").textContent = message;
}

function displayScore(value) {
  if (value === null || value === undefined || value === "") return "—";
  const cleaned = String(value).trim();
  return cleaned.endsWith("%") ? cleaned : `${cleaned}%`;
}

async function authenticatedFetch(url, user) {
  const token = await getIdToken(user, true);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store"
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try { message = (await response.json()).message || message; } catch {}
    throw new Error(message);
  }
  return response;
}

async function loadStudio(user) {
  if (!orderId) {
    setLoading("Open Studio from a completed report in your PlagX dashboard.");
    $("workspaceStatus").textContent = "No report selected";
    return;
  }

  try {
    setLoading("Checking report access…");
    const metadataResponse = await authenticatedFetch(`/api/studio/${encodeURIComponent(orderId)}`, user);
    const metadata = await metadataResponse.json();

    $("documentName").textContent = metadata.filename || "Original document";
    $("aiScore").textContent = displayScore(metadata.aiScore);
    $("similarityScore").textContent = displayScore(metadata.similarityScore);
    $("analysisTitle").textContent = "AI report loaded";
    $("analysisSubtitle").textContent = "Next: detect highlighted passages in this report";
    $("workspaceStatus").textContent = "Original document loaded";
    $("loadMessage").textContent = "Loading original DOCX…";

    const documentResponse = await authenticatedFetch(metadata.documentUrl, user);
    const documentBlob = await documentResponse.blob();
    if (!window.docx || typeof window.docx.renderAsync !== "function") {
      throw new Error("DOCX viewer did not load. Refresh the page and try again.");
    }

    const page = $("documentPage");
    page.innerHTML = "";
    page.classList.add("document-page-rendered");
    await window.docx.renderAsync(documentBlob, page, null, {
      className: "docx-viewer",
      inWrapper: false,
      ignoreWidth: false,
      ignoreHeight: false,
      ignoreFonts: false,
      breakPages: true,
      ignoreLastRenderedPageBreak: false,
      experimental: true
    });

    $("documentWords").textContent = "Original DOCX";
    $("loadMessage").textContent = "Original document ready. AI-highlight matching is Step 3.";
    $("workspaceStatus").textContent = "Document ready";
    $("openAiReportBtn").disabled = false;
    $("downloadBtn").disabled = false;

    $("openAiReportBtn").onclick = async () => {
      try {
        const response = await authenticatedFetch(metadata.reportUrl, user);
        const blob = await response.blob();
        if (reportBlobUrl) URL.revokeObjectURL(reportBlobUrl);
        reportBlobUrl = URL.createObjectURL(blob);
        window.open(reportBlobUrl, "_blank", "noopener");
      } catch (error) { toast(error.message); }
    };

    // Download the original document for now; replacement/export is added in a later step.
    $("downloadBtn").onclick = () => {
      const url = URL.createObjectURL(documentBlob);
      const link = document.createElement("a");
      link.href = url;
      link.download = metadata.filename || "original-document.docx";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    };

    $("humanizeAllBtn").disabled = true;
    toast("Original DOCX and AI report are connected.");
  } catch (error) {
    console.error("Studio load failed:", error);
    setLoading(error.message || "Unable to load this report.");
    toast(error.message || "Unable to load this report.");
  }
}

onAuthStateChanged(auth, user => {
  if (!user) {
    setLoading("Please sign in to open this report.");
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login.html?returnTo=${returnTo}`;
    return;
  }
  loadStudio(user);
});

$("humanizeAllBtn").addEventListener("click", () => {
  toast("Passage detection and humanization are coming in Step 3 and Step 4.");
});
$("recheckBtn").addEventListener("click", () => toast("Re-check will be connected after editing is implemented."));

let zoom = 100;
function applyZoom() {
  $("zoomValue").textContent = `${zoom}%`;
  $("documentPage").style.zoom = `${zoom}%`;
}
$("zoomIn").addEventListener("click", () => { zoom = Math.min(140, zoom + 10); applyZoom(); });
$("zoomOut").addEventListener("click", () => { zoom = Math.max(70, zoom - 10); applyZoom(); });
window.addEventListener("beforeunload", () => {
  if (reportBlobUrl) URL.revokeObjectURL(reportBlobUrl);
});
