
import mongoose from "mongoose";
import Order from "../models/Order.js";

/* =========================================================
   CALGARY OPERA — ORDER CONTROLLER

   Responsibilities:
   - Get authenticated customer's order history.
   - Get one order with ownership verification.
   - Save/update an order after trusted Tessitura checkout.
   - Keep MongoDB order history synchronized.

   Important:
   Never accept client-submitted payment status, order totals,
   or Tessitura confirmation as proof of a purchase.
========================================================= */

/* =========================================================
   HELPERS
========================================================= */

function getAuthenticatedUser(req, res) {
  const userId = req.user?._id || req.user?.id;
  const constituentId = Number(req.user?.constituentId);

  if (!userId || !mongoose.isValidObjectId(userId)) {
    res.status(401).json({
      success: false,
      msg: "Authentication required. Please log in again.",
    });

    return null;
  }

  if (!Number.isSafeInteger(constituentId) || constituentId <= 0) {
    res.status(401).json({
      success: false,
      msg: "A valid Tessitura customer account is required.",
    });

    return null;
  }

  return {
    userId: new mongoose.Types.ObjectId(userId),
    constituentId,
  };
}

function sendError(res, error, message = "Order operation failed") {
  console.error(`[ORDER ERROR] ${message}:`, {
    message: error.message,
    status: error.status,
  });

  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status < 600
      ? error.status
      : 500;

  return res.status(status).json({
    success: false,
    msg: message,
    error:
      process.env.NODE_ENV === "production"
        ? undefined
        : error.message,
  });
}

function getPagination(query) {
  const pageValue = Number.parseInt(query.page, 10);
  const limitValue = Number.parseInt(query.limit, 10);

  const page =
    Number.isInteger(pageValue) && pageValue > 0 ? pageValue : 1;

  const limit =
    Number.isInteger(limitValue) && limitValue > 0
      ? Math.min(limitValue, 50)
      : 10;

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toNullableString(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  return String(value);
}

function toNullableNumber(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

/* =========================================================
   1. GET MY ORDER HISTORY

   GET /api/orders
   GET /api/orders?page=1&limit=10
   GET /api/orders?status=confirmed
========================================================= */

export async function getMyOrders(req, res) {
  try {
    const user = getAuthenticatedUser(req, res);
    if (!user) return;

    const { page, limit, skip } = getPagination(req.query);

    const filter = {
      userId: user.userId,
      constituentId: user.constituentId,
    };

    // Optional status filter.
    const allowedStatuses = [
      "pending",
      "processing",
      "confirmed",
      "completed",
      "cancelled",
      "failed",
      "partially_refunded",
      "refunded",
    ];

    if (req.query.status) {
      const status = String(req.query.status).toLowerCase();

      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
          success: false,
          msg: "Invalid order status filter.",
          allowedStatuses,
        });
      }

      filter.status = status;
    }

    // Optional search by order number or Tessitura order number.
    if (req.query.search) {
      const search = String(req.query.search).trim().slice(0, 100);

      if (search) {
        const safeSearch = escapeRegex(search);

        filter.$or = [
          { orderNumber: { $regex: safeSearch, $options: "i" } },
          {
            tessituraOrderNumber: {
              $regex: safeSearch,
              $options: "i",
            },
          },
        ];
      }
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .select("-tessituraResponse")
        .sort({ orderedAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),

      Order.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      orders,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: skip + orders.length < total,
        hasPreviousPage: page > 1,
      },
    });
  } catch (error) {
    return sendError(res, error, "Failed to load order history.");
  }
}

/* =========================================================
   2. GET ONE ORDER

   GET /api/orders/:orderId

   Accepts MongoDB order ID or customer-facing order number.
   Only returns orders belonging to the authenticated user.
========================================================= */

