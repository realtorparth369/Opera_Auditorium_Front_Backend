import TessituraClient from "../tessituraClient.js";

const MOS_ID = Number(process.env.TESS_SEATMAP_MODE_OF_SALE_ID || process.env.TESS_MODE_OF_SALE_ID || 4);
const BUSINESS_UNIT_ID = Number(process.env.TESS_BUSINESS_UNIT_ID || 1);
const DEFAULT_CONSTITUENT_ID = Number(process.env.TESS_CONSTITUENT_ID || 0);

function positiveInt(value, name, { allowZero = false } = {}) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || (allowZero ? n < 0 : n <= 0)) {
    const e = new Error(`${name} must be ${allowZero ? "a non-negative" : "a positive"} integer.`);
    e.status = 400;
    throw e;
  }
  return n;
}

function array(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function constituentId(req) {
  const id = Number(req.user?.constituentId || DEFAULT_CONSTITUENT_ID);
  return Number.isSafeInteger(id) && id >= 0 ? id : DEFAULT_CONSTITUENT_ID;
}

function sendError(res, error, message) {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
    ? error.status
    : error.response?.status >= 400
      ? 502
      : 500;

  // console.error(`[TESSITURA BOOKING] ${message}`, {
  //   status,
  //   message: error.message,
  //   upstream: error.response?.data || error.detail || undefined,
  // });

  return res.status(status).json({
    success: false,
    message,
    error: process.env.NODE_ENV === "production"
      ? undefined
      : error.response?.data?.Message || error.response?.data?.message || error.message,
  });
}

export async function getShopProductions(req, res) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const startDate = String(body.startDate || body.PerformanceStartDate || "").trim();
    const endDate = String(body.endDate || body.PerformanceEndDate || "").trim();

    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: "startDate and endDate are required.",
      });
    }

    const client = new TessituraClient();

    const data = await client.post("/TXN/Performances/Search", {
      PerformanceStartDate: startDate,
      PerformanceEndDate: endDate,
      ModeOfSaleId: Number(body.modeOfSaleId || MOS_ID),
      BusinessUnitId: BUSINESS_UNIT_ID,
      KeywordIds: Array.isArray(body.keywordIds) ? body.keywordIds.join(",") : body.keywordIds ?? "",
      KeywordAndOr: body.keywordAndOr || "",
      ArtistIds: body.artistIds || "",
      SeasonIds: Array.isArray(body.seasonIds) ? body.seasonIds.join(",") : body.seasonIds || "",
      ConstituentId: constituentId(req) || null,
      ProductionSeasonIds: Array.isArray(body.productionSeasonIdFilter)
        ? body.productionSeasonIdFilter.join(",")
        : body.productionSeasonIds || "",
      FullTextSearch: Array.isArray(body.keywords) ? body.keywords.join(" ") : body.keywords || "",
      FacilityIds: body.facilityIds || "",
      PerformanceTypeIds: body.performanceTypeIds || "",
    });

    return res.json({
      success: true,
      performances: array(data),
      data,
    });
  } catch (error) {
    return sendError(res, error, "Could not load performances from Tessitura.");
  }
}


export async function getShopBookingInit(req, res) {
  try {
    const performanceId = positiveInt(req.query.performanceId, "performanceId");
    const client = new TessituraClient();

    await client.ensureSession();

    const cid = constituentId(req);

    const priceParams = {
      performanceIds: String(performanceId),
      asOfDateTime: "",
      modeOfSaleId: MOS_ID,
      priceTypeId: req.query.priceTypeIds || "",
      expandPerformancePriceType: true,
      includeOnlyBasePrice: false,
      sourceId: process.env.TESS_SOURCE_ID || "",
    };

    const priceQuery = new URLSearchParams(
      Object.entries(priceParams).map(([key, value]) => [
        key,
        String(value),
      ])
    ).toString();

    console.log(
      "[ACTUAL TESSITURA PRICE URL]",
      `/TXN/Performances/Prices?${priceQuery}`
    );

    const [performance, prices, zoneAvailability, seats] = await Promise.all([
      client.get(`/TXN/Performances/${performanceId}`),

      client.get("/TXN/Performances/Prices", priceParams),

      client.get("/TXN/Performances/ZoneAvailabilities", {
        performanceIds: String(performanceId),
        modeOfSaleId: MOS_ID,
        constituentId: cid,
      }),

      client.get(`/TXN/Performances/${performanceId}/Seats`, {
        modeOfSaleId: MOS_ID,
        constituentId: cid,
        zoneIds: "",
        sectionIds: "",
        screenIds: "",
        checkPriceTypeIds: req.query.priceTypeIds || "",
        returnNonSeats: true,
      }),
    ]);

    // console.log(
    //   "[TESSITURA PRICING DETAILS]",
    //   JSON.stringify(
    //     {
    //       performanceId,
    //       pricing: array(prices),
    //       zoneAvailability: array(zoneAvailability),
    //     },
    //     null,
    //     2
    //   )
    // );

    return res.json({
      success: true,
      performanceId,
      sessionKey: client.sessionKey,
      performance,
      pricing: array(prices),
      zoneAvailability: array(zoneAvailability),
      seats: array(seats),
      source: "Tessitura API",
    });
  } catch (error) {
    return sendError(
      res,
      error,
      "Could not initialize performance booking data from Tessitura."
    );
  }
}


