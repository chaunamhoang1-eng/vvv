
import "dotenv/config";
import express from "express";
import cors from "cors";
import crypto from "node:crypto";
import path from "path";
import { fileURLToPath } from "url";

/* ======================================================
   FIREBASE ADMIN (INIT ONCE)
====================================================== */

import "./utils/firebaseAdmin.js";
import firebaseAuth from "./middleware/firebaseAuth.js";

/* ======================================================
   ROUTES
====================================================== */

// USER
import uploadRoute from "./routes/upload.js";
import userReportsRoute from "./routes/userReports.js";
import userStatusRoutes from "./routes/userStatus.js";
import accountRoutes from "./routes/account.js";
import userCallback from "./routes/originUserCallback.js";
import purchaseHistoryRoute from "./routes/purchaseHistory.js";
import referralRoutes from "./routes/referral.js";
import humanizeRouter from "./routes/humanize.js";
import studioRouter from "./routes/studio.js";

// PUBLIC
import authRoute from "./routes/auth.js";
import otpRoute from "./routes/otp.js";
import validateEmailRoute from "./routes/validateEmail.js";
import turnstileRoute from "./routes/turnstile.js";
import translateRoute from "./routes/translate.js";

// PLAGIARISM RESULT
import plagResultRoute from "./routes/plagResult.js";

// ADMIN
import adminAuthRoute from "./routes/adminAuth.js";
import adminUploadRoute from "./routes/adminUpload.js";
import adminOrdersRoute from "./routes/adminOrders.js";
import adminDeleteReportRoute from "./routes/adminDeleteReport.js";
import adminStatsRoute from "./routes/adminStats.js";
import adminDownloadRoute from "./routes/adminDownload.js";
import deductCreditRoute from "./routes/deductCredit.js";

// WEBHOOK
import sellWebhook from "./routes/sellWebhook.js";
import facultyCheckerWebhook from "./routes/facultyCheckerWebhook.js";

// RENTABLE API
import apiCreditsRoute from "./routes/apiCredits.js";
import plagCheckRoute from "./routes/plagCheck.js";

// SUDOKU
import sudokuRoutes from "./routes/sudokuRoutes.js";

/* ======================================================
   CORE
====================================================== */

import connectDB from "./db.js";
import Order from "./models/Order.js";

import {
  processWebsiteEliteWorks,
  recoverEliteWorksWebsiteOrders
} from "./services/eliteWorksWebsite.js";

import {
  recoverEliteWorksOrders
} from "./services/eliteWorksCheck.js";

/* ======================================================
   EXPRESS APP
====================================================== */

const app = express();

/* ======================================================
   CONTENT SECURITY POLICY
   FIREBASE + CLOUDFLARE TURNSTILE
====================================================== */

app.use((req, res, next) => {

  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",

      "script-src 'self' 'unsafe-inline' 'unsafe-eval' " +
        "https://www.gstatic.com " +
        "https://www.googleapis.com " +
        "https://cdn.jsdelivr.net " +
        "https://challenges.cloudflare.com",

      "frame-src 'self' " +
        "https://challenges.cloudflare.com",

      "connect-src 'self' " +
        "https://www.googleapis.com " +
        "https://securetoken.googleapis.com " +
        "https://identitytoolkit.googleapis.com " +
        "https://challenges.cloudflare.com",

      "worker-src 'self' blob:",

      "style-src 'self' 'unsafe-inline' " +
        "https://fonts.googleapis.com",

      "font-src 'self' " +
        "https://fonts.gstatic.com",

      "img-src 'self' data: https:",

      "base-uri 'self'",

      "form-action 'self'"
    ].join("; ")
  );

  next();

});

/* ======================================================
   CORS
====================================================== */

app.use(
  cors({
    origin: true,

    methods: [
      "GET",
      "POST",
      "PUT",
      "DELETE"
    ],

    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-API-Key"
    ]
  })
);

/* ======================================================
   PLAG RESULT ROUTE
====================================================== */

app.use(
  "/api/v1/plag",
  plagResultRoute
);

/* ======================================================
   SELLAPP WEBHOOK
   RAW BODY MUST BE USED HERE
====================================================== */

app.use(
  "/api/webhook",

  express.raw({
    type: "application/json"
  }),

  sellWebhook
);

/* ======================================================
   FACULTY CHECKER WEBHOOK
   RAW BODY REQUIRED FOR SIGNATURE VERIFICATION
====================================================== */

