
import mongoose from "mongoose";
import Cart from "../models/Cart.js";
import TessituraClient from "../tessituraClient.js";

/* =========================================================
   CALGARY OPERA — CART CONTROLLER

   MongoDB:
   - Stores the user's cart and cart metadata.
   - Stores the Tessitura session references server-side.

   Tessitura:
   - Remains authoritative for seat availability, ticket
     prices, reservations, payments and checkout.

   Authentication:
   - Every handler expects authMiddleware to run first.
========================================================= */

const MODE_OF_SALE_ID = Number(process.env.TESS_MODE_OF_SALE_ID || 4);
const SOURCE_ID = Number(process.env.TESS_SOURCE_ID || 9350);

/* =========================================================
   HELPERS
========================================================= */

function sendError(res, error, message = "Cart operation failed") {
  const status = error.status || error.response?.status || 500;

  console.error(`[CART ERROR] ${message}:`, {
    message: error.message,
    status,
    tessituraResponse: error.response?.data || error.detail || null,
  });

  return res.status(status >= 400 && status < 600 ? status : 500).json({
    success: false,
    msg: message,
    error:
      process.env.NODE_ENV === "production"
        ? undefined
        : error.response?.data?.Message ||
        error.response?.data?.message ||
        error.message,
  });
}

function requireUser(req, res) {
  if (!req.user?.id || !req.user?.constituentId) {
    res.status(401).json({
      success: false,
      msg: "Authentication required. Please log in again.",
    });

    return null;
  }

  if (!mongoose.isValidObjectId(req.user.id)) {
    res.status(401).json({
      success: false,
      msg: "Invalid user account.",
    });

    return null;
  }

  return {
    userId: req.user.id,
    constituentId: Number(req.user.constituentId),
  };
}

function positiveInteger(value, fieldName) {
  const number = Number(value);

  if (!Number.isSafeInteger(number) || number <= 0) {
    const error = new Error(`${fieldName} must be a positive integer.`);
    error.status = 400;
    throw error;
  }

  return number;
}

function nonNegativeNumber(value, fieldName) {
  const number = Number(value);

  if (!Number.isFinite(number) || number < 0) {
    const error = new Error(`${fieldName} must be a non-negative number.`);
    error.status = 400;
    throw error;
  }

  return number;
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function getTessituraMessage(error) {
  const data = error.response?.data;

  if (typeof data === "string") return data;

  return (
    data?.Message ||
    data?.message ||
    data?.ErrorMessage ||
    error.message ||
    "Tessitura request failed."
  );
}

/* =========================================================
   TESSITURA CLIENT FOR A SAVED CART

   Each request receives its own client instance.
   Never share one mutable session between different users.
========================================================= */


function createCartClient(cart) {
  const sessionKey = String(
    cart?.tessituraSessionKey || cart?.tessituraCartId || ""
  ).trim();

  if (!sessionKey) {
    const error = new Error("The cart has no Tessitura session.");
    error.status = 409;
    throw error;
  }

  const client = new TessituraClient();
  client.sessionKey = sessionKey;

  const savedCookie = String(cart.tessituraCookie || "").trim();
  const cookie = savedCookie
    ? savedCookie.split(";")[0].trim()
    : "";

  client.cookie = cookie || null;

  client.api.defaults.headers["sessionKey"] = sessionKey;

  if (cookie) {
    client.api.defaults.headers.Cookie = cookie;
  }

  return client;
}


/* =========================================================
   FIND THE USER'S OPEN CART
========================================================= */

async function findOpenCart(user) {
  return Cart.findOne({
    userId: user.userId,
    constituentId: user.constituentId,
    status: "open",
  }).select("+tessituraSessionKey +tessituraCookie");
}

/* =========================================================
   CREATE A TESSITURA CART AND STORE IT IN MONGODB
========================================================= */

async function createOpenCart(user) {
  const client = new TessituraClient();

  const sessionKey = await client.createSession();

  if (!sessionKey) {
    throw new Error("Tessitura did not return a session key.");
  }

  // Configure the Tessitura cart.
  await client.put(`/Web/Cart/${sessionKey}/Properties`, {
    ModeOfSaleId: MODE_OF_SALE_ID,
    SourceId: SOURCE_ID,
  });

  try {
    const cart = await Cart.create({
      userId: user.userId,
      constituentId: user.constituentId,

      tessituraSessionKey: String(sessionKey),
      tessituraCookie: client.cookie || null,
      tessituraCartId: String(sessionKey),

      status: "open",
      items: [],

      subtotal: 0,
      fees: 0,
      tax: 0,
      total: 0,

      syncStatus: "synced",
      lastSyncedAt: new Date(),
    });

    return {
      cart,
      client,
    };
  } catch (error) {
    // If concurrent requests attempted to create a cart,
    // reuse the cart that won the unique-index race.
    if (error.code === 11000) {
      const existingCart = await findOpenCart(user);

      if (existingCart) {
        return {
          cart: existingCart,
          client: createCartClient(existingCart),
        };
      }
    }

    throw error;
  }
}

/* =========================================================
   GET OR CREATE CART
========================================================= */

async function getOrCreateCart(user) {
  let cart = await findOpenCart(user);

  if (cart) {
    return {
      cart,
      client: createCartClient(cart),
    };
  }

  return createOpenCart(user);
}

/* =========================================================
   READ THE CART FROM TESSITURA
========================================================= */


function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSeatLockingProblem(error) {
  const data = error?.response?.data;

  const descriptions = Array.isArray(data)
    ? data.map((item) => item?.Description || "")
    : [
        data?.Description || "",
        data?.Message || "",
        data?.message || "",
      ];

  return descriptions.some((description) =>
    String(description).toLowerCase().includes("seat locking problem")
  );
}

async function readTessituraCart(cart, client) {
  const sessionKey = String(
    cart?.tessituraSessionKey || cart?.tessituraCartId || ""
  ).trim();

  if (!sessionKey) {
    const error = new Error("The cart has no Tessitura session.");
    error.status = 409;
    throw error;
  }

  const delays = [300, 800, 1500];
  let lastError;

  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await client.get(`/Web/Cart/${sessionKey}`);
    } catch (error) {
      lastError = error;

      if (
        !isSeatLockingProblem(error) ||
        attempt === delays.length
      ) {
        throw error;
      }

      await sleep(delays[attempt]);
    }
  }

  throw lastError;
}


