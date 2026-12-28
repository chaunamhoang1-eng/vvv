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
   4. MATRIX HELPERS
========================================================= */

function multiplyMatrices(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5]
  ];
}

function transformPoint(matrix, x, y) {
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

function getBounds(points) {
  if (!points.length) return null;

  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);

  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys)
  };
}

/* =========================================================
   5. PDF FILL COLOUR
========================================================= */

function getFillColor(operator, args, currentColor) {
  if (operator === OPS.setFillRGBColor) {
    return parsePdfColor(args);
  }

  if (operator === OPS.setFillColor) {
    if (
      Array.isArray(args?.[0]) ||
      ArrayBuffer.isView(args?.[0])
    ) {
      return parsePdfColor(args[0]);
    }

    return parsePdfColor(args);
  }

  return currentColor;
}

/* =========================================================
   6. EXTRACT BLUE RECTANGLES FROM PDF
========================================================= */

function rectanglesFromOperatorList(operatorList) {
  const rectangles = [];

  let matrix = [
    1, 0, 0, 1, 0, 0
  ];

  let fillColor = null;

  const matrixStack = [];
  const colorStack = [];

  const fnArray = operatorList.fnArray || [];
  const argsArray = operatorList.argsArray || [];

  for (let i = 0; i < fnArray.length; i++) {
    const operation = fnArray[i];
    const args = argsArray[i] || [];

    if (operation === OPS.save) {
      matrixStack.push([...matrix]);
      colorStack.push(fillColor);
      continue;
    }

    if (operation === OPS.restore) {
      if (matrixStack.length) {
        matrix = matrixStack.pop();
      }

      if (colorStack.length) {
        fillColor = colorStack.pop();
      }

      continue;
    }

    if (operation === OPS.transform) {
      if (args.length >= 6) {
        matrix = multiplyMatrices(
          matrix,
          args.slice(0, 6)
        );
      }

      continue;
    }

    if (
      operation === OPS.setFillRGBColor ||
      operation === OPS.setFillColor
    ) {
      fillColor = getFillColor(
        operation,
        args,
        fillColor
      );

      continue;
    }

    if (operation === OPS.constructPath) {
      const pathOps = args[0] || [];
      const pathCoords = args[1] || [];

      let coordIndex = 0;
      let currentPath = [];

      const addPoint = (x, y) => {
        currentPath.push(
          transformPoint(matrix, x, y)
        );
      };

      const saveRectangle = () => {
        if (
          !isBlueColor(fillColor) ||
          currentPath.length < 4
        ) {
          currentPath = [];
          return;
        }

        const bounds = getBounds(currentPath);

        if (
          bounds &&
          bounds.right > bounds.left &&
          bounds.bottom > bounds.top
        ) {
          rectangles.push({
            ...bounds,
            color: fillColor
          });
        }

        currentPath = [];
      };

      for (const pathOperation of pathOps) {
        /*
          PDF.js constructPath uses path operation
          identifiers in its path operation array.
        */

        if (pathOperation === OPS.rectangle) {
          const x = pathCoords[coordIndex++];
          const y = pathCoords[coordIndex++];
          const width = pathCoords[coordIndex++];
          const height = pathCoords[coordIndex++];

          currentPath = [];

          addPoint(x, y);
          addPoint(x + width, y);
          addPoint(x + width, y + height);
          addPoint(x, y + height);

          saveRectangle();
          continue;
        }

        if (pathOperation === OPS.moveTo) {
          coordIndex += 2;
          currentPath = [];

          const x = pathCoords[coordIndex - 2];
          const y = pathCoords[coordIndex - 1];

          addPoint(x, y);
          continue;
        }

        if (pathOperation === OPS.lineTo) {
          const x = pathCoords[coordIndex++];
          const y = pathCoords[coordIndex++];

          addPoint(x, y);
          continue;
        }

        if (pathOperation === OPS.curveTo) {
          const x1 = pathCoords[coordIndex++];
          const y1 = pathCoords[coordIndex++];
          const x2 = pathCoords[coordIndex++];
          const y2 = pathCoords[coordIndex++];
          const x3 = pathCoords[coordIndex++];
          const y3 = pathCoords[coordIndex++];

          addPoint(x1, y1);
          addPoint(x2, y2);
          addPoint(x3, y3);
          continue;
        }

        if (
          pathOperation === OPS.curveTo2 ||
          pathOperation === OPS.curveTo3
        ) {
          const x1 = pathCoords[coordIndex++];
          const y1 = pathCoords[coordIndex++];
          const x2 = pathCoords[coordIndex++];
          const y2 = pathCoords[coordIndex++];

          addPoint(x1, y1);
          addPoint(x2, y2);
          continue;
        }

        if (
          pathOperation === OPS.closePath
        ) {
          if (currentPath.length >= 4) {
            saveRectangle();
          }

          continue;
        }
      }

      if (currentPath.length >= 4) {
        saveRectangle();
      }
    }
  }

  return rectangles;
}

