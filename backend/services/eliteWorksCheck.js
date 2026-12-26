// EliteWorks provider adapter for PlagX API orders.

import axios from "axios";
import crypto from "node:crypto";
import { UTApi, UTFile } from "uploadthing/server";
import ApiOrder from "../models/ApiOrder.js";
import ApiUser from "../models/ApiUser.js";

const API = "https://main-api-app.fly.dev/api/v1";
const POLL_INTERVAL = 20_000;
const MAX_POLLS = 60;
const STALE_LOCK_MS = 5 * 60_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const utapi = new UTApi();

function headers() {
  if (!process.env.ELITEWORKS_API_KEY) {
    throw new Error("ELITEWORKS_API_KEY is not configured");
  }

  return {
    Authorization: `Bearer ${process.env.ELITEWORKS_API_KEY}`
  };
}

async function submitCheck(order) {
  const response = await axios.post(
    `${API}/similarity/checks`,
    { url: order.fileURL },
    {
      headers: {
        ...headers(),
        "Content-Type": "application/json",
        "Idempotency-Key": order.idempotencyKey
      },
      timeout: 60_000,
      validateStatus: () => true
    }
  );

  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      response.data?.error?.message ||
      `EliteWorks submit failed (${response.status})`
    );
  }

  if (!response.data?.id) {
    throw new Error("EliteWorks response did not contain check.id");
  }

  return response.data;
}

async function getCheck(id) {
  const response = await axios.get(
    `${API}/similarity/checks/${encodeURIComponent(id)}`,
    {
      headers: headers(),
      timeout: 30_000,
      validateStatus: () => true
    }
  );

  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      response.data?.error?.message ||
      `EliteWorks status request failed (${response.status})`
    );
  }

  return response.data;
}

async function downloadReport(id, kind) {
  const response = await axios.get(
    `${API}/similarity/checks/${encodeURIComponent(id)}/reports/${kind}`,
    {
      headers: headers(),
      responseType: "arraybuffer",
      timeout: 120_000,
      validateStatus: () => true
    }
  );

  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `EliteWorks ${kind} PDF download failed (${response.status})`
    );
  }

  const contentType = String(
    response.headers["content-type"] || ""
  ).toLowerCase();

  if (contentType.includes("application/json")) {
    throw new Error(
      `EliteWorks returned JSON instead of ${kind} PDF`
    );
  }

  const buffer = Buffer.from(response.data);

  if (
    !buffer.length ||
    buffer.subarray(0, 5).toString() !== "%PDF-"
  ) {
    throw new Error(
      `EliteWorks ${kind} response is not a valid PDF`
    );
  }

  return buffer;
}

// Upload generated reports to the same UploadThing storage
// used for user document uploads.
async function uploadReportToUploadThing(buffer, filename) {
  if (!process.env.UPLOADTHING_TOKEN) {
    throw new Error("UPLOADTHING_TOKEN is not configured");
  }

  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new Error("Cannot upload an empty report PDF");
  }

  const file = new UTFile([buffer], filename, {
    type: "application/pdf"
  });

  const result = await utapi.uploadFiles(file);
  const uploadResult = Array.isArray(result) ? result[0] : result;

  if (uploadResult?.error || !uploadResult?.data) {
    throw new Error(
      uploadResult?.error?.message ||
      "UploadThing report upload failed"
    );
  }

  const fileUrl =
    uploadResult.data.ufsUrl ||
    uploadResult.data.url;

  if (!fileUrl) {
    throw new Error("UploadThing did not return a report URL");
  }

  return fileUrl;
}

