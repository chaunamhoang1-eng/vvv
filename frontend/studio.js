
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  getIdToken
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

  toast.timer = window.setTimeout(() => {
    el.classList.remove("show");
  }, 3500);
}

function setLoading(message) {
  const loadMessage = $("loadMessage");
  const workspaceStatus = $("workspaceStatus");

  if (loadMessage) {
    loadMessage.textContent = message;
  }

  if (workspaceStatus) {
    workspaceStatus.textContent = message;
  }
}

function displayScore(value) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }

  const cleaned = String(value).trim();

  return cleaned.endsWith("%")
    ? cleaned
    : `${cleaned}%`;
}

async function authenticatedFetch(url, user) {
  const token = await getIdToken(user, true);

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`
    },
    cache: "no-store"
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;

    try {
      const data = await response.json();
      message = data.message || message;
    } catch {}

    throw new Error(message);
  }

  return response;
}

async function loadStudio(user) {
  if (!orderId) {
    setLoading("Open Studio from a completed report in your PlagX dashboard.");
    return;
  }

  try {
    setLoading("Checking report access…");

    const metadataResponse = await authenticatedFetch(
      `/api/studio/${encodeURIComponent(orderId)}`,
      user
    );

    const metadata = await metadataResponse.json();

    const documentName = $("documentName");
    const aiScore = $("aiScore");
    const similarityScore = $("similarityScore");
    const analysisTitle = $("analysisTitle");
    const analysisSubtitle = $("analysisSubtitle");

    if (documentName) {
      documentName.textContent = metadata.filename || "Original document";
    }

    if (aiScore) {
      aiScore.textContent = displayScore(metadata.aiScore);
    }

    if (similarityScore) {
      similarityScore.textContent = displayScore(metadata.similarityScore);
    }

    if (analysisTitle) {
      analysisTitle.textContent = "AI report loaded";
    }

    if (analysisSubtitle) {
      analysisSubtitle.textContent =
        "Next: detect highlighted passages in this report";
    }

    setLoading("Loading original DOCX…");

    // Download original DOCX
    const documentResponse = await authenticatedFetch(
      metadata.documentUrl,
      user
    );

    const documentBlob = await documentResponse.blob();

    // Check DOCX Preview library
    if (
      !window.docx ||
      typeof window.docx.renderAsync !== "function"
    ) {
      throw new Error(
        "DOCX viewer did not load. Check JSZip and DOCX Preview scripts."
      );
    }

    const page = $("documentPage");

    if (!page) {
      throw new Error("Document preview container not found.");
    }

    // Render DOCX
    page.innerHTML = "";
    page.classList.add("document-page-rendered");

    await window.docx.renderAsync(
      documentBlob,
      page,
      null,
      {
        className: "docx-viewer",
        inWrapper: false,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: true,
        ignoreLastRenderedPageBreak: false,
        experimental: true
      }
    );

    const words = $("documentWords");

    if (words) {
      words.textContent = "Original DOCX";
    }

    setLoading("Document ready. AI-highlight matching is Step 3.");

    const openReportButton = $("openAiReportBtn");
    const downloadButton = $("downloadBtn");

    if (openReportButton) {
      openReportButton.disabled = false;

      openReportButton.onclick = async () => {
        try {
          const response = await authenticatedFetch(
            metadata.reportUrl,
            user
          );

          const blob = await response.blob();

          if (reportBlobUrl) {
            URL.revokeObjectURL(reportBlobUrl);
          }

          reportBlobUrl = URL.createObjectURL(blob);

          window.open(reportBlobUrl, "_blank", "noopener");
        } catch (error) {
          toast(error.message);
        }
      };
    }

    if (downloadButton) {
      downloadButton.disabled = false;

      downloadButton.onclick = () => {
        const url = URL.createObjectURL(documentBlob);
        const link = document.createElement("a");

        link.href = url;
        link.download = metadata.filename || "original-document.docx";

        link.click();

        setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 1500);
      };
    }

    const humanizeButton = $("humanizeAllBtn");

    if (humanizeButton) {
      humanizeButton.disabled = true;
    }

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

    const returnTo = encodeURIComponent(
      window.location.pathname + window.location.search
    );

    window.location.href = `/login.html?returnTo=${returnTo}`;
    return;
  }

  loadStudio(user);
});

const humanizeButton = $("humanizeAllBtn");

if (humanizeButton) {
  humanizeButton.addEventListener("click", () => {
    toast("Passage detection and humanization are coming in Step 3 and Step 4.");
  });
}

const recheckButton = $("recheckBtn");

if (recheckButton) {
  recheckButton.addEventListener("click", () => {
    toast("Re-check will be connected after editing is implemented.");
  });
}

let zoom = 100;

function applyZoom() {
  const zoomValue = $("zoomValue");
  const documentPage = $("documentPage");

  if (zoomValue) {
    zoomValue.textContent = `${zoom}%`;
  }

  if (documentPage) {
    documentPage.style.zoom = `${zoom}%`;
  }
}

$("zoomIn")?.addEventListener("click", () => {
  zoom = Math.min(140, zoom + 10);
  applyZoom();
});

$("zoomOut")?.addEventListener("click", () => {
  zoom = Math.max(70, zoom - 10);
  applyZoom();
});

window.addEventListener("beforeunload", () => {
  if (reportBlobUrl) {
    URL.revokeObjectURL(reportBlobUrl);
  }
});
