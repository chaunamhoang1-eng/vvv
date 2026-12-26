
// routes/plagCheck.js

import express from "express";
import ApiUser from "../models/ApiUser.js";
import ApiOrder from "../models/ApiOrder.js";

import {
  sendApiOrderDiscordNotification
} from "../services/discordWebhook.js";

import { requireApiKey } from "../middleware/requireApiKey.js";
import { processEliteWorks } from "../services/eliteWorksCheck.js";

const router = express.Router();

function extractFilename(url) {
  try {
    const pathname = new URL(url).pathname;
    return decodeURIComponent(pathname.split("/").pop()) || "document";
  } catch {
    return "document";
  }
}

router.post("/check", requireApiKey, async (req, res) => {
  const user = req.apiUser;

  const { file_url, callback_url } = req.body;

  if (!file_url) {
    return res.status(400).json({
      success: false,
      error: "file_url required"
    });
  }

  try {
    const parsedURL = new URL(file_url);

    if (!["http:", "https:"].includes(parsedURL.protocol)) {
      throw new Error("Invalid protocol");
    }
  } catch {
    return res.status(400).json({
      success: false,
      error: "Invalid file_url"
    });
  }

  // Deduct one PlagX credit when accepting the order.
  const updatedUser = await ApiUser.findOneAndUpdate(
    {
      _id: user._id,
      status: "active",
      credits: { $gt: 0 }
    },
    {
      $inc: {
        credits: -1,
        totalUsed: 1
      },
      $set: {
        lastUsedAt: new Date()
      }
    },
    { new: true }
  );

  if (!updatedUser) {
    return res.status(402).json({
      success: false,
      error: "Insufficient credits"
    });
  }

  let order;

  try {
    order = await ApiOrder.create({
      apiKey: user.apiKey,

      callbackURL:
        callback_url || user.callbackURL || null,

      fileURL: file_url,
      filename: extractFilename(file_url),

      provider: "eliteworks",
      status: "pending",
      providerStatus: "pending",
      processing: false,
      creditDeducted: true,
      refunded: false
    });
  } catch (error) {
    await ApiUser.updateOne(
      { _id: user._id },
      {
        $inc: {
          credits: 1,
          totalUsed: -1
        }
      }
    );

    console.error("API order creation failed:", error);

    return res.status(500).json({
      success: false,
      error: "Failed to create API order"
    });
  }

  console.log("API ORDER CREATED:", order._id.toString());

  // Preserve existing Discord notification.
  Promise.resolve(
    sendApiOrderDiscordNotification(order)
  ).catch(err => {
    console.error("Discord notification failed:", err.message);
  });

  // Start provider processing after returning the response.
  // The MongoDB order is already persisted.
  setImmediate(() => {
    processEliteWorks(order._id).catch(err => {
      console.error("EliteWorks worker error:", err);
    });
  });

  return res.status(202).json({
    success: true,
    message: "File submitted successfully",
    order_id: order._id,
    provider: "eliteworks",
    status: "pending",
    credits_left: updatedUser.credits
  });
});

export default router;