export async function getOrderById(req, res) {
  try {
    const user = getAuthenticatedUser(req, res);
    if (!user) return;

    const identifier = String(req.params.orderId || "").trim();

    if (!identifier) {
      return res.status(400).json({
        success: false,
        msg: "Order ID is required.",
      });
    }

    const ownershipFilter = {
      userId: user.userId,
      constituentId: user.constituentId,
    };

    let order = null;

    if (mongoose.isValidObjectId(identifier)) {
      order = await Order.findOne({
        ...ownershipFilter,
        _id: identifier,
      })
        .select("-tessituraResponse")
        .lean();
    }

    if (!order) {
      order = await Order.findOne({
        ...ownershipFilter,
        orderNumber: identifier,
      })
        .select("-tessituraResponse")
        .lean();
    }

    if (!order) {
      return res.status(404).json({
        success: false,
        msg: "Order not found.",
      });
    }

    return res.json({
      success: true,
      order,
    });
  } catch (error) {
    return sendError(res, error, "Failed to load order details.");
  }
}

/* =========================================================
   3. SAVE ORDER AFTER SUCCESSFUL TESSITURA CHECKOUT

   This is an INTERNAL SERVER-SIDE HELPER.

   Do not expose it as a public route. Call it only after
   your server has received a successful Tessitura checkout
   response.

   Arguments:
   {
     user: authenticated MongoDB user,
     cart: completed MongoDB Cart document,
     tessituraResponse: response from Tessitura checkout,
     checkoutReference: stable idempotency reference,
     confirmedTotals: optional totals verified from Tessitura,
     confirmedItems: optional ticket items verified from Tessitura
   }

   Do not pass data here directly from the mobile client.
========================================================= */

