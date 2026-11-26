
import express from "express";

import {
  getSeatMap,
  getSeatPriceTypes,
} from "../controllers/seatController.js";

const router = express.Router();

// GET /api/seats/:performanceId/map
router.get("/:performanceId/map", getSeatMap);

// GET /api/seats/:performanceId/prices
router.get("/:performanceId/prices", getSeatPriceTypes);

export default router;
