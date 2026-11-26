
import TessituraClient from "../tessituraClient.js";

/* =========================================================
   CALGARY OPERA — PERFORMANCE CONTROLLER

   Tessitura is the source of truth for:
   - Performances and dates
   - Ticket prices
   - Zone availability
   - Seat maps

   Preserves existing frontend response formats.
========================================================= */

/* =========================================================
   CONFIGURATION

   Your existing server used Mode of Sale 4 for the list
   and full details, and 3 for prices and seat maps.

   These defaults preserve that behavior. Configure them in
   .env when your Tessitura web configuration is confirmed.
========================================================= */

const LIST_MODE_OF_SALE_ID = Number(
  process.env.TESS_LIST_MODE_OF_SALE_ID || 4
);

const DETAIL_MODE_OF_SALE_ID = Number(
  process.env.TESS_DETAIL_MODE_OF_SALE_ID || 4
);

const PRICE_MODE_OF_SALE_ID = Number(
  process.env.TESS_PRICE_MODE_OF_SALE_ID || 3
);

const SEATMAP_MODE_OF_SALE_ID = Number(
  process.env.TESS_SEATMAP_MODE_OF_SALE_ID || 3
);

const DEFAULT_CONSTITUENT_ID = Number(
  process.env.TESS_CONSTITUENT_ID || 0
);

/* =========================================================
   THEATRE SECTION MAPPING

   Preserved from the existing server.js.
========================================================= */

const THEATRE_SECTIONS = {
  "Second Balcony": ["Zone 4"],
  "First Balcony": ["Premium"],
  "Main Floor Back": ["Zone 2"],
  "Main Floor Front": ["Zone 1"],
};

/* =========================================================
   HELPERS
========================================================= */

function createClient() {
  return new TessituraClient();
}

function getConstituentId(req) {
  const authenticatedId = Number(req.user?.constituentId);

  if (Number.isSafeInteger(authenticatedId) && authenticatedId > 0) {
    return authenticatedId;
  }

  return DEFAULT_CONSTITUENT_ID;
}

function parsePositiveId(value, fieldName = "id") {
  const id = Number(value);

  if (!Number.isSafeInteger(id) || id <= 0) {
    const error = new Error(`${fieldName} must be a positive integer.`);
    error.status = 400;
    throw error;
  }

  return id;
}

