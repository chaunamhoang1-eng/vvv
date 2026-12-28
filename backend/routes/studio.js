import express from "express";
import Order from "../models/Order.js";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

const router = express.Router();

/* =========================================================
   ORDER ACCESS
========================================================= */

function isCompleted(order) {
  return ["completed", "complete", "success", "finished"].includes(
    String(order?.status || "").toLowerCase()
  );
}

function canAccess(order, user) {
  if (!order || order.source === "api" || !user?.uid) {
    return false;
  }

  if (order.firebaseUid && order.firebaseUid === user.uid) {
    return true;
  }

  return Boolean(
    !order.firebaseUid &&
    user.email &&
    String(order.email || "").toLowerCase() ===
      user.email.toLowerCase()
  );
}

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

    return url.protocol === "https:" &&
      ALLOWED_FILE_HOSTS.some(
        host =>
          url.hostname === host ||
          url.hostname.endsWith(`.${host}`)
      )
      ? url
      : null;
  } catch {
    return null;
  }
}

async function findOwnedOrder(req, res) {
  const order = await Order.findById(req.params.orderId).lean();

  if (!canAccess(order, req.firebaseUser)) {
    res.status(404).json({
      message: "Report not found."
    });

    return null;
  }

  if (
    !isCompleted(order) ||
    !order.fileURL ||
    !order.aiReport?.storedName
  ) {
    res.status(409).json({
      message: "This report is not ready for Studio yet."
    });

    return null;
  }

  return order;
}

/* =========================================================
   SECURE FILE DOWNLOAD
========================================================= */

async function fetchStoredFile(value) {
  const url = approvedUrl(value);

  if (!url) {
    throw new Error("Stored file URL is not supported.");
  }

  const response = await fetch(url, {
    redirect: "follow"
  });

  if (!response.ok || !response.body) {
    throw new Error(
      `Unable to retrieve stored file. HTTP ${response.status}`
    );
  }

  if (!approvedUrl(response.url)) {
    await response.body.cancel();

    throw new Error(
      "File provider redirect was not allowed."
    );
  }

  return Buffer.from(await response.arrayBuffer());
}

/* =========================================================
   PDF COLOUR DETECTION
========================================================= */

function parsePdfColor(color) {
  if (!color) return null;

  // PDF.js may return a CSS colour string.
  if (typeof color === "string") {
    const hex = color.match(/^#?([0-9a-f]{6})$/i);

    if (hex) {
      const value = hex[1];

      return [
        parseInt(value.slice(0, 2), 16) / 255,
        parseInt(value.slice(2, 4), 16) / 255,
        parseInt(value.slice(4, 6), 16) / 255
      ];
    }

    const rgb = color.match(
      /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/
    );

    if (rgb) {
      return [
        Number(rgb[1]) / 255,
        Number(rgb[2]) / 255,
        Number(rgb[3]) / 255
      ];
    }

    return null;
  }

  if (
    Array.isArray(color) ||
    ArrayBuffer.isView(color)
  ) {
    const values = Array.from(color)
      .slice(0, 3)
      .map(Number);

    if (
      values.length < 3 ||
      !values.every(Number.isFinite)
    ) {
      return null;
    }

    if (Math.max(...values) > 1) {
      return values.map(value => value / 255);
    }

    return values;
  }

  return null;
}

function isBlueColor(color) {
  const parsed = parsePdfColor(color);
  if (!parsed) return false;

  const [r, g, b] = parsed;

  // Measured Turnitin report highlight: RGB(82, 198, 218) / #52C6DA.
  return (
    r >= 0.20 && r <= 0.45 &&
    g >= 0.65 && g <= 0.88 &&
    b >= 0.72 && b <= 0.95 &&
    b > r * 1.35 &&
    g > r * 1.25
  );
}

/* =========================================================
   PDF PATH / RECTANGLE DETECTION
========================================================= */

function rectangleFromPath(values) {
  if (!values || values.length < 4) {
    return null;
  }

  const [x, y, width, height] = values;

  if (
    ![x, y, width, height].every(Number.isFinite)
  ) {
    return null;
  }

  if (
    Math.abs(width) < 1 ||
    Math.abs(height) < 1
  ) {
    return null;
  }

  return {
    x: Math.min(x, x + width),
    y: Math.min(y, y + height),
    width: Math.abs(width),
    height: Math.abs(height)
  };
}

function getFillColor(fn, args) {
  // PDF.js often passes a single CSS string such as "#52c6da".
  if (fn === OPS.setFillRGBColor || fn === OPS.setFillColor) {
    if (args.length === 1) return parsePdfColor(args[0]);
    if (args.length >= 3) return parsePdfColor(args.slice(0, 3));
  }

  return null;
}

function multiplyPdfMatrices(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5]
  ];
}

