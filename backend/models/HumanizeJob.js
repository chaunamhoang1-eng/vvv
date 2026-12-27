
import mongoose from "mongoose";

const humanizeJobSchema = new mongoose.Schema(
  {
    // Legacy field retained for older Halus records.
    halusJobId: {
      type: String,
      default: null,
      index: true
    },

    // StudySolutions request ID.
    providerRequestId: {
      type: String,
      default: null,
      index: true
    },

    firebaseUid: {
      type: String,
      required: true,
      index: true
    },

    reference: {
      type: String,
      required: true,
      unique: true
    },

    status: {
      type: String,
      default: "pending"
    },

    wordCount: {
      type: Number,
      default: 0,
      min: 0
    },

    // Legacy billing field. New jobs use costCents.
    creditsCharged: {
      type: Number,
      default: 0,
      min: 0
    },

    // PlagX charge stored in cents.
    costCents: {
      type: Number,
      default: 0,
      min: 0
    },

    // StudySolutions usage information.
    wordsCharged: {
      type: Number,
      default: 0,
      min: 0
    },

    outputWords: {
      type: Number,
      default: 0,
      min: 0
    },

    resultText: {
      type: String,
      default: null
    },

    errorMessage: {
      type: String,
      default: null
    }
  },
  {
    timestamps: true
  }
);

export default mongoose.model("HumanizeJob", humanizeJobSchema);