/* =========================================================
   7. TEXT ITEM BOUNDS
========================================================= */

function textItemBounds(item, viewport) {
  const tx = item.transform || [];

  const x = tx[4] || 0;
  const y = tx[5] || 0;

  const fontHeight = Math.hypot(
    tx[2] || 0,
    tx[3] || 0
  ) || item.height || 10;

  const width = item.width || 0;

  const p1 = viewport.convertToViewportPoint(
    x,
    y
  );

  const p2 = viewport.convertToViewportPoint(
    x + width,
    y
  );

  const p3 = viewport.convertToViewportPoint(
    x,
    y - fontHeight
  );

  const points = [
    { x: p1[0], y: p1[1] },
    { x: p2[0], y: p2[1] },
    { x: p3[0], y: p3[1] }
  ];

  return getBounds(points);
}

function intersects(a, b) {
  if (!a || !b) return false;

  return !(
    a.right < b.left ||
    a.left > b.right ||
    a.bottom < b.top ||
    a.top > b.bottom
  );
}

/* =========================================================
   8. EXTRACT HIGHLIGHTED TEXT
========================================================= */

function extractHighlightedText(
  textContent,
  rectangles,
  viewport
) {
  const highlighted = [];

  for (
    let index = 0;
    index < textContent.items.length;
    index++
  ) {
    const item = textContent.items[index];

    if (
      !item ||
      typeof item.str !== "string" ||
      !item.str.trim()
    ) {
      continue;
    }

    const bounds = textItemBounds(
      item,
      viewport
    );

    if (!bounds) continue;

    const matchingRectangles = rectangles.filter(
      rectangle => intersects(bounds, rectangle)
    );

    if (!matchingRectangles.length) {
      continue;
    }

    highlighted.push({
      index,
      text: item.str,
      bounds,
      transform: item.transform,
      width: item.width,
      height: item.height,
      fontName: item.fontName,
      matchingRectangles
    });
  }

  return highlighted;
}

/* =========================================================
   9. BUILD PDF TEXT LINES
========================================================= */

function buildPdfLines(textContent, viewport) {
  const items = [];

  for (
    let index = 0;
    index < textContent.items.length;
    index++
  ) {
    const item = textContent.items[index];

    if (
      !item ||
      typeof item.str !== "string" ||
      !item.str.trim()
    ) {
      continue;
    }

    const bounds = textItemBounds(
      item,
      viewport
    );

    if (!bounds) continue;

    items.push({
      index,
      text: item.str,
      bounds,
      x: bounds.left,
      y: bounds.top,
      right: bounds.right,
      bottom: bounds.bottom,
      height: bounds.bottom - bounds.top
    });
  }

  items.sort((a, b) => {
    const verticalDifference = a.y - b.y;

    if (Math.abs(verticalDifference) > 3) {
      return verticalDifference;
    }

    return a.x - b.x;
  });

  const lines = [];

  for (const item of items) {
    let line = lines.find(candidate =>
      Math.abs(candidate.y - item.y) <=
      Math.max(3, item.height * 0.45)
    );

    if (!line) {
      line = {
        items: [],
        y: item.y,
        left: item.x,
        right: item.right,
        top: item.y,
        bottom: item.bottom
      };

      lines.push(line);
    }

    line.items.push(item);

    line.left = Math.min(
      line.left,
      item.x
    );

    line.right = Math.max(
      line.right,
      item.right
    );

    line.top = Math.min(
      line.top,
      item.y
    );

    line.bottom = Math.max(
      line.bottom,
      item.bottom
    );
  }

  for (const line of lines) {
    line.items.sort(
      (a, b) => a.x - b.x
    );

    line.text = "";

    let previous = null;

    for (const item of line.items) {
      if (previous) {
        const gap = item.x - previous.right;

        if (
          gap > 1.5 &&
          !line.text.endsWith(" ")
        ) {
          line.text += " ";
        }
      }

      line.text += item.text;
      previous = item;
    }

    line.text = line.text.trim();
  }

  lines.sort((a, b) => a.top - b.top);

  return lines;
}