export async function saveOrderFromCheckout({
  user,
  cart,
  tessituraResponse,
  checkoutReference,
  confirmedTotals,
  confirmedItems,
}) {
  if (!user?._id || !user?.constituentId) {
    throw new Error("A valid authenticated user is required.");
  }

  if (!cart?._id || !cart?.tessituraCartId) {
    throw new Error("A valid Tessitura cart is required.");
  }

  if (!tessituraResponse || typeof tessituraResponse !== "object") {
    throw new Error("A successful Tessitura checkout response is required.");
  }

  if (!mongoose.isValidObjectId(user._id)) {
    throw new Error("Invalid MongoDB user ID.");
  }

  const constituentId = Number(user.constituentId);

  if (!Number.isSafeInteger(constituentId) || constituentId <= 0) {
    throw new Error("Invalid Tessitura constituent ID.");
  }

  const stableReference = String(
    checkoutReference || cart.checkoutReference || ""
  ).trim();

  if (!stableReference) {
    throw new Error(
      "A stable checkoutReference is required to prevent duplicate orders."
    );
  }

  // The caller must pass confirmed data only when it has actually
  // been verified from Tessitura. Otherwise preserve cart snapshots.
  const sourceItems = Array.isArray(confirmedItems)
    ? confirmedItems
    : cart.items || [];

  const items = sourceItems.map((item) => ({
    performanceId: Number(item.performanceId),
    performanceTitle: String(item.performanceTitle || ""),
    performanceDate: item.performanceDate || null,
    performanceTime: String(item.performanceTime || ""),

    productionId: toNullableNumber(item.productionId),
    productionTitle: String(item.productionTitle || ""),

    priceTypeId: toNullableNumber(item.priceTypeId),
    priceTypeName: String(item.priceTypeName || ""),

    admissionType:
      item.admissionType === "reserved"
        ? "reserved"
        : "general_admission",

    zoneId: toNullableNumber(item.zoneId),
    zoneName: String(item.zoneName || ""),

    seatId: toNullableNumber(item.seatId),
    seatIds: Array.isArray(item.seatIds)
      ? item.seatIds.map(Number).filter(Number.isFinite)
      : [],

    section: String(item.section || ""),
    row: String(item.row || ""),
    seatNumber: String(item.seatNumber || ""),

    quantity: Number(item.quantity || 1),
    unitPrice: Number(item.unitPrice || 0),
    fees: Number(item.fees || 0),
    tax: Number(item.tax || 0),
    lineTotal: Number(item.lineTotal || 0),
    currency: String(item.currency || cart.currency || "CAD").toUpperCase(),

    tessituraLineItemId: toNullableNumber(item.tessituraLineItemId),
    tessituraSubLineItemId: toNullableNumber(
      item.tessituraSubLineItemId
    ),
    tessituraTicketId: toNullableString(item.tessituraTicketId),

    ticketStatus: "active",
    metadata: item.metadata || {},
  }));

  if (items.length === 0) {
    throw new Error(
      "Cannot save a completed order without ticket items."
    );
  }

  for (const item of items) {
    if (
      !Number.isSafeInteger(item.performanceId) ||
      item.performanceId <= 0 ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity <= 0 ||
      !Number.isFinite(item.unitPrice) ||
      item.unitPrice < 0
    ) {
      throw new Error("Order contains invalid ticket item data.");
    }
  }

  const subtotal = Number(
    confirmedTotals?.subtotal ?? cart.subtotal ?? 0
  );

  const fees = Number(confirmedTotals?.fees ?? cart.fees ?? 0);
  const tax = Number(confirmedTotals?.tax ?? cart.tax ?? 0);
  const discount = Number(confirmedTotals?.discount ?? 0);

  const total = Number(
    confirmedTotals?.total ?? cart.total ?? 0
  );

  for (const [name, value] of Object.entries({
    subtotal,
    fees,
    tax,
    discount,
    total,
  })) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`Invalid confirmed order ${name}.`);
    }
  }

  // Map only documented/known response fields. Review these field
  // names against the actual response from your Tessitura setup.
  const tessituraOrderId = toNullableString(
    tessituraResponse.OrderId ?? tessituraResponse.Order?.Id
  );

  const tessituraOrderNumber = toNullableString(
    tessituraResponse.OrderNumber ??
      tessituraResponse.Order?.OrderNumber
  );

  const customer = {
    firstName: String(user.firstName || user.first_name || ""),
    lastName: String(user.lastName || user.last_name || ""),
    email: String(user.email || "").toLowerCase(),
    phone: String(user.phone || ""),
  };

  const existingOrder = await Order.findOne({
    userId: user._id,
    checkoutReference: stableReference,
  });

  if (existingOrder) {
    // Idempotent retry: return the existing record instead of
    // inserting a second order for the same checkout reference.
    return existingOrder;
  }

  const orderData = {
    userId: user._id,
    constituentId,
    tessituraCartId: String(cart.tessituraCartId),

    checkoutReference: stableReference,

    tessituraOrderId,
    tessituraOrderNumber,

    status: "confirmed",
    paymentStatus: "unknown",

    items,

    subtotal,
    fees,
    tax,
    discount,
    total,

    currency: String(cart.currency || "CAD").toUpperCase(),
    customer,

    orderedAt: new Date(),
    confirmedAt: new Date(),

    syncStatus: "synced",
    lastSyncedAt: new Date(),

    // Avoid persisting the entire response unless required.
    // The schema has a select:false field for this purpose.
  };

  try {
    return await Order.create(orderData);
  } catch (error) {
    // Handle a race where two requests use the same checkout reference.
    if (error.code === 11000) {
      const duplicate = await Order.findOne({
        userId: user._id,
        checkoutReference: stableReference,
      });

      if (duplicate) return duplicate;
    }

    throw error;
  }
}

/* =========================================================
   4. GET UPCOMING ORDERS

   GET /api/orders/upcoming
========================================================= */

export async function getUpcomingOrders(req, res) {
  try {
    const user = getAuthenticatedUser(req, res);
    if (!user) return;

    const now = new Date();

    const orders = await Order.find({
      userId: user.userId,
      constituentId: user.constituentId,

      status: {
        $in: ["confirmed", "completed"],
      },

      "items.performanceDate": {
        $gte: now,
      },
    })
      .select("-tessituraResponse")
      .sort({ "items.performanceDate": 1, orderedAt: -1 })
      .limit(100)
      .lean();

    return res.json({
      success: true,
      orders,
    });
  } catch (error) {
    return sendError(res, error, "Failed to load upcoming orders.");
  }
}