function transformPdfPoint(matrix, x, y) {
  return {
    x: matrix[0] * x + matrix[2] * y + matrix[4],
    y: matrix[1] * x + matrix[3] * y + matrix[5]
  };
}

function rectangleFromPoints(points) {
  if (points.length < 4) return null;

  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);

  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const width = maxX - minX;
  const height = maxY - minY;

  if (width < 1 || height < 1) return null;

  // Confirm this is approximately a rectangular path.
  const corners = new Set(
    points.map(p =>
      `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`
    )
  );

  if (corners.size !== 4) return null;

  const tolerance = 1.5;

  const isRectangle = points.every(p =>
    (
      Math.abs(p.x - minX) < tolerance ||
      Math.abs(p.x - maxX) < tolerance
    ) &&
    (
      Math.abs(p.y - minY) < tolerance ||
      Math.abs(p.y - maxY) < tolerance
    )
  );

  if (!isRectangle) return null;

  return {
    x: minX,
    y: minY,
    width,
    height
  };
}

function rectanglesFromOperatorList(operatorList) {
  const rectangles = [];

  const fnArray = operatorList.fnArray || [];
  const argsArray = operatorList.argsArray || [];

  let fillColor = null;

  let matrix = [1, 0, 0, 1, 0, 0];
  const matrixStack = [];

  let pendingPaths = [];

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] || [];

    // Save and restore PDF graphics state.
    if (fn === OPS.save) {
      matrixStack.push([...matrix]);
      continue;
    }

    if (fn === OPS.restore) {
      if (matrixStack.length) {
        matrix = matrixStack.pop();
      }
      continue;
    }

    // Track PDF transformation matrices.
    if (fn === OPS.transform) {
      if (args.length >= 6) {
        matrix = multiplyPdfMatrices(
          matrix,
          Array.from(args).slice(0, 6)
        );
      }
      continue;
    }

    // Track fill colour.
    if (
      fn === OPS.setFillRGBColor ||
      fn === OPS.setFillColor
    ) {
      fillColor = getFillColor(fn, args);
      continue;
    }

    if (fn === OPS.constructPath) {
      const operations = args[0];
      const coordinates = args[1];

      pendingPaths = [];

      if (!operations || !coordinates) continue;

      let offset = 0;
      let points = [];

      const savePath = () => {
        if (points.length >= 4) {
          pendingPaths.push(points);
        }
        points = [];
      };

      for (const operation of operations) {
        if (operation === OPS.moveTo) {
          if (points.length) savePath();

          const point = transformPdfPoint(
            matrix,
            coordinates[offset],
            coordinates[offset + 1]
          );

          points.push(point);
          offset += 2;
        } else if (operation === OPS.lineTo) {
          const point = transformPdfPoint(
            matrix,
            coordinates[offset],
            coordinates[offset + 1]
          );

          points.push(point);
          offset += 2;
        } else if (operation === OPS.rectangle) {
          if (points.length) savePath();

          const x = coordinates[offset];
          const y = coordinates[offset + 1];
          const w = coordinates[offset + 2];
          const h = coordinates[offset + 3];

          pendingPaths.push([
            transformPdfPoint(matrix, x, y),
            transformPdfPoint(matrix, x, y + h),
            transformPdfPoint(matrix, x + w, y + h),
            transformPdfPoint(matrix, x + w, y)
          ]);

          offset += 4;
        } else if (operation === OPS.curveTo) {
          offset += 6;
        } else if (
          operation === OPS.curveTo2 ||
          operation === OPS.curveTo3
        ) {
          offset += 4;
        } else if (operation === OPS.closePath) {
          savePath();
        }
      }

      if (points.length) savePath();

      continue;
    }

    // Check filled paths.
    const isFillOperation =
      fn === OPS.fill ||
      fn === OPS.eoFill ||
      fn === OPS.fillStroke ||
      fn === OPS.eoFillStroke;

    if (isFillOperation) {
      if (isBlueColor(fillColor)) {
        for (const path of pendingPaths) {
          const rectangle = rectangleFromPoints(path);

          if (rectangle) {
            rectangles.push(rectangle);
          }
        }
      }

      pendingPaths = [];
      continue;
    }

    if (
      fn === OPS.endPath ||
      fn === OPS.stroke ||
      fn === OPS.closePath
    ) {
      pendingPaths = [];
    }
  }

  return rectangles;
}