// async function readTessituraCart(cart, client) {
//   return client.get(`/Web/Cart/${cart.tessituraCartId}`);
// }

/* =========================================================
   OPTIONAL CART SNAPSHOT UPDATE

   Preserve our MongoDB item metadata. The Tessitura cart
   response is returned separately because its response
   shape may vary by Tessitura version/configuration.
========================================================= */

async function markCartSynced(cart) {
  cart.syncStatus = "synced";
  cart.syncError = null;
  cart.lastSyncedAt = new Date();

  await cart.save();
}

/* =========================================================
   1. ENSURE CART

   GET /api/cart/ensure
========================================================= */

export async function ensureCart(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const { cart, client } = await getOrCreateCart(user);

    // Verify the Tessitura cart is reachable.
    const tessituraCart = await readTessituraCart(cart, client);

    await markCartSynced(cart);

    return res.json({
      success: true,
      cartId: cart.tessituraCartId,
      cartMongoId: cart._id,
      status: cart.status,
      cart: tessituraCart,
    });
  } catch (error) {
    return sendError(res, error, "Failed to ensure cart.");
  }
}

/* =========================================================
   2. GET CURRENT USER'S CART

   GET /api/cart/details
========================================================= */

export async function getCartDetails(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const { cart, client } = await getOrCreateCart(user);
    const tessituraCart = await readTessituraCart(cart, client);

    await markCartSynced(cart);

    return res.json({
      success: true,
      cartId: cart.tessituraCartId,
      cartMongoId: cart._id,
      status: cart.status,

      // Current authoritative Tessitura cart.
      data: tessituraCart,

      // MongoDB cart metadata.
      savedCart: {
        items: cart.items,
        subtotal: cart.subtotal,
        fees: cart.fees,
        tax: cart.tax,
        total: cart.total,
        currency: cart.currency,
        lastSyncedAt: cart.lastSyncedAt,
      },
    });
  } catch (error) {
    return sendError(res, error, "Failed to load cart.");
  }
}

/* =========================================================
   3. GET CART BY CART ID

   GET /api/cart/:cartId

   The supplied cartId must belong to the authenticated user.
========================================================= */

export async function getCartById(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const cartId = String(req.params.cartId || "");

    const cart = await Cart.findOne({
      userId: user.userId,
      constituentId: user.constituentId,
      tessituraCartId: cartId,
      status: "open",
    }).select("+tessituraSessionKey +tessituraCookie");

    if (!cart) {
      return res.status(404).json({
        success: false,
        msg: "Cart not found or you do not have access to it.",
      });
    }

    const client = createCartClient(cart);
    const tessituraCart = await readTessituraCart(cart, client);

    await markCartSynced(cart);

    return res.json({
      success: true,
      cartId: cart.tessituraCartId,
      cartMongoId: cart._id,
      status: cart.status,
      data: tessituraCart,
      savedCart: {
        items: cart.items,
        subtotal: cart.subtotal,
        fees: cart.fees,
        tax: cart.tax,
        total: cart.total,
        currency: cart.currency,
      },
    });
  } catch (error) {
    return sendError(res, error, "Failed to load cart.");
  }
}

/* =========================================================
   4. ADD GENERAL-ADMISSION TICKETS

   POST /api/cart/add

   Body:
   {
     "performanceId": 123,
     "priceTypeId": 1,
     "zoneId": 10,
     "quantity": 2,
     "performanceTitle": "Opera Performance",
     "productionId": 50,
     "productionTitle": "Production",
     "performanceDate": "2026-11-15T19:30:00",
     "performanceTime": "7:30 PM",
     "priceTypeName": "Adult",
     "unitPrice": 85
   }

   The supplied price is only a display snapshot.
   Tessitura controls actual ticket pricing.
========================================================= */

