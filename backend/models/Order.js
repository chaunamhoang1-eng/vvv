
import mongoose from "mongoose";

// Report exclusion settings
const exclusionsSchema = new mongoose.Schema(
  {
    bibliography: {
      type: Boolean,
      default: true
    },

    quotes: {
      type: Boolean,
      default: false
    },

    citations: {
      type: Boolean,
      default: false
    },

    abstract: {
      type: Boolean,
      default: false
    },

    methods: {
      type: Boolean,
      default: false
    },

    min_match_words: {
      type: Number,
      default: 0,
      min: 0
    },

    min_source_percent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100
    }
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema({
  firebaseUid: {
    type: String,
    index: true,
    required: false
  },

  email: {
    type: String,
    required: true
  },

  filename: {
    type: String,
    required: true
  },

  storedName: {
    type: String,
    required: true
  },

  fileURL: {
    type: String,
    required: true
  },

  // Report exclusion settings selected during upload.
  exclusions: {
    type: exclusionsSchema,
    default: () => ({})
  },

  aiReport: {
    filename: String,
    storedName: String,
    percentage: Number
  },

  plagReport: {
    filename: String,
    storedName: String,
    percentage: Number
  },

  // EliteWorks scores, viewer link and report expiry.
  ai: {
    type: String,
    default: null
  },

  similarity: {
    type: String,
    default: null
  },

  viewerUrl: {
    type: String,
    default: null
  },

  reportsExpiresAt: {
    type: Date,
    default: null
  },

  aiReportAvailable: {
    type: Boolean,
    default: false
  },

  similarityReportAvailable: {
    type: Boolean,
    default: false
  },

  status: {
    type: String,
    enum: [
      "pending",
      "processing",
      "completed",
      "partial",
      "timeout",
      "failed"
    ],
    default: "pending"
  },

  processing: {
    type: Boolean,
    default: false
  },

  // Website upload reserves the credit in routes/upload.js.
  creditDeducted: {
    type: Boolean,
    default: false
  },

  retryCount: {
    type: Number,
    default: 0
  },

  // EliteWorks reconciliation fields (website orders only).
  providerCheckId: {
    type: String,
    default: null,
    index: true
  },

  providerStatus: {
    type: String,
    default: null
  },

  idempotencyKey: {
    type: String,
    default: null
  },

  processingStartedAt: {
    type: Date,
    default: null
  },

  lastPolledAt: {
    type: Date,
    default: null
  },

  errorMessage: {
    type: String,
    default: null
  },

  completedAt: {
    type: Date
  },

  completedBy: {
    type: String,
    default: null
  },

  source: {
    type: String,
    enum: ["website", "api"],
    default: "website"
  },

  discord_messages: [
    {
      url: String,
      messageId: String
    }
  ]
}, {
  timestamps: true
});

// Prevent duplicate orders for same file.
orderSchema.index(
  { email: 1, fileURL: 1 },
  { unique: true }
);

export default mongoose.model("Order", orderSchema);