app.post(
  "/api/webhooks/faculty-checker",

  express.raw({
    type: "application/json"
  }),

  (req, res, next) => {

    console.log(
      "\n========================================"
    );

    console.log(
      "📡 [FC WEBHOOK ROUTE] REQUEST RECEIVED"
    );

    console.log(
      "🕐 Time:",
      new Date().toISOString()
    );

    console.log(
      "📋 Content-Type:",
      req.headers["content-type"]
    );

    console.log(
      "📋 X-FC-Signature:",
      req.headers["x-fc-signature"]
    );

    console.log(
      "📦 Raw body bytes:",
      req.body?.length
    );

    if (!req.body) {

      console.error(
        "❌ [FC WEBHOOK ROUTE] Raw body missing"
      );

      return res
        .status(400)
        .send("Raw body missing");

    }

    req.rawBody =
      req.body.toString("utf8");

    console.log(
      "📦 [FC WEBHOOK ROUTE] Raw body:"
    );

    console.log(
      req.rawBody
    );

    console.log(
      "========================================\n"
    );

    next();

  },

  facultyCheckerWebhook
);

/* ======================================================
   USER CALLBACK WEBHOOK
====================================================== */

app.use(
  "/api/webhook",
  userCallback
);

/* ======================================================
   HALUSAI WEBHOOK
====================================================== */

app.post(
  "/api/webhooks/halus",

  express.raw({
    type: "application/json",
    limit: "400kb"
  }),

  (req, res) => {

    try {

      const secret =
        process.env.HALUS_WEBHOOK_SECRET;

      const signature =
        req.get("Halus-Signature") || "";

      if (
        !secret ||
        !Buffer.isBuffer(req.body)
      ) {
        return res.sendStatus(400);
      }

      const parts = {};

      for (const item of signature.split(",")) {

        const index =
          item.indexOf("=");

        if (index > 0) {

          parts[item.slice(0, index).trim()] =
            item.slice(index + 1).trim();

        }

      }

      const timestamp =
        parts.t || "";

      const received =
        parts.v1 || "";

      if (
        !/^\d+$/.test(timestamp) ||
        Math.abs(
          Date.now() / 1000 -
          Number(timestamp)
        ) > 300
      ) {
        return res.sendStatus(400);
      }

      const expected = crypto
        .createHmac("sha256", secret)
        .update(`${timestamp}.`)
        .update(req.body)
        .digest("hex");

      const expectedBuffer =
        Buffer.from(expected);

      const receivedBuffer =
        Buffer.from(received);

      if (
        expectedBuffer.length !== receivedBuffer.length ||
        !crypto.timingSafeEqual(
          expectedBuffer,
          receivedBuffer
        )
      ) {
        return res.sendStatus(400);
      }

      const event = JSON.parse(
        req.body.toString("utf8")
      );

      console.log(
        "HalusAI webhook received:",
        {
          eventId: event.id,
          eventType: event.type,
          jobId: event.data?.id
        }
      );

      // Result persistence and event deduplication
      // must be implemented before production use.

      return res.sendStatus(200);

    } catch (error) {

      console.error(
        "HalusAI webhook error:",
        error.message
      );

      return res.sendStatus(400);

    }

  }
);

/* ======================================================
   BODY PARSERS
====================================================== */

app.use(
  express.json()
);

app.use(
  express.urlencoded({
    extended: true
  })
);

/* ======================================================
   DATABASE
====================================================== */

connectDB();

/* ======================================================
   ELITEWORKS API ORDER RECOVERY
   API CUSTOMER FLOW
====================================================== */

setInterval(() => {

  recoverEliteWorksOrders().catch(err => {

    console.error(
      "EliteWorks recovery scan failed:",
      err.message
    );

  });

}, 30_000);

// Run once shortly after startup.
setTimeout(() => {

  recoverEliteWorksOrders().catch(err => {

    console.error(
      "EliteWorks startup recovery failed:",
      err.message
    );

  });

}, 5_000);

/* ======================================================
   ELITEWORKS WEBSITE ORDER RECOVERY
   SEPARATE FROM API CUSTOMER FLOW
====================================================== */

setInterval(() => {

  recoverEliteWorksWebsiteOrders().catch(err => {

    console.error(
      "EliteWorks website recovery scan failed:",
      err.message
    );

  });

}, 30_000);

setTimeout(() => {

  recoverEliteWorksWebsiteOrders().catch(err => {

    console.error(
      "EliteWorks website startup recovery failed:",
      err.message
    );

  });

}, 7_000);

/* ======================================================
   STATIC FILES
====================================================== */

const __filename =
  fileURLToPath(import.meta.url);

const __dirname =
  path.dirname(__filename);

const frontendPath =
  path.join(
    __dirname,
    "..",
    "frontend"
  );

app.use(
  express.static(frontendPath)
);

/* ======================================================
   HUMANIZER PAGE
====================================================== */

