import express from "express";
import User from "../models/user.js";

const router = express.Router();

const STUDYSOLUTIONS_URL = "https://www.studysolutions.app/api/v1";
const MAX_WORDS = 25000;
const MIN_WORDS = 10;

function requireLogin(req, res, next) {
  if (!req.firebaseUser?.uid) {
    return res.status(401).json({
      error: "Login required"
    });
  }

  next();
}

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

function countWords(value) {
  const text = String(value || "").trim();

  return text
    ? text.split(/\s+/u).length
    : 0;
}

// $0.10 per 1,000 words.
// Integer cents prevent floating-point billing errors.
function calculateCostCents(words) {
  return words > 0
    ? Math.ceil(words / 100)
    : 0;
}

function usd(cents) {
  return Number(
    (Number(cents || 0) / 100).toFixed(2)
  );
}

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

async function refundBalance(
  firebaseUid,
  costCents,
  reason
) {
  if (!costCents) return;

  const result = await User.updateOne(
    { firebaseUid },
    {
      $inc: {
        humanizerBalanceCents: costCents
      }
    }
  );

  if (result.modifiedCount !== 1) {
    console.error("[Humanizer] Refund failed", {
      firebaseUid,
      costCents,
      reason
    });

    throw new Error(
      "Could not refund Humanizer balance"
    );
  }
}

// GET /api/humanize/credits
router.get(
  "/credits",
  requireLogin,
  async (req, res) => {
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

      const humanizerBalanceCents =
        user.humanizerBalanceCents ?? 0;

      return res.json({
        humanizerBalanceCents,
        humanizerBalanceUsd: usd(
          humanizerBalanceCents
        )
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

// POST /api/humanize
// Proxies StudySolutions NDJSON to the browser.
// SS_API_KEY stays private on the server.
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

    const costCents = calculateCostCents(words);

    let reserved = false;
    let upstreamAccepted = false;

    try {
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

      const balanceBefore =
        account.humanizerBalanceCents ?? 0;

      // Atomically reserve the user's balance.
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
          costCents,
          costUsd: usd(costCents),
          humanizerBalanceCents: balanceBefore,
          humanizerBalanceUsd: usd(balanceBefore)
        });
      }

      reserved = true;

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
        // A network failure may happen after the provider
        // has accepted the request. Avoid an unsafe refund.
        console.error(
          "[Humanizer] Ambiguous StudySolutions submission:",
          networkError
        );

        return res.status(504).json({
          error: "The submission outcome is uncertain. Check History before retrying."
        });
      }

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
            costCents,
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
          // Preserve the original provider NDJSON.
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

        if (providerErrorSeen) {
          await refundBalance(
            firebaseUid,
            costCents,
            "provider emitted stream error"
          );

          reserved = false;
        }

        if (!res.destroyed) {
          res.end();
        }
      } catch (streamError) {
        // The provider may have completed even if the
        // client connection dropped. Check History.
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

// GET /api/humanize/history?limit=20&starting_after=req_...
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

      // Verify ownership if the provider returns user.
      if (
        data.user &&
        data.user !== req.firebaseUser.uid
      ) {
        return res.status(404).json({
          error: "History item not found"
        });
      }

      // If provider omits user, confirm the item
      // exists in this authenticated user's history.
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
