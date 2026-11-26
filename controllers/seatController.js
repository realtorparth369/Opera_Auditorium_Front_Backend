
import TessituraClient from "../tessituraClient.js";

/* =========================================================
   CALGARY OPERA — SEAT CONTROLLER

   Responsibilities:
   - Load reserved-seat maps from Tessitura.
   - Filter by performance and zone.
   - Normalize seats into rows for the mobile app.
   - Load valid performance price types.

   Tessitura remains authoritative for seat availability
   and pricing. Loading a seat map does not reserve a seat.
========================================================= */

const MODE_OF_SALE_ID = Number(
  process.env.TESS_SEATMAP_MODE_OF_SALE_ID || 3
);

const DEFAULT_CONSTITUENT_ID = Number(
  process.env.TESS_CONSTITUENT_ID || 0
);

/* =========================================================
   HELPERS
========================================================= */

function createClient() {
  return new TessituraClient();
}

function validatePositiveInteger(value, fieldName) {
  const number = Number(value);

  if (!Number.isSafeInteger(number) || number <= 0) {
    const error = new Error(
      `${fieldName} must be a positive integer.`
    );

    error.status = 400;
    throw error;
  }

  return number;
}

function getConstituentId(req) {
  const authenticatedId = Number(req.user?.constituentId);

  if (
    Number.isSafeInteger(authenticatedId) &&
    authenticatedId > 0
  ) {
    return authenticatedId;
  }

  return DEFAULT_CONSTITUENT_ID;
}

function sendError(res, error, message) {
  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status < 600
      ? error.status
      : 500;

  console.error(`[SEAT ERROR] ${message}:`, {
    message: error.message,
    response: error.response?.data || null,
  });

  return res.status(status).json({
    success: false,
    msg: message,
    error:
      process.env.NODE_ENV === "production"
        ? undefined
        : error.response?.data || error.message,
  });
}

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeSeatStatus(seat) {
  // Preserve the status mapping used by the existing server.
  // Verify these status IDs against your Tessitura setup.
  return seat.SeatStatusId === 0 || seat.SeatStatusId === 13
    ? "Available"
    : "Unavailable";
}

function compareSeatNumbers(a, b) {
  const numberA = Number(a);
  const numberB = Number(b);

  if (Number.isFinite(numberA) && Number.isFinite(numberB)) {
    return numberA - numberB;
  }

  return String(a).localeCompare(String(b), undefined, {
    numeric: true,
  });
}

