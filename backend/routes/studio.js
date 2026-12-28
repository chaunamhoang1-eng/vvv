import express from "express";
import Order from "../models/Order.js";
import {
  getDocument,
  OPS
} from "pdfjs-dist/legacy/build/pdf.mjs";

const router = express.Router();

/* =========================================================
   1. ORDER ACCESS
========================================================= */

function isCompleted(order) {
  return [
    "completed",
    "complete",
    "success",
    "finished"
  ].includes(
    String(order?.status || "").toLowerCase()
  );
}

function canAccess(order, user) {
  if (
    !order ||
    order.source === "api" ||
    !user?.uid
  ) {
    return false;
  }

  if (
    order.firebaseUid &&
    order.firebaseUid === user.uid
  ) {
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

    const allowed = ALLOWED_FILE_HOSTS.some(
      host =>
        url.hostname === host ||
        url.hostname.endsWith(`.${host}`)
    );

    return (
      url.protocol === "https:" &&
      allowed
    )
      ? url
      : null;
  } catch {
    return null;
  }
}

async function findOwnedOrder(req, res) {
  const order = await Order.findById(
    req.params.orderId
  ).lean();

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
      message:
        "This report is not ready for Studio yet."
    });

    return null;
  }

  return order;
}

/* =========================================================
   2. SECURE FILE DOWNLOAD
========================================================= */

async function fetchStoredFile(value) {
  const url = approvedUrl(value);

  if (!url) {
    throw new Error(
      "Stored file URL is not supported."
    );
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

  return Buffer.from(
    await response.arrayBuffer()
  );
}

/* =========================================================
   3. PDF COLOUR DETECTION
========================================================= */

function parsePdfColor(color) {
  if (!color) return null;

  if (typeof color === "string") {
    const hex = color.match(
      /^#?([0-9a-f]{6})$/i
    );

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
      return values.map(
        value => value / 255
      );
    }

    return values;
  }

  return null;
}

function isBlueColor(color) {
  const parsed = parsePdfColor(color);

  if (!parsed) return false;

  const [r, g, b] = parsed;

  return (
    b > 0.55 &&
    g > 0.45 &&
    b > r * 1.15 &&
    g > r * 1.10 &&
    Math.max(r, g, b) -
      Math.min(r, g, b) > 0.12
  );
}

/* =========================================================
   4. PDF MATRIX HELPERS
========================================================= */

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

function transformPdfPoint(x, y, matrix) {
  return {
    x:
      matrix[0] * x +
      matrix[2] * y +
      matrix[4],

    y:
      matrix[1] * x +
      matrix[3] * y +
      matrix[5]
  };
}

function rectangleFromPoints(points) {
  if (!points || points.length < 2) {
    return null;
  }

  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);

  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const bottom = Math.min(...ys);
  const top = Math.max(...ys);

  const width = right - left;
  const height = top - bottom;

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 2 ||
    height < 1
  ) {
    return null;
  }

  return {
    x: left,
    y: bottom,
    width,
    height
  };
}

/* =========================================================
   5. PDF FILL COLOUR
========================================================= */

function getFillColor(fn, args) {
  if (
    fn === OPS.setFillRGBColor ||
    fn === OPS.setFillColor
  ) {
    if (typeof args[0] === "string") {
      return args[0];
    }

    if (
      Array.isArray(args[0]) ||
      ArrayBuffer.isView(args[0])
    ) {
      return args[0];
    }

    if (args.length >= 3) {
      return args.slice(0, 3);
    }
  }

  return null;
}

/* =========================================================
   6. DETECT BLUE PDF RECTANGLES

   Supports:
   - rectangle paths
   - moveTo / lineTo paths
   - curve paths
   - PDF transformations
   - graphics save / restore
========================================================= */