function sendError(res, error, message) {
  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status < 600
      ? error.status
      : 500;

  console.error(`[PERFORMANCE ERROR] ${message}:`, {
    message: error.message,
    tessituraResponse: error.response?.data || error.detail || null,
  });

  return res.status(status).json({
    success: false,
    msg: message,
    error:
      process.env.NODE_ENV === "production"
        ? undefined
        : error.response?.data ||
          error.detail ||
          error.message,
  });
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function sumAvailable(zones) {
  return zones.reduce(
    (sum, zone) => sum + (Number(zone.AvailableCount) || 0),
    0
  );
}

/* =========================================================
   1. GET PERFORMANCE LIST

   GET /api/performances

   Response:
   [
     {
       "performanceId": 123,
       "perf": { ... }
     }
   ]
========================================================= */

export async function getPerformances(req, res) {
  try {
    const client = createClient();

    // 1. Get seasons.
    const seasons = asArray(
      await client.get("/ReferenceData/Seasons/Summary")
    );

    const activeSeasonIds = seasons
      .filter((season) => !season.Inactive)
      .map((season) => season.Id)
      .filter((id) => id !== undefined && id !== null)
      .join(",");

    if (!activeSeasonIds) {
      return res.json([]);
    }

    // 2. Get performances for active seasons.
    const performances = asArray(
      await client.get("/TXN/Performances", {
        seasonIds: activeSeasonIds,
      })
    );

    const now = new Date();

    // Preserve the existing publish-date and status filtering.
    const filtered = performances.filter((performance) => {
      if (!performance.Date) return false;

      const publishStart = performance.PublishWebApiStartDate
        ? new Date(performance.PublishWebApiStartDate)
        : null;

      const publishStartValid =
        !publishStart ||
        Number.isNaN(publishStart.getTime()) ||
        publishStart <= now;

      const hiddenStatuses = ["Cancelled", "Closed"];

      return (
        publishStartValid &&
        !hiddenStatuses.includes(performance.Status?.Description)
      );
    });

    if (filtered.length === 0) {
      return res.json([]);
    }

    const performanceIds = filtered.map((performance) => performance.Id);

    // 3. Fetch prices and availability for the same performances.
    const [allPrices, allAvailability] = await Promise.all([
      client.get("/TXN/Performances/Prices", {
        performanceIds: performanceIds.join(","),
        modeOfSaleId: LIST_MODE_OF_SALE_ID,
        constituentId: getConstituentId(req),
      }),

      client.get("/TXN/Performances/ZoneAvailabilities", {
        performanceIds: performanceIds.join(","),
        modeOfSaleId: LIST_MODE_OF_SALE_ID,
        constituentId: getConstituentId(req),
      }),
    ]);

    const priceRows = asArray(allPrices);
    const availabilityRows = asArray(allAvailability);

    // 4. Preserve the previous frontend response format.
    const result = filtered
      .filter((performance) => {
        const hasPrices = priceRows.some(
          (price) => Number(price.PerformanceId) === Number(performance.Id)
        );

        const zones = availabilityRows.filter(
          (zone) =>
            Number(zone.PerformanceId) === Number(performance.Id)
        );

        return hasPrices && sumAvailable(zones) > 0;
      })
      .map((performance) => ({
        performanceId: performance.Id,
        perf: performance,
      }));

    return res.json(result);
  } catch (error) {
    return sendError(res, error, "Failed to load performances.");
  }
}

/* =========================================================
   2. GET FULL PERFORMANCE DETAILS

   GET /api/performances/:id/full

   Response:
   {
     "performance": { ... },
     "sections": [
       {
         "sectionName": "Main Floor Front",
         "availableCount": 20,
         "minPrice": 50,
         "maxPrice": 120,
         "zoneIds": [1, 2]
       }
     ]
   }
========================================================= */

export async function getPerformanceFull(req, res) {
  try {
    const performanceId = parsePositiveId(
      req.params.id,
      "performanceId"
    );

    const client = createClient();
    const constituentId = getConstituentId(req);

    const [performances, prices, zoneAvailabilities] =
      await Promise.all([
        client.get("/TXN/Performances", {
          performanceIds: performanceId,
          modeOfSaleId: DETAIL_MODE_OF_SALE_ID,
          constituentId,
        }),

        client.get("/TXN/Performances/Prices", {
          performanceIds: performanceId,
          modeOfSaleId: DETAIL_MODE_OF_SALE_ID,
          constituentId,
        }),

        client.get("/TXN/Performances/ZoneAvailabilities", {
          performanceIds: performanceId,
          modeOfSaleId: DETAIL_MODE_OF_SALE_ID,
          constituentId,
        }),
      ]);

    const performance = asArray(performances).find(
      (item) => Number(item.Id) === performanceId
    );

    if (!performance) {
      return res.status(404).json({
        success: false,
        msg: "Performance not found.",
      });
    }

    const priceRows = asArray(prices);
    const availabilityRows = asArray(zoneAvailabilities);

    const sections = Object.entries(THEATRE_SECTIONS).map(
      ([sectionName, zoneNames]) => {
        const matchedZones = availabilityRows.filter((zone) =>
          zoneNames.includes(zone.Zone?.Description)
        );

        const availableCount = sumAvailable(matchedZones);

        const pricesForZones = priceRows.filter((price) =>
          matchedZones.some(
            (zone) => Number(zone.Zone?.Id) === Number(price.ZoneId)
          )
        );

        const validPrices = pricesForZones
          .map((price) => Number(price.Price))
          .filter((price) => Number.isFinite(price) && price >= 0);

        return {
          sectionName,
          availableCount,
          minPrice:
            validPrices.length > 0 ? Math.min(...validPrices) : null,
          maxPrice:
            validPrices.length > 0 ? Math.max(...validPrices) : null,
          zoneIds: matchedZones
            .map((zone) => zone.Zone?.Id)
            .filter((id) => id !== undefined && id !== null),
        };
      }
    );

    return res.json({
      performance,
      sections,
    });
  } catch (error) {
    return sendError(
      res,
      error,
      "Failed to load performance details."
    );
  }
}

/* =========================================================
   3. GET PERFORMANCE PRICES

   GET /api/performances/:id/prices

   Response:
   [
     {
       "priceTypeId": 1,
       "description": "Adult",
       "price": 85
     }
   ]
========================================================= */

// export async function getPerformancePrices(req, res) {
//   try {
//     const performanceId = parsePositiveId(
//       req.params.id,
//       "performanceId"
//     );

//     const client = createClient();

//     const response = await client.get(
//       "/TXN/Performances/Prices",
//       {
//         performanceIds: performanceId,
//         modeOfSaleId: PRICE_MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//         expandPerformancePriceType: true,
//       }
//     );

//     const prices = asArray(response).map((price) => ({
//       priceTypeId: price.PriceType?.Id ?? null,
//       description: price.PriceType?.Description ?? "",
//       price:
//         price.Price === undefined || price.Price === null
//           ? null
//           : Number(price.Price),
//     }));

//     return res.json(prices);
//   } catch (error) {
//     return sendError(
//       res,
//       error,
//       "Failed to load performance prices."
//     );
//   }
// }






export async function getPerformancePrices(req, res) {
  try {
    const performanceId = parsePositiveId(
      req.params.id,
      "performanceId"
    );

    const client = createClient();

    const response = await client.get(
      "/TXN/Performances/Prices",
      {
        performanceIds: performanceId,
        modeOfSaleId: PRICE_MODE_OF_SALE_ID,
        constituentId: getConstituentId(req),
        expandPerformancePriceType: true,
      }
    );

    // Handle common Tessitura response shapes.
    const rows = Array.isArray(response)
      ? response
      : Array.isArray(response?.data)
        ? response.data
        : Array.isArray(response?.items)
          ? response.items
          : Array.isArray(response?.results)
            ? response.results
            : [];

    const prices = rows.map((item) => {
      const priceType =
        item.PriceType ??
        item.PerformancePriceType ??
        {};

      const rawPrice =
        item.Price ??
        item.Amount ??
        null;

      return {
        performanceId:
          item.PerformanceId ?? performanceId,

        zoneId:
          item.ZoneId ??
          item.Zone?.Id ??
          null,

        priceTypeId:
          priceType.Id ??
          item.PriceTypeId ??
          item.PerformancePriceTypeId ??
          null,

        description:
          priceType.Description ??
          item.Description ??
          item.PriceTypeDescription ??
          "Ticket",

        price:
          rawPrice === null || rawPrice === ""
            ? null
            : Number(rawPrice),
      };
    });

    console.log(
      `[PERFORMANCE ${performanceId}] Prices returned:`,
      prices.length
    );

    return res.json(prices);
  } catch (error) {
    console.error(
      "getPerformancePrices error:",
      error
    );

    return sendError(
      res,
      error,
      "Failed to load performance prices."
    );
  }
}


// export async function getPerformancePrices(req, res) {
//   try {
//     const performanceId = parsePositiveId(
//       req.params.id,
//       "performanceId"
//     );

//     const client = createClient();

//     const response = await client.get(
//       "/TXN/Performances/Prices",
//       {
//         performanceIds: performanceId,
//         modeOfSaleId: PRICE_MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//         expandPerformancePriceType: true,
//       }
//     );

//     // Temporary diagnostic: inspect the original Tessitura response
//     // in your Node.js backend terminal.
//     console.log(
//       "[RAW TESSITURA PERFORMANCE PRICES]",
//       JSON.stringify(response, null, 2)
//     );

//     const rows = Array.isArray(response)
//       ? response
//       : Array.isArray(response?.data)
//         ? response.data
//         : Array.isArray(response?.prices)
//           ? response.prices
//           : Array.isArray(response?.results)
//             ? response.results
//             : [];

//     const prices = rows.map((item) => {
//       const priceType =
//         item.PriceType ??
//         item.PerformancePriceType ??
//         item.priceType ??
//         item.performancePriceType ??
//         {};

//       const rawPrice =
//         item.Price ??
//         item.price ??
//         item.Amount ??
//         item.amount ??
//         null;

//       const parsedPrice =
//         rawPrice === null || rawPrice === ""
//           ? null
//           : Number(rawPrice);

//       return {
//         performanceId:
//           item.PerformanceId ??
//           item.performanceId ??
//           performanceId,

//         priceTypeId:
//           priceType.Id ??
//           priceType.id ??
//           item.PriceTypeId ??
//           item.priceTypeId ??
//           item.PerformancePriceTypeId ??
//           item.performancePriceTypeId ??
//           null,

//         description:
//           priceType.Description ??
//           priceType.description ??
//           item.PriceTypeDescription ??
//           item.priceTypeDescription ??
//           item.Description ??
//           item.description ??
//           "",

//         price:
//           parsedPrice !== null && Number.isFinite(parsedPrice)
//             ? parsedPrice
//             : null,

//         zoneId:
//           item.ZoneId ??
//           item.zoneId ??
//           null,
//       };
//     });

//     return res.json(prices);
//   } catch (error) {
//     return sendError(
//       res,
//       error,
//       "Failed to load performance prices."
//     );
//   }
// }


/* =========================================================
   4. GET PERFORMANCE SEAT MAP

   GET /api/performances/:id/seatmap
   GET /api/performances/:id/seatmap?zoneId=1,2

   Response:
   {
     "rows": [
       {
         "Row": "A",
         "Seats": [
           {
             "SeatId": 100,
             "SeatNumber": "1",
             "Status": "Available",
             "Price": null,
             "XPosition": 10,
             "YPosition": 20
           }
         ]
       }
     ]
   }
========================================================= */

export async function getPerformanceSeatmap(req, res) {
  try {
    const performanceId = parsePositiveId(
      req.params.id,
      "performanceId"
    );

    const zoneIds =
      req.query.zoneId && String(req.query.zoneId).trim()
        ? String(req.query.zoneId).trim()
        : "";

    const client = createClient();

    const seats = await client.get(
      `/TXN/Performances/${performanceId}/Seats`,
      {
        modeOfSaleId: SEATMAP_MODE_OF_SALE_ID,
        constituentId: getConstituentId(req),
        zoneIds,
        sectionIds: "",
        screenIds: "",
        checkPriceTypeIds: "",
        returnNonSeats: true,
      }
    );

    const rowsMap = {};

    asArray(seats).forEach((seat) => {
      if (
        seat.Id === undefined ||
        seat.Id === null ||
        !seat.SeatRow ||
        seat.SeatNumber === undefined ||
        seat.SeatNumber === null ||
        typeof seat.XPosition !== "number" ||
        typeof seat.YPosition !== "number"
      ) {
        return;
      }

      // Preserve the existing status mapping from server.js.
      const status =
        seat.SeatStatusId === 0 || seat.SeatStatusId === 13
          ? "Available"
          : "Unavailable";

      const rowName = String(seat.SeatRow);

      if (!rowsMap[rowName]) {
        rowsMap[rowName] = {
          Row: rowName,
          Seats: [],
        };
      }

      rowsMap[rowName].Seats.push({
        SeatId: seat.Id,
        SeatNumber: String(seat.SeatNumber),
        Status: status,
        Price: seat.Price ?? null,
        XPosition: seat.XPosition,
        YPosition: seat.YPosition,
      });
    });

    const rows = Object.values(rowsMap);

    // Stable visual order for seat-map rendering.
    rows.sort((a, b) => a.Row.localeCompare(b.Row, undefined, {
      numeric: true,
    }));

    for (const row of rows) {
      row.Seats.sort((a, b) => {
        const aNumber = Number(a.SeatNumber);
        const bNumber = Number(b.SeatNumber);

        if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) {
          return aNumber - bNumber;
        }

        return a.SeatNumber.localeCompare(b.SeatNumber, undefined, {
          numeric: true,
        });
      });
    }

    return res.json({ rows });
  } catch (error) {
    return sendError(res, error, "Failed to load the seat map.");
  }
}



































