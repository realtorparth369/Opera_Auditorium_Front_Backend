
import express from "express";

import {
  getPerformances,
  getPerformanceFull,
  getPerformancePrices,
  getPerformanceSeatmap,
} from "../controllers/performanceController.js";

const router = express.Router();

// List all currently published performances.
router.get("/", getPerformances);

// Specific routes before any generic :id route.
router.get("/:id/full", getPerformanceFull);
router.get("/:id/prices", getPerformancePrices);
router.get("/:id/seatmap", getPerformanceSeatmap);

export default router;
