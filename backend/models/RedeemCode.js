
import mongoose from "mongoose";

const redeemCodeSchema = new mongoose.Schema(
  {
    codeHash: {
      type: String,
      required: true,
      unique: true,
      index: true
    },

    codePrefix: {
      type: String,
      required: true
    },

    reseller: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Reseller",
      required: true,
      index: true
    },

    resellerEmail: {
      type: String,
      required: true,
      lowercase: true,
      index: true
    },

    credits: {
      type: Number,
      required: true,
      min: 1
    },

    status: {
      type: String,
      enum: ["unused", "redeemed", "disabled"],
      default: "unused",
      index: true
    },

    redeemedBy: {
      firebaseUid: {
        type: String,
        default: null
      },
      email: {
        type: String,
        default: null,
        lowercase: true
      },
      userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
      }
    },

    redeemedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

export default mongoose.model("RedeemCode", redeemCodeSchema);
