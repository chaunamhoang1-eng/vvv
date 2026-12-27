
import express from "express";
import crypto from "node:crypto";
import User from "../models/user.js";
import HumanizeJob from "../models/HumanizeJob.js";

const router = express.Router();

const STUDYSOLUTIONS_URL =
  "https://www.studysolutions.app/api/v1/humanize";

const SUBMIT_TIMEOUT_MS = 180000;
const STATUS_TIMEOUT_MS = 30000;

const MIN_WORDS = 10;
const MAX_WORDS = 25000;

// ========================================
// HELPERS
// ========================================

function requireLogin(req, res, next) {
  if (!req.firebaseUser?.uid) {
    return res.status(401).json({
      error: "Login required"
    });
  }

  next();
}

function countWords(text) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

// $0.10 per 1,000 words.
// 1 cent per 100 words, rounded up.
function calculateCostCents(wordCount) {
  return wordCount > 0 ? Math.ceil(wordCount / 100) : 0;
}

function formatUsd(cents) {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

function getHeaders() {
  if (!process.env.SS_API_KEY) {
    throw new Error("SS_API_KEY is missing");
  }

  return {
    Authorization: `Bearer ${process.env.SS_API_KEY}`,
    "Content-Type": "application/json"
  };
}

function sendEvent(res, event) {
  if (!res.destroyed && !res.writableEnded) {
    res.write(`${JSON.stringify(event)}\n`);
  }
}

async function refundBalance(firebaseUid, reference, costCents) {
  const result = await User.updateOne(
    { firebaseUid },
    {
      $inc: {
        humanizerBalanceCents: costCents
      }
    }
  );

  if (result.modifiedCount !== 1) {
    throw new Error("Humanizer balance refund failed");
  }

  console.log("Humanizer refund:", {
    firebaseUid,
    reference,
    amount: formatUsd(costCents)
  });
}

// ========================================
// BALANCE
// GET /api/humanize/credits
// ========================================

router.get("/credits", requireLogin, async (req, res) => {
  try {
    const user = await User.findOne({
      firebaseUid: req.firebaseUser.uid
    })
      .select("humanizerBalanceCents")
      .lean();

    if (!user) {
      return res.status(404).json({
        error: "User account not found"
      });
    }

    const balanceCents = user.humanizerBalanceCents ?? 0;

    return res.json({
      humanizerBalanceCents: balanceCents,
      humanizerBalanceUsd: Number(
        (balanceCents / 100).toFixed(2)
      )
    });
  } catch (error) {
    console.error("Humanizer balance error:", error);

    return res.status(500).json({
      error: "Unable to load Humanizer balance"
    });
  }
});

// ========================================
// HUMANIZE
// POST /api/humanize
//
// Streams NDJSON events from StudySolutions.
// ========================================

router.post("/", requireLogin, async (req, res) => {
  const firebaseUid = req.firebaseUser.uid;

  let reference;
  let costCents = 0;
  let balanceReserved = false;
  let providerStarted = false;
  let refundAttempted = false;
  let savedJob = null;

  try {
    const { text, tone } = req.body || {};

    if (typeof text !== "string" || !text.trim()) {
      return res.status(400).json({
        error: "Please provide text to humanize"
      });
    }

    const inputText = text.trim();
    const wordCount = countWords(inputText);

    if (wordCount < MIN_WORDS) {
      return res.status(400).json({
        error: `Minimum ${MIN_WORDS} words required`
      });
    }

    if (wordCount > MAX_WORDS) {
      return res.status(400).json({
        error: `Maximum ${MAX_WORDS} words allowed`
      });
    }

    costCents = calculateCostCents(wordCount);

    // Check the user's account.
    const account = await User.findOne({
      firebaseUid
    })
      .select("humanizerBalanceCents")
      .lean();

    if (!account) {
      return res.status(404).json({
        error: "User account not found"
      });
    }

    const currentBalance =
      account.humanizerBalanceCents ?? 0;

    // Atomically reserve the user's PlagX Humanizer balance.
    // Standard plagiarism credits are never modified.
    const updatedUser = await User.findOneAndUpdate(
      {
        firebaseUid,
        humanizerBalanceCents: {
          $gte: costCents
        }
      },
      {
        $inc: {
          humanizerBalanceCents: -costCents
        }
      },
      {
        new: true
      }
    );

    if (!updatedUser) {
      return res.status(402).json({
        error: "Insufficient Humanizer balance",
        wordCount,
        costCents,
        costUsd: Number((costCents / 100).toFixed(2)),
        humanizerBalanceCents: currentBalance,
        humanizerBalanceUsd: Number(
          (currentBalance / 100).toFixed(2)
        )
      });
    }

    balanceReserved = true;
    reference = crypto.randomUUID();

    // Stream directly from StudySolutions.
    const controller = new AbortController();

    const timeout = setTimeout(
      () => controller.abort(),
      SUBMIT_TIMEOUT_MS
    );

    let providerResponse;

    try {
      providerResponse = await fetch(STUDYSOLUTIONS_URL, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          model: "studysolutions",
          text: inputText,
          stream: true,
          store: true,
          user: firebaseUid,
          tone: tone || "standard"
        }),
        signal: controller.signal
      });
    } catch (error) {
      clearTimeout(timeout);

      // A network failure has an uncertain provider outcome.
      // Do not automatically refund an ambiguous submission.
      console.error("StudySolutions connection error:", error);

      return res.status(502).json({
        error: "Unable to confirm the StudySolutions submission",
        reference
      });
    }

    if (!providerResponse.ok) {
      clearTimeout(timeout);

      const raw = await providerResponse.text();

      let providerError = {};

      try {
        providerError = JSON.parse(raw);
      } catch {
        providerError = { message: raw };
      }

      // Refund only a definitive client-side rejection.
      const definitiveRejection =
        providerResponse.status >= 400 &&
        providerResponse.status < 500 &&
        providerResponse.status !== 408 &&
        providerResponse.status !== 409 &&
        providerResponse.status !== 429;

      if (definitiveRejection) {
        await refundBalance(
          firebaseUid,
          reference,
          costCents
        );

        balanceReserved = false;
        refundAttempted = true;
      }

      return res.status(
        providerResponse.status >= 400 &&
        providerResponse.status < 500
          ? providerResponse.status
          : 502
      ).json({
        error:
          providerError?.error?.message ||
          providerError?.message ||
          "StudySolutions request failed"
      });
    }

    if (!providerResponse.body) {
      clearTimeout(timeout);

      return res.status(502).json({
        error: "StudySolutions returned an empty stream"
      });
    }

    // Start the NDJSON response.
    res.status(200);
    res.setHeader(
      "Content-Type",
      "application/x-ndjson; charset=utf-8"
    );
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");

    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }

    const reader = providerResponse.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";
    let completed = false;
    let failed = false;

    // Paragraphs may arrive out of order.
    const paragraphs = [];

    async function processEvent(event) {
      if (!event || typeof event !== "object") {
        return;
      }

      // First event: provider accepted the request.
      if (event.type === "start") {
        providerStarted = true;

        const providerRequestId = event.id;

        if (!providerRequestId) {
          throw new Error(
            "StudySolutions did not return a request ID"
          );
        }

        savedJob = await HumanizeJob.create({
          halusJobId: providerRequestId,
          providerRequestId,
          firebaseUid,
          reference,
          status: "processing",
          wordCount,
          wordsCharged:
            event.usage?.words_charged ?? wordCount,
          creditsCharged: 0,
          costCents
        });

        event.plagx = {
          costCents,
          costUsd: Number((costCents / 100).toFixed(2)),
          balanceCents:
            updatedUser.humanizerBalanceCents ?? 0
        };

        sendEvent(res, event);
        return;
      }

      // Paragraph progress.
      if (event.type === "progress") {
        sendEvent(res, event);
        return;
      }

      // Individual paragraph completed.
      if (event.type === "paragraph") {
        if (
          Number.isInteger(event.index) &&
          typeof event.text === "string"
        ) {
          paragraphs[event.index] = event.text;
        }

        sendEvent(res, event);
        return;
      }

      // Provider completed the document.
      if (event.type === "done") {
        completed = true;

        if (savedJob) {
          savedJob.status = "completed";
          savedJob.resultText =
            typeof event.output === "string"
              ? event.output
              : paragraphs.filter(Boolean).join("\n\n");

          savedJob.wordsCharged =
            event.usage?.words_charged ??
            savedJob.wordsCharged;

          savedJob.outputWords =
            event.usage?.output_words ??
            countWords(savedJob.resultText || "");

          await savedJob.save();
        }

        const latestUser = await User.findOne({
          firebaseUid
        })
          .select("humanizerBalanceCents")
          .lean();

        event.plagx = {
          costCents,
          costUsd: Number((costCents / 100).toFixed(2)),
          humanizerBalanceCents:
            latestUser?.humanizerBalanceCents ?? 0,
          humanizerBalanceUsd: Number(
            ((latestUser?.humanizerBalanceCents ?? 0) / 100).toFixed(2)
          )
        };

        sendEvent(res, event);
        return;
      }

      // Provider explicitly reports a failed run.
      // Its documentation says the provider-side words are refunded.
      if (event.type === "error") {
        failed = true;

        if (savedJob) {
          savedJob.status = "failed";
          savedJob.errorMessage =
            event.error?.message ||
            event.message ||
            "Humanization failed";

          await savedJob.save();
        }

        if (balanceReserved && !refundAttempted) {
          await refundBalance(
            firebaseUid,
            reference,
            costCents
          );

          balanceReserved = false;
          refundAttempted = true;
        }

        sendEvent(res, event);
        return;
      }

      sendEvent(res, event);
    }

    try {
      while (true) {
        const { value, done } = await reader.read();

        if (done) {
          break;
        }

        buffer += decoder.decode(value, {
          stream: true
        });

        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();

          if (!trimmed) continue;

          let event;

          try {
            event = JSON.parse(trimmed);
          } catch {
            console.error(
              "Invalid StudySolutions NDJSON event:",
              trimmed
            );
            continue;
          }

          await processEvent(event);
        }
      }

      buffer += decoder.decode();

      if (buffer.trim()) {
        try {
          await processEvent(JSON.parse(buffer.trim()));
        } catch (error) {
          console.error("Final stream event error:", error);
        }
      }

      if (!completed && !failed) {
        if (savedJob) {
          savedJob.status = "processing";
          await savedJob.save();
        }

        console.error(
          "StudySolutions stream ended without done/error event:",
          reference
        );
      }
    } finally {
      clearTimeout(timeout);
      reader.releaseLock();

      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  } catch (error) {
    console.error("Humanizer route error:", {
      message: error.message,
      reference,
      providerStarted,
      balanceReserved
    });

    // Do not refund if the provider outcome is uncertain.
    if (!res.headersSent) {
      return res.status(500).json({
        error: "Humanization request failed"
      });
    }

    sendEvent(res, {
      type: "error",
      error: {
        message: "Humanization request failed"
      }
    });

    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
});