function rectanglesFromOperatorList(operatorList) {
  const rectangles = [];

  const fnArray = operatorList.fnArray || [];
  const argsArray = operatorList.argsArray || [];

  let fillColor = null;

  let matrix = [
    1, 0,
    0, 1,
    0, 0
  ];

  const matrixStack = [];

  let pendingPoints = [];

  for (
    let i = 0;
    i < fnArray.length;
    i++
  ) {
    const fn = fnArray[i];
    const args = argsArray[i] || [];

    /* SAVE GRAPHICS STATE */

    if (fn === OPS.save) {
      matrixStack.push({
        matrix: [...matrix],
        fillColor
      });

      continue;
    }

    /* RESTORE GRAPHICS STATE */

    if (fn === OPS.restore) {
      const previous = matrixStack.pop();

      if (previous) {
        matrix = previous.matrix;
        fillColor = previous.fillColor;
      }

      continue;
    }

    /* TRANSFORMATION */

    if (
      fn === OPS.transform &&
      args.length >= 6
    ) {
      const nextMatrix = args
        .slice(0, 6)
        .map(Number);

      if (
        nextMatrix.every(Number.isFinite)
      ) {
        matrix = multiplyPdfMatrices(
          matrix,
          nextMatrix
        );
      }

      continue;
    }

    /* FILL COLOUR */

    if (
      fn === OPS.setFillRGBColor ||
      fn === OPS.setFillColor
    ) {
      fillColor = getFillColor(fn, args);
      continue;
    }

    /* CONSTRUCT PATH */

    if (fn === OPS.constructPath) {
      const operations = args[0];
      const coordinates = args[1];

      pendingPoints = [];

      if (
        !operations ||
        !coordinates
      ) {
        continue;
      }

      const values = Array.from(coordinates);

      let offset = 0;

      function addPoint(x, y) {
        if (
          !Number.isFinite(x) ||
          !Number.isFinite(y)
        ) {
          return;
        }

        pendingPoints.push(
          transformPdfPoint(
            x,
            y,
            matrix
          )
        );
      }

      for (const operation of operations) {

        /* RECTANGLE */

        if (operation === OPS.rectangle) {
          const x = Number(values[offset]);
          const y = Number(values[offset + 1]);
          const width = Number(values[offset + 2]);
          const height = Number(values[offset + 3]);

          addPoint(x, y);
          addPoint(x + width, y);
          addPoint(x + width, y + height);
          addPoint(x, y + height);

          offset += 4;
          continue;
        }

        /* MOVE TO */

        if (operation === OPS.moveTo) {
          addPoint(
            Number(values[offset]),
            Number(values[offset + 1])
          );

          offset += 2;
          continue;
        }

        /* LINE TO */

        if (operation === OPS.lineTo) {
          addPoint(
            Number(values[offset]),
            Number(values[offset + 1])
          );

          offset += 2;
          continue;
        }

        /* CURVE TO */

        if (operation === OPS.curveTo) {
          for (let j = 0; j < 6; j += 2) {
            addPoint(
              Number(values[offset + j]),
              Number(values[offset + j + 1])
            );
          }

          offset += 6;
          continue;
        }

        /* CURVE TO 2 / CURVE TO 3 */

        if (
          operation === OPS.curveTo2 ||
          operation === OPS.curveTo3
        ) {
          for (let j = 0; j < 4; j += 2) {
            addPoint(
              Number(values[offset + j]),
              Number(values[offset + j + 1])
            );
          }

          offset += 4;
          continue;
        }
      }

      continue;
    }

    /* FILL PATH */

    const isFillOperation =
      fn === OPS.fill ||
      fn === OPS.eoFill ||
      fn === OPS.fillStroke ||
      fn === OPS.eoFillStroke;

    if (isFillOperation) {
      if (
        isBlueColor(fillColor) &&
        pendingPoints.length >= 2
      ) {
        const rectangle =
          rectangleFromPoints(
            pendingPoints
          );

        if (rectangle) {
          rectangles.push(rectangle);
        }
      }

      pendingPoints = [];
      continue;
    }

    /* RESET PATH */

    if (
      fn === OPS.endPath ||
      fn === OPS.stroke ||
      fn === OPS.closePath
    ) {
      pendingPoints = [];
    }
  }

  return rectangles;
}

/* =========================================================
   7. PDF TEXT COORDINATES
========================================================= */

function textItemBounds(item) {
  const transform = item.transform;

  if (
    !transform ||
    transform.length < 6
  ) {
    return null;
  }

  const x = transform[4];
  const y = transform[5];

  const height = Math.abs(
    item.height ||
    transform[3] ||
    10
  );

  const width = Math.abs(
    item.width || 0
  );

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
    top: y,
    bottom: y - height,
    width,
    height
  };
}

function intersects(a, b) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/* =========================================================
   8. EXTRACT HIGHLIGHTED TEXT
========================================================= */

function extractHighlightedText(
  textContent,
  rectangles
) {
  const matches = [];

  for (
    const item of textContent.items || []
  ) {
    if (
      !item.str ||
      !item.str.trim()
    ) {
      continue;
    }

    const bounds = textItemBounds(item);

    if (!bounds) continue;

    const matched = rectangles.some(
      rectangle =>
        intersects(bounds, rectangle)
    );

    if (matched) {
      matches.push({
        text: item.str,
        x: bounds.x,
        y: bounds.y,
        top: bounds.top,
        bottom: bounds.bottom,
        width: bounds.width,
        height: bounds.height
      });
    }
  }

  return matches;
}

