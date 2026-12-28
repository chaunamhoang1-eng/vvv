
/* =========================================================
   PLAGX STUDIO - COMPLETE FRONTEND JAVASCRIPT
   Step 2: DOCX Preview + Step 3: AI Highlight Detection
========================================================= */

import {
  initializeApp,
  getApps
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged,
  getIdToken
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

/* =========================================================
   FIREBASE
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
   GLOBAL STATE
========================================================= */

const params = new URLSearchParams(window.location.search);
const orderId = params.get("orderId");

const $ = id => document.getElementById(id);

let reportBlobUrl = null;
let originalDocumentBlob = null;
let currentUser = null;
let detectedPassages = [];
let zoom = 100;

/* =========================================================
   HELPERS
========================================================= */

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
  if (
    value === null ||
    value === undefined ||
    value === ""
  ) {
    return "—";
  }

  const cleaned = String(value).trim();

  return cleaned.endsWith("%")
    ? cleaned
    : `${cleaned}%`;
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function countWords(value) {
  const text = String(value || "").trim();

  return text ? text.split(/\s+/).length : 0;
}

/* =========================================================
   AUTHENTICATED FETCH
========================================================= */

async function authenticatedFetch(url, user, options = {}) {
  const token = await getIdToken(user, true);

  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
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

/* =========================================================
   STEP 3 - DETECT BLUE HIGHLIGHTED PASSAGES
========================================================= */

async function detectHighlightedPassages(user) {
  const list = $("flaggedList");
  const count = $("passageCount");
  const flaggedCount = $("flaggedCount");
  const humanizeButton = $("humanizeAllBtn");
  const selectedWords = $("selectedWords");

  if (list) {
    list.innerHTML =
      "<div class='sidebar-empty'>Detecting highlighted passages...</div>";
  }

  setLoading("Detecting AI-highlighted passages...");

  const response = await authenticatedFetch(
    `/api/studio/${encodeURIComponent(orderId)}/detect-highlights`,
    user,
    {
      method: "POST"
    }
  );

  const result = await response.json();

  detectedPassages = result.passages || [];

  renderDetectedPassages();

  if (count) {
    count.textContent = `${detectedPassages.length} passages`;
  }

  if (flaggedCount) {
    flaggedCount.textContent = String(detectedPassages.length);
  }

  if (detectedPassages.length === 0) {
    if (list) {
      list.innerHTML =
        "<div class='sidebar-empty'>No blue-highlighted passages detected. We may need to adjust PDF detection.</div>";
    }

    if (selectedWords) {
      selectedWords.textContent = "0 words detected";
    }

    if (humanizeButton) {
      humanizeButton.disabled = true;
    }

    updateAnalysisStatus(
      "No highlighted passages found",
      "Check PDF detection and report formatting"
    );

    setLoading("Document ready. No highlighted passages detected.");

    return;
  }

  const totalWords = detectedPassages.reduce(
    (total, passage) => total + countWords(passage.text),
    0
  );

  if (selectedWords) {
    selectedWords.textContent = `${totalWords} words detected`;
  }

  if (humanizeButton) {
    // Keep disabled until humanization is implemented and tested.
    humanizeButton.disabled = true;
  }

  updateAnalysisStatus(
    "Highlight detection complete",
    `${detectedPassages.length} passages detected in the AI report`
  );

  setLoading(
    `Document ready. ${detectedPassages.length} highlighted passages detected.`
  );

  toast(`${detectedPassages.length} passages detected.`);
}

/* =========================================================
   MATCH PDF TEXT TO ORIGINAL DOCX
========================================================= */

function matchPassageToDocument(passageText, paragraphs) {
  const target = normalizeText(passageText);

  if (target.length < 35) {
    return null;
  }

  // Exact matching first.
  for (const paragraph of paragraphs) {
    const paragraphText = normalizeText(
      paragraph.textContent
    );

    if (
      paragraphText.length > 0 &&
      paragraphText.includes(target)
    ) {
      return paragraph;
    }
  }

  // Fallback: match a distinctive excerpt.
  const excerpt = target.slice(0, 100);

  if (excerpt.length >= 60) {
    for (const paragraph of paragraphs) {
      const paragraphText = normalizeText(
        paragraph.textContent
      );

      if (paragraphText.includes(excerpt)) {
        return paragraph;
      }
    }
  }

  return null;
}

/* =========================================================
   RENDER DETECTED PASSAGES
========================================================= */

function renderDetectedPassages() {
  const list = $("flaggedList");

  if (!list) return;

  list.innerHTML = "";

  const documentPage = $("documentPage");

  // Clear previous detection highlights.
  documentPage?.querySelectorAll(
    ".plagx-flagged-paragraph"
  ).forEach(element => {
    element.classList.remove("plagx-flagged-paragraph");
  });

  const paragraphs = Array.from(
    documentPage?.querySelectorAll("p") || []
  );

  detectedPassages.forEach((passage, index) => {
    const card = document.createElement("div");
    card.className = "flagged-passage";

    const heading = document.createElement("div");
    heading.className = "flagged-passage-heading";
    heading.textContent =
      `Passage ${index + 1} · PDF page ${passage.page}`;

    const preview = document.createElement("p");
    preview.className = "flagged-passage-text";
    preview.textContent = passage.text;

    const meta = document.createElement("small");
    meta.textContent =
      `${countWords(passage.text)} words`;

    card.append(heading, preview, meta);

    const matchedParagraph = matchPassageToDocument(
      passage.text,
      paragraphs
    );

    if (matchedParagraph) {
      matchedParagraph.classList.add(
        "plagx-flagged-paragraph"
      );

      card.classList.add("matched");

      card.style.cursor = "pointer";

      card.addEventListener("click", () => {
        matchedParagraph.scrollIntoView({
          behavior: "smooth",
          block: "center"
        });
      });
    } else {
      card.classList.add("unmatched");

      const warning = document.createElement("small");
      warning.textContent = " · No exact DOCX paragraph match";

      meta.appendChild(warning);
    }

    list.appendChild(card);
  });

  const count = $("passageCount");
  const flaggedCount = $("flaggedCount");

  if (count) {
    count.textContent = `${detectedPassages.length} passages`;
  }

  if (flaggedCount) {
    flaggedCount.textContent = String(detectedPassages.length);
  }
}

/* =========================================================
   ANALYSIS STATUS
========================================================= */

function updateAnalysisStatus(title, subtitle) {
  const titleElement = $("analysisTitle");
  const subtitleElement = $("analysisSubtitle");

  if (titleElement) {
    titleElement.textContent = title;
  }

  if (subtitleElement) {
    subtitleElement.textContent = subtitle;
  }
}

/* =========================================================
   LOAD STUDIO
========================================================= */

async function loadStudio(user) {
  if (!orderId) {
    setLoading(
      "Open Studio from a completed report in your PlagX dashboard."
    );

    return;
  }

  try {
    currentUser = user;

    setLoading("Checking report access...");

    /* LOAD REPORT METADATA */

    const metadataResponse = await authenticatedFetch(
      `/api/studio/${encodeURIComponent(orderId)}`,
      user
    );

    const metadata = await metadataResponse.json();

    const documentName = $("documentName");
    const aiScore = $("aiScore");
    const similarityScore = $("similarityScore");

    if (documentName) {
      documentName.textContent =
        metadata.filename || "Original document";
    }

    if (aiScore) {
      aiScore.textContent = displayScore(metadata.aiScore);
    }

    if (similarityScore) {
      similarityScore.textContent =
        displayScore(metadata.similarityScore);
    }

    updateAnalysisStatus(
      "AI report loaded",
      "Preparing highlighted passage detection"
    );

    /* LOAD ORIGINAL DOCX */

    setLoading("Loading original DOCX...");

    const documentResponse = await authenticatedFetch(
      metadata.documentUrl,
      user
    );

    originalDocumentBlob = await documentResponse.blob();

    /* CHECK DOCX PREVIEW LIBRARY */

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
      throw new Error(
        "Document preview container not found."
      );
    }

    /* RENDER DOCX */

    page.innerHTML = "";
    page.classList.add("document-page-rendered");

    await window.docx.renderAsync(
      originalDocumentBlob,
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

    /* OPEN AI REPORT PDF */

    const openReportButton = $("openAiReportBtn");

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

          window.open(
            reportBlobUrl,
            "_blank",
            "noopener"
          );
        } catch (error) {
          toast(error.message);
        }
      };
    }

    /* DOWNLOAD ORIGINAL DOCX */

    const downloadButton = $("downloadBtn");

    if (downloadButton) {
      downloadButton.disabled = false;

      downloadButton.onclick = () => {
        if (!originalDocumentBlob) {
          toast("Original document is not available.");
          return;
        }

        const url = URL.createObjectURL(
          originalDocumentBlob
        );

        const link = document.createElement("a");

        link.href = url;

        link.download =
          metadata.filename || "original-document.docx";

        document.body.appendChild(link);
        link.click();
        link.remove();

        setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 1500);
      };
    }

    /* INITIALIZE BUTTONS */

    const humanizeButton = $("humanizeAllBtn");

    if (humanizeButton) {
      humanizeButton.disabled = true;
    }

    const recheckButton = $("recheckBtn");

    if (recheckButton) {
      recheckButton.disabled = true;
    }

    setLoading("Original document loaded.");

    toast("Original DOCX and AI report are connected.");

    /* RUN STEP 3 DETECTION */

    try {
      await detectHighlightedPassages(user);
    } catch (error) {
      console.error(
        "Highlight detection failed:",
        error
      );

      updateAnalysisStatus(
        "Highlight detection failed",
        error.message
      );

      setLoading(
        "Document loaded, but highlight detection failed."
      );

      toast(error.message || "Unable to detect highlights.");
    }

  } catch (error) {
    console.error("Studio load failed:", error);

    setLoading(
      error.message || "Unable to load this report."
    );

    toast(
      error.message || "Unable to load this report."
    );
  }
}