/* =========================================================
   5. GET PAST ORDERS

   GET /api/orders/past
========================================================= */

export async function getPastOrders(req, res) {
  try {
    const user = getAuthenticatedUser(req, res);
    if (!user) return;

    const now = new Date();

    const orders = await Order.find({
      userId: user.userId,
      constituentId: user.constituentId,

      "items.performanceDate": {
        $lt: now,
      },
    })
      .select("-tessituraResponse")
      .sort({ "items.performanceDate": -1, orderedAt: -1 })
      .limit(100)
      .lean();

    return res.json({
      success: true,
      orders,
    });
  } catch (error) {
    return sendError(res, error, "Failed to load past orders.");
  }
}









































// import mongoose from "mongoose";
// import Order from "../models/Order.js";

// /* =========================================================
//    CALGARY OPERA — ORDER CONTROLLER

//    Responsibilities:
//    - Get authenticated customer's order history.
//    - Get one order with ownership verification.
//    - Save/update an order after trusted Tessitura checkout.
//    - Keep MongoDB order history synchronized.

//    Important:
//    Never accept client-submitted payment status, order totals,
//    or Tessitura confirmation as proof of a purchase.
// ========================================================= */

// /* =========================================================
//    HELPERS
// ========================================================= */

// function getAuthenticatedUser(req, res) {
//   const userId = req.user?._id || req.user?.id;
//   const constituentId = Number(req.user?.constituentId);

//   if (!userId || !mongoose.isValidObjectId(userId)) {
//     res.status(401).json({
//       success: false,
//       msg: "Authentication required. Please log in again.",
//     });

//     return null;
//   }

//   if (!Number.isSafeInteger(constituentId) || constituentId <= 0) {
//     res.status(401).json({
//       success: false,
//       msg: "A valid Tessitura customer account is required.",
//     });

//     return null;
//   }

//   return {
//     userId: new mongoose.Types.ObjectId(userId),
//     constituentId,
//   };
// }

// function sendError(res, error, message = "Order operation failed") {
//   console.error(`[ORDER ERROR] ${message}:`, {
//     message: error.message,
//     status: error.status,
//   });

//   const status =
//     Number.isInteger(error.status) &&
//     error.status >= 400 &&
//     error.status < 600
//       ? error.status
//       : 500;

//   return res.status(status).json({
//     success: false,
//     msg: message,
//     error:
//       process.env.NODE_ENV === "production"
//         ? undefined
//         : error.message,
//   });
// }

// function getPagination(query) {
//   const pageValue = Number.parseInt(query.page, 10);
//   const limitValue = Number.parseInt(query.limit, 10);

//   const page =
//     Number.isInteger(pageValue) && pageValue > 0 ? pageValue : 1;

//   const limit =
//     Number.isInteger(limitValue) && limitValue > 0
//       ? Math.min(limitValue, 50)
//       : 10;

//   return {
//     page,
//     limit,
//     skip: (page - 1) * limit,
//   };
// }

// function escapeRegex(value) {
//   return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// }

// function toNullableString(value) {
//   if (value === undefined || value === null || value === "") {
//     return null;
//   }

//   return String(value);
// }

// function toNullableNumber(value) {
//   if (value === undefined || value === null || value === "") {
//     return null;
//   }

//   const number = Number(value);

//   return Number.isFinite(number) ? number : null;
// }

// /* =========================================================
//    1. GET MY ORDER HISTORY

//    GET /api/orders
//    GET /api/orders?page=1&limit=10
//    GET /api/orders?status=confirmed
// ========================================================= */