/* =========================================================
   9. BUILD PDF TEXT LINES
========================================================= */

function buildPdfLines(textContent) {
  const items = [];

  for (
    const item of textContent.items || []
  ) {
    if (
      !item.str ||
      !item.str.trim()
    ) {
      continue;
    }

    const bounds = textItemBounds(item);

    if (!bounds) continue;

    items.push({
      text: item.str,
      x: bounds.x,
      y: bounds.y,
      top: bounds.top,
      bottom: bounds.bottom,
      width: bounds.width,
      height: bounds.height
    });
  }

  items.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3) {
      return b.y - a.y;
    }

    return a.x - b.x;
  });

  const lines = [];

  for (const item of items) {
    let line = lines.find(
      candidate =>
        Math.abs(candidate.y - item.y) <= 3
    );

    if (!line) {
      line = {
        y: item.y,
        top: item.top,
        bottom: item.bottom,
        items: []
      };

      lines.push(line);
    }

    line.items.push(item);

    line.top = Math.max(
      line.top,
      item.top
    );

    line.bottom = Math.min(
      line.bottom,
      item.bottom
    );
  }

  for (const line of lines) {
    line.items.sort(
      (a, b) => a.x - b.x
    );

    line.text = line.items
      .map(item => item.text)
      .join("")
      .replace(/\s+/g, " ")
      .trim();

    line.left = Math.min(
      ...line.items.map(item => item.x)
    );

    line.right = Math.max(
      ...line.items.map(
        item => item.x + item.width
      )
    );
  }

  lines.sort(
    (a, b) => b.y - a.y
  );

  return lines.filter(
    line => line.text.length > 0
  );
}

/* =========================================================
   10. BUILD PARAGRAPHS
========================================================= */

