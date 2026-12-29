
import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    // ==========================================
    // BASIC ACCOUNT DETAILS
    // ==========================================

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true
    },

    username: {
      type: String,
      trim: true,
      default: null
    },

    password: {
      type: String,
      required: function () {
        return !this.firebaseUid;
      },
      default: undefined
    },

    // ==========================================
    // FIREBASE AUTHENTICATION
    // ==========================================

    firebaseUid: {
      type: String,
      default: null,
      index: true
    },

    isVerified: {
      type: Boolean,
      default: true
    },

    // ==========================================
    // EMAIL OTP VERIFICATION
    // ==========================================

    otpHash: {
      type: String,
      default: null
    },

    otpExpires: {
      type: Date,
      default: null
    },

    otpAttempts: {
      type: Number,
      default: 0,
      min: 0
    },

    otpLastSent: {
      type: Date,
      default: null
    },

    // ==========================================
    // PASSWORD RESET
    // ==========================================

    resetToken: {
      type: String,
      default: null
    },

    resetTokenExpire: {
      type: Date,
      default: null
    },

    // ==========================================
    // PLAGX CREDITS / PURCHASES
    // ==========================================

    hasPurchased: {
      type: Boolean,
      default: false
    },

    credits: {
      type: Number,
      default: 0,
      min: 0
    },

    purchasedAt: {
      type: Date,
      default: null
    },

    // ==========================================
    // HUMANIZER BALANCE
    // ==========================================

    humanizerBalance: {
      type: Number,
      default: 0,
      min: 0
    },

    // ==========================================
    // REFERRAL SYSTEM
    // ==========================================

    referralCode: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
      default: undefined
    },

    referredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },

    // ==========================================
    // REFERRAL REWARD TRACKING
    // ==========================================

    referralCount: {
      type: Number,
      default: 0,
      min: 0
    },

    referralRewards: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  {
    timestamps: true,
    versionKey: false
  }
);

// ==========================================
// INDEXES
// ==========================================

userSchema.index({ firebaseUid: 1 });
userSchema.index({ referredBy: 1 });

// ==========================================
// EXPORT MODEL
// ==========================================

const User =
  mongoose.models.User ||
  mongoose.model("User", userSchema);

export default User;
