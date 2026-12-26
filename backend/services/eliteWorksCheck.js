
// services/eliteWorksCheck.js

import axios from "axios";
import crypto from "node:crypto";
import FormData from "form-data";
import ApiOrder from "../models/ApiOrder.js";
import ApiUser from "../models/ApiUser.js";

const API = "https://main-api-app.fly.dev/api/v1";

const API_KEY = process.env.ELITEWORKS_API_KEY;
const PINATA_JWT = process.env.PINATA_JWT;
const PINATA_GATEWAY =
  process.env.PINATA_GATEWAY ||
  "https://gateway.pinata.cloud/ipfs";

const POLL_INTERVAL = 20000;
const MAX_POLLS = 60;

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

function authHeaders() {
  if (!API_KEY) throw new Error("ELITEWORKS_API_KEY missing");

  return {
    Authorization: `Bearer ${API_KEY}`
  };
}

/* =================================
   ELITEWORKS REQUEST
================================= */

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
      timeout: 60000
    }
  );

  const check = response.data;

  if (!check?.id) {
    throw new Error("EliteWorks did not return a check ID");
  }

  return check;
}

async function getCheck(checkId) {
  const response = await axios.get(
    `${API}/similarity/checks/${encodeURIComponent(checkId)}`,
    {
      headers: authHeaders(),
      timeout: 30000
    }
  );

  return response.data;
}

/* =================================
   DOWNLOAD REPORT PDF
================================= */

async function downloadReport(checkId, kind) {
  const response = await axios.get(
    `${API}/similarity/checks/${encodeURIComponent(checkId)}/reports/${kind}`,
    {
      headers: authHeaders(),
      responseType: "arraybuffer",
      timeout: 120000
    }
  );

  const buffer = Buffer.from(response.data);

  if (!buffer.length) {
    throw new Error(`${kind} report is empty`);
  }

  const contentType = response.headers["content-type"] || "";

  if (contentType.includes("application/json")) {
    throw new Error(`EliteWorks returned JSON instead of ${kind} PDF`);
  }

  return buffer;
}

/* =================================
   PINATA UPLOAD
================================= */

