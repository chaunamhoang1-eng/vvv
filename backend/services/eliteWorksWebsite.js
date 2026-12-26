// EliteWorks adapter for normal PlagX website orders (Order model).
// API customers continue using services/eliteWorksCheck.js and ApiOrder.

import axios from "axios";
import crypto from "node:crypto";
import { UTApi, UTFile } from "uploadthing/server";
import Order from "../models/Order.js";
import { updateDiscordOrder } from "../utils/discordWebhook.js";

const API = "https://main-api-app.fly.dev/api/v1";
const POLL_INTERVAL = 20_000;
const MAX_POLLS = 60;
const STALE_LOCK_MS = 5 * 60_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const utapi = new UTApi();

function authHeaders() {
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
        ...authHeaders(),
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
      `EliteWorks submission failed (${response.status})`
    );
  }

  if (!response.data?.id) {
    throw new Error("EliteWorks response did not contain check.id");
  }

  return response.data;
}

async function getCheck(checkId) {
  const response = await axios.get(
    `${API}/similarity/checks/${encodeURIComponent(checkId)}`,
    {
      headers: authHeaders(),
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

async function downloadReport(checkId, kind) {
  const response = await axios.get(
    `${API}/similarity/checks/${encodeURIComponent(checkId)}/reports/${kind}`,
    {
      headers: authHeaders(),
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
      `EliteWorks returned JSON instead of the ${kind} PDF`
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

  // Support either a single result or an array response.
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

function toPercentage(value) {
  if (value === null || value === undefined || value === "") {
    return undefined;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

async function updateDiscord(orderId) {
  const order = await Order.findById(orderId);

  if (!order?.discord_messages?.length) return;

  try {
    await updateDiscordOrder(order, order.discord_messages);
  } catch (error) {
    console.error(
      "EliteWorks website Discord update failed:",
      orderId.toString(),
      error.message
    );
  }
}

export async function processWebsiteEliteWorks(orderId) {
  const staleBefore = new Date(Date.now() - STALE_LOCK_MS);

  // Atomic claim to prevent duplicate processing.
  const order = await Order.findOneAndUpdate(
    {
      _id: orderId,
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
        `plagx-web-${order._id}-${crypto.randomUUID()}`;

      await Order.updateOne(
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

      // Save provider check ID immediately.
      const saved = await Order.updateOne(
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
          "Could not save EliteWorks check ID to website order"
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
          "Cannot poll EliteWorks: website order check ID is missing"
        );
      }

      await sleep(POLL_INTERVAL);

      check = await getCheck(order.providerCheckId);

      await Order.updateOne(
        { _id: order._id, processing: true },
        {
          $set: {
            providerStatus: check.status || "processing",
            lastPolledAt: new Date(),
            processingStartedAt: new Date()
          }
        }
      );
    }

    if (check.status === "failed") {
      await Order.updateOne(
        { _id: order._id, status: "processing" },
        {
          $set: {
            status: "failed",
            providerStatus: "failed",
            processing: false,
            processingStartedAt: null,
            errorMessage: String(
              check.error?.message || "EliteWorks check failed"
            ).slice(0, 1000)
          }
        }
      );

      return;
    }

    if (check.status !== "completed") {
      await Order.updateOne(
        { _id: order._id, status: "processing" },
        {
          $set: {
            status: "timeout",
            processing: false,
            processingStartedAt: null,
            providerStatus: check.status || "processing",
            errorMessage:
              "Polling window ended. The same EliteWorks check will be resumed."
          }
        }
      );

      return;
    }

    // Refresh completed response.
    check = await getCheck(order.providerCheckId);

    const flags = check.reports || {};
    const latest = await Order.findById(order._id).lean();

    let aiReport = latest?.aiReport?.storedName
      ? latest.aiReport
      : undefined;

    let plagReport = latest?.plagReport?.storedName
      ? latest.plagReport
      : undefined;

    // Upload AI report to UploadThing.
    if (flags.ai && !aiReport) {
      const filename = `${order._id}-ai.pdf`;

      const storedName = await uploadReportToUploadThing(
        await downloadReport(order.providerCheckId, "ai"),
        filename
      );

      aiReport = {
        filename,
        storedName,
        percentage: toPercentage(check.ai)
      };

      await Order.updateOne(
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
    if (flags.similarity && !plagReport) {
      const filename = `${order._id}-similarity.pdf`;

      const storedName = await uploadReportToUploadThing(
        await downloadReport(order.providerCheckId, "similarity"),
        filename
      );

      plagReport = {
        filename,
        storedName,
        percentage: toPercentage(check.similarity)
      };

      await Order.updateOne(
        { _id: order._id, processing: true },
        {
          $set: {
            plagReport,
            processingStartedAt: new Date()
          }
        }
      );
    }

    // Credits are handled by upload.js. Do not deduct/refund here.
    const finalStatus =
      aiReport || plagReport ? "completed" : "partial";

    const completed = await Order.findOneAndUpdate(
      {
        _id: order._id,
        status: "processing",
        processing: true,
        creditDeducted: true
      },
      {
        $set: {
          status: finalStatus,
          providerStatus: "completed",
          processing: false,
          processingStartedAt: null,
          completedAt: new Date(),
          completedBy: "system",
          aiReport: aiReport || {},
          plagReport: plagReport || {},

          // Values returned by EliteWorks.
          ai: check.ai ?? null,
          similarity: check.similarity ?? null,
          viewerUrl: check.viewer_url ?? null,
          reportsExpiresAt: check.reports?.expires_at
            ? new Date(check.reports.expires_at)
            : null,

          aiReportAvailable: Boolean(
            check.reports?.ai || check.results?.ai
          ),

          similarityReportAvailable: Boolean(
            check.reports?.similarity || check.results?.similarity
          ),

          errorMessage: null
        }
      },
      { new: true }
    );

    if (completed) {
      await updateDiscord(completed._id);
    }

  } catch (error) {
    console.error(
      "EliteWorks website processing error:",
      orderId.toString(),
      error.message
    );

    // Keep the order recoverable. Do not refund or create another check.
    await Order.updateOne(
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

export async function recoverEliteWorksWebsiteOrders() {
  const staleBefore = new Date(Date.now() - STALE_LOCK_MS);

  const candidates = await Order.find({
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
    processWebsiteEliteWorks(candidate._id).catch(error => {
      console.error(
        "EliteWorks website recovery error:",
        error.message
      );
    });
  }
}