export async function addToCart(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const performanceId = positiveInteger(
      req.body.performanceId,
      "performanceId"
    );

    const priceTypeId = positiveInteger(
      req.body.priceTypeId,
      "priceTypeId"
    );

    const zoneId = positiveInteger(req.body.zoneId, "zoneId");
    const quantity = positiveInteger(req.body.quantity ?? 1, "quantity");

    if (quantity > 20) {
      return res.status(400).json({
        success: false,
        msg: "A maximum of 20 tickets can be added in one request.",
      });
    }

    const { cart, client } = await getOrCreateCart(user);

    // Check whether a matching GA item already exists in Tessitura.
    const existingCart = await readTessituraCart(cart, client);

    const products = Array.isArray(existingCart?.Products)
      ? existingCart.Products
      : [];

    const existingProduct = products.find((product) => {
      const performance = product?.Performance;
      const lineItem = performance?.LineItem;
      const subLineItems = lineItem?.SubLineItems || [];

      return (
        Number(performance?.Id) === performanceId &&
        subLineItems.some(
          (subItem) =>
            Number(subItem?.PriceType?.Id) === priceTypeId
        )
      );
    });

    let tessituraResult;

    if (existingProduct?.Performance?.LineItem?.Id) {
      // The current API uses the line item's Quantity field to
      // update an existing general-admission item.
      const lineItem = existingProduct.Performance.LineItem;
      const currentQuantity = (lineItem.SubLineItems || []).reduce(
        (sum, subItem) => sum + Number(subItem.Quantity || 0),
        0
      );

      const newQuantity = currentQuantity + quantity;

      if (newQuantity > 20) {
        return res.status(400).json({
          success: false,
          msg: "A maximum of 20 tickets per matching cart item is allowed.",
        });
      }

      tessituraResult = await client.put(
        `/Web/Cart/${cart.tessituraCartId}/Tickets/${lineItem.Id}`,
        { Quantity: newQuantity }
      );
    } else {
      tessituraResult = await client.post(
        `/Web/Cart/${cart.tessituraCartId}/Tickets`,
        {
          PriceType: String(priceTypeId),
          PerformanceId: performanceId,
          NumberOfSeats: quantity,
          ZoneId: zoneId,
        }
      );
    }

    // Store a MongoDB display snapshot. The Tessitura cart remains
    // the source of truth for the actual current ticket lines.
    const requestedPrice =
      req.body.unitPrice === undefined
        ? 0
        : nonNegativeNumber(req.body.unitPrice, "unitPrice");

    const existingMongoItem = cart.items.find(
      (item) =>
        Number(item.performanceId) === performanceId &&
        Number(item.priceTypeId) === priceTypeId &&
        Number(item.zoneId) === zoneId &&
        item.admissionType === "general_admission"
    );

    if (existingMongoItem) {
      existingMongoItem.quantity += quantity;
      existingMongoItem.updatedAt = new Date();

      if (requestedPrice > 0) {
        existingMongoItem.unitPrice = requestedPrice;
      }
    } else {
      cart.items.push({
        performanceId,
        performanceTitle: String(req.body.performanceTitle || ""),
        performanceDate: req.body.performanceDate || null,
        performanceTime: String(req.body.performanceTime || ""),

        productionId: req.body.productionId
          ? positiveInteger(req.body.productionId, "productionId")
          : null,

        productionTitle: String(req.body.productionTitle || ""),

        priceTypeId,
        priceTypeName: String(req.body.priceTypeName || ""),

        zoneId,
        zoneName: String(req.body.zoneName || ""),

        admissionType: "general_admission",
        quantity,

        unitPrice: requestedPrice,
        fees: 0,
        tax: 0,
        currency: String(req.body.currency || "CAD").toUpperCase(),

        metadata: {},
      });
    }

    cart.recalculateTotals();
    await markCartSynced(cart);

    return res.json({
      success: true,
      msg: "Tickets added to cart.",
      cartId: cart.tessituraCartId,
      cartMongoId: cart._id,
      result: tessituraResult,
    });
  } catch (error) {
    return sendError(res, error, "Failed to add tickets to cart.");
  }
}

/* =========================================================
   5. ADD RESERVED SEATS

   POST /api/cart/add-seats

   Body:
   {
     "performanceId": 123,
     "seats": [
       {
         "seatId": 1001,
         "priceTypeId": 1,
         "zoneId": 10,
         "section": "Orchestra",
         "row": "A",
         "seatNumber": "12",
         "unitPrice": 120
       }
     ]
   }

   Tessitura is asked to reserve each seat individually.
========================================================= */

export async function addSeatsToCart(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const performanceId = positiveInteger(
      req.body.performanceId,
      "performanceId"
    );

    const { seats } = req.body;

    if (!Array.isArray(seats) || seats.length === 0) {
      return res.status(400).json({
        success: false,
        msg: "Provide at least one seat.",
      });
    }

    if (seats.length > 20) {
      return res.status(400).json({
        success: false,
        msg: "A maximum of 20 seats can be added in one request.",
      });
    }

    // Validate every seat before sending any request to Tessitura.
    const normalizedSeats = seats.map((seat, index) => ({
      seatId: positiveInteger(seat.seatId, `seats[${index}].seatId`),
      priceTypeId: positiveInteger(
        seat.priceTypeId,
        `seats[${index}].priceTypeId`
      ),
      zoneId: positiveInteger(seat.zoneId, `seats[${index}].zoneId`),
      section: String(seat.section || ""),
      row: String(seat.row || ""),
      seatNumber: String(seat.seatNumber || ""),
      unitPrice:
        seat.unitPrice === undefined
          ? 0
          : nonNegativeNumber(seat.unitPrice, `seats[${index}].unitPrice`),
      priceTypeName: String(seat.priceTypeName || ""),
      zoneName: String(seat.zoneName || ""),
    }));

    const uniqueSeatIds = new Set(normalizedSeats.map((seat) => seat.seatId));

    if (uniqueSeatIds.size !== normalizedSeats.length) {
      return res.status(400).json({
        success: false,
        msg: "Duplicate seat IDs were provided.",
      });
    }

    const { cart, client } = await getOrCreateCart(user);
    const addedSeats = [];

    for (const seat of normalizedSeats) {
      const result = await client.post(
        `/Web/Cart/${cart.tessituraCartId}/Tickets`,
        {
          PerformanceId: performanceId,
          PriceType: String(seat.priceTypeId),
          SeatId: seat.seatId,
          ZoneId: seat.zoneId,
          NumberOfSeats: 1,
        }
      );

      addedSeats.push({
        seatId: seat.seatId,
        result,
      });

      cart.items.push({
        performanceId,
        priceTypeId: seat.priceTypeId,
        priceTypeName: seat.priceTypeName,
        zoneId: seat.zoneId,
        zoneName: seat.zoneName,

        seatId: seat.seatId,
        seatIds: [seat.seatId],
        section: seat.section,
        row: seat.row,
        seatNumber: seat.seatNumber,

        admissionType: "reserved",
        quantity: 1,

        unitPrice: seat.unitPrice,
        fees: 0,
        tax: 0,
        currency: String(req.body.currency || "CAD").toUpperCase(),
      });
    }

    cart.recalculateTotals();
    await markCartSynced(cart);

    return res.json({
      success: true,
      msg: "Selected seats were added to the cart.",
      cartId: cart.tessituraCartId,
      cartMongoId: cart._id,
      addedSeats,
    });
  } catch (error) {
    return sendError(
      res,
      error,
      "Failed to add reserved seats. Check Tessitura for any seats already added."
    );
  }
}