// import TessituraClient from "../tessituraClient.js";

// /* =========================================================
//    CALGARY OPERA — PERFORMANCE CONTROLLER

//    Tessitura is the source of truth for:
//    - Performances and dates
//    - Ticket prices
//    - Zone availability
//    - Seat maps

//    Preserves existing frontend response formats.
// ========================================================= */

// /* =========================================================
//    CONFIGURATION

//    Your existing server used Mode of Sale 4 for the list
//    and full details, and 3 for prices and seat maps.

//    These defaults preserve that behavior. Configure them in
//    .env when your Tessitura web configuration is confirmed.
// ========================================================= */

// const LIST_MODE_OF_SALE_ID = Number(
//   process.env.TESS_LIST_MODE_OF_SALE_ID || 4
// );

// const DETAIL_MODE_OF_SALE_ID = Number(
//   process.env.TESS_DETAIL_MODE_OF_SALE_ID || 4
// );

// const PRICE_MODE_OF_SALE_ID = Number(
//   process.env.TESS_PRICE_MODE_OF_SALE_ID || 3
// );

// const SEATMAP_MODE_OF_SALE_ID = Number(
//   process.env.TESS_SEATMAP_MODE_OF_SALE_ID || 3
// );

// const DEFAULT_CONSTITUENT_ID = Number(
//   process.env.TESS_CONSTITUENT_ID || 0
// );