export async function getShopSeatList(req, res) {
  try {
    const performanceId = positiveInt(req.query.performanceId, "performanceId");
    const client = new TessituraClient();

    await client.ensureSession();

    const data = await client.get(`/TXN/Performances/${performanceId}/Seats`, {
      modeOfSaleId: MOS_ID,
      constituentId: constituentId(req),
      zoneIds: String(req.query.zoneIds || req.query.zoneId || ""),
      sectionIds: String(req.query.sectionIds || ""),
      screenIds: String(req.query.screenIds || req.query.screenId || ""),
      checkPriceTypeIds: String(req.query.priceTypeIds || ""),
      returnNonSeats: req.query.returnNonSeats === undefined
        ? true
        : req.query.returnNonSeats === "true",
    });

    return res.json({
      success: true,
      performanceId,
      seats: array(data),
      source: "Tessitura API",
    });
  } catch (error) {
    return sendError(res, error, "Could not load seats from Tessitura.");
  }
}

export async function reserveShopSeats(req, res) {
  try {
    const sessionKey = String(
      req.body?.sessionKey || req.headers["x-tessitura-session-key"] || ""
    ).trim();

    if (!sessionKey || sessionKey.includes("/")) {
      return res.status(400).json({
        success: false,
        message: "sessionKey is required from the Tessitura booking session.",
      });
    }

    const performanceId = positiveInt(
      req.body?.performanceId ?? req.body?.PerformanceId,
      "performanceId"
    );

    const priceType = positiveInt(
      req.body?.priceType ?? req.body?.PriceType,
      "priceType"
    );

    const numberOfSeats = positiveInt(
      req.body?.numberOfSeats ?? req.body?.NumberOfSeats,
      "numberOfSeats"
    );

    if (numberOfSeats > 20) {
      return res.status(400).json({
        success: false,
        message: "numberOfSeats cannot exceed 20 per request.",
      });
    }

    const zoneId = positiveInt(
      req.body?.zoneId ?? req.body?.ZoneId ?? 0,
      "zoneId",
      { allowZero: true }
    );

    const client = new TessituraClient();
    client.sessionKey = sessionKey;
    client.api.defaults.headers["sessionKey"] = sessionKey;

    const result = await client.post(
      `/Web/Cart/${encodeURIComponent(sessionKey)}/Tickets`,
      {
        PriceType: String(priceType),
        PerformanceId: performanceId,
        NumberOfSeats: numberOfSeats,
        ZoneId: zoneId,
      }
    );

    return res.json({
      success: true,
      message: "Ticket request sent to Tessitura.",
      data: result,
      sessionKey,
    });
  } catch (error) {
    return sendError(res, error, "Could not reserve tickets in the Tessitura cart.");
  }
}






































// import TessituraClient from "../tessituraClient.js";

// const MOS_ID = Number(process.env.TESS_SEATMAP_MODE_OF_SALE_ID || process.env.TESS_MODE_OF_SALE_ID || 4);
// const BUSINESS_UNIT_ID = Number(process.env.TESS_BUSINESS_UNIT_ID || 1);
// const DEFAULT_CONSTITUENT_ID = Number(process.env.TESS_CONSTITUENT_ID || 0);

// function positiveInt(value, name, { allowZero = false } = {}) {
//   const n = Number(value);
//   if (!Number.isSafeInteger(n) || (allowZero ? n < 0 : n <= 0)) {
//     const e = new Error(`${name} must be ${allowZero ? "a non-negative" : "a positive"} integer.`);
//     e.status = 400;
//     throw e;
//   }
//   return n;
// }
// function array(value) { return Array.isArray(value) ? value : value == null ? [] : [value]; }
// function constituentId(req) {
//   const id = Number(req.user?.constituentId || DEFAULT_CONSTITUENT_ID);
//   return Number.isSafeInteger(id) && id >= 0 ? id : DEFAULT_CONSTITUENT_ID;
// }
// function sendError(res, error, message) {
//   const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
//     ? error.status : (error.response?.status >= 400 ? 502 : 500);
//   console.error(`[TESSITURA BOOKING] ${message}`, {
//     status, message: error.message, upstream: error.response?.data || error.detail || undefined,
//   });
//   return res.status(status).json({
//     success: false,
//     message,
//     error: process.env.NODE_ENV === "production"
//       ? undefined
//       : (error.response?.data?.Message || error.response?.data?.message || error.message),
//   });
// }

// /** POST /api/shop-booking/productions
//  * Uses documented Tessitura TXN/Performances/Search. */
// export async function getShopProductions(req, res) {
//   try {
//     const body = req.body && typeof req.body === "object" ? req.body : {};
//     const startDate = String(body.startDate || body.PerformanceStartDate || "").trim();
//     const endDate = String(body.endDate || body.PerformanceEndDate || "").trim();
//     if (!startDate || !endDate) return res.status(400).json({ success: false, message: "startDate and endDate are required." });

//     const client = new TessituraClient();
//     const data = await client.post("/TXN/Performances/Search", {
//       PerformanceStartDate: startDate,
//       PerformanceEndDate: endDate,
//       ModeOfSaleId: Number(body.modeOfSaleId || MOS_ID),
//       BusinessUnitId: BUSINESS_UNIT_ID,
//       KeywordIds: Array.isArray(body.keywordIds) ? body.keywordIds.join(",") : (body.keywordIds ?? ""),
//       KeywordAndOr: body.keywordAndOr || "",
//       ArtistIds: body.artistIds || "",
//       SeasonIds: Array.isArray(body.seasonIds) ? body.seasonIds.join(",") : (body.seasonIds || ""),
//       ConstituentId: constituentId(req) || null,
//       ProductionSeasonIds: Array.isArray(body.productionSeasonIdFilter) ? body.productionSeasonIdFilter.join(",") : (body.productionSeasonIds || ""),
//       FullTextSearch: Array.isArray(body.keywords) ? body.keywords.join(" ") : (body.keywords || ""),
//       FacilityIds: body.facilityIds || "",
//       PerformanceTypeIds: body.performanceTypeIds || "",
//     });
//     return res.json({ success: true, performances: array(data), data });
//   } catch (error) { return sendError(res, error, "Could not load performances from Tessitura."); }
// }