/* =========================================================
   1. GET SEAT MAP

   GET /api/seats/:performanceId/map
   GET /api/seats/:performanceId/map?zoneId=10
   GET /api/seats/:performanceId/map?zoneId=10,11

   Response:
   {
     "success": true,
     "performanceId": 123,
     "rows": [
       {
         "Row": "A",
         "Seats": [
           {
             "SeatId": 1001,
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

export async function getSeatMap(req, res) {
  try {
    const performanceId = validatePositiveInteger(
      req.params.performanceId,
      "performanceId"
    );

    const zoneIds =
      req.query.zoneId !== undefined &&
      String(req.query.zoneId).trim() !== ""
        ? String(req.query.zoneId).trim()
        : "";

    // Validate each supplied zone ID.
    if (zoneIds) {
      for (const value of zoneIds.split(",")) {
        validatePositiveInteger(value.trim(), "zoneId");
      }
    }

    const client = createClient();

    await client.ensureSession();

    const seats = await client.get(
      `/TXN/Performances/${performanceId}/Seats`,
      {
        modeOfSaleId: MODE_OF_SALE_ID,
        constituentId: getConstituentId(req),
        zoneIds,
        sectionIds: "",
        screenIds: "",
        checkPriceTypeIds: "",
        returnNonSeats: true,
      }
    );

    const rowsMap = {};

    for (const seat of toArray(seats)) {
      const seatId = seat.Id ?? seat.SeatId;
      const rowValue = seat.SeatRow ?? seat.Row;
      const seatNumber = seat.SeatNumber ?? seat.Number;

      // Coordinates are required for the existing seat-map layout.
      const xPosition = Number(seat.XPosition);
      const yPosition = Number(seat.YPosition);

      if (
        seatId === undefined ||
        seatId === null ||
        rowValue === undefined ||
        rowValue === null ||
        seatNumber === undefined ||
        seatNumber === null ||
        !Number.isFinite(xPosition) ||
        !Number.isFinite(yPosition)
      ) {
        continue;
      }

      const rowName = String(rowValue);

      if (!rowsMap[rowName]) {
        rowsMap[rowName] = {
          Row: rowName,
          Seats: [],
        };
      }

      rowsMap[rowName].Seats.push({
        SeatId: Number(seatId),
        SeatNumber: String(seatNumber),
        Status: normalizeSeatStatus(seat),
        Price:
          seat.Price === undefined || seat.Price === null
            ? null
            : Number(seat.Price),
        XPosition: xPosition,
        YPosition: yPosition,

        // Additional identifiers useful to the frontend.
        ZoneId: seat.ZoneId ?? seat.Zone?.Id ?? null,
        SectionId: seat.SectionId ?? null,
      });
    }

    const rows = Object.values(rowsMap);

    rows.sort((a, b) =>
      a.Row.localeCompare(b.Row, undefined, {
        numeric: true,
      })
    );

    for (const row of rows) {
      row.Seats.sort((a, b) =>
        compareSeatNumbers(a.SeatNumber, b.SeatNumber)
      );
    }

    return res.json({
      success: true,
      performanceId,
      rows,
      totalSeats: rows.reduce(
        (total, row) => total + row.Seats.length,
        0
      ),
    });
  } catch (error) {
    return sendError(res, error, "Failed to load the seat map.");
  }
}

/* =========================================================
   2. GET PERFORMANCE PRICE TYPES

   GET /api/seats/:performanceId/prices
   GET /api/seats/:performanceId/prices?zoneId=10

   Returns the valid price types for the performance.
   A price type is not necessarily the final price for
   every seat; Tessitura must validate the selected seat.
========================================================= */

export async function getSeatPriceTypes(req, res) {
  try {
    const performanceId = validatePositiveInteger(
      req.params.performanceId,
      "performanceId"
    );

    const client = createClient();

    await client.ensureSession();

    const prices = await client.get(
      "/TXN/Performances/Prices",
      {
        performanceIds: performanceId,
        modeOfSaleId: MODE_OF_SALE_ID,
        constituentId: getConstituentId(req),
        expandPerformancePriceType: true,
      }
    );

    const requestedZoneId =
      req.query.zoneId !== undefined &&
      String(req.query.zoneId).trim() !== ""
        ? validatePositiveInteger(req.query.zoneId, "zoneId")
        : null;

    const result = toArray(prices)
      .filter((price) => {
        if (requestedZoneId === null) return true;

        // If Tessitura provides a zone on the price record,
        // apply the requested zone filter. If not, retain the
        // price because it may be performance-wide.
        const priceZoneId =
          price.ZoneId ?? price.Zone?.Id ?? null;

        return (
          priceZoneId === null ||
          Number(priceZoneId) === requestedZoneId
        );
      })
      .map((price) => ({
        priceTypeId:
          price.PriceType?.Id ??
          price.PriceTypeId ??
          price.Id ??
          null,

        description:
          price.PriceType?.Description ??
          price.Description ??
          "",

        price:
          price.Price === undefined || price.Price === null
            ? null
            : Number(price.Price),

        zoneId: price.ZoneId ?? price.Zone?.Id ?? null,
      }));

    return res.json({
      success: true,
      performanceId,
      prices: result,
    });
  } catch (error) {
    return sendError(
      res,
      error,
      "Failed to load seat price types."
    );
  }
}









































// import TessituraClient from "../tessituraClient.js";

// /* =========================================================
//    CALGARY OPERA — SEAT CONTROLLER

//    Responsibilities:
//    - Load reserved-seat maps from Tessitura.
//    - Filter by performance and zone.
//    - Normalize seats into rows for the mobile app.
//    - Load valid performance price types.