/* =========================================================
   10. BUILD PDF PARAGRAPHS
========================================================= */

function buildPdfParagraphs(lines) {
  const paragraphs = [];

  let current = null;

  for (const line of lines) {
    const lineHeight =
      Math.max(8, line.bottom - line.top);

    const gap = current
      ? line.top - current.bottom
      : 0;

    const newParagraph =
      !current ||
      gap > lineHeight * 0.9 ||
      line.left > current.left + 35;

    if (newParagraph) {
      current = {
        lines: [],
        text: "",
        top: line.top,
        bottom: line.bottom,
        left: line.left,
        right: line.right
      };

      paragraphs.push(current);
    }

    current.lines.push(line);

    current.bottom = Math.max(
      current.bottom,
      line.bottom
    );

    current.left = Math.min(
      current.left,
      line.left
    );

    current.right = Math.max(
      current.right,
      line.right
    );
  }

  for (const paragraph of paragraphs) {
    let text = "";

    for (
      let index = 0;
      index < paragraph.lines.length;
      index++
    ) {
      const line = paragraph.lines[index];

      if (index > 0) {
        const previous =
          paragraph.lines[index - 1];

        const gap =
          line.top - previous.bottom;

        if (gap > 8) {
          text += "\n";
        } else {
          text += " ";
        }
      }

      text += line.text;
    }

    paragraph.text = text.trim();
  }

  return paragraphs.filter(
    paragraph => paragraph.text
  );
}

/* =========================================================
   11. SENTENCE BOUNDARIES
========================================================= */