// /* =========================================================
//    THEATRE SECTION MAPPING

//    Preserved from the existing server.js.
// ========================================================= */

// const THEATRE_SECTIONS = {
//   "Second Balcony": ["Zone 4"],
//   "First Balcony": ["Premium"],
//   "Main Floor Back": ["Zone 2"],
//   "Main Floor Front": ["Zone 1"],
// };

// /* =========================================================
//    HELPERS
// ========================================================= */

// function createClient() {
//   return new TessituraClient();
// }

// function getConstituentId(req) {
//   const authenticatedId = Number(req.user?.constituentId);

//   if (Number.isSafeInteger(authenticatedId) && authenticatedId > 0) {
//     return authenticatedId;
//   }

//   return DEFAULT_CONSTITUENT_ID;
// }

// function parsePositiveId(value, fieldName = "id") {
//   const id = Number(value);

//   if (!Number.isSafeInteger(id) || id <= 0) {
//     const error = new Error(`${fieldName} must be a positive integer.`);
//     error.status = 400;
//     throw error;
//   }

//   return id;
// }

// function sendError(res, error, message) {
//   const status =
//     Number.isInteger(error.status) &&
//     error.status >= 400 &&
//     error.status < 600
//       ? error.status
//       : 500;

//   console.error(`[PERFORMANCE ERROR] ${message}:`, {
//     message: error.message,
//     tessituraResponse: error.response?.data || error.detail || null,
//   });