/* =========================================================
   6. REMOVE A CART SUB-LINE ITEM

   DELETE /api/cart/:cartId/remove/:lineItemId/:subLineItemId

   The cart must belong to the authenticated user.
========================================================= */

export async function removeCartItem(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const { cartId } = req.params;
    const lineItemId = positiveInteger(
      req.params.lineItemId,
      "lineItemId"
    );
    const subLineItemId = positiveInteger(
      req.params.subLineItemId,
      "subLineItemId"
    );

    const cart = await Cart.findOne({
      userId: user.userId,
      constituentId: user.constituentId,
      tessituraCartId: String(cartId),
      status: "open",
    }).select("+tessituraSessionKey +tessituraCookie");

    if (!cart) {
      return res.status(404).json({
        success: false,
        msg: "Cart not found or you do not have access to it.",
      });
    }

    const client = createCartClient(cart);

    const result = await client.delete(
      `/Web/Cart/${cart.tessituraCartId}/LineItems/${lineItemId}/SubLineItems/${subLineItemId}`
    );

    // Do not guess the relationship between Tessitura line items
    // and MongoDB snapshot entries. Refresh the authoritative cart
    // on the next GET request and mark the local snapshot stale.
    cart.syncStatus = "pending";
    cart.syncError = null;
    await cart.save();

    return res.json({
      success: true,
      msg: "Cart item removed.",
      result,
    });
  } catch (error) {
    return sendError(res, error, "Unable to remove cart item.");
  }
}

/* =========================================================
   7. ADD PAYMENT

   POST /api/cart/:cartId/payment

   Body:
   {
     "token": "payment-provider-token",
     "amount": 120.00
   }

   Never send raw card details through this endpoint.
========================================================= */

export async function addCartPayment(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const { cartId } = req.params;
    const { token, amount } = req.body;

    if (typeof token !== "string" || !token.trim()) {
      return res.status(400).json({
        success: false,
        msg: "A valid payment token is required.",
      });
    }

    const paymentAmount = nonNegativeNumber(amount, "amount");

    if (paymentAmount <= 0) {
      return res.status(400).json({
        success: false,
        msg: "Payment amount must be greater than zero.",
      });
    }

    const cart = await Cart.findOne({
      userId: user.userId,
      constituentId: user.constituentId,
      tessituraCartId: String(cartId),
      status: "open",
    }).select("+tessituraSessionKey +tessituraCookie");

    if (!cart) {
      return res.status(404).json({
        success: false,
        msg: "Cart not found or you do not have access to it.",
      });
    }

    const client = createCartClient(cart);

    const result = await client.post(
      `/Web/Cart/${cart.tessituraCartId}/Payments`,
      {
        Payments: [
          {
            PaymentMethodId: 1,
            IsPrimary: true,
            Amount: roundMoney(paymentAmount),
            CardToken: token.trim(),
          },
        ],
      }
    );

    return res.json({
      success: true,
      result,
    });
  } catch (error) {
    return sendError(res, error, "Failed to add payment.");
  }
}

/* =========================================================
   8. CHECKOUT

   POST /api/cart/:cartId/checkout

   Body:
   {
     "billing": { ... }
   }

   Only mark the MongoDB cart completed after Tessitura
   confirms the checkout request succeeded.
========================================================= */

export async function checkoutCart(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const { cartId } = req.params;

    const cart = await Cart.findOne({
      userId: user.userId,
      constituentId: user.constituentId,
      tessituraCartId: String(cartId),
      status: "open",
    }).select("+tessituraSessionKey +tessituraCookie");

    if (!cart) {
      return res.status(404).json({
        success: false,
        msg: "Cart not found or you do not have access to it.",
      });
    }

    const client = createCartClient(cart);

    const payload = {
      Payments: [],
      BillingAddress: req.body.billing || {},
    };

    const result = await client.post(
      `/Web/Cart/${cart.tessituraCartId}/Checkout`,
      payload
    );

    cart.status = "completed";
    cart.completedAt = new Date();
    cart.syncStatus = "synced";
    cart.syncError = null;
    cart.lastSyncedAt = new Date();

    // Retain cart item snapshots for history.
    await cart.save();

    return res.json({
      success: true,
      msg: "Checkout completed.",
      order: result,
      cartMongoId: cart._id,
    });
  } catch (error) {
    return sendError(res, error, "Checkout failed.");
  }
}

/* =========================================================
   9. GET CURRENT USER'S SAVED CART RECORD

   GET /api/cart/saved

   Useful for reading the MongoDB snapshot without relying
   on a live Tessitura response.
========================================================= */

export async function getSavedCart(req, res) {
  try {
    const user = requireUser(req, res);
    if (!user) return;

    const cart = await Cart.findOne({
      userId: user.userId,
      constituentId: user.constituentId,
      status: "open",
    });

    if (!cart) {
      return res.json({
        success: true,
        cart: null,
      });
    }

    return res.json({
      success: true,
      cart: {
        id: cart._id,
        status: cart.status,
        items: cart.items,
        subtotal: cart.subtotal,
        fees: cart.fees,
        tax: cart.tax,
        total: cart.total,
        currency: cart.currency,
        syncStatus: cart.syncStatus,
        lastSyncedAt: cart.lastSyncedAt,
        updatedAt: cart.updatedAt,
      },
    });
  } catch (error) {
    return sendError(res, error, "Failed to load saved cart.");
  }
}






































// import mongoose from "mongoose";
// import Cart from "../models/Cart.js";
// import TessituraClient from "../tessituraClient.js";