//    Tessitura remains authoritative for seat availability
//    and pricing. Loading a seat map does not reserve a seat.
// ========================================================= */

// const MODE_OF_SALE_ID = Number(
//   process.env.TESS_SEATMAP_MODE_OF_SALE_ID || 3
// );

// const DEFAULT_CONSTITUENT_ID = Number(
//   process.env.TESS_CONSTITUENT_ID || 0
// );

// /* =========================================================
//    HELPERS
// ========================================================= */

// function createClient() {
//   return new TessituraClient();
// }

// function validatePositiveInteger(value, fieldName) {
//   const number = Number(value);

//   if (!Number.isSafeInteger(number) || number <= 0) {
//     const error = new Error(
//       `${fieldName} must be a positive integer.`
//     );

//     error.status = 400;
//     throw error;
//   }

//   return number;
// }

// function getConstituentId(req) {
//   const authenticatedId = Number(req.user?.constituentId);

//   if (
//     Number.isSafeInteger(authenticatedId) &&
//     authenticatedId > 0
//   ) {
//     return authenticatedId;
//   }

//   return DEFAULT_CONSTITUENT_ID;
// }

// function sendError(res, error, message) {
//   const status =
//     Number.isInteger(error.status) &&
//     error.status >= 400 &&
//     error.status < 600
//       ? error.status
//       : 500;

//   console.error(`[SEAT ERROR] ${message}:`, {
//     message: error.message,
//     response: error.response?.data || null,
//   });

//   return res.status(status).json({
//     success: false,
//     msg: message,
//     error:
//       process.env.NODE_ENV === "production"
//         ? undefined
//         : error.response?.data || error.message,
//   });
// }

// function toArray(value) {
//   return Array.isArray(value) ? value : [];
// }

// function normalizeSeatStatus(seat) {
//   // Preserve the status mapping used by the existing server.
//   // Verify these status IDs against your Tessitura setup.
//   return seat.SeatStatusId === 0 || seat.SeatStatusId === 13
//     ? "Available"
//     : "Unavailable";
// }

// function compareSeatNumbers(a, b) {
//   const numberA = Number(a);
//   const numberB = Number(b);

//   if (Number.isFinite(numberA) && Number.isFinite(numberB)) {
//     return numberA - numberB;
//   }

//   return String(a).localeCompare(String(b), undefined, {
//     numeric: true,
//   });
// }

// /* =========================================================
//    1. GET SEAT MAP

//    GET /api/seats/:performanceId/map
//    GET /api/seats/:performanceId/map?zoneId=10
//    GET /api/seats/:performanceId/map?zoneId=10,11

//    Response:
//    {
//      "success": true,
//      "performanceId": 123,
//      "rows": [
//        {
//          "Row": "A",
//          "Seats": [
//            {
//              "SeatId": 1001,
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

// export async function getSeatMap(req, res) {
//   try {
//     const performanceId = validatePositiveInteger(
//       req.params.performanceId,
//       "performanceId"
//     );

//     const zoneIds =
//       req.query.zoneId !== undefined &&
//       String(req.query.zoneId).trim() !== ""
//         ? String(req.query.zoneId).trim()
//         : "";

//     // Validate each supplied zone ID.
//     if (zoneIds) {
//       for (const value of zoneIds.split(",")) {
//         validatePositiveInteger(value.trim(), "zoneId");
//       }
//     }

//     const client = createClient();

//     await client.ensureSession();

//     const seats = await client.get(
//       `/TXN/Performances/${performanceId}/Seats`,
//       {
//         modeOfSaleId: MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//         zoneIds,
//         sectionIds: "",
//         screenIds: "",
//         checkPriceTypeIds: "",
//         returnNonSeats: true,
//       }
//     );

//     const rowsMap = {};

//     for (const seat of toArray(seats)) {
//       const seatId = seat.Id ?? seat.SeatId;
//       const rowValue = seat.SeatRow ?? seat.Row;
//       const seatNumber = seat.SeatNumber ?? seat.Number;