function findSentenceBoundaries(text) {
  const boundaries = [];

  const regex =
    /[.!?](?=(?:["')\]]*)\s|$)/g;

  let match;

  while ((match = regex.exec(text)) !== null) {
    boundaries.push({
      start: match.index + 1,
      end: match.index + 1
    });
  }

  return boundaries;
}

/* =========================================================
   12. EXPAND SELECTION TO FULL SENTENCES
========================================================= */

function expandSelectionToSentences(
  paragraphText,
  selectionStart,
  selectionEnd
) {
  const safeStart = Math.max(
    0,
    Math.min(
      paragraphText.length,
      selectionStart
    )
  );

  const safeEnd = Math.max(
    safeStart,
    Math.min(
      paragraphText.length,
      selectionEnd
    )
  );

  const boundaries =
    findSentenceBoundaries(paragraphText);

  let start = 0;
  let end = paragraphText.length;

  for (const boundary of boundaries) {
    if (boundary.end <= safeStart) {
      start = boundary.end;
    }

    if (boundary.start >= safeEnd) {
      end = boundary.end;
      break;
    }
  }

  const selectedText = paragraphText
    .slice(start, end)
    .trim();

  return {
    start: Math.max(0, start),
    end: Math.min(
      paragraphText.length,
      end
    ),
    text: selectedText
  };
}

/* =========================================================
   13. PROTECT NON-PROSE CONTENT
========================================================= */

function isProtectedNonProse(text) {
  const value = String(text || "").trim();

  if (!value) return true;

  if (value.length < 3) return true;

  const letters = (
    value.match(/[a-zA-Z]/g) || []
  ).length;

  const digits = (
    value.match(/[0-9]/g) || []
  ).length;

  const symbols = (
    value.match(/[^a-zA-Z0-9\s]/g) || []
  ).length;

  const words = value.split(/\s+/).filter(Boolean);

  if (
    digits > 0 &&
    letters === 0
  ) {
    return true;
  }

  if (
    words.length <= 3 &&
    symbols > letters
  ) {
    return true;
  }

  if (
    /^[\d\s.,%$€£₹+\-*/=()]+$/.test(value)
  ) {
    return true;
  }

  if (
    /^(table|figure|equation|source|note)\s*\d*/i.test(value)
  ) {
    return true;
  }

  return false;
}

/* =========================================================
   14. GET PARAGRAPH CONTEXT
========================================================= */

function getParagraphContext(
  paragraphs,
  selectionBounds
) {
  const matching = paragraphs.filter(
    paragraph => {
      return !(
        paragraph.bottom < selectionBounds.top ||
        paragraph.top > selectionBounds.bottom
      );
    }
  );

  return matching.map(paragraph => ({
    text: paragraph.text,
    top: paragraph.top,
    bottom: paragraph.bottom
  }));
}

/* =========================================================
   15. GROUP HIGHLIGHTED ITEMS
========================================================= */

function groupHighlightedItems(items) {
  if (!items.length) return [];

  const sorted = [...items].sort((a, b) => {
    const verticalDifference =
      a.bounds.top - b.bounds.top;

    if (Math.abs(verticalDifference) > 3) {
      return verticalDifference;
    }

    return a.bounds.left - b.bounds.left;
  });

  const groups = [];
  let current = null;

  for (const item of sorted) {
    if (!current) {
      current = {
        items: [item],
        top: item.bounds.top,
        bottom: item.bounds.bottom,
        left: item.bounds.left,
        right: item.bounds.right
      };

      groups.push(current);
      continue;
    }

    const verticalGap =
      item.bounds.top - current.bottom;

    const sameGroup =
      verticalGap <= 22 &&
      item.bounds.left <= current.right + 80;

    if (sameGroup) {
      current.items.push(item);

      current.top = Math.min(
        current.top,
        item.bounds.top
      );

      current.bottom = Math.max(
        current.bottom,
        item.bounds.bottom
      );

      current.left = Math.min(
        current.left,
        item.bounds.left
      );

      current.right = Math.max(
        current.right,
        item.bounds.right
      );
    } else {
      current = {
        items: [item],
        top: item.bounds.top,
        bottom: item.bounds.bottom,
        left: item.bounds.left,
        right: item.bounds.right
      };

      groups.push(current);
    }
  }

  return groups;
}

/* =========================================================
   16. DETECT PDF HIGHLIGHTS
========================================================= */

async function detectPdfHighlights(buffer) {
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false
  });

  const pdf = await loadingTask.promise;

  const results = [];

  let passageCounter = 0;

  try {
    for (
      let pageNumber = 1;
      pageNumber <= pdf.numPages;
      pageNumber++
    ) {
      const page = await pdf.getPage(pageNumber);

      const viewport = page.getViewport({
        scale: 1
      });

      const operatorList =
        await page.getOperatorList();

      const rectangles =
        rectanglesFromOperatorList(operatorList);

      if (!rectangles.length) {
        continue;
      }

      const textContent =
        await page.getTextContent({
          includeMarkedContent: false
        });

      const highlightedItems =
        extractHighlightedText(
          textContent,
          rectangles,
          viewport
        );

      if (!highlightedItems.length) {
        continue;
      }

      const lines = buildPdfLines(
        textContent,
        viewport
      );

      const paragraphs =
        buildPdfParagraphs(lines);

      const groups =
        groupHighlightedItems(highlightedItems);

      for (const group of groups) {
        const groupText = group.items
          .map(item => item.text)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();

        if (!groupText) continue;

        const protectedContent =
          isProtectedNonProse(groupText);

        const paragraphContext =
          getParagraphContext(
            paragraphs,
            group
          );

        const fullContext =
          paragraphContext
            .map(paragraph => paragraph.text)
            .join("\n");

        let selection = {
          start: 0,
          end: groupText.length,
          text: groupText
        };

        if (!protectedContent) {
          selection =
            expandSelectionToSentences(
              groupText,
              0,
              groupText.length
            );
        }

        passageCounter++;

        results.push({
          id: `passage-${passageCounter}`,
          page: pageNumber,
          text: selection.text || groupText,
          highlightedText: groupText,
          context: fullContext || groupText,
          bounds: {
            top: group.top,
            bottom: group.bottom,
            left: group.left,
            right: group.right
          },
          protected: protectedContent,
          selectionMode: "highlight_only",
          itemIndexes: group.items.map(
            item => item.index
          )
        });
      }
    }
  } finally {
    await pdf.destroy();
  }

  return {
    pageCount: pdf.numPages,
    passages: results,
    passageCount: results.length,
    protectedCount: results.filter(
      item => item.protected
    ).length,
    humanizableCount: results.filter(
      item => !item.protected
    ).length
  };
}

/* =========================================================
   17. STUDIO METADATA
========================================================= */

router.get(
  "/:orderId",
  async (req, res) => {
    try {
      const order = await findOwnedOrder(req, res);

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
          order.aiReport?.filename ||
          "AI report.pdf",

        status: order.status,

        aiScore:
          order.aiReport?.percentage ??
          order.ai ??
          null,

        similarityScore:
          order.plagReport?.percentage ??
          order.similarity ??
          null,

      documentUrl:
  `/api/studio/${order._id}/file/document`,

reportUrl:
  `/api/studio/${order._id}/file/ai-report`,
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
  }
);

/* =========================================================
   18. DETECT HIGHLIGHTS ROUTE
========================================================= */

router.get(
  "/:orderId/detect-highlights",
  async (req, res) => {
    try {
      const order = await findOwnedOrder(
        req,
        res
      );

      if (!order) return;

      const reportUrl =
  order.aiReport?.storedName ||
  order.aiReport?.url ||
  order.aiReport?.fileURL ||
  order.aiReport?.downloadURL;

      if (!reportUrl) {
        return res.status(404).json({
          message:
            "AI report PDF URL was not found."
        });
      }

      const reportBuffer =
        await fetchStoredFile(reportUrl);

      const detected =
        await detectPdfHighlights(reportBuffer);

      res.json({
        success: true,
        orderId: String(order._id),
        ...detected
      });
    } catch (error) {
      console.error(
        "Studio highlight detection error:",
        error
      );

      res.status(500).json({
        message:
          error.message ||
          "Unable to detect AI highlights."
      });
    }
  }
);

/* =========================================================
   19. DOCUMENT / REPORT FILE PROXY
========================================================= */

router.get(
  "/:orderId/file/:type",
  async (req, res) => {
    try {
      const order = await findOwnedOrder(
        req,
        res
      );

      if (!order) return;

      const type = String(
        req.params.type || ""
      ).toLowerCase();

      let fileUrl = null;
      let filename = "document";

      if (type === "document") {
        fileUrl = order.fileURL;

        filename =
          order.filename ||
          "document.docx";
      } else if (type === "ai-report") {
        fileUrl =
  order.aiReport?.storedName ||
  order.aiReport?.url ||
  order.aiReport?.fileURL ||
  order.aiReport?.downloadURL;

        filename =
          order.aiReport?.storedName ||
          "ai-report.pdf";
      } else {
        return res.status(400).json({
          message: "Unsupported file type."
        });
      }

      if (!fileUrl) {
        return res.status(404).json({
          message: "File not found."
        });
      }

      const buffer =
        await fetchStoredFile(fileUrl);

      const isPdf =
        filename.toLowerCase().endsWith(".pdf") ||
        type === "ai-report";

      res.setHeader(
        "Content-Type",
        isPdf
          ? "application/pdf"
          : "application/octet-stream"
      );

      res.setHeader(
        "Content-Disposition",
        `inline; filename="${filename.replace(/["\r\n]/g, "_")}"`
      );

      res.setHeader(
        "Content-Length",
        buffer.length
      );

      res.setHeader(
        "Cache-Control",
        "private, no-store"
      );

      return res.send(buffer);
    } catch (error) {
      console.error(
        "Studio file proxy error:",
        error
      );

      res.status(500).json({
        message:
          error.message ||
          "Unable to retrieve file."
      });
    }
  }
);

/* =========================================================
   20. EXPORT ROUTER
========================================================= */

export default router;
