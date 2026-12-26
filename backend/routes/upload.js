
import express from "express";
import multer from "multer";
import { UTApi, UTFile } from "uploadthing/server";

import { sendOrderToDiscord } from "../utils/discordWebhook.js";
import Order from "../models/Order.js";
import User from "../models/user.js";

console.log("✅ upload.js loaded");

/* ================= UPLOADTHING ================= */
import crypto from "node:crypto";

if (!globalThis.crypto) {
  globalThis.crypto = crypto;
}
const utapi = new UTApi();

const router = express.Router();

/* ================= MULTER (MEMORY STORAGE) ================= */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024
  }
});

/* ================= TEST ROUTE ================= */

router.get("/upload-test", (_, res) => {
  res.json({
    ok: true
  });
});

/* ======================================================
   POST /api/upload — USER UPLOAD

   1 successful upload = 1 credit immediately
   Storage: UploadThing
====================================================== */

router.post(
  "/upload",
  upload.single("file"),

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

      const {
        uid,
        email
      } = req.firebaseUser;

      /* ================= FILE CHECK ================= */

      if (!file) {
        return res.status(400).json({
          error: "File missing",
          hint: "Check input name='file'"
        });
      }

      // Accept PDF and DOCX only.
      const allowedMimeTypes = [
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      ];

      if (!allowedMimeTypes.includes(file.mimetype)) {
        return res.status(400).json({
          error: "Unsupported file type",
          message: "Only PDF and DOCX files are allowed."
        });
      }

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
          error: "No credits available"
        });
      }

      creditReserved = true;

      console.log("💳 CREDIT DEDUCTED:", {
        email,
        remainingCredits: reservedUser.credits,
        file: file.originalname
      });

      /* ==================================================
         UPLOAD TO UPLOADTHING
      ================================================== */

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
          "UploadThing upload failed"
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

      /* ==================================================
         SAVE ORDER IN MONGODB
      ================================================== */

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

      /* ==================================================
         DISCORD NOTIFICATION
      ================================================== */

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

        // Discord failure does not cancel the upload.

      }

      /* ==================================================
         SUCCESS RESPONSE
      ================================================== */

      return res.json({

        success: true,

        orderId: order._id,

        fileURL,

        filename: file.originalname,

        creditsRemaining: reservedUser.credits,

        message: "File uploaded successfully."

      });

    } catch (err) {

      console.error(
        "❌ UPLOAD ERROR:",
        err
      );

      /* ==================================================
         REFUND CREDIT IF UPLOAD FAILED
      ================================================== */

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
   DELETE /api/delete/:id — USER DELETE ORDER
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

      const {
        uid,
        email
      } = req.firebaseUser;

      console.log("🔥 DELETE DEBUG:");

      console.log("User UID:", uid);
      console.log("User EMAIL:", email);

      const test = await Order.findById(
        req.params.id
      );

      console.log("Order found in DB:", test);

      /* ================= FIND USER ORDER ================= */

      const order = await Order.findOne({

        _id: req.params.id,

        $or: [
          {
            firebaseUid: uid
          },
          {
            email
          }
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

        message: "Order deleted successfully"

      });

    } catch (err) {

      console.error(
        "❌ DELETE ERROR:",
        err
      );

      return res.status(500).json({

        error: "Failed to delete order"

      });

    }

  }

);

export default router;