//       // Coordinates are required for the existing seat-map layout.
//       const xPosition = Number(seat.XPosition);
//       const yPosition = Number(seat.YPosition);

//       if (
//         seatId === undefined ||
//         seatId === null ||
//         rowValue === undefined ||
//         rowValue === null ||
//         seatNumber === undefined ||
//         seatNumber === null ||
//         !Number.isFinite(xPosition) ||
//         !Number.isFinite(yPosition)
//       ) {
//         continue;
//       }

//       const rowName = String(rowValue);

//       if (!rowsMap[rowName]) {
//         rowsMap[rowName] = {
//           Row: rowName,
//           Seats: [],
//         };
//       }

//       rowsMap[rowName].Seats.push({
//         SeatId: Number(seatId),
//         SeatNumber: String(seatNumber),
//         Status: normalizeSeatStatus(seat),
//         Price:
//           seat.Price === undefined || seat.Price === null
//             ? null
//             : Number(seat.Price),
//         XPosition: xPosition,
//         YPosition: yPosition,

//         // Additional identifiers useful to the frontend.
//         ZoneId: seat.ZoneId ?? seat.Zone?.Id ?? null,
//         SectionId: seat.SectionId ?? null,
//       });
//     }

//     const rows = Object.values(rowsMap);

//     rows.sort((a, b) =>
//       a.Row.localeCompare(b.Row, undefined, {
//         numeric: true,
//       })
//     );

//     for (const row of rows) {
//       row.Seats.sort((a, b) =>
//         compareSeatNumbers(a.SeatNumber, b.SeatNumber)
//       );
//     }

//     return res.json({
//       success: true,
//       performanceId,
//       rows,
//       totalSeats: rows.reduce(
//         (total, row) => total + row.Seats.length,
//         0
//       ),
//     });
//   } catch (error) {
//     return sendError(res, error, "Failed to load the seat map.");
//   }
// }

// /* =========================================================
//    2. GET PERFORMANCE PRICE TYPES

//    GET /api/seats/:performanceId/prices
//    GET /api/seats/:performanceId/prices?zoneId=10

//    Returns the valid price types for the performance.
//    A price type is not necessarily the final price for
//    every seat; Tessitura must validate the selected seat.
// ========================================================= */

// export async function getSeatPriceTypes(req, res) {
//   try {
//     const performanceId = validatePositiveInteger(
//       req.params.performanceId,
//       "performanceId"
//     );

//     const client = createClient();

//     await client.ensureSession();

//     const prices = await client.get(
//       "/TXN/Performances/Prices",
//       {
//         performanceIds: performanceId,
//         modeOfSaleId: MODE_OF_SALE_ID,
//         constituentId: getConstituentId(req),
//         expandPerformancePriceType: true,
//       }
//     );

//     const requestedZoneId =
//       req.query.zoneId !== undefined &&
//       String(req.query.zoneId).trim() !== ""
//         ? validatePositiveInteger(req.query.zoneId, "zoneId")
//         : null;

//     const result = toArray(prices)
//       .filter((price) => {
//         if (requestedZoneId === null) return true;

//         // If Tessitura provides a zone on the price record,
//         // apply the requested zone filter. If not, retain the
//         // price because it may be performance-wide.
//         const priceZoneId =
//           price.ZoneId ?? price.Zone?.Id ?? null;

//         return (
//           priceZoneId === null ||
//           Number(priceZoneId) === requestedZoneId
//         );
//       })
//       .map((price) => ({
//         priceTypeId:
//           price.PriceType?.Id ??
//           price.PriceTypeId ??
//           price.Id ??
//           null,

//         description:
//           price.PriceType?.Description ??
//           price.Description ??
//           "",

//         price:
//           price.Price === undefined || price.Price === null
//             ? null
//             : Number(price.Price),

//         zoneId: price.ZoneId ?? price.Zone?.Id ?? null,
//       }));

//     return res.json({
//       success: true,
//       performanceId,
//       prices: result,
//     });
//   } catch (error) {
//     return sendError(
//       res,
//       error,
//       "Failed to load seat price types."
//     );
//   }
// }
