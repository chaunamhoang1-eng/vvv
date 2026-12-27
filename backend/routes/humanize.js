
import express from "express";
import User from "../models/user.js";

const router = express.Router();

const STUDYSOLUTIONS_URL = "https://www.studysolutions.app/api/v1";

const MAX_WORDS = 25000;
const MIN_WORDS = 10;

const PRICE_PER_1000_WORDS = 0.10;

// ================= AUTHENTICATION =================

function requireLogin(req, res, next) {
  if (!req.firebaseUser?.uid) {
    return res.status(401).json({
      error: "Login required"
    });
  }

  next();
}

// ================= STUDYSOLUTIONS HEADERS =================

function getStudySolutionsHeaders() {
  const key = process.env.SS_API_KEY;

  if (!key) {
    throw new Error("SS_API_KEY is missing");
  }

  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json"
  };
}

// ================= WORD COUNT =================

function countWords(value) {
  const text = String(value || "").trim();

  return text
    ? text.split(/\s+/u).length
    : 0;
}

// ================= PRICING =================

// $0.10 per 1,000 words.
// Round up to the next 1,000-word billing unit.
function calculateCost(words) {
  if (!words || words <= 0) return 0;

  return Number(
    (
      Math.ceil(words / 1000) *
      PRICE_PER_1000_WORDS
    ).toFixed(2)
  );
}

// Available words based on $0.10 per 1,000 words.
function calculateAvailableWords(balance) {
  return Math.floor(
    (Number(balance || 0) / PRICE_PER_1000_WORDS) *
    1000
  );
}

// ================= JSON RESPONSE =================

async function readJson(response) {
  const raw = await response.text();

  let data = {};

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(
      `StudySolutions returned an invalid response (HTTP ${response.status})`
    );
  }

  if (!response.ok) {
    const error = new Error(
      data?.error?.message ||
      data?.error ||
      data?.message ||
      `StudySolutions request failed (HTTP ${response.status})`
    );

    error.status = response.status;
    error.data = data;

    throw error;
  }

  return data;
}

// ================= REFUND BALANCE =================

async function refundBalance(firebaseUid, costUsd, reason) {
  if (!costUsd) return;

  const result = await User.updateOne(
    { firebaseUid },
    {
      $inc: {
        humanizerBalance: costUsd
      }
    }
  );

  if (result.modifiedCount !== 1) {
    console.error("[Humanizer] Refund failed:", {
      firebaseUid,
      costUsd,
      reason
    });

    throw new Error(
      "Could not refund Humanizer balance"
    );
  }

  console.log(
    `[Humanizer] Refund successful: $${costUsd.toFixed(2)}`
  );
}

// ================= GET WALLET BALANCE =================

// GET /api/humanize/credits

router.get(
  "/credits",
  requireLogin,
  async (req, res) => {
    try {
      const user = await User.findOne({
        firebaseUid: req.firebaseUser.uid
      })
        .select("humanizerBalance")
        .lean();

      if (!user) {
        return res.status(404).json({
          error: "User account not found"
        });
      }

      const humanizerBalance = Number(
        (user.humanizerBalance || 0).toFixed(2)
      );

      const availableWords =
        calculateAvailableWords(humanizerBalance);

      return res.json({
        humanizerBalance,
        availableWords,
        pricePer1000Words: PRICE_PER_1000_WORDS
      });

    } catch (error) {
      console.error(
        "[Humanizer] Balance read failed:",
        error
      );

      return res.status(500).json({
        error: "Unable to load Humanizer balance"
      });
    }
  }
);

// ================= HUMANIZE TEXT =================

// POST /api/humanize