// /* =========================================================
//    CALGARY OPERA — CART CONTROLLER

//    MongoDB:
//    - Stores the user's cart and cart metadata.
//    - Stores the Tessitura session references server-side.

//    Tessitura:
//    - Remains authoritative for seat availability, ticket
//      prices, reservations, payments and checkout.

//    Authentication:
//    - Every handler expects authMiddleware to run first.
// ========================================================= */

// const MODE_OF_SALE_ID = Number(process.env.TESS_MODE_OF_SALE_ID || 4);
// const SOURCE_ID = Number(process.env.TESS_SOURCE_ID || 9350);

// /* =========================================================
//    HELPERS
// ========================================================= */

// function sendError(res, error, message = "Cart operation failed") {
//   const status = error.status || error.response?.status || 500;

//   console.error(`[CART ERROR] ${message}:`, {
//     message: error.message,
//     status,
//     tessituraResponse: error.response?.data || error.detail || null,
//   });

//   return res.status(status >= 400 && status < 600 ? status : 500).json({
//     success: false,
//     msg: message,
//     error:
//       process.env.NODE_ENV === "production"
//         ? undefined
//         : error.response?.data?.Message ||
//           error.response?.data?.message ||
//           error.message,
//   });
// }

// function requireUser(req, res) {
//   if (!req.user?.id || !req.user?.constituentId) {
//     res.status(401).json({
//       success: false,
//       msg: "Authentication required. Please log in again.",
//     });

//     return null;
//   }

//   if (!mongoose.isValidObjectId(req.user.id)) {
//     res.status(401).json({
//       success: false,
//       msg: "Invalid user account.",
//     });

//     return null;
//   }

//   return {
//     userId: req.user.id,
//     constituentId: Number(req.user.constituentId),
//   };
// }

// function positiveInteger(value, fieldName) {
//   const number = Number(value);

//   if (!Number.isSafeInteger(number) || number <= 0) {
//     const error = new Error(`${fieldName} must be a positive integer.`);
//     error.status = 400;
//     throw error;
//   }

//   return number;
// }

// function nonNegativeNumber(value, fieldName) {
//   const number = Number(value);

//   if (!Number.isFinite(number) || number < 0) {
//     const error = new Error(`${fieldName} must be a non-negative number.`);
//     error.status = 400;
//     throw error;
//   }

//   return number;
// }

// function roundMoney(value) {
//   return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
// }

// function getTessituraMessage(error) {
//   const data = error.response?.data;

//   if (typeof data === "string") return data;

//   return (
//     data?.Message ||
//     data?.message ||
//     data?.ErrorMessage ||
//     error.message ||
//     "Tessitura request failed."
//   );
// }

// /* =========================================================
//    TESSITURA CLIENT FOR A SAVED CART

//    Each request receives its own client instance.
//    Never share one mutable session between different users.
// ========================================================= */

// function createCartClient(cart) {
//   if (!cart?.tessituraCartId) {
//     const error = new Error("The cart has no Tessitura session.");
//     error.status = 409;
//     throw error;
//   }

//   const client = new TessituraClient();

//   client.sessionKey = String(cart.tessituraCartId);

//   if (cart.tessituraCookie) {
//     client.cookie = cart.tessituraCookie;
//     client.api.defaults.headers["Cookie"] = cart.tessituraCookie;
//   }

//   client.api.defaults.headers["sessionKey"] = client.sessionKey;

//   return client;
// }

// /* =========================================================
//    FIND THE USER'S OPEN CART
// ========================================================= */

// async function findOpenCart(user) {
//   return Cart.findOne({
//     userId: user.userId,
//     constituentId: user.constituentId,
//     status: "open",
//   }).select("+tessituraSessionKey +tessituraCookie");
// }

// /* =========================================================
//    CREATE A TESSITURA CART AND STORE IT IN MONGODB
// ========================================================= */

// async function createOpenCart(user) {
//   const client = new TessituraClient();

//   const sessionKey = await client.createSession();

//   if (!sessionKey) {
//     throw new Error("Tessitura did not return a session key.");
//   }

//   // Configure the Tessitura cart.
//   await client.put(`/Web/Cart/${sessionKey}/Properties`, {
//     ModeOfSaleId: MODE_OF_SALE_ID,
//     SourceId: SOURCE_ID,
//   });

//   try {
//     const cart = await Cart.create({
//       userId: user.userId,
//       constituentId: user.constituentId,

//       tessituraSessionKey: String(sessionKey),
//       tessituraCookie: client.cookie || null,
//       tessituraCartId: String(sessionKey),

//       status: "open",
//       items: [],

//       subtotal: 0,
//       fees: 0,
//       tax: 0,
//       total: 0,

//       syncStatus: "synced",
//       lastSyncedAt: new Date(),
//     });

//     return {
//       cart,
//       client,
//     };
//   } catch (error) {
//     // If concurrent requests attempted to create a cart,
//     // reuse the cart that won the unique-index race.
//     if (error.code === 11000) {
//       const existingCart = await findOpenCart(user);

//       if (existingCart) {
//         return {
//           cart: existingCart,
//           client: createCartClient(existingCart),
//         };
//       }
//     }

//     throw error;
//   }
// }

// /* =========================================================
//    GET OR CREATE CART
// ========================================================= */

// async function getOrCreateCart(user) {
//   let cart = await findOpenCart(user);

//   if (cart) {
//     return {
//       cart,
//       client: createCartClient(cart),
//     };
//   }

//   return createOpenCart(user);
// }

// /* =========================================================
//    READ THE CART FROM TESSITURA
// ========================================================= */

// async function readTessituraCart(cart, client) {
//   return client.get(`/Web/Cart/${cart.tessituraCartId}`);
// }

// /* =========================================================
//    OPTIONAL CART SNAPSHOT UPDATE