// /** GET /api/shop-booking/init?performanceId=...
//  * Uses only documented Tessitura endpoints. No shop website calls. */
// export async function getShopBookingInit(req, res) {
//   try {
//     const performanceId = positiveInt(req.query.performanceId, "performanceId");
//     const client = new TessituraClient();
//     await client.ensureSession();
//     const cid = constituentId(req);
//     const [performance, prices, zoneAvailability, seats] = await Promise.all([
//       client.get(`/TXN/Performances/${performanceId}`),
//       client.get("/TXN/Performances/Prices", {
//         performanceIds: String(performanceId),
//         asOfDateTime: "",
//         modeOfSaleId: MOS_ID,
//         priceTypeId: req.query.priceTypeIds || "",
//         expandPerformancePriceType: true,
//         includeOnlyBasePrice: false,
//         sourceId: process.env.TESS_SOURCE_ID || "",
//       }),
//       client.get("/TXN/Performances/ZoneAvailabilities", {
//         performanceIds: String(performanceId), modeOfSaleId: MOS_ID, constituentId: cid,
//       }),
//       client.get(`/TXN/Performances/${performanceId}/Seats`, {
//         modeOfSaleId: MOS_ID, constituentId: cid, zoneIds: "", sectionIds: "", screenIds: "",
//         checkPriceTypeIds: req.query.priceTypeIds || "", returnNonSeats: true,
//       }),
//     ]);
//     return res.json({
//       success: true,
//       performanceId,
//       sessionKey: client.sessionKey,
//       performance,
//       pricing: array(prices),
//       zoneAvailability: array(zoneAvailability),
//       seats: array(seats),
//       // Tessitura returns seats/zones rather than the shop-specific Screens/ScreenZoneList schema.
//       source: "Tessitura API",
//     });
//   } catch (error) { return sendError(res, error, "Could not initialize performance booking data from Tessitura."); }
// }

// /** GET /api/shop-booking/seats?performanceId=...&zoneIds=...&screenIds=...
//  * Tessitura API supports zones/sections/screens, not shop facilityId/packageId fields. */
// export async function getShopSeatList(req, res) {
//   try {
//     const performanceId = positiveInt(req.query.performanceId, "performanceId");
//     const client = new TessituraClient();
//     await client.ensureSession();
//     const data = await client.get(`/TXN/Performances/${performanceId}/Seats`, {
//       modeOfSaleId: MOS_ID,
//       constituentId: constituentId(req),
//       zoneIds: String(req.query.zoneIds || req.query.zoneId || ""),
//       sectionIds: String(req.query.sectionIds || ""),
//       screenIds: String(req.query.screenIds || req.query.screenId || ""),
//       checkPriceTypeIds: String(req.query.priceTypeIds || ""),
//       returnNonSeats: req.query.returnNonSeats === undefined ? true : req.query.returnNonSeats === "true",
//     });
//     return res.json({ success: true, performanceId, seats: array(data), source: "Tessitura API" });
//   } catch (error) { return sendError(res, error, "Could not load seats from Tessitura."); }
// }

// /** POST /api/shop-booking/reserve
//  * Matches Postman: POST /Web/Cart/{sessionKey}/Tickets with PriceType,
//  * PerformanceId, NumberOfSeats and ZoneId. This API reserves by quantity/zone;
//  * it does not guarantee a specific seat number. */
// export async function reserveShopSeats(req, res) {
//   try {
//     const sessionKey = String(req.body?.sessionKey || req.headers["x-tessitura-session-key"] || "").trim();
//     if (!sessionKey || sessionKey.includes("/")) return res.status(400).json({ success: false, message: "sessionKey is required from the Tessitura booking session." });
//     const performanceId = positiveInt(req.body?.performanceId ?? req.body?.PerformanceId, "performanceId");
//     const priceType = positiveInt(req.body?.priceType ?? req.body?.PriceType, "priceType");
//     const numberOfSeats = positiveInt(req.body?.numberOfSeats ?? req.body?.NumberOfSeats, "numberOfSeats");
//     if (numberOfSeats > 20) return res.status(400).json({ success: false, message: "numberOfSeats cannot exceed 20 per request." });
//     const zoneId = positiveInt(req.body?.zoneId ?? req.body?.ZoneId ?? 0, "zoneId", { allowZero: true });
//     const client = new TessituraClient();
//     client.sessionKey = sessionKey;
//     client.api.defaults.headers["sessionKey"] = sessionKey;
//     const result = await client.post(`/Web/Cart/${encodeURIComponent(sessionKey)}/Tickets`, {
//       PriceType: String(priceType), PerformanceId: performanceId, NumberOfSeats: numberOfSeats, ZoneId: zoneId,
//     });
//     return res.json({ success: true, message: "Ticket request sent to Tessitura.", data: result, sessionKey });
//   } catch (error) { return sendError(res, error, "Could not reserve tickets in the Tessitura cart."); }
// }








































