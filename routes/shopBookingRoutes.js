import express from "express";
import { getShopProductions, getShopBookingInit, getShopSeatList, reserveShopSeats } from "../controllers/shopBookingController.js";
const router = express.Router();
// Apply the application's normal auth/rate-limit middleware when mounting this router.
router.post("/productions", getShopProductions);
router.get("/init", getShopBookingInit);
router.get("/seats", getShopSeatList);
router.post("/reserve", reserveShopSeats);
export default router;















// import express from "express";
// import {
//   getShopProductions,
//   getShopBookingInit,
//   getShopSeatList,
//   reserveShopSeats,
// } from "../controllers/shopBookingController.js";

// const router = express.Router();

// /*
//  * IMPORTANT:
//  * Apply your project's existing authentication/session middleware before
//  * mounting this router, especially for POST /reserve. Do not expose seat
//  * reservation without your normal abuse/rate-limit protections.
//  */
// router.post("/productions", getShopProductions);
// router.get("/init", getShopBookingInit);
// router.get("/seats", getShopSeatList);
// router.post("/reserve", reserveShopSeats);

// export default router;
