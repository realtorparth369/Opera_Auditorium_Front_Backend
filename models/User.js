import mongoose from "mongoose";

const addressSchema = new mongoose.Schema(
  {
    addressLine1: { type: String, default: "", trim: true },
    addressLine2: { type: String, default: "", trim: true },
    street1: { type: String, default: "", trim: true },
    city: { type: String, default: "", trim: true },
    province: { type: String, default: "", trim: true },
    state: { type: String, default: "", trim: true },
    postalCode: { type: String, default: "", trim: true },
    country: { type: String, default: "", trim: true },
    countryId: { type: Number, default: null },
    provinceId: { type: Number, default: null },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    constituentId: {
      type: Number,
      required: true,
      unique: true,
      index: true,
      min: 1,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    firstName: { type: String, default: "", trim: true },
    middleName: { type: String, default: "", trim: true },
    lastName: { type: String, default: "", trim: true },
    phone: { type: String, default: "", trim: true },
    address: { type: addressSchema, default: () => ({}) },
    preferences: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    tessituraProfile: {
      prefixId: { type: Number, default: null },
      suffixId: { type: Number, default: null },
      emailId: { type: Number, default: null },
      phoneId: { type: Number, default: null },
      addressId: { type: Number, default: null },
    },
    accountStatus: {
      type: String,
      enum: ["active", "disabled"],
      default: "active",
    },
    lastLoginAt: { type: Date, default: null },
    profileSyncedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

userSchema.index({ constituentId: 1 }, { unique: true });

const User = mongoose.models.User || mongoose.model("User", userSchema);
export default User;