app.get(
  "/humanize",

  (req, res) => {

    res.sendFile(
      path.join(
        frontendPath,
        "humanize.html"
      )
    );

  }
);

/* ======================================================
   REPORT HUMANIZER STUDIO
====================================================== */

app.get(
  "/studio",
  (req, res) => {
    res.sendFile(
      path.join(frontendPath, "studio.html")
    );
  }
);

/* ======================================================
   PUBLIC ROUTES
   NO FIREBASE AUTH
====================================================== */

app.use(
  "/auth",
  authRoute
);

app.use(
  "/auth",
  otpRoute
);

/* ======================================================
   CLOUDFLARE TURNSTILE
====================================================== */

app.use(
  "/auth",
  turnstileRoute
);

app.use(
  "/api",
  validateEmailRoute
);

/* ======================================================
   SUDOKU ROUTES
   PUBLIC
====================================================== */

app.use(
  "/api/sudoku",
  sudokuRoutes
);

/* ======================================================
   RENTABLE API
   NO FIREBASE AUTH
====================================================== */

app.use(
  "/api/v1/plag",
  plagCheckRoute
);

app.use(
  "/api/v1/plag",
  apiCreditsRoute
);

/* ======================================================
   ADMIN ROUTES
====================================================== */

app.use(
  "/api/admin",
  adminAuthRoute
);

app.use(
  "/api/admin",
  adminUploadRoute
);

app.use(
  "/api/admin",
  adminOrdersRoute
);

/* ======================================================
   ADMIN DOCUMENT DOWNLOAD
====================================================== */

app.use(
  "/api/admin",
  adminDownloadRoute
);

app.use(
  "/api/admin",
  adminDeleteReportRoute
);

app.use(
  "/api/admin",
  adminStatsRoute
);

app.use(
  "/api",
  deductCreditRoute
);

/* ======================================================
   USER ROUTES
   FIREBASE AUTH STARTS HERE
====================================================== */

app.use(
  "/api",
  firebaseAuth
);

app.use(
  "/api/translate",
  translateRoute
);

/* ======================================================
   HUMANIZER ROUTES
   FIREBASE AUTH REQUIRED
====================================================== */

app.use(
  "/api/humanize",
  humanizeRouter
);

/* ======================================================
   REPORT HUMANIZER STUDIO API
   FIREBASE AUTH REQUIRED (mounted above)
====================================================== */

app.use(
  "/api/studio",
  studioRouter
);

/* ======================================================
   REFERRAL ROUTES
   FIREBASE AUTH REQUIRED
====================================================== */

app.use(
  "/api/referral",
  referralRoutes
);

/* ======================================================
   PURCHASE HISTORY
====================================================== */

app.use(
  "/api",
  purchaseHistoryRoute
);

/* ======================================================
   OTHER AUTHENTICATED USER ROUTES
====================================================== */

app.use(
  "/api",
  uploadRoute
);

app.use(
  "/api/reports",
  userReportsRoute
);

app.use(
  "/api/user",
  userStatusRoutes
);

app.use(
  "/api/account",
  accountRoutes
);

/* ======================================================
   WEBSITE QUEUE WORKER
====================================================== */

let queueBusy = false;

setInterval(

  async () => {

    if (queueBusy) {
      return;
    }

    queueBusy = true;

    try {

      // Select the next website order.
      // processWebsiteEliteWorks() performs the
      // atomic processing lock itself.

      const order = await Order.findOne({

        status: "pending",

        processing: false,

        retryCount: {
          $lt: 2
        }

      })
        .sort({
          createdAt: 1
        })
        .select("_id fileURL");

      if (!order) {
        return;
      }

      console.log(
        "\n========================================"
      );

      console.log(
        "🧵 QUEUE PICKED ORDER:",
        order._id.toString()
      );

      console.log(
        "📄 FILE URL:",
        order.fileURL
      );

      console.log(
        "========================================\n"
      );

      await processWebsiteEliteWorks(
        order._id
      );

    } catch (err) {

      console.error(
        "❌ QUEUE WORKER ERROR:",
        err.message
      );

      console.error(
        err.stack
      );

    } finally {

      queueBusy = false;

    }

  },

  15000

);

/* ======================================================
   START SERVER
====================================================== */

app.listen(

  5000,

  () => {

    console.log(
      "\n========================================"
    );

    console.log(
      "✅ Server running at http://localhost:5000"
    );

    console.log(
      "📡 EliteWorks website processing enabled"
    );

    console.log(
      "📡 Legacy Faculty Checker webhook (for older in-flight jobs):"
    );

    console.log(
      "   /api/webhooks/faculty-checker"
    );

    console.log(
      "========================================\n"
    );

  }

);