//    Preserve our MongoDB item metadata. The Tessitura cart
//    response is returned separately because its response
//    shape may vary by Tessitura version/configuration.
// ========================================================= */

// async function markCartSynced(cart) {
//   cart.syncStatus = "synced";
//   cart.syncError = null;
//   cart.lastSyncedAt = new Date();

//   await cart.save();
// }

// /* =========================================================
//    1. ENSURE CART

//    GET /api/cart/ensure
// ========================================================= */

// export async function ensureCart(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const { cart, client } = await getOrCreateCart(user);

//     // Verify the Tessitura cart is reachable.
//     const tessituraCart = await readTessituraCart(cart, client);

//     await markCartSynced(cart);

//     return res.json({
//       success: true,
//       cartId: cart.tessituraCartId,
//       cartMongoId: cart._id,
//       status: cart.status,
//       cart: tessituraCart,
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to ensure cart.");
//   }
// }

// /* =========================================================
//    2. GET CURRENT USER'S CART

//    GET /api/cart/details
// ========================================================= */

// export async function getCartDetails(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const { cart, client } = await getOrCreateCart(user);
//     const tessituraCart = await readTessituraCart(cart, client);

//     await markCartSynced(cart);

//     return res.json({
//       success: true,
//       cartId: cart.tessituraCartId,
//       cartMongoId: cart._id,
//       status: cart.status,

//       // Current authoritative Tessitura cart.
//       data: tessituraCart,

//       // MongoDB cart metadata.
//       savedCart: {
//         items: cart.items,
//         subtotal: cart.subtotal,
//         fees: cart.fees,
//         tax: cart.tax,
//         total: cart.total,
//         currency: cart.currency,
//         lastSyncedAt: cart.lastSyncedAt,
//       },
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load cart.");
//   }
// }

// /* =========================================================
//    3. GET CART BY CART ID

//    GET /api/cart/:cartId

//    The supplied cartId must belong to the authenticated user.
// ========================================================= */

// export async function getCartById(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const cartId = String(req.params.cartId || "");

//     const cart = await Cart.findOne({
//       userId: user.userId,
//       constituentId: user.constituentId,
//       tessituraCartId: cartId,
//       status: "open",
//     }).select("+tessituraSessionKey +tessituraCookie");

//     if (!cart) {
//       return res.status(404).json({
//         success: false,
//         msg: "Cart not found or you do not have access to it.",
//       });
//     }

//     const client = createCartClient(cart);
//     const tessituraCart = await readTessituraCart(cart, client);

//     await markCartSynced(cart);

//     return res.json({
//       success: true,
//       cartId: cart.tessituraCartId,
//       cartMongoId: cart._id,
//       status: cart.status,
//       data: tessituraCart,
//       savedCart: {
//         items: cart.items,
//         subtotal: cart.subtotal,
//         fees: cart.fees,
//         tax: cart.tax,
//         total: cart.total,
//         currency: cart.currency,
//       },
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load cart.");
//   }
// }

// /* =========================================================
//    4. ADD GENERAL-ADMISSION TICKETS

//    POST /api/cart/add

//    Body:
//    {
//      "performanceId": 123,
//      "priceTypeId": 1,
//      "zoneId": 10,
//      "quantity": 2,
//      "performanceTitle": "Opera Performance",
//      "productionId": 50,
//      "productionTitle": "Production",
//      "performanceDate": "2026-11-15T19:30:00",
//      "performanceTime": "7:30 PM",
//      "priceTypeName": "Adult",
//      "unitPrice": 85
//    }

//    The supplied price is only a display snapshot.
//    Tessitura controls actual ticket pricing.
// ========================================================= */

// export async function addToCart(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const performanceId = positiveInteger(
//       req.body.performanceId,
//       "performanceId"
//     );

//     const priceTypeId = positiveInteger(
//       req.body.priceTypeId,
//       "priceTypeId"
//     );

//     const zoneId = positiveInteger(req.body.zoneId, "zoneId");
//     const quantity = positiveInteger(req.body.quantity ?? 1, "quantity");

//     if (quantity > 20) {
//       return res.status(400).json({
//         success: false,
//         msg: "A maximum of 20 tickets can be added in one request.",
//       });
//     }

//     const { cart, client } = await getOrCreateCart(user);

//     // Check whether a matching GA item already exists in Tessitura.
//     const existingCart = await readTessituraCart(cart, client);

//     const products = Array.isArray(existingCart?.Products)
//       ? existingCart.Products
//       : [];

//     const existingProduct = products.find((product) => {
//       const performance = product?.Performance;
//       const lineItem = performance?.LineItem;
//       const subLineItems = lineItem?.SubLineItems || [];

//       return (
//         Number(performance?.Id) === performanceId &&
//         subLineItems.some(
//           (subItem) =>
//             Number(subItem?.PriceType?.Id) === priceTypeId
//         )
//       );
//     });

//     let tessituraResult;

//     if (existingProduct?.Performance?.LineItem?.Id) {
//       // The current API uses the line item's Quantity field to
//       // update an existing general-admission item.
//       const lineItem = existingProduct.Performance.LineItem;
//       const currentQuantity = (lineItem.SubLineItems || []).reduce(
//         (sum, subItem) => sum + Number(subItem.Quantity || 0),
//         0
//       );

//       const newQuantity = currentQuantity + quantity;

//       if (newQuantity > 20) {
//         return res.status(400).json({
//           success: false,
//           msg: "A maximum of 20 tickets per matching cart item is allowed.",
//         });
//       }

//       tessituraResult = await client.put(
//         `/Web/Cart/${cart.tessituraCartId}/Tickets/${lineItem.Id}`,
//         { Quantity: newQuantity }
//       );
//     } else {
//       tessituraResult = await client.post(
//         `/Web/Cart/${cart.tessituraCartId}/Tickets`,
//         {
//           PriceType: String(priceTypeId),
//           PerformanceId: performanceId,
//           NumberOfSeats: quantity,
//           ZoneId: zoneId,
//         }
//       );
//     }

