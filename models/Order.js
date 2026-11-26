
import mongoose from "mongoose";
import { randomBytes } from "node:crypto";

const { Schema } = mongoose;

/* =========================================================
   CALGARY OPERA — ORDER ITEM SCHEMA

   Stores a historical snapshot of each purchased ticket.
========================================================= */

const OrderItemSchema = new Schema(
  {
    // Tessitura performance details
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

    // Seating information
    admissionType: {
      type: String,
      enum: ["reserved", "general_admission"],
      default: "general_admission",
    },

    zoneId: {
      type: Number,
      default: null,
    },

    zoneName: {
      type: String,
      default: "",
      trim: true,
    },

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

    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator(value) {
          return Number.isInteger(value);
        },
        message: "Ticket quantity must be a whole number.",
      },
    },

    // Purchase-time price snapshot
    unitPrice: {
      type: Number,
      required: true,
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
      required: true,
      min: 0,
    },

    currency: {
      type: String,
      default: "CAD",
      uppercase: true,
      trim: true,
    },

    // Tessitura ticket identifiers
    tessituraLineItemId: {
      type: Number,
      default: null,
    },

    tessituraSubLineItemId: {
      type: Number,
      default: null,
    },

    tessituraTicketId: {
      type: String,
      default: null,
      trim: true,
    },

    // Ticket lifecycle, separate from the order lifecycle
    ticketStatus: {
      type: String,
      enum: [
        "active",
        "cancelled",
        "refunded",
        "exchanged",
        "unknown",
      ],
      default: "active",
    },

    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    _id: true,
  }
);

/* =========================================================
   PAYMENT RECORD SCHEMA

   Store payment references and status only.
   Never store full card numbers, CVV or payment credentials.
========================================================= */

const PaymentSchema = new Schema(
  {
    paymentReference: {
      type: String,
      default: null,
      trim: true,
    },

    tessituraPaymentId: {
      type: String,
      default: null,
      trim: true,
    },

    paymentMethod: {
      type: String,
      default: "",
      trim: true,
    },

    status: {
      type: String,
      enum: [
        "pending",
        "authorized",
        "paid",
        "failed",
        "partially_refunded",
        "refunded",
        "unknown",
      ],
      default: "pending",
    },

    amount: {
      type: Number,
      required: true,
      min: 0,
    },

    currency: {
      type: String,
      default: "CAD",
      uppercase: true,
      trim: true,
    },

    paidAt: {
      type: Date,
      default: null,
    },

    refundedAmount: {
      type: Number,
      default: 0,
      min: 0,
    },

    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    _id: true,
  }
);

/* =========================================================
   ORDER SCHEMA
========================================================= */

