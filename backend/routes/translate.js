
import express from "express";

const router = express.Router();

// Supported language codes
const SUPPORTED_LANGUAGES = new Set([
  "en", "hi", "es", "fr", "de", "pt",
  "zh-CN", "zh-TW", "it", "ja", "ko",
  "ru", "ar", "nl", "tr", "bn"
]);

// POST /api/translate
router.post("/", async (req, res) => {
  try {
    const {
      text,
      sourceLanguage = "en",
      targetLanguage
    } = req.body;

    if (typeof text !== "string" || !text.trim()) {
      return res.status(400).json({
        success: false,
        error: "Text is required."
      });
    }

    if (Buffer.byteLength(text, "utf8") > 450) {
      return res.status(400).json({
        success: false,
        error: "Text is too long. Maximum size is 450 UTF-8 bytes per request."
      });
    }

    if (
      !SUPPORTED_LANGUAGES.has(sourceLanguage) ||
      !SUPPORTED_LANGUAGES.has(targetLanguage)
    ) {
      return res.status(400).json({
        success: false,
        error: "Unsupported source or target language."
      });
    }

    const params = new URLSearchParams({
      q: text,
      langpair: `${sourceLanguage}|${targetLanguage}`
    });

    if (process.env.MYMEMORY_EMAIL) {
      params.set("de", process.env.MYMEMORY_EMAIL);
    }

    const apiResponse = await fetch(
      `https://api.mymemory.translated.net/get?${params.toString()}`
    );

    if (!apiResponse.ok) {
      throw new Error("MyMemory service request failed.");
    }

    const result = await apiResponse.json();

    if (
      result.responseStatus !== 200 ||
      !result.responseData?.translatedText
    ) {
      return res.status(502).json({
        success: false,
        error: result.responseDetails || "Translation failed."
      });
    }

    return res.json({
      success: true,
      originalText: text,
      translatedText: result.responseData.translatedText,
      sourceLanguage,
      targetLanguage
    });

  } catch (error) {
    console.error("Translation API error:", error);

    return res.status(500).json({
      success: false,
      error: "Internal translation error."
    });
  }
});

export default router;