/* =========================================================
   PDF TEXT COORDINATES
========================================================= */

function textItemBounds(item) {
  const transform = item.transform;

  if (!transform || transform.length < 6) {
    return null;
  }

  const x = transform[4];
  const y = transform[5];

  const height = Math.abs(
    item.height || transform[3] || 10
  );

  const width = Math.abs(item.width || 0);

  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !width ||
    !height
  ) {
    return null;
  }

  return {
    x,
    y: y - height,
    width,
    height
  };
}

function intersects(a, b) {
  const overlapX =
    Math.min(a.x + a.width, b.x + b.width) -
    Math.max(a.x, b.x);

  const overlapY =
    Math.min(a.y + a.height, b.y + b.height) -
    Math.max(a.y, b.y);

  if (overlapX <= 0 || overlapY <= 0) {
    return false;
  }

  const overlapArea = overlapX * overlapY;
  const itemArea = Math.max(1, a.width * a.height);

  return overlapArea / itemArea >= 0.18;
}

/* =========================================================
   EXTRACT TEXT INSIDE BLUE REGIONS
========================================================= */

function extractHighlightedText(textContent, rectangles) {
  const matches = [];

  for (const item of textContent.items || []) {
    if (!item.str || !item.str.trim()) {
      continue;
    }

    const bounds = textItemBounds(item);

    if (!bounds) continue;

    const matched = rectangles.some(rect =>
      intersects(bounds, rect)
    );

    if (matched) {
      matches.push({
        text: item.str.trim(),
        y: bounds.y,
        x: bounds.x
      });
    }
  }

  matches.sort((a, b) => {
    const vertical = b.y - a.y;

    return Math.abs(vertical) > 3
      ? vertical
      : a.x - b.x;
  });

  return matches;
}

/* =========================================================
   GROUP TEXT INTO PASSAGES
========================================================= */

function groupHighlightedItems(items, pageNumber) {
  if (!items.length) return [];

  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3) {
      return b.y - a.y;
    }

    return a.x - b.x;
  });

  const passages = [];

  let current = [];
  let previousY = null;

  function savePassage() {
    const text = current
      .map(item => item.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (text.length >= 20) {
      passages.push({
        page: pageNumber,
        text
      });
    }

    current = [];
  }

  for (const item of sorted) {
    if (
      previousY !== null &&
      Math.abs(item.y - previousY) > 22
    ) {
      savePassage();
    }

    current.push(item);
    previousY = item.y;
  }

  savePassage();

  return passages;
}

/* =========================================================
   MAIN PDF DETECTOR
========================================================= */

async function detectPdfHighlights(pdfBuffer) {
  const loadingTask = getDocument({
    data: new Uint8Array(pdfBuffer),
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true
  });

  const pdf = await loadingTask.promise;

  const passages = [];
  const diagnostics = [];

  try {
    console.log(
      `[Studio] PDF pages: ${pdf.numPages}`
    );

    // Skip the Turnitin cover and overview pages.
    for (
      let pageNumber = 3;
      pageNumber <= pdf.numPages;
      pageNumber++
    ) {
      const page = await pdf.getPage(pageNumber);

      const [operatorList, textContent] =
        await Promise.all([
          page.getOperatorList(),
          page.getTextContent()
        ]);

      const rectangles =
        rectanglesFromOperatorList(operatorList);

      console.log(
        `[Studio] Page ${pageNumber}: ` +
        `${rectangles.length} blue rectangles`
      );

      if (!rectangles.length) {
        diagnostics.push({
          page: pageNumber,
          blueRectangles: 0,
          highlightedTextItems: 0,
          passages: 0
        });

        continue;
      }

      const highlightedItems =
        extractHighlightedText(
          textContent,
          rectangles
        );

      console.log(
        `[Studio] Page ${pageNumber}: ` +
        `${highlightedItems.length} highlighted text items`
      );

      const pagePassages =
        groupHighlightedItems(
          highlightedItems,
          pageNumber
        );

      diagnostics.push({
        page: pageNumber,
        blueRectangles: rectangles.length,
        highlightedTextItems: highlightedItems.length,
        passages: pagePassages.length
      });

      passages.push(...pagePassages);
    }
  } finally {
    await pdf.destroy();
  }

  /* REMOVE DUPLICATES */

  const unique = [];
  const seen = new Set();

  for (const passage of passages) {
    const key = passage.text
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

    if (!key || seen.has(key)) {
      continue;
    }

    seen.add(key);
    unique.push(passage);
  }

  return {
    passages: unique,
    diagnostics
  };
}