// ========================================
// GET SAVED HUMANIZATION
// GET /api/humanize/jobs/:id
// ========================================

router.get("/jobs/:id", requireLogin, async (req, res) => {
  try {
    const savedJob = await HumanizeJob.findOne({
      firebaseUid: req.firebaseUser.uid,
      $or: [
        { providerRequestId: req.params.id },
        { halusJobId: req.params.id }
      ]
    }).lean();

    if (!savedJob) {
      return res.status(404).json({
        error: "Humanization not found"
      });
    }

    const providerRequestId =
      savedJob.providerRequestId ||
      savedJob.halusJobId;

    const response = await fetch(
      `${STUDYSOLUTIONS_URL}/${encodeURIComponent(providerRequestId)}`,
      {
        method: "GET",
        headers: getHeaders(),
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS)
      }
    );

    const raw = await response.text();

    let data;

    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      return res.status(502).json({
        error: "Invalid response from StudySolutions"
      });
    }

    if (!response.ok) {
      return res.status(response.status).json({
        error:
          data?.error?.message ||
          data?.message ||
          "Unable to retrieve saved result"
      });
    }

    return res.json({
      jobId: providerRequestId,
      status: savedJob.status,
      text: data.output || savedJob.resultText,
      originalOutput: data.original_output || null,
      wordCount: savedJob.wordCount,
      costCents: savedJob.costCents ?? 0,
      costUsd: Number(
        ((savedJob.costCents ?? 0) / 100).toFixed(2)
      ),
      wordsCharged: savedJob.wordsCharged,
      outputWords: savedJob.outputWords
    });
  } catch (error) {
    console.error("Humanization history error:", error);

    return res.status(500).json({
      error: "Unable to retrieve humanization"
    });
  }
});

export default router;