//   return res.status(status).json({
//     success: false,
//     msg: message,
//     error:
//       process.env.NODE_ENV === "production"
//         ? undefined
//         : error.response?.data ||
//           error.detail ||
//           error.message,
//   });
// }

// function asArray(value) {
//   return Array.isArray(value) ? value : [];
// }

// function sumAvailable(zones) {
//   return zones.reduce(
//     (sum, zone) => sum + (Number(zone.AvailableCount) || 0),
//     0
//   );
// }

// /* =========================================================
//    1. GET PERFORMANCE LIST

//    GET /api/performances

//    Response:
//    [
//      {
//        "performanceId": 123,
//        "perf": { ... }
//      }
//    ]
// ========================================================= */

// export async function getPerformances(req, res) {
//   try {
//     const client = createClient();

//     // 1. Get seasons.
//     const seasons = asArray(
//       await client.get("/ReferenceData/Seasons/Summary")
//     );

//     const activeSeasonIds = seasons
//       .filter((season) => !season.Inactive)
//       .map((season) => season.Id)
//       .filter((id) => id !== undefined && id !== null)
//       .join(",");

//     if (!activeSeasonIds) {
//       return res.json([]);
//     }

//     // 2. Get performances for active seasons.
//     const performances = asArray(
//       await client.get("/TXN/Performances", {
//         seasonIds: activeSeasonIds,
//       })
//     );