// export async function getMyOrders(req, res) {
//   try {
//     const user = getAuthenticatedUser(req, res);
//     if (!user) return;

//     const { page, limit, skip } = getPagination(req.query);

//     const filter = {
//       userId: user.userId,
//       constituentId: user.constituentId,
//     };

//     // Optional status filter.
//     const allowedStatuses = [
//       "pending",
//       "processing",
//       "confirmed",
//       "completed",
//       "cancelled",
//       "failed",
//       "partially_refunded",
//       "refunded",
//     ];

//     if (req.query.status) {
//       const status = String(req.query.status).toLowerCase();

//       if (!allowedStatuses.includes(status)) {
//         return res.status(400).json({
//           success: false,
//           msg: "Invalid order status filter.",
//           allowedStatuses,
//         });
//       }

//       filter.status = status;
//     }

//     // Optional search by order number or Tessitura order number.
//     if (req.query.search) {
//       const search = String(req.query.search).trim().slice(0, 100);

//       if (search) {
//         const safeSearch = escapeRegex(search);

//         filter.$or = [
//           { orderNumber: { $regex: safeSearch, $options: "i" } },
//           {
//             tessituraOrderNumber: {
//               $regex: safeSearch,
//               $options: "i",
//             },
//           },
//         ];
//       }
//     }

//     const [orders, total] = await Promise.all([
//       Order.find(filter)
//         .select("-tessituraResponse")
//         .sort({ orderedAt: -1, createdAt: -1 })
//         .skip(skip)
//         .limit(limit)
//         .lean(),

//       Order.countDocuments(filter),
//     ]);

//     return res.json({
//       success: true,
//       orders,
//       pagination: {
//         page,
//         limit,
//         total,
//         totalPages: Math.ceil(total / limit),
//         hasNextPage: skip + orders.length < total,
//         hasPreviousPage: page > 1,
//       },
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load order history.");
//   }
// }

// /* =========================================================
//    2. GET ONE ORDER

//    GET /api/orders/:orderId

//    Accepts MongoDB order ID or customer-facing order number.
//    Only returns orders belonging to the authenticated user.
// ========================================================= */

// export async function getOrderById(req, res) {
//   try {
//     const user = getAuthenticatedUser(req, res);
//     if (!user) return;

//     const identifier = String(req.params.orderId || "").trim();

//     if (!identifier) {
//       return res.status(400).json({
//         success: false,
//         msg: "Order ID is required.",
//       });
//     }

//     const ownershipFilter = {
//       userId: user.userId,
//       constituentId: user.constituentId,
//     };

//     let order = null;

//     if (mongoose.isValidObjectId(identifier)) {
//       order = await Order.findOne({
//         ...ownershipFilter,
//         _id: identifier,
//       })
//         .select("-tessituraResponse")
//         .lean();
//     }

//     if (!order) {
//       order = await Order.findOne({
//         ...ownershipFilter,
//         orderNumber: identifier,
//       })
//         .select("-tessituraResponse")
//         .lean();
//     }

//     if (!order) {
//       return res.status(404).json({
//         success: false,
//         msg: "Order not found.",
//       });
//     }

//     return res.json({
//       success: true,
//       order,
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load order details.");
//   }
// }

// /* =========================================================
//    3. SAVE ORDER AFTER SUCCESSFUL TESSITURA CHECKOUT

//    This is an INTERNAL SERVER-SIDE HELPER.

//    Do not expose it as a public route. Call it only after
//    your server has received a successful Tessitura checkout
//    response.

//    Arguments:
//    {
//      user: authenticated MongoDB user,
//      cart: completed MongoDB Cart document,
//      tessituraResponse: response from Tessitura checkout,
//      checkoutReference: stable idempotency reference,
//      confirmedTotals: optional totals verified from Tessitura,
//      confirmedItems: optional ticket items verified from Tessitura
//    }

//    Do not pass data here directly from the mobile client.
// ========================================================= */

