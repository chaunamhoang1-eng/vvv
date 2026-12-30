
import mongoose from "mongoose";

const resellerSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true
    },

    firebaseUid: {
      type: String,
      default: null,
      index: true
    },

    turnitinChecks: {
      type: Number,
      default: 0,
      min: 0
    },

    isActive: {
      type: Boolean,
      default: true
    },

    createdBy: {
      type: String,
      default: null
    },

    lastDepositAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

export default mongoose.model("Reseller", resellerSchema);