//     const now = new Date();

//     // Preserve the existing publish-date and status filtering.
//     const filtered = performances.filter((performance) => {
//       if (!performance.Date) return false;

//       const publishStart = performance.PublishWebApiStartDate
//         ? new Date(performance.PublishWebApiStartDate)
//         : null;

//       const publishStartValid =
//         !publishStart ||
//         Number.isNaN(publishStart.getTime()) ||
//         publishStart <= now;

//       const hiddenStatuses = ["Cancelled", "Closed"];

//       return (
//         publishStartValid &&
//         !hiddenStatuses.includes(performance.Status?.Description)
//       );
//     });

//     if (filtered.length === 0) {
//       return res.json([]);
//     }

//     const performanceIds = filtered.map((performance) => performance.Id);

//     // 3. Fetch prices and availability for the same performances.
//     const [allPrices, allAvailability] = await Promise.all([
//       client.get("/TXN/Performances/Prices", {
//         performanceIds: performanceIds.join(","),
//         modeOfSaleId: LIST_MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//       }),

//       client.get("/TXN/Performances/ZoneAvailabilities", {
//         performanceIds: performanceIds.join(","),
//         modeOfSaleId: LIST_MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//       }),
//     ]);

//     const priceRows = asArray(allPrices);
//     const availabilityRows = asArray(allAvailability);

//     // 4. Preserve the previous frontend response format.
//     const result = filtered
//       .filter((performance) => {
//         const hasPrices = priceRows.some(
//           (price) => Number(price.PerformanceId) === Number(performance.Id)
//         );

//         const zones = availabilityRows.filter(
//           (zone) =>
//             Number(zone.PerformanceId) === Number(performance.Id)
//         );

//         return hasPrices && sumAvailable(zones) > 0;
//       })
//       .map((performance) => ({
//         performanceId: performance.Id,
//         perf: performance,
//       }));

//     return res.json(result);
//   } catch (error) {
//     return sendError(res, error, "Failed to load performances.");
//   }
// }

// /* =========================================================
//    2. GET FULL PERFORMANCE DETAILS

//    GET /api/performances/:id/full

//    Response:
//    {
//      "performance": { ... },
//      "sections": [
//        {
//          "sectionName": "Main Floor Front",
//          "availableCount": 20,
//          "minPrice": 50,
//          "maxPrice": 120,
//          "zoneIds": [1, 2]
//        }
//      ]
//    }
// ========================================================= */

// export async function getPerformanceFull(req, res) {
//   try {
//     const performanceId = parsePositiveId(
//       req.params.id,
//       "performanceId"
//     );

//     const client = createClient();
//     const constituentId = getConstituentId(req);

//     const [performances, prices, zoneAvailabilities] =
//       await Promise.all([
//         client.get("/TXN/Performances", {
//           performanceIds: performanceId,
//           modeOfSaleId: DETAIL_MODE_OF_SALE_ID,
//           constituentId,
//         }),

//         client.get("/TXN/Performances/Prices", {
//           performanceIds: performanceId,
//           modeOfSaleId: DETAIL_MODE_OF_SALE_ID,
//           constituentId,
//         }),

//         client.get("/TXN/Performances/ZoneAvailabilities", {
//           performanceIds: performanceId,
//           modeOfSaleId: DETAIL_MODE_OF_SALE_ID,
//           constituentId,
//         }),
//       ]);

//     const performance = asArray(performances).find(
//       (item) => Number(item.Id) === performanceId
//     );