// import TessituraClient from "../tessituraClient.js";

// const MOS_ID = Number(process.env.TESS_SEATMAP_MODE_OF_SALE_ID || process.env.TESS_MODE_OF_SALE_ID || 4);
// const BUSINESS_UNIT_ID = Number(process.env.TESS_BUSINESS_UNIT_ID || 1);
// const DEFAULT_CONSTITUENT_ID = Number(process.env.TESS_CONSTITUENT_ID || 0);

// function positiveInt(value, name, { allowZero = false } = {}) {
//   const n = Number(value);
//   if (!Number.isSafeInteger(n) || (allowZero ? n < 0 : n <= 0)) {
//     const e = new Error(`${name} must be ${allowZero ? "a non-negative" : "a positive"} integer.`);
//     e.status = 400;
//     throw e;
//   }
//   return n;
// }
// function array(value) { return Array.isArray(value) ? value : value == null ? [] : [value]; }
// function constituentId(req) {
//   const id = Number(req.user?.constituentId || DEFAULT_CONSTITUENT_ID);
//   return Number.isSafeInteger(id) && id >= 0 ? id : DEFAULT_CONSTITUENT_ID;
// }
// function sendError(res, error, message) {
//   const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
//     ? error.status : (error.response?.status >= 400 ? 502 : 500);
//   console.error(`[TESSITURA BOOKING] ${message}`, {
//     status, message: error.message, upstream: error.response?.data || error.detail || undefined,
//   });
//   return res.status(status).json({
//     success: false,
//     message,
//     error: process.env.NODE_ENV === "production"
//       ? undefined
//       : (error.response?.data?.Message || error.response?.data?.message || error.message),
//   });
// }

// /** POST /api/shop-booking/productions
//  * Uses documented Tessitura TXN/Performances/Search. */
// export async function getShopProductions(req, res) {
//   try {
//     const body = req.body && typeof req.body === "object" ? req.body : {};
//     const startDate = String(body.startDate || body.PerformanceStartDate || "").trim();
//     const endDate = String(body.endDate || body.PerformanceEndDate || "").trim();
//     if (!startDate || !endDate) return res.status(400).json({ success: false, message: "startDate and endDate are required." });

//     const client = new TessituraClient();
//     const data = await client.post("/TXN/Performances/Search", {
//       PerformanceStartDate: startDate,
//       PerformanceEndDate: endDate,
//       ModeOfSaleId: Number(body.modeOfSaleId || MOS_ID),
//       BusinessUnitId: BUSINESS_UNIT_ID,
//       KeywordIds: Array.isArray(body.keywordIds) ? body.keywordIds.join(",") : (body.keywordIds ?? ""),
//       KeywordAndOr: body.keywordAndOr || "",
//       ArtistIds: body.artistIds || "",
//       SeasonIds: Array.isArray(body.seasonIds) ? body.seasonIds.join(",") : (body.seasonIds || ""),
//       ConstituentId: constituentId(req) || null,
//       ProductionSeasonIds: Array.isArray(body.productionSeasonIdFilter) ? body.productionSeasonIdFilter.join(",") : (body.productionSeasonIds || ""),
//       FullTextSearch: Array.isArray(body.keywords) ? body.keywords.join(" ") : (body.keywords || ""),
//       FacilityIds: body.facilityIds || "",
//       PerformanceTypeIds: body.performanceTypeIds || "",
//     });
//     return res.json({ success: true, performances: array(data), data });
//   } catch (error) { return sendError(res, error, "Could not load performances from Tessitura."); }
// }

// /** GET /api/shop-booking/init?performanceId=...
//  * Uses only documented Tessitura endpoints. No shop website calls. */
// export async function getShopBookingInit(req, res) {
//   try {
//     const performanceId = positiveInt(req.query.performanceId, "performanceId");
//     const client = new TessituraClient();
//     await client.ensureSession();
//     const cid = constituentId(req);
//     const [performance, prices, zoneAvailability, seats] = await Promise.all([
//       client.get(`/TXN/Performances/${performanceId}`),
//       client.get("/TXN/Performances/Prices", {
//         performanceIds: String(performanceId),
//         asOfDateTime: "",
//         modeOfSaleId: MOS_ID,
//         priceTypeId: req.query.priceTypeIds || "",
//         expandPerformancePriceType: true,
//         includeOnlyBasePrice: false,
//         sourceId: process.env.TESS_SOURCE_ID || "",
//       }),
//       client.get("/TXN/Performances/ZoneAvailabilities", {
//         performanceIds: String(performanceId), modeOfSaleId: MOS_ID, constituentId: cid,
//       }),
//       client.get(`/TXN/Performances/${performanceId}/Seats`, {
//         modeOfSaleId: MOS_ID, constituentId: cid, zoneIds: "", sectionIds: "", screenIds: "",
//         checkPriceTypeIds: req.query.priceTypeIds || "", returnNonSeats: true,
//       }),
//     ]);
//     return res.json({
//       success: true,
//       performanceId,
//       sessionKey: client.sessionKey,
//       performance,
//       pricing: array(prices),
//       zoneAvailability: array(zoneAvailability),
//       seats: array(seats),
//       // Tessitura returns seats/zones rather than the shop-specific Screens/ScreenZoneList schema.
//       source: "Tessitura API",
//     });
//   } catch (error) { return sendError(res, error, "Could not initialize performance booking data from Tessitura."); }
// }