/* =========================================================
   FIREBASE AUTHENTICATION
========================================================= */

onAuthStateChanged(auth, user => {
  if (!user) {
    setLoading("Please sign in to open this report.");

    const returnTo = encodeURIComponent(
      window.location.pathname +
      window.location.search
    );

    window.location.href =
      `/login.html?returnTo=${returnTo}`;

    return;
  }

  loadStudio(user);
});

/* =========================================================
   HUMANIZE BUTTON
   Disabled until Step 4 is implemented.
========================================================= */

const humanizeButton = $("humanizeAllBtn");

if (humanizeButton) {
  humanizeButton.disabled = true;

  humanizeButton.addEventListener("click", () => {
    toast(
      "Passage detection is available. Humanization will be implemented in Step 4."
    );
  });
}

/* =========================================================
   RE-CHECK BUTTON
========================================================= */

const recheckButton = $("recheckBtn");

if (recheckButton) {
  recheckButton.addEventListener("click", () => {
    toast(
      "Re-check will be connected after editing is implemented."
    );
  });
}

/* =========================================================
   ZOOM CONTROLS
========================================================= */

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

/* =========================================================
   CLEANUP
========================================================= */

window.addEventListener("beforeunload", () => {
  if (reportBlobUrl) {
    URL.revokeObjectURL(reportBlobUrl);
  }
});
