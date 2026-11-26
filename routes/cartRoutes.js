
import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";

import {
  ensureCart,
  getCartDetails,
  getCartById,
  addToCart,
  addSeatsToCart,
  removeCartItem,
  addCartPayment,
  checkoutCart,
  getSavedCart,
} from "../controllers/cartController.js";

const router = express.Router();

/* =========================================================
   CALGARY OPERA — CART ROUTES
   All endpoints require a valid Bearer JWT.
========================================================= */

/**
 * Ensure a Tessitura cart exists for the authenticated user.
 * GET /api/cart/ensure
 */
router.get("/ensure", authMiddleware, ensureCart);

/**
 * Get the current cart from Tessitura and its MongoDB snapshot.
 * GET /api/cart/details
 */
router.get("/details", authMiddleware, getCartDetails);

/**
 * Get the saved MongoDB cart snapshot.
 * GET /api/cart/saved
 */
router.get("/saved", authMiddleware, getSavedCart);

/**
 * Add general-admission tickets.
 * POST /api/cart/add
 */
router.post("/add", authMiddleware, addToCart);

/**
 * Add reserved seats.
 * POST /api/cart/add-seats
 */
router.post("/add-seats", authMiddleware, addSeatsToCart);

/**
 * Remove a Tessitura cart sub-line item.
 * DELETE /api/cart/:cartId/remove/:lineItemId/:subLineItemId
 */
router.delete(
  "/:cartId/remove/:lineItemId/:subLineItemId",
  authMiddleware,
  removeCartItem
);

/**
 * Add a payment token to the Tessitura cart.
 * POST /api/cart/:cartId/payment
 */
router.post("/:cartId/payment", authMiddleware, addCartPayment);

/**
 * Submit the cart for checkout.
 * POST /api/cart/:cartId/checkout
 */
router.post("/:cartId/checkout", authMiddleware, checkoutCart);

/**
 * Get a specific cart belonging to the authenticated user.
 * Keep this parameterized GET route after named GET routes.
 * GET /api/cart/:cartId
 */
router.get("/:cartId", authMiddleware, getCartById);

export default router;
