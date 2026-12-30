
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

const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB

const allowedFileTypes = {
  ".pdf": [
    "application/pdf",
    "application/x-pdf"
  ],

  ".doc": [
    "application/msword",
    "application/vnd.ms-word"
  ],

  ".docx": [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ],

  ".txt": [
    "text/plain"
  ]
};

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

   Supported:
   PDF, DOC, DOCX, TXT

   Maximum file size: 20 MB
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
        creditDeducted: true
      });

      console.log("✅ ORDER CREATED:", order._id);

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

      const test = await Order.findById(req.params.id);

      console.log("Order found in DB:", test);

      /* ================= FIND USER ORDER ================= */

      const order = await Order.findOne({
        _id: req.params.id,

        $or: [
          { firebaseUid: uid },
          { email }
        ]
      });

      console.log(
        "Matched Order for deletion:",
        order
      );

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
