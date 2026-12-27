
import mongoose from "mongoose";

const humanizeJobSchema = new mongoose.Schema(
  {
    halusJobId: {
      type: String,
      required: true,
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

    // Legacy field retained for existing job records.
    creditsCharged: {
      type: Number,
      default: 0,
      min: 0
    },

    // New USD-based charge stored in cents.
    // Example: $0.10 = 10 cents.
    costCents: {
      type: Number,
      default: 0,
      min: 0
    },

    wordsCharged: {
      type: Number,
      default: 0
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
