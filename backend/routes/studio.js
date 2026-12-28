import express from "express";
import { Readable } from "node:stream";
import Order from "../models/Order.js";

const router = express.Router();

function isCompleted(order) {
  return ["completed", "complete", "success", "finished"].includes(
    String(order?.status || "").toLowerCase()
  );
}

function canAccess(order, user) {
  if (!order || order.source === "api") return false;
  if (order.firebaseUid && order.firebaseUid === user.uid) return true;
  return Boolean(
    !order.firebaseUid && user.email &&
    String(order.email || "").toLowerCase() === user.email.toLowerCase()
  );
}

// Only proxy files from known upload/storage hosts. The browser never supplies a URL.
const ALLOWED_FILE_HOSTS = [
  "utfs.io",
  "ufs.sh",
  "uploadthing.com",
  "gateway.pinata.cloud",
  "ipfs.io"
];

function approvedUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ALLOWED_FILE_HOSTS.some(
      host => url.hostname === host || url.hostname.endsWith(`.${host}`)
    ) ? url : null;
  } catch {
    return null;
  }
}

async function findOwnedOrder(req, res) {
  const order = await Order.findById(req.params.orderId).lean();
  if (!canAccess(order, req.firebaseUser)) {
    res.status(404).json({ message: "Report not found." });
    return null;
  }
  if (!isCompleted(order) || !order.fileURL || !order.aiReport?.storedName) {
    res.status(409).json({ message: "This report is not ready for Studio yet." });
    return null;
  }
  return order;
}

router.get("/:orderId", async (req, res) => {
  try {
    const order = await findOwnedOrder(req, res);
    if (!order) return;

    res.set("Cache-Control", "private, no-store");
    return res.json({
      orderId: String(order._id),
      filename: order.filename || "Original document.docx",
      aiReportFilename: order.aiReport.filename || "AI report.pdf",
      status: order.status,
      aiScore: order.aiReport.percentage ?? order.ai ?? null,
      similarityScore: order.plagReport?.percentage ?? order.similarity ?? null,
      documentUrl: `/api/studio/${order._id}/document`,
      reportUrl: `/api/studio/${order._id}/ai-report`,
      similarityReportAvailable: Boolean(order.plagReport?.storedName)
    });
  } catch (error) {
    console.error("Studio metadata error:", error);
    return res.status(500).json({ message: "Unable to load this report." });
  }
});

async function proxyFile(req, res, field) {
  try {
    const order = await findOwnedOrder(req, res);
    if (!order) return;

    const storedUrl = field === "document"
      ? order.fileURL
      : order.aiReport?.storedName;
    const url = approvedUrl(storedUrl);
    if (!url) return res.status(502).json({ message: "Stored file URL is not supported." });

    const upstream = await fetch(url, { redirect: "follow" });
    if (!upstream.ok || !upstream.body) {
      return res.status(502).json({ message: "Unable to retrieve the stored file." });
    }

    // Re-check the final redirect destination before forwarding its content.
    if (!approvedUrl(upstream.url)) {
      await upstream.body.cancel();
      return res.status(502).json({ message: "File provider redirect was not allowed." });
    }

    const filename = field === "document"
      ? (order.filename || "original-document.docx")
      : (order.aiReport.filename || "ai-report.pdf");
    const contentType = field === "document"
      ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      : "application/pdf";

    res.set({
      "Content-Type": contentType,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });
    if (upstream.headers.get("content-length")) {
      res.set("Content-Length", upstream.headers.get("content-length"));
    }
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (error) {
    console.error(`Studio ${field} proxy error:`, error);
    if (!res.headersSent) res.status(500).json({ message: "Unable to retrieve this file." });
  }
}

router.get("/:orderId/document", (req, res) => proxyFile(req, res, "document"));
router.get("/:orderId/ai-report", (req, res) => proxyFile(req, res, "report"));

export default router;