/* =========================================================
   STUDIO METADATA
========================================================= */

router.get("/:orderId", async (req, res) => {
  try {
    const order = await findOwnedOrder(req, res);

    if (!order) return;

    res.set("Cache-Control", "private, no-store");

    return res.json({
      orderId: String(order._id),

      filename:
        order.filename || "Original document.docx",

      aiReportFilename:
        order.aiReport.filename || "AI report.pdf",

      status: order.status,

      aiScore:
        order.aiReport.percentage ??
        order.ai ??
        null,

      similarityScore:
        order.plagReport?.percentage ??
        order.similarity ??
        null,

      documentUrl:
        `/api/studio/${order._id}/document`,

      reportUrl:
        `/api/studio/${order._id}/ai-report`,

      similarityReportAvailable:
        Boolean(order.plagReport?.storedName)
    });
  } catch (error) {
    console.error(
      "Studio metadata error:",
      error
    );

    return res.status(500).json({
      message: "Unable to load this report."
    });
  }
});

/* =========================================================
   DETECT HIGHLIGHTS
========================================================= */

router.post(
  "/:orderId/detect-highlights",
  async (req, res) => {
    try {
      const order = await findOwnedOrder(req, res);

      if (!order) return;

      console.log(
        `[Studio] Detecting highlights for ${order._id}`
      );

      const pdfBuffer = await fetchStoredFile(
        order.aiReport.storedName
      );

      const detection =
        await detectPdfHighlights(pdfBuffer);

      console.log(
        `[Studio] Detection complete: ${detection.passages.length} passages`,
        detection.diagnostics
      );

      res.set("Cache-Control", "private, no-store");

      return res.json({
        success: true,
        orderId: String(order._id),
        totalPassages: detection.passages.length,
        passages: detection.passages,
        diagnostics: detection.diagnostics
      });
    } catch (error) {
      console.error(
        "Studio highlight detection error:",
        error
      );

      return res.status(500).json({
        message:
          "Unable to detect highlighted passages.",

        detail:
          process.env.NODE_ENV === "development"
            ? error.message
            : undefined
      });
    }
  }
);

/* =========================================================
   DOCUMENT AND AI REPORT PROXY
========================================================= */

async function proxyFile(req, res, field) {
  try {
    const order = await findOwnedOrder(req, res);

    if (!order) return;

    const storedUrl =
      field === "document"
        ? order.fileURL
        : order.aiReport?.storedName;

    const buffer = await fetchStoredFile(storedUrl);

    const filename =
      field === "document"
        ? order.filename || "original-document.docx"
        : order.aiReport.filename || "ai-report.pdf";

    const contentType =
      field === "document"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/pdf";

    res.set({
      "Content-Type": contentType,

      "Content-Disposition":
        `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,

      "Cache-Control": "private, no-store",

      "X-Content-Type-Options": "nosniff"
    });

    return res.send(buffer);
  } catch (error) {
    console.error(
      `Studio ${field} proxy error:`,
      error
    );

    if (!res.headersSent) {
      return res.status(500).json({
        message: "Unable to retrieve this file."
      });
    }
  }
}

router.get("/:orderId/document", (req, res) =>
  proxyFile(req, res, "document")
);

router.get("/:orderId/ai-report", (req, res) =>
  proxyFile(req, res, "report")
);

export default router;
