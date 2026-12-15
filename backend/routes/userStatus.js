
import express from "express";
import User from "../models/user.js";
import ProcessedPayment from "../models/ProcessedPayment.js";
import HumanizeJob from "../models/HumanizeJob.js";

const router = express.Router();

const WORDS_PER_CREDIT = 1000;

router.get("/status", async (req, res) => {
  try {
    if (!req.firebaseUser) {
      return res.status(401).json({
        message: "Unauthorized"
      });
    }

    const { uid, email } = req.firebaseUser;

    let user = await User.findOne({
      firebaseUid: uid
    });

    if (!user && email) {
      user = await User.findOne({
        email: email.toLowerCase()
      });

      if (user) {
        user.firebaseUid = uid;
        await user.save();
        console.log("Auto-migrated old user:", email);
      }
    }

    if (!user) {
      return res.json({
        hasPurchased: false,
        credits: 0,
        expiresAt: null,
        turnitin: {
          purchased: 0,
          remaining: 0,
          used: 0,
          percentage: null
        },
        humanizer: {
          credits: 0,
          purchasedCredits: 0,
          purchasedWords: 0,
          usedWords: 0,
          remainingWords: 0,
          percentage: null
        }
      });
    }

    const normalizedEmail = user.email.toLowerCase();

    // Get completed purchases, separated by service.
    const purchases = await ProcessedPayment.aggregate([
      {
        $match: {
          email: normalizedEmail,
          creditStatus: "completed"
        }
      },
      {
        $group: {
          _id: "$creditType",
          totalCredits: {
            $sum: "$credits"
          }
        }
      }
    ]);

    const purchased = {
      plagiarism: 0,
      humanizer: 0
    };

    for (const item of purchases) {
      if (item._id === "plagiarism") {
        purchased.plagiarism = Number(item.totalCredits) || 0;
      }

      if (item._id === "humanizer") {
        purchased.humanizer = Number(item.totalCredits) || 0;
      }
    }

    // Current balances.
    const turnitinCredits = Math.max(
      0,
      Number(user.credits) || 0
    );

    const humanizerCredits = Math.max(
      0,
      Number(user.humanizerCredits) || 0
    );

    // Turnitin usage.
    const turnitinPurchased = purchased.plagiarism;

    const turnitinUsed = Math.max(
      0,
      turnitinPurchased - turnitinCredits
    );

    const turnitinPercentage =
      turnitinPurchased > 0
        ? Math.min(
            100,
            Math.round(
              (turnitinCredits / turnitinPurchased) * 100
            )
          )
        : null;

    // Humanizer purchased word allowance.
    const humanizerPurchasedCredits = purchased.humanizer;

    const humanizerPurchasedWords =
      humanizerPurchasedCredits * WORDS_PER_CREDIT;

    // Jobs are saved only after Halus accepts the request.
    // wordCount represents the submitted words charged by
    // the existing Humanizer submission flow.
    const usageResult = await HumanizeJob.aggregate([
      {
        $match: {
          firebaseUid: uid
        }
      },
      {
        $group: {
          _id: null,
          totalWords: {
            $sum: "$wordCount"
          }
        }
      }
    ]);

    const humanizerUsedWords = Math.max(
      0,
      Number(usageResult[0]?.totalWords) || 0
    );

    const humanizerRemainingWords = Math.max(
      0,
      humanizerPurchasedWords - humanizerUsedWords
    );

    const humanizerPercentage =
      humanizerPurchasedWords > 0
        ? Math.min(
            100,
            Math.round(
              (humanizerRemainingWords /
                humanizerPurchasedWords) * 100
            )
          )
        : null;

    return res.json({
      hasPurchased: Boolean(user.hasPurchased),
      credits: turnitinCredits,
      expiresAt: user.expiresAt || null,

      turnitin: {
        purchased: turnitinPurchased,
        remaining: turnitinCredits,
        used: turnitinUsed,
        percentage: turnitinPercentage
      },

      humanizer: {
        credits: humanizerCredits,
        purchasedCredits: humanizerPurchasedCredits,
        purchasedWords: humanizerPurchasedWords,
        usedWords: humanizerUsedWords,
        remainingWords: humanizerRemainingWords,
        percentage: humanizerPercentage
      }
    });

  } catch (err) {
    console.error("User status error:", err);

    return res.status(500).json({
      message: "Server error"
    });
  }
});

export default router;