function percentage(value) {
  if (value === null || value === undefined || value === "") {
    return undefined;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

async function sendCallback(order) {
  if (!order.callbackURL) return;

  const payload = {
    success: true,
    order_id: order._id,
    status: order.status,
    file_url: order.fileURL,
    filename: order.filename || null,
    ai_report: order.aiReport || null,
    similarity_report: order.plagReport || null,
    created_at: order.createdAt,
    completed_at: order.completedAt || null
  };

  try {
    const response = await axios.post(
      order.callbackURL,
      payload,
      {
        headers: {
          "Content-Type": "application/json"
        },
        timeout: 30_000,
        validateStatus: () => true
      }
    );

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Callback returned HTTP ${response.status}`);
    }

    await ApiOrder.updateOne(
      { _id: order._id },
      { $set: { callbackSentAt: new Date() } }
    );
  } catch (error) {
    await ApiOrder.updateOne(
      { _id: order._id },
      {
        $set: {
          callbackError: String(error.message).slice(0, 500)
        }
      }
    );

    console.error(
      "EliteWorks customer callback failed:",
      order._id.toString(),
      error.message
    );
  }
}

async function failAndRefund(orderId, message) {
  // Atomic transition prevents duplicate refunds.
  const session = await ApiOrder.startSession();

  try {
    await session.withTransaction(async () => {
      const order = await ApiOrder.findOneAndUpdate(
        {
          _id: orderId,
          status: { $in: ["pending", "processing", "timeout"] },
          refunded: { $ne: true },
          creditDeducted: true
        },
        {
          $set: {
            status: "failed",
            providerStatus: "failed",
            processing: false,
            processingStartedAt: null,
            errorMessage: String(message).slice(0, 1000),
            refunded: true,
            creditDeducted: false
          }
        },
        {
          new: true,
          session
        }
      );

      if (!order) return;

      const refund = await ApiUser.updateOne(
        { apiKey: order.apiKey },
        {
          $inc: {
            credits: 1,
            totalUsed: -1
          }
        },
        { session }
      );

      if (refund.matchedCount !== 1) {
        throw new Error(
          "API user not found while refunding order"
        );
      }
    });
  } finally {
    await session.endSession();
  }
}

export async function processEliteWorks(orderId) {
  const staleBefore = new Date(Date.now() - STALE_LOCK_MS);

  // Atomically claim an API order.
  const order = await ApiOrder.findOneAndUpdate(
    {
      _id: orderId,
      provider: "eliteworks",
      status: { $in: ["pending", "processing", "timeout"] },
      $or: [
        { processing: false },
        { processing: { $exists: false } },
        {
          processing: true,
          processingStartedAt: { $lt: staleBefore }
        },
        {
          processing: true,
          processingStartedAt: { $exists: false },
          createdAt: { $lt: staleBefore }
        }
      ]
    },
    {
      $set: {
        status: "processing",
        processing: true,
        processingStartedAt: new Date()
      }
    },
    { new: true }
  );

  if (!order) return;

  try {
    if (!order.idempotencyKey) {
      order.idempotencyKey =
        `plagx-${order._id}-${crypto.randomUUID()}`;

      await ApiOrder.updateOne(
        { _id: order._id },
        { $set: { idempotencyKey: order.idempotencyKey } }
      );
    }

    let check;

    if (order.providerCheckId) {
      check = await getCheck(order.providerCheckId);
    } else {
      check = await submitCheck(order);

      const checkId = check?.id;

      if (!checkId) {
        throw new Error(
          "EliteWorks has not returned a check ID. Will retry using the same idempotency key."
        );
      }

      const saved = await ApiOrder.updateOne(
        { _id: order._id, processing: true },
        {
          $set: {
            providerCheckId: checkId,
            providerStatus: check.status || "processing",
            processingStartedAt: new Date()
          }
        }
      );

      if (saved.matchedCount !== 1) {
        throw new Error(
          "Could not save EliteWorks check ID to API order"
        );
      }

      order.providerCheckId = checkId;
      order.providerStatus = check.status || "processing";
    }

    // Poll EliteWorks.
    for (
      let poll = 0;
      check.status === "processing" && poll < MAX_POLLS;
      poll++
    ) {
      if (!order.providerCheckId) {
        throw new Error(
          "Cannot poll EliteWorks: API order check ID is missing"
        );
      }

      await sleep(POLL_INTERVAL);

      check = await getCheck(order.providerCheckId);

      await ApiOrder.updateOne(
        { _id: order._id, processing: true },
        {
          $set: {
            providerStatus: check.status,
            lastPolledAt: new Date(),
            processingStartedAt: new Date()
          }
        }
      );
    }

    if (check.status === "failed") {
      await failAndRefund(
        order._id,
        check.error?.message || "EliteWorks check failed"
      );

      return;
    }

    if (check.status !== "completed") {
      await ApiOrder.updateOne(
        { _id: order._id, processing: true },
        {
          $set: {
            status: "timeout",
            processing: false,
            processingStartedAt: null,
            providerStatus: check.status || "processing",
            errorMessage:
              "Polling window ended; job will be reconciled using the same provider check ID"
          }
        }
      );

      return;
    }

    // Refresh completed response.
    check = await getCheck(order.providerCheckId);

    const reportFlags = check.reports || {};
    const latestOrder = await ApiOrder.findById(order._id).lean();

    let aiReport = latestOrder?.aiReport?.storedName
      ? latestOrder.aiReport
      : null;

    let plagReport = latestOrder?.plagReport?.storedName
      ? latestOrder.plagReport
      : null;

    // Upload AI report to UploadThing.
    if (reportFlags.ai && !aiReport) {
      const filename = `${order._id}-ai.pdf`;

      const storedName = await uploadReportToUploadThing(
        await downloadReport(order.providerCheckId, "ai"),
        filename
      );

      aiReport = {
        filename,
        storedName,
        percentage: percentage(check.ai)
      };

      await ApiOrder.updateOne(
        { _id: order._id, processing: true },
        {
          $set: {
            aiReport,
            processingStartedAt: new Date()
          }
        }
      );
    }

    // Upload similarity report to UploadThing.
    if (reportFlags.similarity && !plagReport) {
      const filename = `${order._id}-similarity.pdf`;

      const storedName = await uploadReportToUploadThing(
        await downloadReport(order.providerCheckId, "similarity"),
        filename
      );

      plagReport = {
        filename,
        storedName,
        percentage: percentage(check.similarity)
      };

      await ApiOrder.updateOne(
        { _id: order._id, processing: true },
        {
          $set: {
            plagReport,
            processingStartedAt: new Date()
          }
        }
      );
    }

    const completed = await ApiOrder.findOneAndUpdate(
      {
        _id: order._id,
        status: "processing",
        processing: true,
        creditDeducted: true
      },
      {
        $set: {
          status: "completed",
          providerStatus: "completed",
          processing: false,
          processingStartedAt: null,
          completedAt: new Date(),
          aiReport,
          plagReport,
          errorMessage: null
        }
      },
      { new: true }
    );

    if (completed) {
      await sendCallback(completed);
    }
  } catch (error) {
    console.error(
      "EliteWorks processing error:",
      orderId.toString(),
      error.message
    );

    // Keep API credit charged while the job is recoverable.
    await ApiOrder.updateOne(
      { _id: orderId, status: "processing" },
      {
        $set: {
          status: "timeout",
          processing: false,
          processingStartedAt: null,
          errorMessage: String(error.message).slice(0, 1000)
        }
      }
    );
  }
}

export async function recoverEliteWorksOrders() {
  const staleBefore = new Date(Date.now() - STALE_LOCK_MS);

  const candidates = await ApiOrder.find({
    provider: "eliteworks",
    status: { $in: ["pending", "processing", "timeout"] },
    $or: [
      { processing: false },
      { processing: { $exists: false } },
      {
        processing: true,
        processingStartedAt: { $lt: staleBefore }
      },
      {
        processing: true,
        processingStartedAt: { $exists: false },
        createdAt: { $lt: staleBefore }
      }
    ]
  })
    .sort({ createdAt: 1 })
    .limit(5)
    .select("_id")
    .lean();

  for (const candidate of candidates) {
    processEliteWorks(candidate._id).catch(error => {
      console.error(
        "EliteWorks recovery error:",
        error.message
      );
    });
  }

  // Retry customer callbacks that previously failed.
  const callbackRetries = await ApiOrder.find({
    provider: "eliteworks",
    status: "completed",
    callbackURL: { $exists: true, $ne: null },
    callbackSentAt: { $exists: false },
    callbackError: { $exists: true, $ne: null }
  })
    .sort({ completedAt: 1 })
    .limit(5);

  for (const order of callbackRetries) {
    await sendCallback(order);
  }
}
