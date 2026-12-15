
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

    // ================= FIND USER =================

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
          usedPercentage: null,
          percentage: null
        },

        humanizer: {
          credits: 0,
          purchasedCredits: 0,
          purchasedWords: 0,
          usedWords: 0,
          remainingWords: 0,
          remainingPercentage: null,
          percentage: null
        }
      });
    }

    const normalizedEmail = user.email.toLowerCase();

    // ================= CURRENT BALANCES =================

    const turnitinCredits = Math.max(
      0,
      Number(user.credits) || 0
    );

    const humanizerCredits = Math.max(
      0,
      Number(user.humanizerCredits) || 0
    );

    // ================= TURNITIN: LATEST PURCHASE =================

    const latestTurnitinPurchase =
      await ProcessedPayment.findOne({
        email: normalizedEmail,
        creditType: "plagiarism",
        creditStatus: "completed"
      })
      .sort({
        createdAt: -1,
        _id: -1
      })
      .lean();

    let turnitinPurchased = 0;
    let turnitinUsed = 0;
    let turnitinPercentage = null;

    if (
      latestTurnitinPurchase &&
      latestTurnitinPurchase.balanceBeforePurchase !== null &&
      latestTurnitinPurchase.balanceBeforePurchase !== undefined
    ) {
      turnitinPurchased = Number(
        latestTurnitinPurchase.credits
      ) || 0;

      const balanceBeforePurchase = Number(
        latestTurnitinPurchase.balanceBeforePurchase
      ) || 0;

      // Usage since the latest purchase.
      const calculatedUsed =
        balanceBeforePurchase +
        turnitinPurchased -
        turnitinCredits;

      turnitinUsed = Math.min(
        turnitinPurchased,
        Math.max(0, calculatedUsed)
      );

      turnitinPercentage =
        turnitinPurchased > 0
          ? Math.round(
              (turnitinUsed / turnitinPurchased) * 100
            )
          : null;
    }

    // ================= HUMANIZER PURCHASES =================

    const humanizerPurchaseResult =
      await ProcessedPayment.aggregate([
        {
          $match: {
            email: normalizedEmail,
            creditType: "humanizer",
            creditStatus: "completed"
          }
        },
        {
          $group: {
            _id: null,
            totalCredits: {
              $sum: "$credits"
            }
          }
        }
      ]);

    const humanizerPurchasedCredits = Number(
      humanizerPurchaseResult[0]?.totalCredits || 0
    );

    const humanizerPurchasedWords =
      humanizerPurchasedCredits * WORDS_PER_CREDIT;

    // ================= HUMANIZER WORD USAGE =================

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
            $sum: {
              $cond: [
                {
                  $gt: [
                    { $ifNull: ["$wordsCharged", 0] },
                    0
                  ]
                },
                "$wordsCharged",
                { $ifNull: ["$wordCount", 0] }
              ]
            }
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

    const humanizerRemainingPercentage =
      humanizerPurchasedWords > 0
        ? Math.round(
            (humanizerRemainingWords /
              humanizerPurchasedWords) * 100
          )
        : null;

    // ================= RESPONSE =================

    return res.json({
      hasPurchased: Boolean(user.hasPurchased),
      credits: turnitinCredits,
      expiresAt: user.expiresAt || null,

      turnitin: {
        purchased: turnitinPurchased,
        remaining: turnitinCredits,
        used: turnitinUsed,

        // Percentage of latest purchase credits consumed.
        usedPercentage: turnitinPercentage,

        // Compatibility with existing dashboard code.
        percentage: turnitinPercentage
      },

      humanizer: {
        credits: humanizerCredits,
        purchasedCredits: humanizerPurchasedCredits,
        purchasedWords: humanizerPurchasedWords,
        usedWords: humanizerUsedWords,
        remainingWords: humanizerRemainingWords,

        // Percentage of total purchased words remaining.
        remainingPercentage: humanizerRemainingPercentage,

        // Compatibility with existing dashboard code.
        percentage: humanizerRemainingPercentage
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