// export async function saveOrderFromCheckout({
//   user,
//   cart,
//   tessituraResponse,
//   checkoutReference,
//   confirmedTotals,
//   confirmedItems,
// }) {
//   if (!user?._id || !user?.constituentId) {
//     throw new Error("A valid authenticated user is required.");
//   }

//   if (!cart?._id || !cart?.tessituraCartId) {
//     throw new Error("A valid Tessitura cart is required.");
//   }

//   if (!tessituraResponse || typeof tessituraResponse !== "object") {
//     throw new Error("A successful Tessitura checkout response is required.");
//   }

//   if (!mongoose.isValidObjectId(user._id)) {
//     throw new Error("Invalid MongoDB user ID.");
//   }

//   const constituentId = Number(user.constituentId);

//   if (!Number.isSafeInteger(constituentId) || constituentId <= 0) {
//     throw new Error("Invalid Tessitura constituent ID.");
//   }

//   const stableReference = String(
//     checkoutReference || cart.checkoutReference || ""
//   ).trim();

//   if (!stableReference) {
//     throw new Error(
//       "A stable checkoutReference is required to prevent duplicate orders."
//     );
//   }

//   // The caller must pass confirmed data only when it has actually
//   // been verified from Tessitura. Otherwise preserve cart snapshots.
//   const sourceItems = Array.isArray(confirmedItems)
//     ? confirmedItems
//     : cart.items || [];

//   const items = sourceItems.map((item) => ({
//     performanceId: Number(item.performanceId),
//     performanceTitle: String(item.performanceTitle || ""),
//     performanceDate: item.performanceDate || null,
//     performanceTime: String(item.performanceTime || ""),

//     productionId: toNullableNumber(item.productionId),
//     productionTitle: String(item.productionTitle || ""),

//     priceTypeId: toNullableNumber(item.priceTypeId),
//     priceTypeName: String(item.priceTypeName || ""),

//     admissionType:
//       item.admissionType === "reserved"
//         ? "reserved"
//         : "general_admission",

//     zoneId: toNullableNumber(item.zoneId),
//     zoneName: String(item.zoneName || ""),

//     seatId: toNullableNumber(item.seatId),
//     seatIds: Array.isArray(item.seatIds)
//       ? item.seatIds.map(Number).filter(Number.isFinite)
//       : [],

//     section: String(item.section || ""),
//     row: String(item.row || ""),
//     seatNumber: String(item.seatNumber || ""),

//     quantity: Number(item.quantity || 1),
//     unitPrice: Number(item.unitPrice || 0),
//     fees: Number(item.fees || 0),
//     tax: Number(item.tax || 0),
//     lineTotal: Number(item.lineTotal || 0),
//     currency: String(item.currency || cart.currency || "CAD").toUpperCase(),

//     tessituraLineItemId: toNullableNumber(item.tessituraLineItemId),
//     tessituraSubLineItemId: toNullableNumber(
//       item.tessituraSubLineItemId
//     ),
//     tessituraTicketId: toNullableString(item.tessituraTicketId),

//     ticketStatus: "active",
//     metadata: item.metadata || {},
//   }));

//   if (items.length === 0) {
//     throw new Error(
//       "Cannot save a completed order without ticket items."
//     );
//   }

//   for (const item of items) {
//     if (
//       !Number.isSafeInteger(item.performanceId) ||
//       item.performanceId <= 0 ||
//       !Number.isSafeInteger(item.quantity) ||
//       item.quantity <= 0 ||
//       !Number.isFinite(item.unitPrice) ||
//       item.unitPrice < 0
//     ) {
//       throw new Error("Order contains invalid ticket item data.");
//     }
//   }

//   const subtotal = Number(
//     confirmedTotals?.subtotal ?? cart.subtotal ?? 0
//   );

//   const fees = Number(confirmedTotals?.fees ?? cart.fees ?? 0);
//   const tax = Number(confirmedTotals?.tax ?? cart.tax ?? 0);
//   const discount = Number(confirmedTotals?.discount ?? 0);