router.post(
  "/",
  requireLogin,
  async (req, res) => {
    const firebaseUid = req.firebaseUser.uid;

    const text =
      typeof req.body?.text === "string"
        ? req.body.text.trim()
        : "";

    const words = countWords(text);

    if (!text) {
      return res.status(400).json({
        error: "Please provide text to humanize"
      });
    }

    if (words < MIN_WORDS) {
      return res.status(400).json({
        error: `Please provide at least ${MIN_WORDS} words`
      });
    }

    if (words > MAX_WORDS) {
      return res.status(400).json({
        error: `Maximum ${MAX_WORDS.toLocaleString()} words are allowed`
      });
    }

    const costUsd = calculateCost(words);

    let reserved = false;
    let upstreamAccepted = false;

    try {
      // ================= GET ACCOUNT =================

      const account = await User.findOne({
        firebaseUid
      })
        .select("humanizerBalance")
        .lean();

      if (!account) {
        return res.status(404).json({
          error: "User account not found"
        });
      }

      const balanceBefore = Number(
        account.humanizerBalance || 0
      );

      // ================= RESERVE BALANCE =================

      const updatedUser = await User.findOneAndUpdate(
        {
          firebaseUid,
          humanizerBalance: {
            $gte: costUsd
          }
        },
        {
          $inc: {
            humanizerBalance: -costUsd
          }
        },
        {
          new: true
        }
      );

      if (!updatedUser) {
        return res.status(402).json({
          error: "Insufficient Humanizer balance",
          costUsd,
          humanizerBalance: balanceBefore,
          availableWords: calculateAvailableWords(
            balanceBefore
          )
        });
      }

      reserved = true;

      console.log("[Humanizer] Balance reserved:", {
        firebaseUid,
        words,
        costUsd,
        remainingBalance: updatedUser.humanizerBalance
      });

      // ================= CALL STUDYSOLUTIONS =================

      let upstream;

      try {
        upstream = await fetch(
          `${STUDYSOLUTIONS_URL}/humanize`,
          {
            method: "POST",
            headers: {
              ...getStudySolutionsHeaders(),
              Accept: "application/x-ndjson"
            },
            body: JSON.stringify({
              text,
              model: "studysolutions",
              stream: true,
              user: firebaseUid,
              store: true
            }),
            signal: AbortSignal.timeout(120000)
          }
        );

      } catch (networkError) {
        // Submission outcome may be uncertain.
        // Do not refund automatically because the provider
        // might already have accepted the request.

        console.error(
          "[Humanizer] Ambiguous StudySolutions submission:",
          networkError
        );

        return res.status(504).json({
          error: "The submission outcome is uncertain. Check History before retrying."
        });
      }

      // ================= HANDLE PROVIDER ERROR =================

      if (!upstream.ok) {
        const providerError = await readJson(
          upstream
        ).catch(error => {
          error.status = upstream.status;

          return {
            error: error.message,
            status: upstream.status
          };
        });

        const status =
          providerError.status ||
          upstream.status;

        const definitiveRejection =
          status >= 400 &&
          status < 500 &&
          ![408, 409, 429].includes(status);

        if (definitiveRejection) {
          await refundBalance(
            firebaseUid,
            costUsd,
            "provider rejected request"
          );

          reserved = false;
        }

        return res.status(
          status >= 400 && status < 600
            ? status
            : 502
        ).json({
          error:
            providerError.error ||
            providerError.message ||
            "StudySolutions rejected the request"
        });
      }

      upstreamAccepted = true;

      // ================= STREAM RESPONSE =================

      res.status(200);

      res.setHeader(
        "Content-Type",
        "application/x-ndjson; charset=utf-8"
      );

      res.setHeader(
        "Cache-Control",
        "no-cache, no-transform"
      );

      res.setHeader(
        "X-Accel-Buffering",
        "no"
      );

      res.setHeader(
        "Transfer-Encoding",
        "chunked"
      );

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();

      let buffer = "";
      let providerErrorSeen = false;

      const processLine = async line => {
        if (!line.trim()) return;

        try {
          const event = JSON.parse(line);

          if (event.type === "error") {
            providerErrorSeen = true;
          }
        } catch {
          // Preserve original provider NDJSON.
        }
      };

      try {
        while (true) {
          const { value, done } =
            await reader.read();

          if (done) break;

          const chunk = decoder.decode(
            value,
            { stream: true }
          );

          buffer += chunk;

          const lines = buffer.split("\n");

          buffer = lines.pop() || "";

          for (const line of lines) {
            await processLine(line);
          }

          if (!res.destroyed) {
            res.write(chunk);
          }
        }

        buffer += decoder.decode();

        if (buffer.trim()) {
          await processLine(buffer);
        }

        if (buffer && !res.destroyed) {
          res.write(buffer);
        }

        // ================= STREAM ERROR REFUND =================

        if (providerErrorSeen) {
          await refundBalance(
            firebaseUid,
            costUsd,
            "provider emitted stream error"
          );

          reserved = false;
        }

        if (!res.destroyed) {
          res.end();
        }

      } catch (streamError) {
        // Provider may have completed even if connection dropped.
        // Check History before any manual reconciliation.

        console.error(
          "[Humanizer] Stream interrupted:",
          streamError
        );

        if (!res.destroyed) {
          res.end();
        }
      }

    } catch (error) {
      console.error(
        "[Humanizer] Request failed:",
        {
          message: error.message,
          status: error.status,
          reserved,
          upstreamAccepted
        }
      );

      if (!res.headersSent) {
        if (
          error.message === "SS_API_KEY is missing"
        ) {
          return res.status(500).json({
            error: "Humanization service is not configured"
          });
        }

        return res.status(502).json({
          error: "Unable to complete the humanization request"
        });
      }

      if (!res.destroyed) {
        res.end();
      }
    }
  }
);