// /** GET /api/shop-booking/seats?performanceId=...&zoneIds=...&screenIds=...
//  * Tessitura API supports zones/sections/screens, not shop facilityId/packageId fields. */
// export async function getShopSeatList(req, res) {
//   try {
//     const performanceId = positiveInt(req.query.performanceId, "performanceId");
//     const client = new TessituraClient();
//     await client.ensureSession();
//     const data = await client.get(`/TXN/Performances/${performanceId}/Seats`, {
//       modeOfSaleId: MOS_ID,
//       constituentId: constituentId(req),
//       zoneIds: String(req.query.zoneIds || req.query.zoneId || ""),
//       sectionIds: String(req.query.sectionIds || ""),
//       screenIds: String(req.query.screenIds || req.query.screenId || ""),
//       checkPriceTypeIds: String(req.query.priceTypeIds || ""),
//       returnNonSeats: req.query.returnNonSeats === undefined ? true : req.query.returnNonSeats === "true",
//     });
//     return res.json({ success: true, performanceId, seats: array(data), source: "Tessitura API" });
//   } catch (error) { return sendError(res, error, "Could not load seats from Tessitura."); }
// }

// /** POST /api/shop-booking/reserve
//  * Matches Postman: POST /Web/Cart/{sessionKey}/Tickets with PriceType,
//  * PerformanceId, NumberOfSeats and ZoneId. This API reserves by quantity/zone;
//  * it does not guarantee a specific seat number. */
// export async function reserveShopSeats(req, res) {
//   try {
//     const sessionKey = String(req.body?.sessionKey || req.headers["x-tessitura-session-key"] || "").trim();
//     if (!sessionKey || sessionKey.includes("/")) return res.status(400).json({ success: false, message: "sessionKey is required from the Tessitura booking session." });
//     const performanceId = positiveInt(req.body?.performanceId ?? req.body?.PerformanceId, "performanceId");
//     const priceType = positiveInt(req.body?.priceType ?? req.body?.PriceType, "priceType");
//     const numberOfSeats = positiveInt(req.body?.numberOfSeats ?? req.body?.NumberOfSeats, "numberOfSeats");
//     if (numberOfSeats > 20) return res.status(400).json({ success: false, message: "numberOfSeats cannot exceed 20 per request." });
//     const zoneId = positiveInt(req.body?.zoneId ?? req.body?.ZoneId ?? 0, "zoneId", { allowZero: true });
//     const client = new TessituraClient();
//     client.sessionKey = sessionKey;
//     client.api.defaults.headers["sessionKey"] = sessionKey;
//     const result = await client.post(`/Web/Cart/${encodeURIComponent(sessionKey)}/Tickets`, {
//       PriceType: String(priceType), PerformanceId: performanceId, NumberOfSeats: numberOfSeats, ZoneId: zoneId,
//     });
//     return res.json({ success: true, message: "Ticket request sent to Tessitura.", data: result, sessionKey });
//   } catch (error) { return sendError(res, error, "Could not reserve tickets in the Tessitura cart."); }
// }







































// import axios from "axios";

// /**
//  * Calgary Opera shop booking API bridge.
//  *
//  * Routes:
//  * POST /api/shop-booking/productions
//  * GET  /api/shop-booking/init
//  * GET  /api/shop-booking/seats
//  * POST /api/shop-booking/reserve
//  *
//  * Do not hardcode session cookies or authentication tokens.
//  * Forward cookies supplied by the client and relay Set-Cookie
//  * headers returned by the upstream shop.
//  */

// const SHOP_ORIGIN = String(
//   process.env.CALGARY_OPERA_SHOP_ORIGIN ||
//     "https://shop.calgaryopera.com"
// ).replace(/\/+$/, "");

// const SHOP_TIMEOUT_MS = Math.max(
//   5000,
//   Number(process.env.CALGARY_OPERA_SHOP_TIMEOUT_MS) || 60000
// );

// const shopApi = axios.create({
//   baseURL: SHOP_ORIGIN,
//   timeout: SHOP_TIMEOUT_MS,
//   maxRedirects: 5,
//   headers: {
//     Accept: "application/json, text/plain, */*",
//   },
//   // Allow upstream 4xx responses to be relayed to the client.
//   // Axios will throw for 5xx responses.
//   validateStatus: (status) => status >= 200 && status < 500,
// });

// /* =========================================================
//    VALIDATION
// ========================================================= */

// function positiveInt(value, name) {
//   const n = Number(value);

//   if (!Number.isSafeInteger(n) || n <= 0) {
//     const err = new Error(`${name} must be a positive integer.`);
//     err.status = 400;
//     throw err;
//   }

//   return n;
// }

// function nonNegativeInt(value, name, fallback = 0) {
//   if (value === undefined || value === null || value === "") {
//     return fallback;
//   }

//   const n = Number(value);

//   if (!Number.isSafeInteger(n) || n < 0) {
//     const err = new Error(
//       `${name} must be zero or a positive integer.`
//     );

//     err.status = 400;
//     throw err;
//   }

//   return n;
// }

// /* =========================================================
//    HEADERS AND COOKIE RELAY
// ========================================================= */

// function upstreamHeaders(req) {
//   const headers = {
//     Accept: "application/json, text/plain, */*",
//     "Accept-Language": "en-CA,en;q=0.9",
//     Referer: `${SHOP_ORIGIN}/`,
//     Origin: SHOP_ORIGIN,
//   };

//   // Forward the client's cookies when available.
//   // Never put fixed session cookies in source code.
//   const cookie = req.headers?.cookie;