//   const total = Number(
//     confirmedTotals?.total ?? cart.total ?? 0
//   );

//   for (const [name, value] of Object.entries({
//     subtotal,
//     fees,
//     tax,
//     discount,
//     total,
//   })) {
//     if (!Number.isFinite(value) || value < 0) {
//       throw new Error(`Invalid confirmed order ${name}.`);
//     }
//   }

//   // Map only documented/known response fields. Review these field
//   // names against the actual response from your Tessitura setup.
//   const tessituraOrderId = toNullableString(
//     tessituraResponse.OrderId ?? tessituraResponse.Order?.Id
//   );

//   const tessituraOrderNumber = toNullableString(
//     tessituraResponse.OrderNumber ??
//       tessituraResponse.Order?.OrderNumber
//   );

//   const customer = {
//     firstName: String(user.firstName || user.first_name || ""),
//     lastName: String(user.lastName || user.last_name || ""),
//     email: String(user.email || "").toLowerCase(),
//     phone: String(user.phone || ""),
//   };

//   const existingOrder = await Order.findOne({
//     userId: user._id,
//     checkoutReference: stableReference,
//   });

//   if (existingOrder) {
//     // Idempotent retry: return the existing record instead of
//     // inserting a second order for the same checkout reference.
//     return existingOrder;
//   }

//   const orderData = {
//     userId: user._id,
//     constituentId,
//     tessituraCartId: String(cart.tessituraCartId),

//     checkoutReference: stableReference,

//     tessituraOrderId,
//     tessituraOrderNumber,

//     status: "confirmed",
//     paymentStatus: "unknown",

//     items,

//     subtotal,
//     fees,
//     tax,
//     discount,
//     total,

//     currency: String(cart.currency || "CAD").toUpperCase(),
//     customer,

//     orderedAt: new Date(),
//     confirmedAt: new Date(),

//     syncStatus: "synced",
//     lastSyncedAt: new Date(),

//     // Avoid persisting the entire response unless required.
//     // The schema has a select:false field for this purpose.
//   };

//   try {
//     return await Order.create(orderData);
//   } catch (error) {
//     // Handle a race where two requests use the same checkout reference.
//     if (error.code === 11000) {
//       const duplicate = await Order.findOne({
//         userId: user._id,
//         checkoutReference: stableReference,
//       });

//       if (duplicate) return duplicate;
//     }

//     throw error;
//   }
// }

// /* =========================================================
//    4. GET UPCOMING ORDERS

//    GET /api/orders/upcoming
// ========================================================= */

// export async function getUpcomingOrders(req, res) {
//   try {
//     const user = getAuthenticatedUser(req, res);
//     if (!user) return;

//     const now = new Date();

//     const orders = await Order.find({
//       userId: user.userId,
//       constituentId: user.constituentId,

//       status: {
//         $in: ["confirmed", "completed"],
//       },

//       "items.performanceDate": {
//         $gte: now,
//       },
//     })
//       .select("-tessituraResponse")
//       .sort({ "items.performanceDate": 1, orderedAt: -1 })
//       .limit(100)
//       .lean();

//     return res.json({
//       success: true,
//       orders,
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load upcoming orders.");
//   }
// }

// /* =========================================================
//    5. GET PAST ORDERS

//    GET /api/orders/past
// ========================================================= */

// export async function getPastOrders(req, res) {
//   try {
//     const user = getAuthenticatedUser(req, res);
//     if (!user) return;

//     const now = new Date();

//     const orders = await Order.find({
//       userId: user.userId,
//       constituentId: user.constituentId,

//       "items.performanceDate": {
//         $lt: now,
//       },
//     })
//       .select("-tessituraResponse")
//       .sort({ "items.performanceDate": -1, orderedAt: -1 })
//       .limit(100)
//       .lean();

//     return res.json({
//       success: true,
//       orders,
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load past orders.");
//   }
// }