//     if (!performance) {
//       return res.status(404).json({
//         success: false,
//         msg: "Performance not found.",
//       });
//     }

//     const priceRows = asArray(prices);
//     const availabilityRows = asArray(zoneAvailabilities);

//     const sections = Object.entries(THEATRE_SECTIONS).map(
//       ([sectionName, zoneNames]) => {
//         const matchedZones = availabilityRows.filter((zone) =>
//           zoneNames.includes(zone.Zone?.Description)
//         );

//         const availableCount = sumAvailable(matchedZones);

//         const pricesForZones = priceRows.filter((price) =>
//           matchedZones.some(
//             (zone) => Number(zone.Zone?.Id) === Number(price.ZoneId)
//           )
//         );

//         const validPrices = pricesForZones
//           .map((price) => Number(price.Price))
//           .filter((price) => Number.isFinite(price) && price >= 0);

//         return {
//           sectionName,
//           availableCount,
//           minPrice:
//             validPrices.length > 0 ? Math.min(...validPrices) : null,
//           maxPrice:
//             validPrices.length > 0 ? Math.max(...validPrices) : null,
//           zoneIds: matchedZones
//             .map((zone) => zone.Zone?.Id)
//             .filter((id) => id !== undefined && id !== null),
//         };
//       }
//     );

//     return res.json({
//       performance,
//       sections,
//     });
//   } catch (error) {
//     return sendError(
//       res,
//       error,
//       "Failed to load performance details."
//     );
//   }
// }

// /* =========================================================
//    3. GET PERFORMANCE PRICES

//    GET /api/performances/:id/prices

//    Response:
//    [
//      {
//        "priceTypeId": 1,
//        "description": "Adult",
//        "price": 85
//      }
//    ]
// ========================================================= */

// // export async function getPerformancePrices(req, res) {
// //   try {
// //     const performanceId = parsePositiveId(
// //       req.params.id,
// //       "performanceId"
// //     );

// //     const client = createClient();

// //     const response = await client.get(
// //       "/TXN/Performances/Prices",
// //       {
// //         performanceIds: performanceId,
// //         modeOfSaleId: PRICE_MODE_OF_SALE_ID,
// //         constituentId: getConstituentId(req),
// //         expandPerformancePriceType: true,
// //       }
// //     );

// //     const prices = asArray(response).map((price) => ({
// //       priceTypeId: price.PriceType?.Id ?? null,
// //       description: price.PriceType?.Description ?? "",
// //       price:
// //         price.Price === undefined || price.Price === null
// //           ? null
// //           : Number(price.Price),
// //     }));

// //     return res.json(prices);
// //   } catch (error) {
// //     return sendError(
// //       res,
// //       error,
// //       "Failed to load performance prices."
// //     );
// //   }
// // }


// export async function getPerformancePrices(req, res) {
//   try {
//     const performanceId = parsePositiveId(
//       req.params.id,
//       "performanceId"
//     );

//     const client = createClient();

//     const response = await client.get(
//       "/TXN/Performances/Prices",
//       {
//         performanceIds: performanceId,
//         modeOfSaleId: PRICE_MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//         expandPerformancePriceType: true,
//       }
//     );

//     // Temporary diagnostic: inspect the original Tessitura response
//     // in your Node.js backend terminal.
//     console.log(
//       "[RAW TESSITURA PERFORMANCE PRICES]",
//       JSON.stringify(response, null, 2)
//     );

//     const rows = Array.isArray(response)
//       ? response
//       : Array.isArray(response?.data)
//         ? response.data
//         : Array.isArray(response?.prices)
//           ? response.prices
//           : Array.isArray(response?.results)
//             ? response.results
//             : [];

//     const prices = rows.map((item) => {
//       const priceType =
//         item.PriceType ??
//         item.PerformancePriceType ??
//         item.priceType ??
//         item.performancePriceType ??
//         {};

//       const rawPrice =
//         item.Price ??
//         item.price ??
//         item.Amount ??
//         item.amount ??
//         null;

//       const parsedPrice =
//         rawPrice === null || rawPrice === ""
//           ? null
//           : Number(rawPrice);

