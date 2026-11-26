
import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";

import {
  getMyOrders,
  getOrderById,
  getUpcomingOrders,
  getPastOrders,
} from "../controllers/orderController.js";

const router = express.Router();

// Specific routes must be registered before /:orderId.
router.get("/upcoming", authMiddleware, getUpcomingOrders);
router.get("/past", authMiddleware, getPastOrders);

router.get("/", authMiddleware, getMyOrders);
router.get("/:orderId", authMiddleware, getOrderById);

export default router;
