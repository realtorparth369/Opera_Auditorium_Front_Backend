
import mongoose from "mongoose";

const { Schema } = mongoose;

/* =========================================================
   CART ITEM SCHEMA
   Supports reserved seating and general admission.
========================================================= */

const CartItemSchema = new Schema(
  {
    // Tessitura performance information
    performanceId: {
      type: Number,
      required: true,
      index: true,
    },

    performanceTitle: {
      type: String,
      default: "",
      trim: true,
    },

    performanceDate: {
      type: Date,
      default: null,
    },

    performanceTime: {
      type: String,
      default: "",
      trim: true,
    },

    productionId: {
      type: Number,
      default: null,
    },

    productionTitle: {
      type: String,
      default: "",
      trim: true,
    },

    // Ticket pricing information
    priceTypeId: {
      type: Number,
      default: null,
    },

    priceTypeName: {
      type: String,
      default: "",
      trim: true,
    },

    priceTypeDescription: {
      type: String,
      default: "",
      trim: true,
    },

    // Seating / zone information
    zoneId: {
      type: Number,
      default: null,
    },

    zoneName: {
      type: String,
      default: "",
      trim: true,
    },

    // Reserved-seat details
    seatId: {
      type: Number,
      default: null,
    },

    seatIds: {
      type: [Number],
      default: [],
    },

    section: {
      type: String,
      default: "",
      trim: true,
    },

    row: {
      type: String,
      default: "",
      trim: true,
    },

    seatNumber: {
      type: String,
      default: "",
      trim: true,
    },

    // "reserved" or "general_admission"
    admissionType: {
      type: String,
      enum: ["reserved", "general_admission"],
      default: "general_admission",
    },

    // General admission can have multiple tickets.
    // Reserved seating normally uses one quantity per seat.
    quantity: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator(value) {
          return Number.isInteger(value);
        },
        message: "Quantity must be a whole number.",
      },
    },

    // Amounts are stored as numeric currency values.
    // These are snapshots; Tessitura remains authoritative.
    unitPrice: {
      type: Number,
      default: 0,
      min: 0,
    },

    fees: {
      type: Number,
      default: 0,
      min: 0,
    },

    tax: {
      type: Number,
      default: 0,
      min: 0,
    },

    lineTotal: {
      type: Number,
      default: 0,
      min: 0,
    },

    currency: {
      type: String,
      default: "CAD",
      uppercase: true,
      trim: true,
    },

    // Tessitura cart line-item identifiers
    tessituraLineItemId: {
      type: Number,
      default: null,
    },

    tessituraSubLineItemId: {
      type: Number,
      default: null,
    },

    // Optional metadata for frontend display or syncing.
    // Do not store payment-card information here.
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },

    addedAt: {
      type: Date,
      default: Date.now,
    },

    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    _id: true,
  }
);

/* =========================================================
   CART SCHEMA
========================================================= */

const CartSchema = new Schema(
  {
    // Link to the MongoDB User document.
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    // Tessitura constituent identifier.
    constituentId: {
      type: Number,
      required: true,
      index: true,
    },

    // Tessitura cart/session identifiers.
    // Keep these server-side and never return them to the app.
    tessituraSessionKey: {
      type: String,
      default: null,
      select: false,
    },

    tessituraCookie: {
      type: String,
      default: null,
      select: false,
    },

    tessituraCartId: {
      type: String,
      default: null,
      index: true,
    },

    // Cart lifecycle
    status: {
      type: String,
      enum: [
        "open",
        "checkout",
        "completed",
        "abandoned",
        "expired",
      ],
      default: "open",
      index: true,
    },

    items: {
      type: [CartItemSchema],
      default: [],
    },

    // Cart totals are snapshots, not final ticket prices.
    subtotal: {
      type: Number,
      default: 0,
      min: 0,
    },

    fees: {
      type: Number,
      default: 0,
      min: 0,
    },

    tax: {
      type: Number,
      default: 0,
      min: 0,
    },

    total: {
      type: Number,
      default: 0,
      min: 0,
    },

    currency: {
      type: String,
      default: "CAD",
      uppercase: true,
      trim: true,
    },

    // Track whether the cart has been synchronized with Tessitura.
    lastSyncedAt: {
      type: Date,
      default: null,
    },

    syncStatus: {
      type: String,
      enum: ["pending", "synced", "failed"],
      default: "pending",
    },

    syncError: {
      type: String,
      default: null,
    },

    // Optional checkout reference.
    checkoutReference: {
      type: String,
      default: null,
    },

    expiresAt: {
      type: Date,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

/* =========================================================
   INDEXES
========================================================= */

// Quickly find a user's open cart.
CartSchema.index({
  userId: 1,
  status: 1,
  updatedAt: -1,
});

// Avoid duplicate open carts for the same user.
// Closed, completed, abandoned and expired carts can remain
// in the database as historical records.
CartSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: "open",
    },
  }
);

// Find carts using the Tessitura constituent identifier.
CartSchema.index({
  constituentId: 1,
  status: 1,
});

/* =========================================================
   AUTOMATIC TOTAL CALCULATION
========================================================= */

CartSchema.methods.recalculateTotals = function () {
  let subtotal = 0;
  let fees = 0;
  let tax = 0;

  for (const item of this.items) {
    const quantity = Number(item.quantity) || 0;
    const unitPrice = Number(item.unitPrice) || 0;
    const itemFees = Number(item.fees) || 0;
    const itemTax = Number(item.tax) || 0;

    subtotal += unitPrice * quantity;
    fees += itemFees;
    tax += itemTax;

    item.lineTotal =
      unitPrice * quantity + itemFees + itemTax;

    item.updatedAt = new Date();
  }

  this.subtotal = Number(subtotal.toFixed(2));
  this.fees = Number(fees.toFixed(2));
  this.tax = Number(tax.toFixed(2));

  this.total = Number(
    (this.subtotal + this.fees + this.tax).toFixed(2)
  );

  return this;
};

/* =========================================================
   MODEL EXPORT
========================================================= */

const Cart =
  mongoose.models.Cart ||
  mongoose.model("Cart", CartSchema);

export default Cart;