//   if (cookie) {
//     headers.Cookie = cookie;
//   }

//   // Forward a user-agent only if the client supplied one.
//   const userAgent = req.headers?.["user-agent"];

//   if (userAgent) {
//     headers["User-Agent"] = userAgent;
//   }

//   return headers;
// }

// function relayCookies(upstream, res) {
//   const cookies = upstream.headers?.["set-cookie"];

//   if (Array.isArray(cookies) && cookies.length > 0) {
//     res.setHeader("Set-Cookie", cookies);
//   }
// }

// function sendUpstreamResponse(upstream, res) {
//   relayCookies(upstream, res);

//   const contentType = upstream.headers?.["content-type"];

//   if (contentType) {
//     res.setHeader("Content-Type", contentType);
//   }

//   return res.status(upstream.status).send(upstream.data);
// }

// /* =========================================================
//    ERROR HANDLING
// ========================================================= */

// function fail(res, error, message, endpoint) {
//   const isTimeout =
//     error?.code === "ECONNABORTED" ||
//     error?.code === "ETIMEDOUT" ||
//     /timeout/i.test(String(error?.message || ""));

//   const upstreamStatus = error?.response?.status;

//   const status = Number.isInteger(error?.status)
//     ? error.status
//     : isTimeout
//       ? 504
//       : upstreamStatus >= 500
//         ? 502
//         : error?.response
//           ? 502
//           : 502;

//   // Log useful diagnostics on the backend, not sensitive headers.
//   console.error(`[CALGARY OPERA] ${endpoint} failed`, {
//     message: error?.message,
//     code: error?.code,
//     upstreamStatus,
//     timeoutMs: SHOP_TIMEOUT_MS,
//     upstreamUrl: error?.config?.url,
//     method: error?.config?.method,
//   });

//   const response = {
//     success: false,
//     message: isTimeout
//       ? `${message} The Calgary Opera shop request timed out.`
//       : message,
//   };

//   // Development diagnostics only.
//   if (process.env.NODE_ENV !== "production") {
//     response.detail =
//       error?.response?.data?.message ||
//       error?.response?.data?.error ||
//       error?.message;

//     response.code = error?.code || undefined;
//     response.timeoutMs = SHOP_TIMEOUT_MS;
//     response.upstreamStatus = upstreamStatus || undefined;
//   }

//   return res.status(status).json(response);
// }

// /* =========================================================
//    PRODUCTIONS
//    POST /api/shop-booking/productions
// ========================================================= */

// export async function getShopProductions(req, res) {
//   try {
//     const body =
//       req.body && typeof req.body === "object"
//         ? req.body
//         : {};

//     const payload = {
//       productionSeasonIdFilter: Array.isArray(
//         body.productionSeasonIdFilter
//       )
//         ? body.productionSeasonIdFilter
//         : [],
//       keywordIds: body.keywordIds ?? null,
//       startDate: String(body.startDate || ""),
//       endDate: String(body.endDate || ""),
//       keywords: Array.isArray(body.keywords)
//         ? body.keywords
//         : [],
//     };

//     if (!payload.startDate || !payload.endDate) {
//       return res.status(400).json({
//         success: false,
//         message: "startDate and endDate are required.",
//       });
//     }

//     const upstream = await shopApi.post(
//       "/api/products/productionseasons",
//       payload,
//       {
//         headers: {
//           ...upstreamHeaders(req),
//           "Content-Type": "application/json",
//         },
//       }
//     );

//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(
//       res,
//       error,
//       "Could not load productions from the Calgary Opera shop.",
//       "PRODUCTIONS"
//     );
//   }
// }

// /* =========================================================
//    INITIALIZE SEAT MAP
//    GET /api/shop-booking/init
// ========================================================= */

// export async function getShopBookingInit(req, res) {
//   try {
//     const performanceId = positiveInt(
//       req.query.performanceId,
//       "performanceId"
//     );

//     const packageId = nonNegativeInt(
//       req.query.packageId,
//       "packageId",
//       0
//     );

//     const params = {
//       performanceId,
//       packageId,
//       priceTypeIds: String(req.query.priceTypeIds ?? ""),
//     };

//     console.log("[CALGARY OPERA] Initializing seat map", {
//       performanceId,
//       packageId,
//       timeoutMs: SHOP_TIMEOUT_MS,
//     });

//     // const upstream = await shopApi.get(
//     //   "/api/syos/GetInitData",
//     //   {
//     //     params,
//     //     headers: upstreamHeaders(req),
//     //   }
//     // );

//     console.log("[CALGARY OPERA] Init request starting", {
//   url: `${SHOP_ORIGIN}/api/syos/GetInitData`,
//   params,
//   timeoutMs: SHOP_TIMEOUT_MS,
// });

// const startedAt = Date.now();

// try {
//   const upstream = await shopApi.get(
//     "/api/syos/GetInitData",
//     {
//       params,
//       headers: upstreamHeaders(req),
//     }
//   );

//   console.log("[CALGARY OPERA] Init request completed", {
//     status: upstream.status,
//     elapsedMs: Date.now() - startedAt,
//     responseType: typeof upstream.data,
//     responseKeys:
//       upstream.data && typeof upstream.data === "object"
//         ? Object.keys(upstream.data)
//         : [],
//   });

//   return sendUpstreamResponse(upstream, res);
// } catch (error) {
//   console.error("[CALGARY OPERA] Init request failed", {
//     elapsedMs: Date.now() - startedAt,
//     code: error.code,
//     message: error.message,
//     upstreamStatus: error.response?.status,
//     upstreamUrl: error.config?.url,
//   });