async function uploadToPinata(buffer, filename) {
  if (!PINATA_JWT) {
    throw new Error("PINATA_JWT missing");
  }

  const form = new FormData();

  form.append("file", buffer, {
    filename,
    contentType: "application/pdf"
  });

  form.append(
    "pinataMetadata",
    JSON.stringify({ name: filename })
  );

  const response = await axios.post(
    "https://api.pinata.cloud/pinning/pinFileToIPFS",
    form,
    {
      headers: {
        Authorization: `Bearer ${PINATA_JWT}`,
        ...form.getHeaders()
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 120000
    }
  );

  const hash = response.data?.IpfsHash;

  if (!hash) {
    throw new Error("Pinata did not return an IPFS hash");
  }

  return `${PINATA_GATEWAY}/${hash}`;
}

/* =================================
   SAVE FAILURE AND REFUND ONCE
================================= */

async function failOrder(orderId, message, status = "failed") {
  const session = await ApiOrder.startSession();

  try {
    await session.withTransaction(async () => {
      const order = await ApiOrder.findOneAndUpdate(
        {
          _id: orderId,
          status: { $in: ["pending", "processing"] },
          refunded: false
        },
        {
          $set: {
            status,
            processing: false,
            providerStatus: status,
            errorMessage: String(message).slice(0, 1000),
            refunded: true,
            creditDeducted: false
          }
        },
        { new: true, session }
      );

      if (!order) return;

      const refund = await ApiUser.updateOne(
        {
          apiKey: order.apiKey
        },
        {
          $inc: {
            credits: 1,
            totalUsed: -1
          }
        },
        { session }
      );

      if (refund.matchedCount !== 1) {
        throw new Error("API user missing during refund");
      }
    });
  } finally {
    await session.endSession();
  }
}

/* =================================
   MAIN PROCESS
================================= */

export async function processEliteWorks(orderId) {
  let order = await ApiOrder.findById(orderId);

  if (!order) return;

  // Prevent duplicate workers.
  order = await ApiOrder.findOneAndUpdate(
    {
      _id: orderId,
      status: "pending",
      processing: false,
      provider: "eliteworks"
    },
    {
      $set: {
        status: "processing",
        processing: true
      }
    },
    { new: true }
  );

  if (!order) return;

  try {
    // Persist idempotency key before contacting provider.
    if (!order.idempotencyKey) {
      const key = crypto.randomUUID();

      await ApiOrder.updateOne(
        { _id: orderId, processing: true },
        { $set: { idempotencyKey: key } }
      );

      order.idempotencyKey = key;
    }

    console.log("EliteWorks submitting:", orderId);

    // Reuse the same key if submission is retried.
    let check;

    if (order.providerCheckId) {
      check = await getCheck(order.providerCheckId);
    } else {
      check = await submitCheck(order);

      await ApiOrder.updateOne(
        { _id: orderId, processing: true },
        {
          $set: {
            providerCheckId: check.id,
            providerStatus: check.status
          }
        }
      );
    }

    const checkId = order.providerCheckId || check.id;

    console.log("EliteWorks check ID:", checkId);

    // Poll status.
    let completed = check.status === "completed";

    for (let i = 0; i < MAX_POLLS && !completed; i++) {
      if (check.status === "failed") {
        throw new Error(
          check.error?.message || "EliteWorks check failed"
        );
      }

      if (check.status !== "processing") {
        throw new Error(
          `Unexpected EliteWorks status: ${check.status}`
        );
      }

      await sleep(POLL_INTERVAL);

      check = await getCheck(checkId);

      await ApiOrder.updateOne(
        { _id: orderId, processing: true },
        {
          $set: {
            providerStatus: check.status,
            lastPolledAt: new Date()
          }
        }
      );

      completed = check.status === "completed";
    }

    if (!completed) {
      // Do not automatically refund an ambiguous timeout.
      // Provider may still complete the job.
      await ApiOrder.updateOne(
        {
          _id: orderId,
          processing: true
        },
        {
          $set: {
            status: "timeout",
            processing: false,
            providerStatus: check.status,
            errorMessage: "Polling limit reached; reconciliation required"
          }
        }
      );

      return;
    }

    const finalCheck = await getCheck(checkId);

    const reports = finalCheck.reports || {};

    let aiData = null;
    let similarityData = null;

    if (reports.ai) {
      const buffer = await downloadReport(checkId, "ai");

      const filename = `${orderId}-ai.pdf`;
      const storedName = await uploadToPinata(buffer, filename);

      aiData = {
        filename,
        storedName,
        percentage: Number(finalCheck.ai)
      };
    }

    if (reports.similarity) {
      const buffer = await downloadReport(checkId, "similarity");

      const filename = `${orderId}-similarity.pdf`;
      const storedName = await uploadToPinata(buffer, filename);

      similarityData = {
        filename,
        storedName,
        percentage: Number(finalCheck.similarity)
      };
    }

    // Atomic completion: only one worker can complete the order.
    const result = await ApiOrder.updateOne(
      {
        _id: orderId,
        status: "processing",
        processing: true,
        creditDeducted: true
      },
      {
        $set: {
          status: "completed",
          processing: false,
          providerStatus: "completed",
          completedAt: new Date(),
          aiReport: aiData,
          plagReport: similarityData
        }
      }
    );

    if (result.modifiedCount !== 1) {
      throw new Error("Order changed before completion");
    }

    console.log("EliteWorks completed:", orderId);

  } catch (error) {
    console.error(
      "EliteWorks processing error:",
      orderId,
      error.message
    );

    // Submission/network errors can be ambiguous.
    // Do not refund automatically unless provider confirms failure.
    const current = await ApiOrder.findById(orderId);

    if (current?.providerStatus === "failed") {
      await failOrder(orderId, error.message, "failed");
    } else {
      await ApiOrder.updateOne(
        {
          _id: orderId,
          status: "processing",
          processing: true
        },
        {
          $set: {
            processing: false,
            status: "timeout",
            errorMessage: error.message
          }
        }
      );
    }
  }
}