//       return {
//         performanceId:
//           item.PerformanceId ??
//           item.performanceId ??
//           performanceId,

//         priceTypeId:
//           priceType.Id ??
//           priceType.id ??
//           item.PriceTypeId ??
//           item.priceTypeId ??
//           item.PerformancePriceTypeId ??
//           item.performancePriceTypeId ??
//           null,

//         description:
//           priceType.Description ??
//           priceType.description ??
//           item.PriceTypeDescription ??
//           item.priceTypeDescription ??
//           item.Description ??
//           item.description ??
//           "",

//         price:
//           parsedPrice !== null && Number.isFinite(parsedPrice)
//             ? parsedPrice
//             : null,

//         zoneId:
//           item.ZoneId ??
//           item.zoneId ??
//           null,
//       };
//     });

//     return res.json(prices);
//   } catch (error) {
//     return sendError(
//       res,
//       error,
//       "Failed to load performance prices."
//     );
//   }
// }


// /* =========================================================
//    4. GET PERFORMANCE SEAT MAP

//    GET /api/performances/:id/seatmap
//    GET /api/performances/:id/seatmap?zoneId=1,2

//    Response:
//    {
//      "rows": [
//        {
//          "Row": "A",
//          "Seats": [
//            {
//              "SeatId": 100,
//              "SeatNumber": "1",
//              "Status": "Available",
//              "Price": null,
//              "XPosition": 10,
//              "YPosition": 20
//            }
//          ]
//        }
//      ]
//    }
// ========================================================= */

// export async function getPerformanceSeatmap(req, res) {
//   try {
//     const performanceId = parsePositiveId(
//       req.params.id,
//       "performanceId"
//     );

//     const zoneIds =
//       req.query.zoneId && String(req.query.zoneId).trim()
//         ? String(req.query.zoneId).trim()
//         : "";

//     const client = createClient();

//     const seats = await client.get(
//       `/TXN/Performances/${performanceId}/Seats`,
//       {
//         modeOfSaleId: SEATMAP_MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//         zoneIds,
//         sectionIds: "",
//         screenIds: "",
//         checkPriceTypeIds: "",
//         returnNonSeats: true,
//       }
//     );

//     const rowsMap = {};

//     asArray(seats).forEach((seat) => {
//       if (
//         seat.Id === undefined ||
//         seat.Id === null ||
//         !seat.SeatRow ||
//         seat.SeatNumber === undefined ||
//         seat.SeatNumber === null ||
//         typeof seat.XPosition !== "number" ||
//         typeof seat.YPosition !== "number"
//       ) {
//         return;
//       }

//       // Preserve the existing status mapping from server.js.
//       const status =
//         seat.SeatStatusId === 0 || seat.SeatStatusId === 13
//           ? "Available"
//           : "Unavailable";

//       const rowName = String(seat.SeatRow);

//       if (!rowsMap[rowName]) {
//         rowsMap[rowName] = {
//           Row: rowName,
//           Seats: [],
//         };
//       }

//       rowsMap[rowName].Seats.push({
//         SeatId: seat.Id,
//         SeatNumber: String(seat.SeatNumber),
//         Status: status,
//         Price: seat.Price ?? null,
//         XPosition: seat.XPosition,
//         YPosition: seat.YPosition,
//       });
//     });

//     const rows = Object.values(rowsMap);

//     // Stable visual order for seat-map rendering.
//     rows.sort((a, b) => a.Row.localeCompare(b.Row, undefined, {
//       numeric: true,
//     }));

//     for (const row of rows) {
//       row.Seats.sort((a, b) => {
//         const aNumber = Number(a.SeatNumber);
//         const bNumber = Number(b.SeatNumber);

//         if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) {
//           return aNumber - bNumber;
//         }

//         return a.SeatNumber.localeCompare(b.SeatNumber, undefined, {
//           numeric: true,
//         });
//       });
//     }

//     return res.json({ rows });
//   } catch (error) {
//     return sendError(res, error, "Failed to load the seat map.");
//   }
// }
