
import express from "express";
import multer from "multer";
import { UTApi, UTFile } from "uploadthing/server";
import crypto from "node:crypto";

import { sendOrderToDiscord } from "../utils/discordWebhook.js";
import Order from "../models/Order.js";
import User from "../models/user.js";

console.log("✅ upload.js loaded");

/* ================= UPLOADTHING ================= */

if (!globalThis.crypto) {
  globalThis.crypto = crypto;
}

const utapi = new UTApi();
const router = express.Router();

/* ================= FILE CONFIGURATION ================= */

const MAX_FILE_SIZE = 20 * 1024 * 1024;

const allowedFileTypes = {
  ".pdf": ["application/pdf", "application/x-pdf"],
  ".doc": [
    "application/msword",
    "application/vnd.ms-word"
  ],
  ".docx": [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ],
  ".txt": ["text/plain"]
};

/* ================= DEFAULT REPORT SETTINGS ================= */

const DEFAULT_EXCLUSIONS = {
  bibliography: false,
  quotes: false,
  citations: false,
  abstract: false,
  methods: false,

  check_internet: true,
  check_publications: true,
  check_student_papers: false,

  min_match_words: 0,
  min_source_words: 0,
  min_source_percent: 0
};

/* ================= VALIDATE REPORT SETTINGS ================= */

function parseExclusions(value) {
  if (value === undefined || value === null || value === "") {
    return { ...DEFAULT_EXCLUSIONS };
  }

  let parsed = value;

  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error("Invalid report settings JSON.");
    }
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new Error("Report settings must be a valid object.");
  }

  const settings = { ...DEFAULT_EXCLUSIONS };

  const booleanFields = [
    "bibliography",
    "quotes",
    "citations",
    "abstract",
    "methods",
    "check_internet",
    "check_publications",
    "check_student_papers"
  ];

  for (const field of booleanFields) {
    if (parsed[field] !== undefined) {
      if (typeof parsed[field] !== "boolean") {
        throw new Error(`${field} must be true or false.`);
      }

      settings[field] = parsed[field];
    }
  }

  const integerFields = [
    "min_match_words",
    "min_source_words"
  ];

  for (const field of integerFields) {
    if (parsed[field] !== undefined) {
      const number = Number(parsed[field]);

      if (!Number.isInteger(number) || number < 0) {
        throw new Error(
          `${field} must be a non-negative integer.`
        );
      }

      settings[field] = number;
    }
  }

  if (parsed.min_source_percent !== undefined) {
    const number = Number(parsed.min_source_percent);

    if (
      !Number.isFinite(number) ||
      number < 0 ||
      number > 100
    ) {
      throw new Error(
        "Minimum source percentage must be between 0 and 100."
      );
    }

    settings.min_source_percent = number;
  }

  return settings;
}

/* ================= MULTER ================= */

const upload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 1
  },

  fileFilter: (req, file, cb) => {
    const filename = file.originalname.toLowerCase();
    const extension = filename.slice(filename.lastIndexOf("."));

    const allowedMimes = allowedFileTypes[extension];

    if (!allowedMimes || !allowedMimes.includes(file.mimetype)) {
      return cb(
        new Error(
          "Only PDF, DOC, DOCX and TXT files are allowed."
        )
      );
    }

    cb(null, true);
  }
});

/* ================= TEST ROUTE ================= */

router.get("/upload-test", (req, res) => {
  res.json({
    ok: true,
    message: "PlagX upload route is working."
  });
});

/* ======================================================
   POST /api/upload

   Supported: PDF, DOC, DOCX, TXT
   Maximum size: 20 MB
   1 successful upload = 1 credit
   Storage: UploadThing
====================================================== */

