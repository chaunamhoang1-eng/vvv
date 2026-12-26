// EliteWorks provider adapter for PlagX API orders.
import axios from "axios";
import crypto from "node:crypto";
import FormData from "form-data";
import ApiOrder from "../models/ApiOrder.js";
import ApiUser from "../models/ApiUser.js";

const API = "https://main-api-app.fly.dev/api/v1";
const POLL_INTERVAL = 20_000;
const MAX_POLLS = 60;
const STALE_LOCK_MS = 5 * 60_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function headers() {
  if (!process.env.ELITEWORKS_API_KEY) throw new Error("ELITEWORKS_API_KEY is not configured");
  return { Authorization: `Bearer ${process.env.ELITEWORKS_API_KEY}` };
}

async function submitCheck(order) {
  const response = await axios.post(`${API}/similarity/checks`, { url: order.fileURL }, {
    headers: { ...headers(), "Content-Type": "application/json", "Idempotency-Key": order.idempotencyKey },
    timeout: 60_000,
    validateStatus: () => true
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(response.data?.error?.message || `EliteWorks submit failed (${response.status})`);
  }
  if (!response.data?.id) throw new Error("EliteWorks response did not contain check.id");
  return response.data;
}

async function getCheck(id) {
  const response = await axios.get(`${API}/similarity/checks/${encodeURIComponent(id)}`, {
    headers: headers(), timeout: 30_000, validateStatus: () => true
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(response.data?.error?.message || `EliteWorks status request failed (${response.status})`);
  }
  return response.data;
}

async function downloadReport(id, kind) {
  const response = await axios.get(`${API}/similarity/checks/${encodeURIComponent(id)}/reports/${kind}`, {
    headers: headers(), responseType: "arraybuffer", timeout: 120_000, validateStatus: () => true
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`EliteWorks ${kind} PDF download failed (${response.status})`);
  }
  const contentType = String(response.headers["content-type"] || "").toLowerCase();
  if (contentType.includes("application/json")) throw new Error(`EliteWorks returned JSON instead of ${kind} PDF`);
  const buffer = Buffer.from(response.data);
  if (!buffer.length || buffer.subarray(0, 5).toString() !== "%PDF-") {
    throw new Error(`EliteWorks ${kind} response is not a valid PDF`);
  }
  return buffer;
}

async function uploadToPinata(buffer, filename) {
  if (!process.env.PINATA_JWT) throw new Error("PINATA_JWT is not configured");
  const form = new FormData();
  form.append("file", buffer, { filename, contentType: "application/pdf" });
  form.append("pinataMetadata", JSON.stringify({ name: filename }));
  const response = await axios.post("https://api.pinata.cloud/pinning/pinFileToIPFS", form, {
    headers: { ...form.getHeaders(), Authorization: `Bearer ${process.env.PINATA_JWT}` },
    maxBodyLength: Infinity, maxContentLength: Infinity, timeout: 120_000
  });
  if (!response.data?.IpfsHash) throw new Error("Pinata did not return IpfsHash");
  const gateway = (process.env.PINATA_GATEWAY || "https://gateway.pinata.cloud/ipfs").replace(/\/$/, "");
  return `${gateway}/${response.data.IpfsHash}`;
}

function percentage(value) {
  if (value === null || value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

async function sendCallback(order) {
  if (!order.callbackURL) return;
  // Callback payload matches the existing adminUpload.js API callback.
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
    await axios.post(order.callbackURL, payload, {
      headers: { "Content-Type": "application/json" }, timeout: 30_000,
      validateStatus: () => true
    }).then(response => {
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Callback returned HTTP ${response.status}`);
      }
    });
    await ApiOrder.updateOne({ _id: order._id }, { $set: { callbackSentAt: new Date() } });
  } catch (error) {
    // A callback failure must not undo a completed report. It is recorded for retry/inspection.
    await ApiOrder.updateOne({ _id: order._id }, { $set: { callbackError: String(error.message).slice(0, 500) } });
    console.error("EliteWorks customer callback failed:", order._id.toString(), error.message);
  }
}

async function failAndRefund(orderId, message) {
  // Atomic order transition ensures concurrent workers cannot refund twice.
  const session = await ApiOrder.startSession();
  try {
    await session.withTransaction(async () => {
      const order = await ApiOrder.findOneAndUpdate({
        _id: orderId, status: { $in: ["pending", "processing", "timeout"] },
        refunded: { $ne: true }, creditDeducted: true
      }, { $set: {
        status: "failed", providerStatus: "failed", processing: false,
        processingStartedAt: null, errorMessage: String(message).slice(0, 1000),
        refunded: true, creditDeducted: false
      } }, { new: true, session });
      if (!order) return;
      const refund = await ApiUser.updateOne({ apiKey: order.apiKey }, {
        $inc: { credits: 1, totalUsed: -1 }
      }, { session });
      if (refund.matchedCount !== 1) throw new Error("API user not found while refunding order");
    });
  } finally {
    await session.endSession();
  }
}

export async function processEliteWorks(orderId) {
  const staleBefore = new Date(Date.now() - STALE_LOCK_MS);
  // A pending job, timed-out job, or abandoned processing lock can be resumed.
  const order = await ApiOrder.findOneAndUpdate({
    _id: orderId,
    provider: "eliteworks",
    status: { $in: ["pending", "processing", "timeout"] },
    $or: [
      { processing: false },
      { processing: { $exists: false } },
      { processing: true, processingStartedAt: { $lt: staleBefore } },
      { processing: true, processingStartedAt: { $exists: false }, createdAt: { $lt: staleBefore } }
    ]
  }, { $set: { status: "processing", processing: true, processingStartedAt: new Date() } }, { new: true });
  if (!order) return;

  try {
    if (!order.idempotencyKey) {
      order.idempotencyKey = `plagx-${order._id}-${crypto.randomUUID()}`;
      await ApiOrder.updateOne({ _id: order._id }, { $set: { idempotencyKey: order.idempotencyKey } });
    }

    let check;
    if (order.providerCheckId) {
      check = await getCheck(order.providerCheckId);
    } else {
      // Provider documents same Idempotency-Key retries as non-billable duplicates.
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
  throw new Error("Could not save EliteWorks check ID to API order");
}

// Update in-memory order before polling.
order.providerCheckId = checkId;
order.providerStatus = check.status || "processing";
    }

    for (let poll = 0; check.status === "processing" && poll < MAX_POLLS; poll++) {
      await sleep(POLL_INTERVAL);
      check = await getCheck(order.providerCheckId);
      await ApiOrder.updateOne({ _id: order._id, processing: true }, { $set: {
        providerStatus: check.status,
        lastPolledAt: new Date(),
        processingStartedAt: new Date()
      } });
    }

    if (check.status === "failed") {
      await failAndRefund(order._id, check.error?.message || "EliteWorks check failed");
      return;
    }
    if (check.status !== "completed") {
      await ApiOrder.updateOne({ _id: order._id, processing: true }, { $set: {
        status: "timeout", processing: false, processingStartedAt: null,
        providerStatus: check.status || "processing",
        errorMessage: "Polling window ended; job will be reconciled using the same provider check ID"
      } });
      return;
    }

    // Refresh completed payload in case the first response omitted report metadata.
    check = await getCheck(order.providerCheckId);
    const reportFlags = check.reports || {};
    const latestOrder = await ApiOrder.findById(order._id).lean();
    let aiReport = latestOrder?.aiReport?.storedName ? latestOrder.aiReport : null;
    let plagReport = latestOrder?.plagReport?.storedName ? latestOrder.plagReport : null;

    if (reportFlags.ai && !aiReport) {
      const filename = `${order._id}-ai.pdf`;
      const storedName = await uploadToPinata(await downloadReport(order.providerCheckId, "ai"), filename);
      aiReport = { filename, storedName, percentage: percentage(check.ai) };
      await ApiOrder.updateOne({ _id: order._id, processing: true }, { $set: { aiReport, processingStartedAt: new Date() } });
    }
    if (reportFlags.similarity && !plagReport) {
      const filename = `${order._id}-similarity.pdf`;
      const storedName = await uploadToPinata(await downloadReport(order.providerCheckId, "similarity"), filename);
      plagReport = { filename, storedName, percentage: percentage(check.similarity) };
      await ApiOrder.updateOne({ _id: order._id, processing: true }, { $set: { plagReport, processingStartedAt: new Date() } });
    }

    const completed = await ApiOrder.findOneAndUpdate({
      _id: order._id, status: "processing", processing: true, creditDeducted: true
    }, { $set: {
      status: "completed", providerStatus: "completed", processing: false,
      processingStartedAt: null, completedAt: new Date(), aiReport, plagReport,
      errorMessage: null
    } }, { new: true });
    if (completed) await sendCallback(completed);
  } catch (error) {
    console.error("EliteWorks processing error:", orderId.toString(), error.message);
    // Network and storage errors are ambiguous: keep credit charged and retry/reconcile.
    await ApiOrder.updateOne({ _id: orderId, status: "processing" }, { $set: {
      status: "timeout", processing: false, processingStartedAt: null,
      errorMessage: String(error.message).slice(0, 1000)
    } });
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
      { processing: true, processingStartedAt: { $lt: staleBefore } },
      { processing: true, processingStartedAt: { $exists: false }, createdAt: { $lt: staleBefore } }
    ]
  }).sort({ createdAt: 1 }).limit(5).select("_id").lean();
  for (const candidate of candidates) {
    // processEliteWorks uses an atomic claim, so overlapping recovery ticks are safe.
    processEliteWorks(candidate._id).catch(error => console.error("EliteWorks recovery error:", error.message));
  }

  // Retry customer callbacks that previously failed after the order completed.
  const callbackRetries = await ApiOrder.find({
    provider: "eliteworks",
    status: "completed",
    callbackURL: { $exists: true, $ne: null },
    callbackSentAt: { $exists: false },
    callbackError: { $exists: true, $ne: null }
  }).sort({ completedAt: 1 }).limit(5);
  for (const order of callbackRetries) {
    await sendCallback(order);
  }
}