//   throw error;
// }

//     console.log("[CALGARY OPERA] Seat-map initialization response", {
//       status: upstream.status,
//       performanceId,
//       contentType: upstream.headers?.["content-type"],
//     });

//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(
//       res,
//       error,
//       "Could not initialize the seat map.",
//       "GET_INIT_DATA"
//     );
//   }
// }

// /* =========================================================
//    SEAT LIST
//    GET /api/shop-booking/seats
// ========================================================= */

// export async function getShopSeatList(req, res) {
//   try {
//     const performanceId = positiveInt(
//       req.query.performanceId,
//       "performanceId"
//     );

//     const facilityId = positiveInt(
//       req.query.facilityId,
//       "facilityId"
//     );

//     const screenId = positiveInt(
//       req.query.screenId,
//       "screenId"
//     );

//     const packageId = nonNegativeInt(
//       req.query.packageId,
//       "packageId",
//       0
//     );

//     const params = {
//       performanceId,
//       packageId,
//       facilityId,
//       screenId,
//       priceTypeIds: String(req.query.priceTypeIds ?? ""),
//     };

//     const upstream = await shopApi.get(
//       "/api/syos/GetSeatList",
//       {
//         params,
//         headers: upstreamHeaders(req),
//       }
//     );

//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(
//       res,
//       error,
//       "Could not load seats for this screen.",
//       "GET_SEAT_LIST"
//     );
//   }
// }

// /* =========================================================
//    TEMPORARY SEAT RESERVATION
//    POST /api/shop-booking/reserve
// ========================================================= */

// export async function reserveShopSeats(req, res) {
//   try {
//     const seats = req.body?.seats;

//     if (
//       !Array.isArray(seats) ||
//       seats.length === 0 ||
//       seats.length > 20
//     ) {
//       return res.status(400).json({
//         success: false,
//         message: "Provide between 1 and 20 seats.",
//       });
//     }

//     const normalized = seats.map((seat, index) => ({
//       PerfNo: positiveInt(
//         seat?.PerfNo,
//         `seats[${index}].PerfNo`
//       ),
//       ProdSeasonId: positiveInt(
//         seat?.ProdSeasonId,
//         `seats[${index}].ProdSeasonId`
//       ),
//       SeatNo: positiveInt(
//         seat?.SeatNo,
//         `seats[${index}].SeatNo`
//       ),
//       PriceType: positiveInt(
//         seat?.PriceType,
//         `seats[${index}].PriceType`
//       ),
//       ZoneNo: positiveInt(
//         seat?.ZoneNo,
//         `seats[${index}].ZoneNo`
//       ),
//     }));

//     const seatKeys = normalized.map(
//       (seat) => `${seat.PerfNo}:${seat.SeatNo}`
//     );

//     if (new Set(seatKeys).size !== seatKeys.length) {
//       return res.status(400).json({
//         success: false,
//         message: "Duplicate seats were supplied.",
//       });
//     }

//     const upstream = await shopApi.post(
//       "/api/syos/ReserveTempCartSeats",
//       { seats: normalized },
//       {
//         headers: {
//           ...upstreamHeaders(req),
//           "Content-Type": "application/json",
//         },
//       }
//     );

//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(
//       res,
//       error,
//       "Could not reserve the selected seats.",
//       "RESERVE_TEMP_CART_SEATS"
//     );
//   }
// }







































// import axios from "axios";

// /**
//  * Calgary Opera shop booking API bridge.
//  *
//  * Proxies the public-facing booking endpoints observed in the supplied HAR.
//  * Do not hardcode browser cookies or session tokens. The mobile client should
//  * retain the Set-Cookie values returned by the server and send its Cookie
//  * header on subsequent calls. If your API gateway strips Set-Cookie/Cookie,
//  * configure it to preserve them.
//  */
// const SHOP_ORIGIN = String(
//   process.env.CALGARY_OPERA_SHOP_ORIGIN || "https://shop.calgaryopera.com"
// ).replace(/\/+$/, "");

// const shopApi = axios.create({
//   baseURL: SHOP_ORIGIN,
//   timeout: Number(process.env.CALGARY_OPERA_SHOP_TIMEOUT_MS || 20000),
//   validateStatus: (status) => status >= 200 && status < 500,
// });

// function positiveInt(value, name) {
//   const n = Number(value);
//   if (!Number.isSafeInteger(n) || n <= 0) {
//     const err = new Error(`${name} must be a positive integer.`);
//     err.status = 400;
//     throw err;
//   }
//   return n;
// }

// function upstreamHeaders(req) {
//   const headers = { Accept: "application/json" };
//   const cookie = req.headers?.cookie;
//   if (cookie) headers.Cookie = cookie;
//   const userAgent = req.headers?.["user-agent"];
//   if (userAgent) headers["User-Agent"] = userAgent;
//   const referer = req.headers?.referer;
//   if (referer) headers.Referer = referer;
//   const origin = req.headers?.origin;
//   if (origin) headers.Origin = origin;
//   return headers;
// }

// function relayCookies(upstream, res) {
//   const cookies = upstream.headers?.["set-cookie"];
//   if (cookies?.length) res.setHeader("Set-Cookie", cookies);
// }

// function sendUpstreamResponse(upstream, res) {
//   relayCookies(upstream, res);
//   const contentType = upstream.headers?.["content-type"];
//   if (contentType) res.setHeader("Content-Type", contentType);
//   return res.status(upstream.status).send(upstream.data);
// }