router.post(
  "/upload",

  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) {
        console.error("❌ MULTER ERROR:", err.message);

        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(400).json({
              error: "File too large",
              message: "Maximum file size allowed is 20 MB."
            });
          }

          return res.status(400).json({
            error: "Upload error",
            message: err.message
          });
        }

        return res.status(400).json({
          error: "Unsupported file type",
          message: err.message
        });
      }

      next();
    });
  },

  async (req, res) => {
    let creditReserved = false;
    let reservedUser = null;

    try {
      /* ================= FIREBASE AUTH ================= */

      if (!req.firebaseUser) {
        return res.status(401).json({
          message: "Unauthorized"
        });
      }

      const file = req.file;
      const { uid, email } = req.firebaseUser;

      /* ================= FILE CHECK ================= */

      if (!file) {
        return res.status(400).json({
          error: "File missing",
          hint: "Check input name='file'."
        });
      }

      const filename = file.originalname.toLowerCase();
      const extension = filename.slice(filename.lastIndexOf("."));

      const allowedMimes = allowedFileTypes[extension];

      if (!allowedMimes || !allowedMimes.includes(file.mimetype)) {
        return res.status(400).json({
          error: "Unsupported file type",
          message: "Only PDF, DOC, DOCX and TXT files are allowed."
        });
      }

      console.log("📄 FILE ACCEPTED:", {
        filename: file.originalname,
        extension,
        mimeType: file.mimetype,
        size: file.size
      });

      /* ================= REPORT SETTINGS ================= */

      let exclusions;

      try {
        exclusions = parseExclusions(req.body?.exclusions);
      } catch (validationError) {
        return res.status(400).json({
          error: "Invalid report settings",
          message: validationError.message
        });
      }

      console.log("📋 REPORT SETTINGS:", exclusions);

      /* ================= RESERVE 1 CREDIT ================= */

      reservedUser = await User.findOneAndUpdate(
        {
          $or: [
            { firebaseUid: uid },
            { email: email }
          ],

          hasPurchased: true,

          credits: {
            $gt: 0
          }
        },

        {
          $inc: {
            credits: -1,
            totalUsed: 1
          },

          $set: {
            firebaseUid: uid,
            lastUsedAt: new Date()
          }
        },

        {
          new: true
        }
      );

      if (!reservedUser) {
        return res.status(403).json({
          error: "No credits available",
          message: "Please purchase credits to continue."
        });
      }

      creditReserved = true;

      console.log("💳 CREDIT DEDUCTED:", {
        email,
        remainingCredits: reservedUser.credits,
        file: file.originalname
      });

      /* ================= UPLOADTHING ================= */

      console.log("📤 Uploading to UploadThing:", {
        filename: file.originalname,
        mimeType: file.mimetype,
        size: file.size
      });

      const utFile = new UTFile(
        [file.buffer],
        file.originalname,
        {
          type: file.mimetype
        }
      );

      const uploadResult = await utapi.uploadFiles(
        utFile,
        {
          contentDisposition: "attachment"
        }
      );

      if (uploadResult.error || !uploadResult.data) {
        throw new Error(
          uploadResult.error?.message ||
          "UploadThing upload failed."
        );
      }

      const uploadKey = uploadResult.data.key;
      const fileURL = uploadResult.data.url;

      if (!fileURL || !uploadKey) {
        throw new Error(
          "UploadThing did not return a valid file URL or key."
        );
      }

      console.log("✅ UPLOADTHING SUCCESS:", {
        filename: uploadResult.data.name,
        url: fileURL,
        key: uploadKey,
        size: uploadResult.data.size
      });

      /* ================= SAVE ORDER ================= */

      const order = await Order.create({
        firebaseUid: uid,
        email,

        filename: file.originalname,
        storedName: uploadKey,
        fileURL,

        status: "pending",
        processing: false,
        creditDeducted: true,

        exclusions: {
          bibliography: exclusions.bibliography,
          quotes: exclusions.quotes,
          citations: exclusions.citations,
          abstract: exclusions.abstract,
          methods: exclusions.methods,

          check_internet: exclusions.check_internet,
          check_publications: exclusions.check_publications,
          check_student_papers: exclusions.check_student_papers,

          min_match_words: exclusions.min_match_words,
          min_source_words: exclusions.min_source_words,
          min_source_percent: exclusions.min_source_percent
        }
      });

      console.log("✅ ORDER CREATED:", {
        orderId: order._id,
        exclusions: order.exclusions
      });

      /* ================= DISCORD NOTIFICATION ================= */

      try {
        const discordMsg = await sendOrderToDiscord(order);

        if (discordMsg) {
          order.discord_messages = discordMsg;
          await order.save();
        }

        console.log("📨 Discord notification sent.");

      } catch (err) {
        console.error(
          "❌ Discord send failed:",
          err.message
        );
      }

      /* ================= SUCCESS RESPONSE ================= */

      return res.json({
        success: true,
        orderId: order._id,
        fileURL,
        filename: file.originalname,
        creditsRemaining: reservedUser.credits,
        exclusions: order.exclusions,
        message: "File uploaded successfully."
      });

    } catch (err) {
      console.error("❌ UPLOAD ERROR:", err);

      /* ================= REFUND CREDIT ================= */

      if (creditReserved && reservedUser) {
        try {
          await User.updateOne(
            {
              _id: reservedUser._id
            },

            {
              $inc: {
                credits: 1,
                totalUsed: -1
              }
            }
          );

          console.log(
            "↩️ CREDIT REFUNDED AFTER UPLOAD FAILURE:",
            reservedUser.email
          );

        } catch (refundError) {
          console.error(
            "❌ CREDIT REFUND FAILED:",
            refundError
          );
        }
      }

      return res.status(500).json({
        error: "Server error",
        details: err.message
      });
    }
  }
);

/* ======================================================
   DELETE /api/delete/:id
   USER DELETE ORDER
====================================================== */

router.delete(
  "/delete/:id",

  async (req, res) => {
    try {
      if (!req.firebaseUser) {
        return res.status(401).json({
          message: "Unauthorized"
        });
      }

      const { uid, email } = req.firebaseUser;

      console.log("🔥 DELETE DEBUG:");
      console.log("User UID:", uid);
      console.log("User EMAIL:", email);

      /* ================= FIND USER ORDER ================= */

      const order = await Order.findOne({
        _id: req.params.id,

        $or: [
          { firebaseUid: uid },
          { email }
        ]
      });

      console.log("Matched Order for deletion:", order);

      if (!order) {
        return res.status(404).json({
          error: "Order not found"
        });
      }

      /* ================= MIGRATE OLD ORDER ================= */

      if (!order.firebaseUid) {
        order.firebaseUid = uid;
        await order.save();

        console.log(
          "Auto-linked order:",
          order._id
        );
      }

      /* ================= DELETE ORDER ================= */

      await order.deleteOne();

      console.log(
        "🗑 Order deleted:",
        req.params.id
      );

      return res.json({
        success: true,
        message: "Order deleted successfully."
      });

    } catch (err) {
      console.error("❌ DELETE ERROR:", err);

      return res.status(500).json({
        error: "Failed to delete order"
      });
    }
  }
);

export default router;