function buildPdfParagraphs(textContent) {
  const lines = buildPdfLines(textContent);

  if (!lines.length) return [];

  const paragraphs = [];

  let current = [];

  function saveParagraph() {
    if (!current.length) return;

    const text = current
      .map(line => line.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (text) {
      paragraphs.push({
        text,

        top: Math.max(
          ...current.map(line => line.top)
        ),

        bottom: Math.min(
          ...current.map(line => line.bottom)
        ),

        left: Math.min(
          ...current.map(line => line.left)
        ),

        right: Math.max(
          ...current.map(line => line.right)
        ),

        lines: current.length
      });
    }

    current = [];
  }

  for (const line of lines) {
    if (!current.length) {
      current.push(line);
      continue;
    }

    const previous =
      current[current.length - 1];

    const verticalGap =
      previous.y - line.y;

    const previousHeight =
      Math.max(
        1,
        previous.top - previous.bottom
      );

    const lineHeight =
      Math.max(
        1,
        line.top - line.bottom
      );

    const typicalHeight =
      Math.max(
        previousHeight,
        lineHeight
      );

    const paragraphBreak =
      verticalGap > typicalHeight * 1.85 ||
      verticalGap > 24;

    if (paragraphBreak) {
      saveParagraph();
    }

    current.push(line);
  }

  saveParagraph();

  return paragraphs;
}

/* =========================================================
   11. GET PARAGRAPH CONTEXT
========================================================= */

function getParagraphContext(
  highlightedItems,
  paragraphs
) {
  if (
    !highlightedItems.length ||
    !paragraphs.length
  ) {
    return {
      context: "",
      contextParagraphs: []
    };
  }

  const selectionTop = Math.max(
    ...highlightedItems.map(
      item => item.top
    )
  );

  const selectionBottom = Math.min(
    ...highlightedItems.map(
      item => item.bottom
    )
  );

  const selectionLeft = Math.min(
    ...highlightedItems.map(
      item => item.x
    )
  );

  const selectionRight = Math.max(
    ...highlightedItems.map(
      item => item.x + item.width
    )
  );

  const selectedParagraphs =
    paragraphs.filter(paragraph => {
      const verticalOverlap =
        paragraph.bottom <= selectionTop + 4 &&
        paragraph.top >= selectionBottom - 4;

      const horizontalOverlap =
        paragraph.left < selectionRight + 8 &&
        paragraph.right > selectionLeft - 8;

      return (
        verticalOverlap &&
        horizontalOverlap
      );
    });

  const contextParagraphs =
    selectedParagraphs.map(
      paragraph => paragraph.text
    );

  return {
    context: contextParagraphs.join("\n\n"),
    contextParagraphs
  };
}

/* =========================================================
   12. GROUP HIGHLIGHTED ITEMS
========================================================= */

function groupHighlightedItems(
  items,
  pageNumber,
  paragraphs = []
) {
  if (!items.length) return [];

  const sorted = [...items].sort(
    (a, b) => {
      if (Math.abs(a.y - b.y) > 3) {
        return b.y - a.y;
      }

      return a.x - b.x;
    }
  );

  const passages = [];

  let current = [];
  let previousY = null;

  function savePassage() {
    if (!current.length) return;

    const text = current
      .map(item => item.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (text.length >= 20) {
      const contextData =
        getParagraphContext(
          current,
          paragraphs
        );

      passages.push({
        page: pageNumber,

        // Only selected highlighted text.
        text,

        // Context is separate from replacement text.
        context: contextData.context,

        contextParagraphs:
          contextData.contextParagraphs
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
   13. MAIN PDF HIGHLIGHT DETECTOR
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

    // Turnitin cover and overview are skipped.
    // Assignment content starts on page 3.
    for (
      let pageNumber = 3;
      pageNumber <= pdf.numPages;
      pageNumber++
    ) {
      const page = await pdf.getPage(
        pageNumber
      );

      const [
        operatorList,
        textContent
      ] = await Promise.all([
        page.getOperatorList(),
        page.getTextContent()
      ]);

      const rectangles =
        rectanglesFromOperatorList(
          operatorList
        );

      console.log(
        `[Studio] Page ${pageNumber}: ` +
        `${rectangles.length} blue rectangles`
      );

      if (!rectangles.length) {
        diagnostics.push({
          page: pageNumber,
          blueRectangles: 0,
          highlightedItems: 0,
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

      const pageParagraphs =
        buildPdfParagraphs(textContent);

      const pagePassages =
        groupHighlightedItems(
          highlightedItems,
          pageNumber,
          pageParagraphs
        );

      diagnostics.push({
        page: pageNumber,
        blueRectangles: rectangles.length,
        highlightedItems:
          highlightedItems.length,
        paragraphs: pageParagraphs.length,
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
    const normalizedText = passage.text
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

    const key =
      `${passage.page}:${normalizedText}`;

    if (
      !normalizedText ||
      seen.has(key)
    ) {
      continue;
    }

    seen.add(key);
    unique.push(passage);
  }

  console.log(
    `[Studio] Detection complete: ${unique.length} passages`,
    diagnostics
  );

  return {
    passages: unique,
    diagnostics
  };
}

/* =========================================================
   14. STUDIO METADATA
========================================================= */

router.get(
  "/:orderId",
  async (req, res) => {
    try {
      const order = await findOwnedOrder(
        req,
        res
      );

      if (!order) return;

      res.set(
        "Cache-Control",
        "private, no-store"
      );

      return res.json({
        orderId: String(order._id),

        filename:
          order.filename ||
          "Original document.docx",

        aiReportFilename:
          order.aiReport.filename ||
          "AI report.pdf",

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
          Boolean(
            order.plagReport?.storedName
          )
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
  }
);

/* =========================================================
   15. DETECT HIGHLIGHTS API
========================================================= */

router.post(
  "/:orderId/detect-highlights",
  async (req, res) => {
    try {
      const order = await findOwnedOrder(
        req,
        res
      );

      if (!order) return;

      console.log(
        `[Studio] Detecting highlights for ${order._id}`
      );

      const pdfBuffer = await fetchStoredFile(
        order.aiReport.storedName
      );

      const result =
        await detectPdfHighlights(pdfBuffer);

      console.log(
        `[Studio] Detection complete: ` +
        `${result.passages.length} passages`
      );

      res.set(
        "Cache-Control",
        "private, no-store"
      );

      return res.json({
        success: true,

        orderId: String(order._id),

        totalPassages:
          result.passages.length,

        passages: result.passages,

        diagnostics: result.diagnostics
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
   16. DOCUMENT / AI REPORT PROXY
========================================================= */

async function proxyFile(
  req,
  res,
  field
) {
  try {
    const order = await findOwnedOrder(
      req,
      res
    );

    if (!order) return;

    const storedUrl =
      field === "document"
        ? order.fileURL
        : order.aiReport?.storedName;

    if (!storedUrl) {
      return res.status(404).json({
        message: "File not found."
      });
    }

    const buffer = await fetchStoredFile(
      storedUrl
    );

    const filename =
      field === "document"
        ? (
            order.filename ||
            "original-document.docx"
          )
        : (
            order.aiReport.filename ||
            "ai-report.pdf"
          );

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

router.get(
  "/:orderId/document",
  (req, res) =>
    proxyFile(req, res, "document")
);

router.get(
  "/:orderId/ai-report",
  (req, res) =>
    proxyFile(req, res, "report")
);

/* =========================================================
   17. EXPORT ROUTER
========================================================= */

export default router;