// function fail(res, error, message) {
//   const status = Number.isInteger(error.status)
//     ? error.status
//     : (error.response?.status >= 400 ? 502 : 500);
//   // Avoid returning upstream headers/cookies or internal server details.
//   return res.status(status).json({
//     success: false,
//     message,
//     detail: process.env.NODE_ENV === "production"
//       ? undefined
//       : (error.response?.data?.message || error.message),
//   });
// }

// /**
//  * POST /api/shop-booking/productions
//  * Observed request body:
//  * {
//  *   productionSeasonIdFilter: [],
//  *   keywordIds: null,
//  *   startDate: "2026-10-21T00:00",
//  *   endDate: "2028-04-21T23:59",
//  *   keywords: []
//  * }
//  */
// export async function getShopProductions(req, res) {
//   try {
//     const body = req.body && typeof req.body === "object" ? req.body : {};
//     const payload = {
//       productionSeasonIdFilter: Array.isArray(body.productionSeasonIdFilter)
//         ? body.productionSeasonIdFilter
//         : [],
//       keywordIds: body.keywordIds ?? null,
//       startDate: String(body.startDate || ""),
//       endDate: String(body.endDate || ""),
//       keywords: Array.isArray(body.keywords) ? body.keywords : [],
//     };
//     if (!payload.startDate || !payload.endDate) {
//       return res.status(400).json({
//         success: false,
//         message: "startDate and endDate are required.",
//       });
//     }
//     const upstream = await shopApi.post("/api/products/productionseasons", payload, {
//       headers: upstreamHeaders(req),
//     });
//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(res, error, "Could not load productions from the Calgary Opera shop.");
//   }
// }

// /**
//  * GET /api/shop-booking/init?performanceId=2157&packageId=0&priceTypeIds=
//  */
// export async function getShopBookingInit(req, res) {
//   try {
//     const performanceId = positiveInt(req.query.performanceId, "performanceId");
//     const packageId = req.query.packageId == null ? 0 : Number(req.query.packageId);
//     if (!Number.isSafeInteger(packageId) || packageId < 0) {
//       return res.status(400).json({ success: false, message: "packageId must be zero or a positive integer." });
//     }
//     const params = {
//       performanceId,
//       packageId,
//       priceTypeIds: String(req.query.priceTypeIds || ""),
//     };
//     const upstream = await shopApi.get("/api/syos/GetInitData", {
//       params,
//       headers: upstreamHeaders(req),
//     });
//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(res, error, "Could not initialize the seat map.");
//   }
// }

// /**
//  * GET /api/shop-booking/seats?performanceId=...&packageId=0&facilityId=40&screenId=3&priceTypeIds=
//  */
// export async function getShopSeatList(req, res) {
//   try {
//     const performanceId = positiveInt(req.query.performanceId, "performanceId");
//     const facilityId = positiveInt(req.query.facilityId, "facilityId");
//     const screenId = positiveInt(req.query.screenId, "screenId");
//     const packageId = req.query.packageId == null ? 0 : Number(req.query.packageId);
//     if (!Number.isSafeInteger(packageId) || packageId < 0) {
//       return res.status(400).json({ success: false, message: "packageId must be zero or a positive integer." });
//     }
//     const upstream = await shopApi.get("/api/syos/GetSeatList", {
//       params: {
//         performanceId,
//         packageId,
//         facilityId,
//         screenId,
//         priceTypeIds: String(req.query.priceTypeIds || ""),
//       },
//       headers: upstreamHeaders(req),
//     });
//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(res, error, "Could not load seats for this screen.");
//   }
// }

// /**
//  * POST /api/shop-booking/reserve
//  * Body follows the website's observed shape:
//  * { seats: [{ PerfNo, ProdSeasonId, SeatNo, PriceType, ZoneNo }] }
//  *
//  * This endpoint attempts a real temporary reservation on the shop site.
//  * It does not represent completed payment or confirmed order.
//  */
// export async function reserveShopSeats(req, res) {
//   try {
//     const seats = req.body?.seats;
//     if (!Array.isArray(seats) || seats.length === 0 || seats.length > 20) {
//       return res.status(400).json({
//         success: false,
//         message: "Provide between 1 and 20 seats.",
//       });
//     }

//     const normalized = seats.map((seat, i) => ({
//       PerfNo: positiveInt(seat?.PerfNo, `seats[${i}].PerfNo`),
//       ProdSeasonId: positiveInt(seat?.ProdSeasonId, `seats[${i}].ProdSeasonId`),
//       SeatNo: positiveInt(seat?.SeatNo, `seats[${i}].SeatNo`),
//       PriceType: positiveInt(seat?.PriceType, `seats[${i}].PriceType`),
//       ZoneNo: positiveInt(seat?.ZoneNo, `seats[${i}].ZoneNo`),
//     }));

//     const seatKeys = normalized.map((s) => `${s.PerfNo}:${s.SeatNo}`);
//     if (new Set(seatKeys).size !== seatKeys.length) {
//       return res.status(400).json({ success: false, message: "Duplicate seats were supplied." });
//     }

//     const upstream = await shopApi.post(
//       "/api/syos/ReserveTempCartSeats",
//       { seats: normalized },
//       { headers: { ...upstreamHeaders(req), "Content-Type": "application/json" } }
//     );
//     return sendUpstreamResponse(upstream, res);
//   } catch (error) {
//     return fail(res, error, "Could not reserve the selected seats.");
//   }
// }