const OrderSchema = new Schema(
  {
    // MongoDB user reference
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    // Tessitura customer identifier
    constituentId: {
      type: Number,
      required: true,
      index: true,
    },

    // Customer-facing order reference
    orderNumber: {
      type: String,
      required: true,
      unique: true,
      default: () =>
        `CO-${Date.now()}-${randomBytes(4).toString("hex").toUpperCase()}`,
      trim: true,
    },

    // Tessitura order references
    tessituraOrderId: {
      type: String,
      default: null,
      trim: true,
    },

    tessituraOrderNumber: {
      type: String,
      default: null,
      trim: true,
    },

    tessituraCartId: {
      type: String,
      default: null,
      trim: true,
    },

    // Optional idempotency key to help prevent duplicate
    // order records when processing checkout retries.
    checkoutReference: {
      type: String,
      default: null,
      trim: true,
    },

    // Order lifecycle
    status: {
      type: String,
      enum: [
        "pending",
        "processing",
        "confirmed",
        "completed",
        "cancelled",
        "failed",
        "partially_refunded",
        "refunded",
      ],
      default: "pending",
      index: true,
    },

    // Payment lifecycle
    paymentStatus: {
      type: String,
      enum: [
        "pending",
        "authorized",
        "paid",
        "failed",
        "partially_refunded",
        "refunded",
        "unknown",
      ],
      default: "pending",
      index: true,
    },

    items: {
      type: [OrderItemSchema],
      default: [],
    },

    payments: {
      type: [PaymentSchema],
      default: [],
    },

    // Purchase totals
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

    discount: {
      type: Number,
      default: 0,
      min: 0,
    },

    total: {
      type: Number,
      default: 0,
      min: 0,
    },

    refundedAmount: {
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

    // Customer details captured at checkout
    customer: {
      firstName: {
        type: String,
        default: "",
        trim: true,
      },

      lastName: {
        type: String,
        default: "",
        trim: true,
      },

      email: {
        type: String,
        default: "",
        trim: true,
        lowercase: true,
      },

      phone: {
        type: String,
        default: "",
        trim: true,
      },
    },

    // Billing address snapshot, if required
    billingAddress: {
      address1: {
        type: String,
        default: "",
        trim: true,
      },

      address2: {
        type: String,
        default: "",
        trim: true,
      },

      city: {
        type: String,
        default: "",
        trim: true,
      },

      province: {
        type: String,
        default: "",
        trim: true,
      },

      postalCode: {
        type: String,
        default: "",
        trim: true,
      },

      country: {
        type: String,
        default: "",
        trim: true,
      },
    },

    // Receipt / ticket delivery
    receiptNumber: {
      type: String,
      default: null,
      trim: true,
    },

    receiptUrl: {
      type: String,
      default: null,
      trim: true,
    },

    confirmationEmailSentAt: {
      type: Date,
      default: null,
    },

    // Order lifecycle dates
    orderedAt: {
      type: Date,
      default: null,
    },

    confirmedAt: {
      type: Date,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    cancelledAt: {
      type: Date,
      default: null,
    },

    refundedAt: {
      type: Date,
      default: null,
    },

    // Synchronization with Tessitura
    syncStatus: {
      type: String,
      enum: ["pending", "synced", "failed"],
      default: "pending",
      index: true,
    },

    lastSyncedAt: {
      type: Date,
      default: null,
    },

    syncError: {
      type: String,
      default: null,
    },

    // Optional details returned by Tessitura.
    // Do not put credentials or card data here.
    tessituraResponse: {
      type: Schema.Types.Mixed,
      default: null,
      select: false,
    },

    notes: {
      type: String,
      default: "",
      trim: true,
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

// Efficient customer order history
OrderSchema.index({
  userId: 1,
  createdAt: -1,
});

// Efficient lookup by Tessitura constituent
OrderSchema.index({
  constituentId: 1,
  createdAt: -1,
});

// Find orders by their Tessitura order identifier.
// Multiple null values are allowed.
OrderSchema.index(
  { tessituraOrderId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      tessituraOrderId: { $type: "string" },
    },
  }
);

// Avoid duplicate local orders for the same checkout reference.
OrderSchema.index(
  { checkoutReference: 1 },
  {
    unique: true,
    partialFilterExpression: {
      checkoutReference: { $type: "string" },
    },
  }
);

// Admin order search
OrderSchema.index({
  status: 1,
  createdAt: -1,
});

OrderSchema.index({
  paymentStatus: 1,
  createdAt: -1,
});

/* =========================================================
   TOTAL CALCULATION
========================================================= */

OrderSchema.methods.recalculateTotals = function () {
  let subtotal = 0;
  let fees = 0;
  let tax = 0;

  for (const item of this.items) {
    const quantity = Number(item.quantity) || 0;
    const unitPrice = Number(item.unitPrice) || 0;
    const itemFees = Number(item.fees) || 0;
    const itemTax = Number(item.tax) || 0;

    item.lineTotal = Number(
      (unitPrice * quantity + itemFees + itemTax).toFixed(2)
    );

    subtotal += unitPrice * quantity;
    fees += itemFees;
    tax += itemTax;
  }

  this.subtotal = Number(subtotal.toFixed(2));
  this.fees = Number(fees.toFixed(2));
  this.tax = Number(tax.toFixed(2));

  this.total = Number(
    (
      this.subtotal +
      this.fees +
      this.tax -
      (Number(this.discount) || 0)
    ).toFixed(2)
  );

  return this;
};

/* =========================================================
   MODEL EXPORT
========================================================= */

const Order =
  mongoose.models.Order ||
  mongoose.model("Order", OrderSchema);

export default Order;
