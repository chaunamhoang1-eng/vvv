import {
  getAuth,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";


/* ======================================================
   INIT
====================================================== */

const auth = getAuth();

let firebaseToken = null;

let autoRefreshInterval = null;

let reportExpiryInterval = null;
let userCredits = 0;
let reportReadyTrackerInitialized = false;

const knownReportStatuses = new Map();
/* ======================================================
   PAGINATION
====================================================== */

let currentReportPage = 1;

const REPORTS_PER_PAGE = 5;

let totalReportPages = 1;

let totalReportCount = 0;


/* ======================================================
   GLOBAL REPORT DATA
====================================================== */

let currentReports = [];


/* ======================================================
   DOM
====================================================== */

const reportTable =
  document.getElementById("reportTable");


/* ======================================================
   TOAST
====================================================== */

function showToast(msg) {

  const toast =
    document.createElement("div");

  toast.className =
    "toast-message";

  toast.textContent =
    msg;

  document.body.appendChild(toast);


  setTimeout(() => {

    toast.style.opacity = "1";

  }, 100);


  setTimeout(() => {

    toast.style.opacity = "0";

    setTimeout(() => {

      toast.remove();

    }, 300);

  }, 3000);

}

/* ======================================================
   REPORT READY SOUND
====================================================== */

function playReportReadySound() {

  try {

    const AudioContext =
      window.AudioContext ||
      window.webkitAudioContext;

    if (!AudioContext) {
      return;
    }

    const audioContext =
      new AudioContext();


    if (
      audioContext.state ===
      "suspended"
    ) {
      audioContext.resume();
    }


    /* =========================
       FIRST BEEP
    ========================= */

    const oscillator1 =
      audioContext.createOscillator();

    const gain1 =
      audioContext.createGain();


    oscillator1.type =
      "sine";

    oscillator1.frequency.setValueAtTime(
      880,
      audioContext.currentTime
    );


    gain1.gain.setValueAtTime(
      0.0001,
      audioContext.currentTime
    );

    gain1.gain.exponentialRampToValueAtTime(
      0.20,
      audioContext.currentTime + 0.02
    );

    gain1.gain.exponentialRampToValueAtTime(
      0.0001,
      audioContext.currentTime + 0.20
    );


    oscillator1.connect(
      gain1
    );

    gain1.connect(
      audioContext.destination
    );


    oscillator1.start(
      audioContext.currentTime
    );

    oscillator1.stop(
      audioContext.currentTime + 0.20
    );


    /* =========================
       SECOND BEEP
    ========================= */

    const oscillator2 =
      audioContext.createOscillator();

    const gain2 =
      audioContext.createGain();


    oscillator2.type =
      "sine";

    oscillator2.frequency.setValueAtTime(
      1174,
      audioContext.currentTime + 0.22
    );


    gain2.gain.setValueAtTime(
      0.0001,
      audioContext.currentTime + 0.22
    );

    gain2.gain.exponentialRampToValueAtTime(
      0.20,
      audioContext.currentTime + 0.24
    );

    gain2.gain.exponentialRampToValueAtTime(
      0.0001,
      audioContext.currentTime + 0.45
    );


    oscillator2.connect(
      gain2
    );

    gain2.connect(
      audioContext.destination
    );


    oscillator2.start(
      audioContext.currentTime + 0.22
    );

    oscillator2.stop(
      audioContext.currentTime + 0.45
    );


    /* =========================
       CLOSE AUDIO CONTEXT
    ========================= */

    setTimeout(
      () => {
        audioContext.close();
      },
      700
    );


  } catch (error) {

    console.warn(
      "⚠️ Notification sound unavailable:",
      error
    );

  }

}
/* ======================================================
   CHECK FOR NEWLY COMPLETED REPORTS
====================================================== */

function checkForNewCompletedReports(
  reports
) {

  if (
    !Array.isArray(reports)
  ) {
    return;
  }


  /* ==================================================
     FIRST LOAD

     Store current statuses but DO NOT play sound.
  ================================================== */

  if (
    !reportReadyTrackerInitialized
  ) {

    reports.forEach(
      (report) => {

        knownReportStatuses.set(
          String(report._id),
          report.status
        );

      }
    );


    reportReadyTrackerInitialized =
      true;

    return;
  }


  let newReportReady =
    false;


  /* ==================================================
     CHECK STATUS CHANGES
  ================================================== */

  reports.forEach(
    (report) => {

      const id =
        String(report._id);

      const oldStatus =
        knownReportStatuses.get(id);


      const newStatus =
        report.status;


      /* ================================================
         PROCESSING / PENDING → COMPLETED
      ================================================ */

      if (
        newStatus === "completed" &&
        oldStatus &&
        oldStatus !== "completed"
      ) {

        newReportReady =
          true;

      }


      /* ================================================
         Store latest status
      ================================================ */

      knownReportStatuses.set(
        id,
        newStatus
      );

    }
  );


  /* ==================================================
     PLAY SOUND ONCE
  ================================================== */

  if (newReportReady) {

    playReportReadySound();

    showToast(
      "Your report is ready! 🎉"
    );

  }

}
/* ======================================================
   FIREBASE TOKEN
====================================================== */

async function getFirebaseToken(
  forceRefresh = false
) {

  const user =
    auth.currentUser;

  if (!user) {

    throw new Error(
      "User not logged in"
    );

  }

  firebaseToken =
    await user.getIdToken(
      forceRefresh
    );

  return firebaseToken;

}


/* ======================================================
   AUTH FETCH
====================================================== */

async function authFetch(
  url,
  options = {}
) {

  const token =
    await getFirebaseToken();

  const headers = {
    ...(options.headers || {}),
    Authorization:
      `Bearer ${token}`
  };

  return fetch(
    url,
    {
      ...options,
      headers
    }
  );

}


/* ======================================================
   LOAD REPORTS
====================================================== */

async function loadReports(
  page = currentReportPage,
  options = {},
  hasRetried = false
) {

  try {

    const {
      silent = false
    } = options;


    if (!silent) {

      if (reportTable) {

        reportTable.innerHTML = `

          <tr>

            <td
              colspan="5"
              style="
                text-align:center;
                padding:30px;
              "
            >

              Loading reports...

            </td>

          </tr>

        `;

      }

    }


    const safePage =
      Math.max(
        1,
        Number(page) || 1
      );


    const response =
      await authFetch(
        `/api/reports?page=${safePage}&limit=${REPORTS_PER_PAGE}`
      );


    /* ==================================================
       AUTH ERROR
    ================================================== */

if (response.status === 401) {

  console.warn(
    "⚠️ Authentication failed"
  );

  if (!options.retried) {

    firebaseToken = null;

    await getFirebaseToken(true);

    return loadReports(
      safePage,
      {
        ...options,
        retried: true
      }
    );

  }

  console.error(
    "❌ Fresh Firebase token also rejected by backend"
  );

  clearInterval(
    autoRefreshInterval
  );

  if (reportTable) {

    reportTable.innerHTML = `
      <tr>
        <td colspan="5"
          style="text-align:center;padding:30px;color:red;">
          Authentication failed. Please refresh the page.
        </td>
      </tr>
    `;

  }

  return;

}


    if (!response.ok) {

      const text =
        await response.text();

      throw new Error(
        `Reports request failed: ${response.status} ${text}`
      );

    }


    const data =
      await response.json();


    /* ==================================================
       NEW PAGINATED RESPONSE
    ================================================== */

    let reports = [];

    if (
      data &&
      Array.isArray(data.reports)
    ) {

      reports =
        data.reports;

      totalReportCount =
        Number(data.total) || 0;

      totalReportPages =
        Math.max(
          1,
          Number(data.totalPages) || 1
        );

      currentReportPage =
        Math.min(
          Math.max(
            1,
            Number(data.page) || safePage
          ),
          totalReportPages
        );

    }

    /* ==================================================
       BACKWARD COMPATIBILITY
       In case old backend is still running
    ================================================== */

    else if (
      Array.isArray(data)
    ) {

      reports =
        data;

      totalReportCount =
        data.length;

      totalReportPages =
        Math.max(
          1,
          Math.ceil(
            data.length /
            REPORTS_PER_PAGE
          )
        );

      currentReportPage =
        1;

    }

    else {

      throw new Error(
        "Invalid reports response"
      );

    }


    currentReports =
      reports;


    /* ==================================================
       RENDER
    ================================================== */

    renderReports(
      reports
    );


    renderPagination();


    updateReportExpiryTimers();


    return reports;


  } catch (error) {

    console.error(
      "❌ Load reports error:",
      error
    );


    if (reportTable) {

      reportTable.innerHTML = `

        <tr>

          <td
            colspan="5"
            style="
              text-align:center;
              padding:30px;
              color:#ff6b6b;
            "
          >

            Unable to load reports.

            <br><br>

            <button
              type="button"
              onclick="loadReports(${currentReportPage})"
              class="view-btn"
            >

              Try Again

            </button>

          </td>

        </tr>

      `;

    }


    throw error;

  }

}


/* ======================================================
   RENDER REPORTS
====================================================== */

function renderReports(
  reports
) {

  if (!reportTable) {
    return;
  }