//     // Store a MongoDB display snapshot. The Tessitura cart remains
//     // the source of truth for the actual current ticket lines.
//     const requestedPrice =
//       req.body.unitPrice === undefined
//         ? 0
//         : nonNegativeNumber(req.body.unitPrice, "unitPrice");

//     const existingMongoItem = cart.items.find(
//       (item) =>
//         Number(item.performanceId) === performanceId &&
//         Number(item.priceTypeId) === priceTypeId &&
//         Number(item.zoneId) === zoneId &&
//         item.admissionType === "general_admission"
//     );

//     if (existingMongoItem) {
//       existingMongoItem.quantity += quantity;
//       existingMongoItem.updatedAt = new Date();

//       if (requestedPrice > 0) {
//         existingMongoItem.unitPrice = requestedPrice;
//       }
//     } else {
//       cart.items.push({
//         performanceId,
//         performanceTitle: String(req.body.performanceTitle || ""),
//         performanceDate: req.body.performanceDate || null,
//         performanceTime: String(req.body.performanceTime || ""),

//         productionId: req.body.productionId
//           ? positiveInteger(req.body.productionId, "productionId")
//           : null,

//         productionTitle: String(req.body.productionTitle || ""),

//         priceTypeId,
//         priceTypeName: String(req.body.priceTypeName || ""),

//         zoneId,
//         zoneName: String(req.body.zoneName || ""),

//         admissionType: "general_admission",
//         quantity,

//         unitPrice: requestedPrice,
//         fees: 0,
//         tax: 0,
//         currency: String(req.body.currency || "CAD").toUpperCase(),

//         metadata: {},
//       });
//     }

//     cart.recalculateTotals();
//     await markCartSynced(cart);

//     return res.json({
//       success: true,
//       msg: "Tickets added to cart.",
//       cartId: cart.tessituraCartId,
//       cartMongoId: cart._id,
//       result: tessituraResult,
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to add tickets to cart.");
//   }
// }

// /* =========================================================
//    5. ADD RESERVED SEATS

//    POST /api/cart/add-seats

//    Body:
//    {
//      "performanceId": 123,
//      "seats": [
//        {
//          "seatId": 1001,
//          "priceTypeId": 1,
//          "zoneId": 10,
//          "section": "Orchestra",
//          "row": "A",
//          "seatNumber": "12",
//          "unitPrice": 120
//        }
//      ]
//    }

//    Tessitura is asked to reserve each seat individually.
// ========================================================= */

// export async function addSeatsToCart(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const performanceId = positiveInteger(
//       req.body.performanceId,
//       "performanceId"
//     );

//     const { seats } = req.body;

//     if (!Array.isArray(seats) || seats.length === 0) {
//       return res.status(400).json({
//         success: false,
//         msg: "Provide at least one seat.",
//       });
//     }

//     if (seats.length > 20) {
//       return res.status(400).json({
//         success: false,
//         msg: "A maximum of 20 seats can be added in one request.",
//       });
//     }

//     // Validate every seat before sending any request to Tessitura.
//     const normalizedSeats = seats.map((seat, index) => ({
//       seatId: positiveInteger(seat.seatId, `seats[${index}].seatId`),
//       priceTypeId: positiveInteger(
//         seat.priceTypeId,
//         `seats[${index}].priceTypeId`
//       ),
//       zoneId: positiveInteger(seat.zoneId, `seats[${index}].zoneId`),
//       section: String(seat.section || ""),
//       row: String(seat.row || ""),
//       seatNumber: String(seat.seatNumber || ""),
//       unitPrice:
//         seat.unitPrice === undefined
//           ? 0
//           : nonNegativeNumber(seat.unitPrice, `seats[${index}].unitPrice`),
//       priceTypeName: String(seat.priceTypeName || ""),
//       zoneName: String(seat.zoneName || ""),
//     }));

//     const uniqueSeatIds = new Set(normalizedSeats.map((seat) => seat.seatId));

//     if (uniqueSeatIds.size !== normalizedSeats.length) {
//       return res.status(400).json({
//         success: false,
//         msg: "Duplicate seat IDs were provided.",
//       });
//     }

//     const { cart, client } = await getOrCreateCart(user);
//     const addedSeats = [];

//     for (const seat of normalizedSeats) {
//       const result = await client.post(
//         `/Web/Cart/${cart.tessituraCartId}/Tickets`,
//         {
//           PerformanceId: performanceId,
//           PriceType: String(seat.priceTypeId),
//           SeatId: seat.seatId,
//           ZoneId: seat.zoneId,
//           NumberOfSeats: 1,
//         }
//       );

//       addedSeats.push({
//         seatId: seat.seatId,
//         result,
//       });

//       cart.items.push({
//         performanceId,
//         priceTypeId: seat.priceTypeId,
//         priceTypeName: seat.priceTypeName,
//         zoneId: seat.zoneId,
//         zoneName: seat.zoneName,

//         seatId: seat.seatId,
//         seatIds: [seat.seatId],
//         section: seat.section,
//         row: seat.row,
//         seatNumber: seat.seatNumber,

//         admissionType: "reserved",
//         quantity: 1,

//         unitPrice: seat.unitPrice,
//         fees: 0,
//         tax: 0,
//         currency: String(req.body.currency || "CAD").toUpperCase(),
//       });
//     }

//     cart.recalculateTotals();
//     await markCartSynced(cart);

//     return res.json({
//       success: true,
//       msg: "Selected seats were added to the cart.",
//       cartId: cart.tessituraCartId,
//       cartMongoId: cart._id,
//       addedSeats,
//     });
//   } catch (error) {
//     return sendError(
//       res,
//       error,
//       "Failed to add reserved seats. Check Tessitura for any seats already added."
//     );
//   }
// }