// ================= HUMANIZATION HISTORY =================

// GET /api/humanize/history

router.get(
  "/history",
  requireLogin,
  async (req, res) => {
    try {
      const limit = Math.min(
        100,
        Math.max(
          1,
          Number.parseInt(req.query.limit, 10) || 20
        )
      );

      const params = new URLSearchParams({
        user: req.firebaseUser.uid,
        limit: String(limit)
      });

      if (
        typeof req.query.starting_after === "string" &&
        req.query.starting_after.trim()
      ) {
        params.set(
          "starting_after",
          req.query.starting_after.trim()
        );
      }

      const response = await fetch(
        `${STUDYSOLUTIONS_URL}/humanize?${params}`,
        {
          method: "GET",
          headers: getStudySolutionsHeaders(),
          signal: AbortSignal.timeout(20000)
        }
      );

      const data = await readJson(response);

      return res.json(data);

    } catch (error) {
      console.error(
        "[Humanizer] History list failed:",
        error
      );

      if (
        error.message === "SS_API_KEY is missing"
      ) {
        return res.status(500).json({
          error: "Humanization service is not configured"
        });
      }

      return res.status(error.status || 502).json({
        error:
          error.message ||
          "Unable to load Humanizer history"
      });
    }
  }
);

// ================= SINGLE HISTORY ITEM =================

// GET /api/humanize/history/:id

router.get(
  "/history/:id",
  requireLogin,
  async (req, res) => {
    try {
      const id = String(req.params.id || "");

      if (!/^req_[a-zA-Z0-9_-]+$/.test(id)) {
        return res.status(400).json({
          error: "Invalid history ID"
        });
      }

      const response = await fetch(
        `${STUDYSOLUTIONS_URL}/humanize/${encodeURIComponent(id)}`,
        {
          method: "GET",
          headers: getStudySolutionsHeaders(),
          signal: AbortSignal.timeout(20000)
        }
      );

      const data = await readJson(response);

      // Verify ownership if provider returns user.
      if (
        data.user &&
        data.user !== req.firebaseUser.uid
      ) {
        return res.status(404).json({
          error: "History item not found"
        });
      }

      // If provider omits user, verify through user's history.
      if (!data.user) {
        const params = new URLSearchParams({
          user: req.firebaseUser.uid,
          limit: "100"
        });

        const listResponse = await fetch(
          `${STUDYSOLUTIONS_URL}/humanize?${params}`,
          {
            headers: getStudySolutionsHeaders(),
            signal: AbortSignal.timeout(20000)
          }
        );

        const listData = await readJson(listResponse);

        const items = Array.isArray(listData)
          ? listData
          : (
              listData.results ||
              listData.data ||
              []
            );

        if (!items.some(item => item.id === id)) {
          return res.status(404).json({
            error: "History item not found"
          });
        }
      }

      return res.json(data);

    } catch (error) {
      console.error(
        "[Humanizer] History item failed:",
        error
      );

      if (
        error.message === "SS_API_KEY is missing"
      ) {
        return res.status(500).json({
          error: "Humanization service is not configured"
        });
      }

      return res.status(error.status || 502).json({
        error:
          error.message ||
          "Unable to open this history item"
      });
    }
  }
);

export default router;