// /* =========================================================
//    6. REMOVE A CART SUB-LINE ITEM

//    DELETE /api/cart/:cartId/remove/:lineItemId/:subLineItemId

//    The cart must belong to the authenticated user.
// ========================================================= */

// export async function removeCartItem(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const { cartId } = req.params;
//     const lineItemId = positiveInteger(
//       req.params.lineItemId,
//       "lineItemId"
//     );
//     const subLineItemId = positiveInteger(
//       req.params.subLineItemId,
//       "subLineItemId"
//     );

//     const cart = await Cart.findOne({
//       userId: user.userId,
//       constituentId: user.constituentId,
//       tessituraCartId: String(cartId),
//       status: "open",
//     }).select("+tessituraSessionKey +tessituraCookie");

//     if (!cart) {
//       return res.status(404).json({
//         success: false,
//         msg: "Cart not found or you do not have access to it.",
//       });
//     }

//     const client = createCartClient(cart);

//     const result = await client.delete(
//       `/Web/Cart/${cart.tessituraCartId}/LineItems/${lineItemId}/SubLineItems/${subLineItemId}`
//     );

//     // Do not guess the relationship between Tessitura line items
//     // and MongoDB snapshot entries. Refresh the authoritative cart
//     // on the next GET request and mark the local snapshot stale.
//     cart.syncStatus = "pending";
//     cart.syncError = null;
//     await cart.save();

//     return res.json({
//       success: true,
//       msg: "Cart item removed.",
//       result,
//     });
//   } catch (error) {
//     return sendError(res, error, "Unable to remove cart item.");
//   }
// }

// /* =========================================================
//    7. ADD PAYMENT

//    POST /api/cart/:cartId/payment

//    Body:
//    {
//      "token": "payment-provider-token",
//      "amount": 120.00
//    }

//    Never send raw card details through this endpoint.
// ========================================================= */

// export async function addCartPayment(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const { cartId } = req.params;
//     const { token, amount } = req.body;

//     if (typeof token !== "string" || !token.trim()) {
//       return res.status(400).json({
//         success: false,
//         msg: "A valid payment token is required.",
//       });
//     }

//     const paymentAmount = nonNegativeNumber(amount, "amount");

//     if (paymentAmount <= 0) {
//       return res.status(400).json({
//         success: false,
//         msg: "Payment amount must be greater than zero.",
//       });
//     }

//     const cart = await Cart.findOne({
//       userId: user.userId,
//       constituentId: user.constituentId,
//       tessituraCartId: String(cartId),
//       status: "open",
//     }).select("+tessituraSessionKey +tessituraCookie");

//     if (!cart) {
//       return res.status(404).json({
//         success: false,
//         msg: "Cart not found or you do not have access to it.",
//       });
//     }

//     const client = createCartClient(cart);

//     const result = await client.post(
//       `/Web/Cart/${cart.tessituraCartId}/Payments`,
//       {
//         Payments: [
//           {
//             PaymentMethodId: 1,
//             IsPrimary: true,
//             Amount: roundMoney(paymentAmount),
//             CardToken: token.trim(),
//           },
//         ],
//       }
//     );

//     return res.json({
//       success: true,
//       result,
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to add payment.");
//   }
// }

// /* =========================================================
//    8. CHECKOUT

//    POST /api/cart/:cartId/checkout

//    Body:
//    {
//      "billing": { ... }
//    }

//    Only mark the MongoDB cart completed after Tessitura
//    confirms the checkout request succeeded.
// ========================================================= */

// export async function checkoutCart(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const { cartId } = req.params;

//     const cart = await Cart.findOne({
//       userId: user.userId,
//       constituentId: user.constituentId,
//       tessituraCartId: String(cartId),
//       status: "open",
//     }).select("+tessituraSessionKey +tessituraCookie");

//     if (!cart) {
//       return res.status(404).json({
//         success: false,
//         msg: "Cart not found or you do not have access to it.",
//       });
//     }

//     const client = createCartClient(cart);

//     const payload = {
//       Payments: [],
//       BillingAddress: req.body.billing || {},
//     };

//     const result = await client.post(
//       `/Web/Cart/${cart.tessituraCartId}/Checkout`,
//       payload
//     );

//     cart.status = "completed";
//     cart.completedAt = new Date();
//     cart.syncStatus = "synced";
//     cart.syncError = null;
//     cart.lastSyncedAt = new Date();

//     // Retain cart item snapshots for history.
//     await cart.save();

//     return res.json({
//       success: true,
//       msg: "Checkout completed.",
//       order: result,
//       cartMongoId: cart._id,
//     });
//   } catch (error) {
//     return sendError(res, error, "Checkout failed.");
//   }
// }

// /* =========================================================
//    9. GET CURRENT USER'S SAVED CART RECORD

//    GET /api/cart/saved

//    Useful for reading the MongoDB snapshot without relying
//    on a live Tessitura response.
// ========================================================= */

// export async function getSavedCart(req, res) {
//   try {
//     const user = requireUser(req, res);
//     if (!user) return;

//     const cart = await Cart.findOne({
//       userId: user.userId,
//       constituentId: user.constituentId,
//       status: "open",
//     });

//     if (!cart) {
//       return res.json({
//         success: true,
//         cart: null,
//       });
//     }

//     return res.json({
//       success: true,
//       cart: {
//         id: cart._id,
//         status: cart.status,
//         items: cart.items,
//         subtotal: cart.subtotal,
//         fees: cart.fees,
//         tax: cart.tax,
//         total: cart.total,
//         currency: cart.currency,
//         syncStatus: cart.syncStatus,
//         lastSyncedAt: cart.lastSyncedAt,
//         updatedAt: cart.updatedAt,
//       },
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load saved cart.");
//   }
// }
