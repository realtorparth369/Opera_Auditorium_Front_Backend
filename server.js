
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import TessituraClient from "./tessituraClient.js";
import jwt from "jsonwebtoken";
import fs from "fs";
import path from "path";
import connectDB from "./config/db.js";
import {
  login,
  forgotPassword,
  resetPassword,
} from "./controllers/authController.js";
import cartRoutes from "./routes/cartRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import performanceRoutes from "./routes/performanceRoutes.js";
import tessituraDataRoutes from "./routes/tessituraDataRoutes.js";
import shopBookingRoutes from "./routes/shopBookingRoutes.js";

dotenv.config();

const app = express();

app.use(
  cors({
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json());

// =====================================================
// API ROUTES
// =====================================================

app.use("/api/cart", cartRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/performances", performanceRoutes);
app.use("/api/tessitura-data", tessituraDataRoutes);

// Calgary Opera website booking APIs
app.use("/api/shop-booking", shopBookingRoutes);

const browsingClient = new TessituraClient();
const tess = new TessituraClient();

const SESSIONS_FILE = path.join(process.cwd(), "cart-sessions.json");

// Keep the same Tessitura configuration used by cart creation.
const MOS = 4;
const CID = 0;
const SOURCE_ID = 9350;

const THEATRE_SECTIONS = {
  "Second Balcony": ["Zone 4"],
  "First Balcony": ["Premium"],
  "Main Floor Back": ["Zone 2"],
  "Main Floor Front": ["Zone 1"],
};

let cartSessions = {};

try {
  if (fs.existsSync(SESSIONS_FILE)) {
    cartSessions = JSON.parse(
      fs.readFileSync(SESSIONS_FILE, "utf8") || "{}"
    );

    console.log(
      "Loaded cart sessions:",
      Object.keys(cartSessions).length
    );
  }
} catch (err) {
  console.error("Failed to load sessions file:", err);
}

function saveSessions() {
  try {
    fs.writeFileSync(
      SESSIONS_FILE,
      JSON.stringify(cartSessions, null, 2)
    );
  } catch (err) {
    console.error("Failed to save sessions:", err);
  }
}

function cartClientFor(sessionKey, cookie) {
  console.log("INIT CART CLIENT FOR:", sessionKey);

  const client = new TessituraClient();

  client.sessionKey = sessionKey;

  if (cookie) {
    client.cookie = cookie;
    client.api.defaults.headers["Cookie"] = cookie;
  }

  client.api.defaults.headers["sessionKey"] = sessionKey;

  return client;
}

function getErrorDetails(err) {
  return err?.response?.data || err?.message || String(err);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

function getPriceTypeId(price) {
  return (
    price?.PriceType?.Id ??
    price?.PriceTypeId ??
    price?.priceTypeId ??
    null
  );
}

function getPriceTypeDescription(price) {
  return (
    price?.PriceType?.Description ??
    price?.PriceTypeDescription ??
    price?.priceType?.Description ??
    price?.description ??
    ""
  );
}

function normalizePrice(price) {
  const rawPrice = price?.Price ?? price?.price ?? null;
  const numericPrice =
    rawPrice === null || rawPrice === undefined || rawPrice === ""
      ? null
      : Number(rawPrice);

  return {
    priceTypeId: getPriceTypeId(price),
    description: getPriceTypeDescription(price),
    price:
      Number.isFinite(numericPrice) && numericPrice >= 0
        ? numericPrice
        : null,
    zoneId: price?.ZoneId ?? price?.Zone?.Id ?? null,
    performanceId: price?.PerformanceId ?? null,
  };
}

// =====================================================
// ADMIN: ALL PERFORMANCES FROM TESSITURA
// =====================================================

app.get("/api/admin/tessitura/shows", async (req, res) => {
  try {
    await browsingClient.ensureSession();

    const seasons = asArray(
      await browsingClient.get("/ReferenceData/Seasons/Summary")
    );

    const seasonIds = seasons
      .map((season) => season.Id)
      .filter((id) => id !== undefined && id !== null);

    if (seasonIds.length === 0) {
      return res.json({
        success: true,
        total: 0,
        shows: [],
        message: "No seasons were returned by Tessitura.",
      });
    }

    const performances = await browsingClient.get(
      "/TXN/Performances",
      {
        seasonIds: seasonIds.join(","),
      }
    );

    const shows = asArray(performances);

    return res.json({
      success: true,
      total: shows.length,
      seasons: seasons.length,
      shows,
    });
  } catch (error) {
    console.error(
      "TESSITURA ALL SHOWS ERROR:",
      getErrorDetails(error)
    );

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve shows from Tessitura.",
      detail: getErrorDetails(error),
    });
  }
});

// =====================================================
// AUTHENTICATION
// =====================================================

app.post("/api/auth/login", login);
app.post("/api/auth/forgot-password", forgotPassword);
app.post("/api/auth/reset-password", resetPassword);

app.post("/api/auth/register", async (req, res) => {
  try {
    const { firstName, lastName, email, password } = req.body;

    if (!firstName || !lastName || !email || !password) {
      return res.status(400).json({
        success: false,
        msg: "First name, last name, email, and password are required.",
      });
    }

    await browsingClient.ensureSession();

    const regBody = {
      PrimaryAddress: {
        City: "Dallas",
        PostalCode: "75230",
        StateId: "TX",
        Street1: "11700 Preston Road",
        Street2: "Suite 660",
        CountryId: 1,
      },
      ConstituentTypeId: 1,
      PrimaryElectronicAddress: { Address: email },
      FirstName: firstName,
      LastName: lastName,
      OriginalSourceId: 4,
      WebLogin: {
        Login: email,
        UserName: email,
        LoginTypeId: 1,
        Password: password,
      },
    };

    const registerResult = await browsingClient.post(
      `/Web/Registration/${browsingClient.sessionKey}/Register`,
      regBody
    );

    await browsingClient.post(
      `/Web/Session/${browsingClient.sessionKey}/Login/SendCredentials`,
      {
        EmailAddress: email,
        LoginTypeId: 1,
      }
    );

    return res.json({
      success: true,
      msg: "Registration successful. Login email sent.",
      data: registerResult,
    });
  } catch (err) {
    console.error("REGISTER ERROR:", getErrorDetails(err));

    return res.status(400).json({
      success: false,
      msg: "Registration failed",
      detail: getErrorDetails(err),
    });
  }
});

app.get("/api/session", async (req, res) => {
  try {
    await tess.ensureSession();

    return res.json({
      sessionKey: tess.sessionKey,
      cookie: tess.cookie,
    });
  } catch (err) {
    console.error("SESSION ERROR:", getErrorDetails(err));

    return res.status(500).json({
      error: "Failed to create session",
    });
  }
});

// =====================================================
// REFERENCE DATA
// =====================================================

app.get("/api/reference/prefixes", async (req, res) => {
  try {
    await browsingClient.ensureSession();

    const list = asArray(
      await browsingClient.get("/ReferenceData/Prefixes")
    );

    return res.json(list.filter((item) => !item.Inactive));
  } catch (err) {
    console.error("PREFIX ERROR:", getErrorDetails(err));

    return res.status(500).json({
      msg: "Failed to load prefixes",
    });
  }
});

app.get("/api/reference/suffixes", async (req, res) => {
  try {
    await browsingClient.ensureSession();

    const list = asArray(
      await browsingClient.get("/ReferenceData/Suffixes")
    );

    const active = list.filter((item) => !item.Inactive);

    console.log("SUFFIXES:", active);

    return res.json(active);
  } catch (err) {
    console.error("SUFFIX ERROR:", getErrorDetails(err));

    return res.status(500).json({
      msg: "Failed to load suffixes",
    });
  }
});

app.get("/api/reference/countries", async (req, res) => {
  try {
    await browsingClient.ensureSession();

    const list = asArray(
      await browsingClient.get("/ReferenceData/Countries")
    );

    return res.json(list.filter((item) => !item.Inactive));
  } catch (err) {
    console.error("COUNTRIES ERROR:", getErrorDetails(err));

    return res.status(500).json({
      msg: "Failed to load countries",
    });
  }
});

app.get("/api/reference/states/:countryId", async (req, res) => {
  try {
    const countryId = Number(req.params.countryId);

    if (!Number.isInteger(countryId) || countryId <= 0) {
      return res.status(400).json({
        msg: "Missing or invalid countryId",
      });
    }

    await browsingClient.ensureSession();

    const allStates = asArray(
      await browsingClient.get("/ReferenceData/States")
    );

    const matching = allStates.filter((state) => {
      return (
        Number(state.CountryId ?? state.Country?.Id) === countryId
      );
    });

    return res.json(matching);
  } catch (err) {
    console.error("STATES ERROR:", getErrorDetails(err));

    return res.status(500).json({
      msg: "Failed to load states",
    });
  }
});

// =====================================================
// AUTHENTICATED USER PROFILE
// =====================================================

app.get("/api/auth/me", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({ msg: "Missing token" });
    }

    const token = authHeader.replace(/^Bearer\s+/i, "");
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const constituentId = decoded.constituentId;

    if (!constituentId) {
      return res.status(401).json({
        msg: "Token does not contain a constituent ID",
      });
    }

    await browsingClient.ensureSession();

    const patron = await browsingClient.get(
      `/CRM/Constituents/${constituentId}`
    );

    const emails = asArray(
      await browsingClient.get("/CRM/ElectronicAddresses", {
        constituentIds: constituentId,
      })
    );

    const primaryEmail =
      emails.find((email) => email.PrimaryIndicator) || emails[0];

    const phones = asArray(
      await browsingClient.get("/CRM/Phones", {
        constituentId,
      })
    );

    const mobile =
      phones.find((phone) =>
        phone.PhoneType?.Description?.toLowerCase().includes("mobile")
      ) ||
      phones.find((phone) =>
        phone.PhoneType?.Description?.toLowerCase().includes("cell")
      ) ||
      phones[0];

    const addresses = asArray(
      await browsingClient.get("/CRM/Addresses", {
        constituentId,
      })
    );

    const primaryAddress =
      addresses.find((address) => address.PrimaryIndicator) ||
      addresses[0];

    const countryId =
      primaryAddress?.Country?.Id ??
      primaryAddress?.CountryId ??
      null;

    const provinceId =
      primaryAddress?.State?.Id ??
      primaryAddress?.StateId ??
      null;

    const provinceName =
      primaryAddress?.State?.Description ??
      primaryAddress?.State?.Name ??
      primaryAddress?.StateName ??
      "";

    return res.json({
      success: true,
      user: {
        constituentId,
        firstName: patron?.FirstName || "",
        middleName: patron?.MiddleName || "",
        lastName: patron?.LastName || "",
        prefixId: patron?.Prefix?.Id ?? null,
        prefixLabel: patron?.Prefix?.Description ?? "None",
        suffixId: patron?.Suffix?.Id ?? null,
        email: primaryEmail?.Address || "",
        emailId: primaryEmail?.Id ?? null,
        phone: mobile?.PhoneNumber || "",
        phoneId: mobile?.Id ?? null,
        addressId: primaryAddress?.Id ?? null,
        address: {
          street1: primaryAddress?.Street1 || "",
          city: primaryAddress?.City || "",
          provinceId,
          province: provinceName,
          postalCode: primaryAddress?.PostalCode || "",
          countryId,
          countryLabel: primaryAddress?.Country?.Description || "",
        },
      },
    });
  } catch (err) {
    console.error("AUTH /ME ERROR:", getErrorDetails(err));

    const status = err?.name === "JsonWebTokenError" ||
      err?.name === "TokenExpiredError"
      ? 401
      : 500;

    return res.status(status).json({
      msg: "Failed to load profile",
    });
  }
});

// =====================================================
// UPDATE USER ACCOUNT
// =====================================================

app.put("/api/account/update", async (req, res) => {
  try {
    const {
      constituentId,
      emailId,
      phoneId,
      addressId,
      prefixId,
      firstName,
      middleName,
      lastName,
      suffixId,
      email,
      phone,
      street1,
      city,
      province,
      postalCode,
      countryId,
    } = req.body;

    const cid = Number(constituentId);

    if (!Number.isInteger(cid) || cid <= 0) {
      return res.status(400).json({
        success: false,
        message: "A valid constituentId is required.",
      });
    }

    await browsingClient.ensureSession();

    if (emailId && Number(emailId) > 0) {
      const currentEmail = await browsingClient.get(
        `/CRM/ElectronicAddresses/${emailId}`
      );

      await browsingClient.put(
        `/CRM/ElectronicAddresses/${emailId}`,
        {
          ...currentEmail,
          Address: email,
          PrimaryIndicator: true,
        }
      );
    }

    if (phone && phone.trim() !== "") {
      const phoneTypes = asArray(
        await browsingClient.get("/ReferenceData/PhoneTypes")
      );

      const active = phoneTypes.filter((type) => !type.Inactive);

      const chosen =
        active.find((type) =>
          type.Description?.toLowerCase().includes("mobile")
        ) ||
        active.find((type) =>
          type.Description?.toLowerCase().includes("cell")
        ) ||
        active[0];

      if (!chosen) {
        return res.status(400).json({
          success: false,
          message: "No active phone types are available in Tessitura.",
        });
      }

      if (phoneId && Number(phoneId) > 0) {
        const currentPhone = await browsingClient.get(
          `/CRM/Phones/${phoneId}`
        );

        await browsingClient.put(`/CRM/Phones/${phoneId}`, {
          ...currentPhone,
          PhoneNumber: phone,
          PhoneType: { Id: chosen.Id },
          PhoneTypeId: chosen.Id,
          Constituent: { Id: cid },
          PrimaryIndicator: true,
        });
      } else {
        await browsingClient.post("/CRM/Phones", {
          Constituent: { Id: cid },
          PhoneNumber: phone,
          PhoneType: { Id: chosen.Id },
          PhoneTypeId: chosen.Id,
          PrimaryIndicator: true,
        });
      }
    }

    if (addressId && Number(addressId) > 0) {
      const currentAddress = await browsingClient.get(
        `/CRM/Addresses/${addressId}`
      );

      const updatedAddress = {
        ...currentAddress,
        Street1: street1,
        City: city,
        PostalCode: postalCode,
      };

      const selectedCountryId = Number(
        countryId ??
          currentAddress.Country?.Id ??
          currentAddress.CountryId
      );

      if (
        Number.isFinite(selectedCountryId) &&
        selectedCountryId > 0
      ) {
        updatedAddress.Country = { Id: selectedCountryId };
        updatedAddress.CountryId = selectedCountryId;
      }

      const typedProvince = String(province ?? "").trim();

      if (typedProvince) {
        if (
          !Number.isFinite(selectedCountryId) ||
          selectedCountryId <= 0
        ) {
          return res.status(400).json({
            success: false,
            message:
              "Please select a valid country before entering a province or state.",
          });
        }

        const allStates = asArray(
          await browsingClient.get("/ReferenceData/States")
        );

        const matchingStates = allStates.filter((state) => {
          const stateCountryId =
            state.CountryId ?? state.Country?.Id;

          return Number(stateCountryId) === selectedCountryId;
        });

        const normalize = (value) =>
          String(value ?? "").trim().toLowerCase();

        const matchedState = matchingStates.find((state) =>
          [
            state.Description,
            state.Name,
            state.StateCode,
          ].some(
            (name) => normalize(name) === normalize(typedProvince)
          )
        );

        if (!matchedState) {
          return res.status(400).json({
            success: false,
            message:
              `Province/state "${typedProvince}" does not match a state registered in Tessitura for the selected country.`,
          });
        }

        updatedAddress.State = {
          Id: Number(matchedState.Id),
        };
        updatedAddress.StateId = Number(matchedState.Id);

        console.log("MATCHED TESSITURA STATE:", {
          entered: typedProvince,
          matchedId: matchedState.Id,
          matchedDescription: matchedState.Description,
          countryId: selectedCountryId,
        });
      } else {
        if (currentAddress.State) {
          updatedAddress.State = currentAddress.State;
        } else {
          delete updatedAddress.State;
        }

        if (
          currentAddress.StateId !== undefined &&
          currentAddress.StateId !== null
        ) {
          updatedAddress.StateId = currentAddress.StateId;
        } else {
          delete updatedAddress.StateId;
        }
      }

      console.log("ADDRESS UPDATE BODY:", updatedAddress);

      const addressResult = await browsingClient.put(
        `/CRM/Addresses/${addressId}`,
        updatedAddress
      );

      console.log("ADDRESS UPDATE RESULT:", addressResult);
    }

    const full = await browsingClient.get(
      `/CRM/Constituents/${cid}`
    );

    full.FirstName = firstName;
    full.MiddleName = middleName;
    full.LastName = lastName;
    full.Prefix = prefixId ? { Id: Number(prefixId) } : null;
    full.Suffix = suffixId ? { Id: Number(suffixId) } : null;
    full.Salutation = `${firstName || ""} ${lastName || ""}`.trim();
    full.SortName = `${lastName || ""}, ${firstName || ""}`;

    await browsingClient.put(`/CRM/Constituents/${cid}`, full);

    return res.json({ success: true });
  } catch (err) {
    console.error("ACCOUNT UPDATE ERROR:", getErrorDetails(err));

    return res.status(500).json(
      err?.response?.data || {
        msg: "Failed to update account",
      }
    );
  }
});

// =====================================================
// PERFORMANCE LIST
// =====================================================

app.get("/api/performances", async (req, res) => {
  try {
    await browsingClient.ensureSession();

    console.log(
      "LOADED SESSION FOR PERF LIST:",
      browsingClient.sessionKey
    );

    const seasons = asArray(
      await browsingClient.get("/ReferenceData/Seasons/Summary")
    );

    const activeSeasonIds = seasons
      .filter((season) => !season.Inactive)
      .map((season) => season.Id)
      .filter((id) => id !== undefined && id !== null)
      .join(",");

    if (!activeSeasonIds) {
      return res.json([]);
    }

    const performances = asArray(
      await browsingClient.get("/TXN/Performances", {
        seasonIds: activeSeasonIds,
      })
    );

    const today = new Date();

    const filtered = performances.filter((performance) => {
      const publishStart = performance.PublishWebApiStartDate
        ? new Date(performance.PublishWebApiStartDate)
        : null;

      const hiddenStatuses = ["Cancelled", "Closed"];

      return (
        !!performance.Date &&
        publishStart &&
        !Number.isNaN(publishStart.getTime()) &&
        publishStart <= today &&
        !hiddenStatuses.includes(performance.Status?.Description)
      );
    });

    if (filtered.length === 0) {
      return res.json([]);
    }

    const ids = filtered.map((performance) => performance.Id).join(",");

    const [allPrices, allAvailabilities] = await Promise.all([
      browsingClient.get("/TXN/Performances/Prices", {
        performanceIds: ids,
        modeOfSaleId: MOS,
        constituentId: CID,
      }),
      browsingClient.get("/TXN/Performances/ZoneAvailabilities", {
        performanceIds: ids,
        modeOfSaleId: MOS,
        constituentId: CID,
      }),
    ]);

    const prices = asArray(allPrices);
    const availabilities = asArray(allAvailabilities);

    const result = filtered
      .filter((performance) => {
        const performanceId = Number(performance.Id);

        const priceRows = prices.filter(
          (price) => Number(price.PerformanceId) === performanceId
        );

        const zones = availabilities.filter(
          (zone) => Number(zone.PerformanceId) === performanceId
        );

        const totalAvailable = zones.reduce(
          (sum, zone) => sum + (Number(zone.AvailableCount) || 0),
          0
        );

        return priceRows.length > 0 && totalAvailable > 0;
      })
      .map((performance) => ({
        performanceId: performance.Id,
        perf: performance,
      }));

    console.log("PERFORMANCES RESULT:", result.length);

    return res.json(result);
  } catch (err) {
    console.error(
      "PERFORMANCES LIST ERROR:",
      getErrorDetails(err)
    );

    return res.status(500).json({
      success: false,
      message: "Failed to load performances",
      detail: getErrorDetails(err),
    });
  }
});

// =====================================================
// PERFORMANCE FULL DETAILS
// =====================================================

app.get("/api/performances/:id/full", async (req, res) => {
  console.log(
    "\nGET FULL PERFORMANCE DETAILS:",
    req.params.id
  );

  try {
    const performanceId = Number(req.params.id);

    if (!Number.isInteger(performanceId) || performanceId <= 0) {
      return res.status(400).json({
        error: "Invalid performance ID",
      });
    }

    await browsingClient.ensureSession();

    const [performanceResponse, pricesResponse, availabilityResponse] =
      await Promise.all([
        browsingClient.get("/TXN/Performances", {
          performanceIds: performanceId,
          modeOfSaleId: MOS,
          constituentId: CID,
        }),
        browsingClient.get("/TXN/Performances/Prices", {
          performanceIds: performanceId,
          modeOfSaleId: MOS,
          constituentId: CID,
          expandPerformancePriceType: true,
        }),
        browsingClient.get("/TXN/Performances/ZoneAvailabilities", {
          performanceIds: performanceId,
          modeOfSaleId: MOS,
          constituentId: CID,
        }),
      ]);

    const performance = asArray(performanceResponse)[0] ?? null;
    const prices = asArray(pricesResponse);
    const zoneAvailabilities = asArray(availabilityResponse);

    console.log(
      "RAW ZONES:",
      zoneAvailabilities.map(
        (zone) => zone.Zone?.Description ?? zone.ZoneDescription ?? ""
      )
    );

    const sections = Object.entries(THEATRE_SECTIONS).map(
      ([sectionName, zoneNames]) => {
        const matchedZones = zoneAvailabilities.filter((zone) => {
          const zoneDescription =
            zone.Zone?.Description ??
            zone.ZoneDescription ??
            "";

          return zoneNames.includes(zoneDescription);
        });

        const availableCount = matchedZones.reduce(
          (sum, zone) =>
            sum + (Number(zone.AvailableCount) || 0),
          0
        );

        const pricesForZones = prices.filter((price) => {
          const priceZoneId =
            price.ZoneId ?? price.Zone?.Id ?? null;

          return matchedZones.some(
            (zone) =>
              Number(zone.Zone?.Id ?? zone.ZoneId) ===
              Number(priceZoneId)
          );
        });

        const validPrices = pricesForZones
          .map((price) => Number(price.Price))
          .filter(
            (price) => Number.isFinite(price) && price >= 0
          );

        return {
          sectionName,
          availableCount,
          minPrice:
            validPrices.length > 0
              ? Math.min(...validPrices)
              : null,
          maxPrice:
            validPrices.length > 0
              ? Math.max(...validPrices)
              : null,
          zoneIds: matchedZones
            .map((zone) => zone.Zone?.Id ?? zone.ZoneId)
            .filter((id) => id !== undefined && id !== null),
        };
      }
    );

    console.log(
      "FINAL UI SECTIONS:",
      sections.map((section) => section.sectionName)
    );

    return res.json({
      performance,
      sections,
    });
  } catch (err) {
    console.error("FULL ERROR:", getErrorDetails(err));

    return res.status(500).json({
      error: "Failed to load performance",
      detail: getErrorDetails(err),
    });
  }
});

// =====================================================
// PERFORMANCE PRICES
// FIX: Use the same MOS/CID configuration as the cart.
// =====================================================

app.get("/api/performances/:id/prices", async (req, res) => {
  try {
    const performanceId = Number(req.params.id);

    if (!Number.isInteger(performanceId) || performanceId <= 0) {
      return res.status(400).json({
        error: "Invalid performance ID",
        prices: [],
      });
    }

    await browsingClient.ensureSession();

    const response = await browsingClient.get(
      "/TXN/Performances/Prices",
      {
        performanceIds: performanceId,
        modeOfSaleId: MOS,
        constituentId: CID,
        expandPerformancePriceType: true,
      }
    );

    console.log(
      "RAW PERFORMANCE PRICES:",
      JSON.stringify(response, null, 2)
    );

    const prices = asArray(response).map(normalizePrice);

    console.log("FORMATTED PERFORMANCE PRICES:", prices);

    return res.json(prices);
  } catch (err) {
    console.error(
      "TESSITURA PRICE ERROR:",
      getErrorDetails(err)
    );

    return res.status(500).json({
      error: "Failed to load performance prices",
      prices: [],
      detail: getErrorDetails(err),
    });
  }
});

// =====================================================
// SEAT MAP
// =====================================================

app.get("/api/performances/:id/seatmap", async (req, res) => {
  try {
    console.log("========== SEATMAP DEBUG ==========");

    const performanceId = Number(req.params.id);

    if (!Number.isInteger(performanceId) || performanceId <= 0) {
      return res.status(400).json({ rows: [] });
    }

    const zoneIds =
      req.query.zoneId && req.query.zoneId !== ""
        ? String(req.query.zoneId)
        : "";

    const constituentId = req.user?.constituentId ?? CID ?? 0;

    await browsingClient.ensureSession();

    const seats = asArray(
      await browsingClient.get(
        `/TXN/Performances/${performanceId}/Seats`,
        {
          modeOfSaleId: MOS,
          constituentId,
          zoneIds,
          sectionIds: "",
          screenIds: "",
          checkPriceTypeIds: "",
          returnNonSeats: true,
        }
      )
    );

    const rowsMap = {};

    seats.forEach((seat) => {
      if (
        !seat.Id ||
        !seat.SeatRow ||
        seat.SeatNumber === undefined ||
        seat.SeatNumber === null ||
        typeof seat.XPosition !== "number" ||
        typeof seat.YPosition !== "number"
      ) {
        return;
      }

      const status =
        seat.SeatStatusId === 0 || seat.SeatStatusId === 13
          ? "Available"
          : "Unavailable";

      if (!rowsMap[seat.SeatRow]) {
        rowsMap[seat.SeatRow] = {
          Row: seat.SeatRow,
          Seats: [],
        };
      }

      rowsMap[seat.SeatRow].Seats.push({
        SeatId: seat.Id,
        SeatNumber: String(seat.SeatNumber),
        Status: status,
        Price: seat.Price ?? null,
        XPosition: seat.XPosition,
        YPosition: seat.YPosition,
      });
    });

    const rows = Object.values(rowsMap);

    console.log("SEATMAP ROW COUNT:", rows.length);

    return res.json({ rows });
  } catch (err) {
    console.error("SEAT MAP ERROR:", getErrorDetails(err));

    return res.status(500).json({ rows: [] });
  }
});

// =====================================================
// ENSURE CART
// =====================================================

app.get("/api/cart/ensure", async (req, res) => {
  try {
    const header = req.headers.authorization;

    if (!header) {
      return res.status(401).json({ msg: "Unauthorized" });
    }

    const token = header.replace(/^Bearer\s+/i, "");
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const userKey = `user_${decoded.constituentId}`;

    if (cartSessions[userKey]) {
      return res.json({
        success: true,
        cartId: cartSessions[userKey].sessionKey,
      });
    }

    const client = new TessituraClient();
    const sessionKey = await client.createSession();

    await client.put(`/Web/Cart/${sessionKey}/Properties`, {
      ModeOfSaleId: MOS,
      SourceId: SOURCE_ID,
    });

    cartSessions[userKey] = {
      sessionKey,
      cookie: client.cookie,
    };

    cartSessions[sessionKey] = {
      sessionKey,
      cookie: client.cookie,
    };

    saveSessions();

    return res.json({
      success: true,
      cartId: sessionKey,
    });
  } catch (err) {
    console.error("CART ENSURE ERROR:", getErrorDetails(err));

    return res.status(500).json({
      msg: "Failed to ensure cart",
    });
  }
});

// =====================================================
// ADD GENERAL-ADMISSION TICKETS TO CART
// =====================================================

app.post("/api/cart/add", async (req, res) => {
  try {
    const header = req.headers.authorization;

    if (!header) {
      return res.status(401).json({ msg: "Unauthorized" });
    }

    const token = header.replace(/^Bearer\s+/i, "");
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const userKey = `user_${decoded.constituentId}`;

    const {
      performanceId,
      priceTypeId,
      zoneId,
      quantity,
    } = req.body;

    if (
      !Number.isInteger(Number(performanceId)) ||
      Number(performanceId) <= 0 ||
      !Number.isInteger(Number(priceTypeId)) ||
      Number(priceTypeId) <= 0 ||
      !Number.isInteger(Number(zoneId)) ||
      Number(zoneId) <= 0 ||
      !Number.isInteger(Number(quantity)) ||
      Number(quantity) <= 0
    ) {
      return res.status(400).json({
        success: false,
        msg: "Valid performance, price type, zone, and quantity are required.",
      });
    }

    if (!cartSessions[userKey]) {
      const client = new TessituraClient();
      const newSessionKey = await client.createSession();

      await client.put(
        `/Web/Cart/${newSessionKey}/Properties`,
        {
          ModeOfSaleId: MOS,
          SourceId: SOURCE_ID,
        }
      );

      cartSessions[userKey] = {
        sessionKey: newSessionKey,
        cookie: client.cookie,
      };

      cartSessions[newSessionKey] = {
        sessionKey: newSessionKey,
        cookie: client.cookie,
      };

      saveSessions();
    }

    const { sessionKey, cookie } = cartSessions[userKey];
    const client = cartClientFor(sessionKey, cookie);

    await client.put(`/Web/Cart/${sessionKey}/Properties`, {
      ModeOfSaleId: MOS,
      SourceId: SOURCE_ID,
    });

    const cart = await client.get(`/Web/Cart/${sessionKey}`);

    const existingItem = cart.Products?.find(
      (product) =>
        Number(product.Performance?.Id) === Number(performanceId) &&
        Number(
          product.Performance?.LineItem?.SubLineItems?.[0]?.PriceType?.Id
        ) === Number(priceTypeId)
    );

    if (existingItem) {
      const lineItemId = existingItem.Performance.LineItem.Id;

      const oldQuantity =
        existingItem.Performance.LineItem.SubLineItems?.[0]?.Quantity ?? 1;

      const newQuantity = oldQuantity + Number(quantity);

      console.log(
        `Updating GA quantity: old=${oldQuantity}, add=${quantity}, new=${newQuantity}`
      );

      await client.put(
        `/Web/Cart/${sessionKey}/Tickets/${lineItemId}`,
        { Quantity: newQuantity }
      );

      cartSessions[userKey] = { sessionKey, cookie };
      cartSessions[sessionKey] = { sessionKey, cookie };

      saveSessions();

      return res.json({
        success: true,
        updated: true,
        quantity: newQuantity,
        cartId: sessionKey,
      });
    }

    const result = await client.post(
      `/Web/Cart/${sessionKey}/Tickets`,
      {
        PriceType: String(priceTypeId),
        PerformanceId: Number(performanceId),
        NumberOfSeats: Number(quantity),
        ZoneId: Number(zoneId),
      }
    );

    cartSessions[userKey] = { sessionKey, cookie };
    cartSessions[sessionKey] = { sessionKey, cookie };

    saveSessions();

    return res.json({
      success: true,
      cartId: sessionKey,
      result,
    });
  } catch (err) {
    console.error("CART ADD ERROR:", getErrorDetails(err));

    return res.status(500).json({
      success: false,
      msg: "Add to cart failed",
      detail: getErrorDetails(err),
    });
  }
});

// =====================================================
// ADD RESERVED SEATS TO CART
// =====================================================

app.post("/api/cart/add-seats", async (req, res) => {
  try {
    const header = req.headers.authorization;

    if (!header) {
      return res.status(401).json({ msg: "Unauthorized" });
    }

    const token = header.replace(/^Bearer\s+/i, "");
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const userKey = `user_${decoded.constituentId}`;

    const { performanceId, seats } = req.body;

    if (
      !Number.isInteger(Number(performanceId)) ||
      Number(performanceId) <= 0
    ) {
      return res.status(400).json({
        msg: "Invalid performance ID",
      });
    }

    if (!Array.isArray(seats) || seats.length === 0) {
      return res.status(400).json({
        msg: "No seats provided",
      });
    }

    if (!cartSessions[userKey]) {
      const client = new TessituraClient();
      const newSessionKey = await client.createSession();

      await client.put(
        `/Web/Cart/${newSessionKey}/Properties`,
        {
          ModeOfSaleId: MOS,
          SourceId: SOURCE_ID,
        }
      );

      cartSessions[userKey] = {
        sessionKey: newSessionKey,
        cookie: client.cookie,
      };

      cartSessions[newSessionKey] = {
        sessionKey: newSessionKey,
        cookie: client.cookie,
      };

      saveSessions();
    }

    const { sessionKey, cookie } = cartSessions[userKey];
    const client = cartClientFor(sessionKey, cookie);

    await client.put(`/Web/Cart/${sessionKey}/Properties`, {
      ModeOfSaleId: MOS,
      SourceId: SOURCE_ID,
    });

    for (const seat of seats) {
      if (
        !seat.seatId ||
        !seat.priceTypeId ||
        !seat.zoneId
      ) {
        return res.status(400).json({
          msg: "Each seat must include seatId, priceTypeId, and zoneId.",
        });
      }

      await client.post(`/Web/Cart/${sessionKey}/Tickets`, {
        PerformanceId: Number(performanceId),
        PriceType: String(seat.priceTypeId),
        SeatId: Number(seat.seatId),
        ZoneId: Number(seat.zoneId),
        NumberOfSeats: 1,
      });
    }

    cartSessions[userKey] = { sessionKey, cookie };
    cartSessions[sessionKey] = { sessionKey, cookie };

    saveSessions();

    return res.json({
      success: true,
      cartId: sessionKey,
    });
  } catch (err) {
    console.error(
      "ADD RESERVED SEATS ERROR:",
      getErrorDetails(err)
    );

    return res.status(500).json({
      success: false,
      msg: "Failed to add reserved seats",
    });
  }
});

// =====================================================
// LINK CART TO TESSITURA WEB CART
// =====================================================

app.get("/link-cart", (req, res) => {
  const { cartId } = req.query;

  if (!cartId) {
    return res.status(400).send("Missing cartId");
  }

  res.cookie("ASP.NET_SessionId", cartId, {
    domain: "calg-tnew-test.tnhs.cloud",
    path: "/",
    httpOnly: false,
    secure: true,
    sameSite: "None",
  });

  return res.redirect(
    "https://calg-tnew-test.tnhs.cloud/cart/details"
  );
});

// =====================================================
// REMOVE CART LINE ITEM
// =====================================================

app.delete(
  "/api/cart/:cartId/remove/:lineItemId/:subLineItemId",
  async (req, res) => {
    try {
      const { cartId, lineItemId, subLineItemId } = req.params;
      const cartSession = cartSessions[cartId];

      if (!cartSession) {
        return res.status(400).json({
          error: "Cart session not found",
        });
      }

      const client = cartClientFor(
        cartSession.sessionKey,
        cartSession.cookie
      );

      const result = await client.delete(
        `/Web/Cart/${client.sessionKey}/LineItems/${lineItemId}/SubLineItems/${subLineItemId}`
      );

      return res.json({
        success: true,
        result,
      });
    } catch (err) {
      console.error("REMOVE ERROR:", getErrorDetails(err));

      return res.status(500).json({
        error: "Unable to remove item",
      });
    }
  }
);

// =====================================================
// GET DEFAULT CART DETAILS
// =====================================================

app.get("/api/cart/details", async (req, res) => {
  try {
    await browsingClient.ensureSession();

    const cart = await browsingClient.get(
      `/Web/Cart/${browsingClient.sessionKey}`
    );

    return res.json({
      success: true,
      cartId: browsingClient.sessionKey,
      cart,
    });
  } catch (err) {
    console.error("GET CART ERROR:", getErrorDetails(err));

    return res.status(500).json({
      success: false,
      msg: "Failed to load cart",
    });
  }
});

// =====================================================
// GET CART BY CART ID
// =====================================================

app.get("/api/cart/:cartId", async (req, res) => {
  try {
    const cartId = req.params.cartId;

    console.log("\nGET CART REQUEST RECEIVED:", cartId);

    let session = cartSessions[cartId];

    if (!session) {
      console.log("Missing session, attempting to rehydrate.");

      try {
        const tempClient = new TessituraClient();

        tempClient.sessionKey = cartId;
        tempClient.api.defaults.headers["sessionKey"] = cartId;

        await tempClient.get(`/Web/Session/${cartId}`);

        session = {
          sessionKey: cartId,
          cookie: tempClient.cookie || null,
        };

        cartSessions[cartId] = session;
        saveSessions();
      } catch (err) {
        console.log("Invalid session; creating new cart.");

        const client = new TessituraClient();
        const newSession = await client.createSession();

        await client.put(
          `/Web/Cart/${newSession}/Properties`,
          {
            ModeOfSaleId: MOS,
            SourceId: SOURCE_ID,
          }
        );

        cartSessions[newSession] = {
          sessionKey: newSession,
          cookie: client.cookie,
        };

        saveSessions();

        return res.json({
          expired: true,
          newCartId: newSession,
        });
      }
    }

    const client = cartClientFor(
      session.sessionKey,
      session.cookie
    );

    try {
      const cart = await client.get(
        `/Web/Cart/${session.sessionKey}`
      );

      return res.json(cart);
    } catch (err) {
      const errorMessage =
        err.response?.data?.[0]?.Description || "";

      console.log("CART LOAD ERROR:", errorMessage);

      if (
        errorMessage.includes("Seat Locking Problem") ||
        err.response?.status === 500 ||
        err.response?.status === 404
      ) {
        console.log("Cart invalid; creating a new session.");

        const newClient = new TessituraClient();
        const newSession = await newClient.createSession();

        await newClient.put(
          `/Web/Cart/${newSession}/Properties`,
          {
            ModeOfSaleId: MOS,
            SourceId: SOURCE_ID,
          }
        );

        cartSessions[newSession] = {
          sessionKey: newSession,
          cookie: newClient.cookie,
        };

        saveSessions();

        return res.json({
          expired: true,
          newCartId: newSession,
        });
      }

      throw err;
    }
  } catch (err) {
    console.error("GET CART ERROR (FATAL):", getErrorDetails(err));

    return res.status(500).json({
      msg: "Failed to load cart",
    });
  }
});

// =====================================================
// PAYMENT TOKENIZATION
// =====================================================

app.post("/api/payment/tokenize", async (req, res) => {
  try {
    const client = new TessituraClient();

    await client.ensureSession();

    const result = await client.post(
      "/Web/Payment/TokenizeCard",
      req.body
    );

    return res.json({
      success: true,
      token: result.Token,
    });
  } catch (err) {
    console.error("TOKENIZE ERROR:", getErrorDetails(err));

    return res.status(500).json({
      success: false,
      msg: "Tokenization failed",
    });
  }
});

// =====================================================
// ADD PAYMENT TO CART
// =====================================================

app.post("/api/cart/:cartId/payment", async (req, res) => {
  try {
    const { cartId } = req.params;
    const { token, amount } = req.body;

    if (amount === undefined || !Number.isFinite(Number(amount))) {
      return res.status(400).json({
        success: false,
        msg: "A valid payment amount is required.",
      });
    }

    const session = cartSessions[cartId];

    if (!session) {
      return res.status(404).json({
        success: false,
        msg: "Cart session not found",
      });
    }

    const client = cartClientFor(
      session.sessionKey,
      session.cookie
    );

    const payload = {
      Payments: [
        {
          PaymentMethodId: 1,
          IsPrimary: true,
          Amount: Number(amount),
          CardToken: token,
        },
      ],
    };

    const result = await client.post(
      `/Web/Cart/${cartId}/Payments`,
      payload
    );

    return res.json({
      success: true,
      result,
    });
  } catch (err) {
    console.error("ADD PAYMENT ERROR:", getErrorDetails(err));

    return res.status(500).json({
      success: false,
      msg: "Add payment failed",
    });
  }
});

// =====================================================
// CHECKOUT - EXISTING DEFAULT SESSION ROUTE
// =====================================================

app.post("/api/cart/checkout", async (req, res) => {
  try {
    const { firstName, lastName, email } = req.body;

    await browsingClient.ensureSession();

    const payload = {
      Payments: [
        {
          PaymentMethodId: 1,
          Amount: 0,
          IsPrimary: true,
        },
      ],
      BillingAddress: {
        FirstName: firstName,
        LastName: lastName,
        Email: email,
      },
    };

    const result = await browsingClient.post(
      `/Web/Cart/${browsingClient.sessionKey}/Checkout`,
      payload
    );

    return res.json({
      success: true,
      order: result,
    });
  } catch (err) {
    console.error("CHECKOUT ERROR:", getErrorDetails(err));

    return res.status(500).json({
      success: false,
      msg: "Checkout failed",
    });
  }
});

// =====================================================
// CHECKOUT BY CART ID
// =====================================================

app.post("/api/cart/:cartId/checkout", async (req, res) => {
  try {
    const { cartId } = req.params;
    const session = cartSessions[cartId];

    if (!session) {
      return res.status(404).json({
        success: false,
        msg: "Cart session not found",
      });
    }

    const client = cartClientFor(
      session.sessionKey,
      session.cookie
    );

    const payload = {
      Payments: [],
      BillingAddress: req.body.billing,
    };

    const result = await client.post(
      `/Web/Cart/${cartId}/Checkout`,
      payload
    );

    return res.json({
      success: true,
      order: result,
    });
  } catch (err) {
    console.error("CHECKOUT ERROR:", getErrorDetails(err));

    return res.status(500).json({
      success: false,
      msg: "Checkout failed",
    });
  }
});

// =====================================================
// START SERVER
// =====================================================

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  try {
    if (!process.env.JWT_SECRET) {
      throw new Error(
        "JWT_SECRET is missing. Add it to your .env file."
      );
    }

    await connectDB();

    app.listen(PORT, "0.0.0.0", () => {
      console.log(
        `CalgaryOpera API running on http://localhost:${PORT}`
      );
      console.log("MongoDB is connected; API startup complete.");
      console.log("Tessitura Mode of Sale ID:", MOS);
    });
  } catch (error) {
    console.error("API STARTUP FAILED:", error.message);
    process.exit(1);
  }
}

startServer();








































// import express from "express";
// import cors from "cors";
// import dotenv from "dotenv";
// import TessituraClient from "./tessituraClient.js";
// import jwt from "jsonwebtoken";
// import fs from "fs";
// import path from "path";
// import connectDB from "./config/db.js";
// import { login, forgotPassword, resetPassword } from "./controllers/authController.js";
// import "dotenv/config";
// import cartRoutes from "./routes/cartRoutes.js";
// import orderRoutes from "./routes/orderRoutes.js";
// import performanceRoutes from "./routes/performanceRoutes.js";
// import tessituraDataRoutes from "./routes/tessituraDataRoutes.js";
// dotenv.config();
// const app = express();
// app.use(cors({
//     origin: true,
//     credentials: true,
//     methods: ["GET", "POST", "PUT", "DELETE"],
//     allowedHeaders: ["Content-Type", "Authorization"],
// }));
// app.use(express.json());
// app.use("/api/cart", cartRoutes);
// app.use("/api/orders", orderRoutes);
// app.use("/api/performances", performanceRoutes);
// app.use("/api/tessitura-data", tessituraDataRoutes);
// const browsingClient = new TessituraClient();
// const tess = new TessituraClient();
// const SESSIONS_FILE = path.join(process.cwd(), "cart-sessions.json");
// let cartSessions = {};
// try {
//     if (fs.existsSync(SESSIONS_FILE)) {
//         cartSessions = JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf8") || "{}");
//         console.log("Loaded cart sessions:", Object.keys(cartSessions).length);
//     }
// }
// catch (err) {
//     console.error("Failed to load sessions file:", err);
// }
// function saveSessions() {
//     try {
//         fs.writeFileSync(SESSIONS_FILE, JSON.stringify(cartSessions, null, 2));
//     }
//     catch (err) {
//         console.error("Failed to save sessions:", err);
//     }
// }
// function cartClientFor(sessionKey, cookie) {
//     console.log("INIT CART CLIENT FOR:", sessionKey);
//     const c = new TessituraClient();
//     c.sessionKey = sessionKey;
//     if (cookie) {
//         c.cookie = cookie;
//         c.api.defaults.headers["Cookie"] = cookie;
//     }
//     c.api.defaults.headers["sessionKey"] = sessionKey;
//     return c;
// }



// // =====================================================
// // ADMIN: ALL PERFORMANCES FROM TESSITURA
// // Includes past, future, cancelled, and unpublished
// // records returned by the Tessitura API.
// // =====================================================

// app.get("/api/admin/tessitura/shows", async (req, res) => {
//     try {
//         await browsingClient.ensureSession();

//         // Get all seasons, including inactive seasons.
//         const seasons = await browsingClient.get(
//             "/ReferenceData/Seasons/Summary"
//         );

//         const seasonIds = (seasons || [])
//             .map((season) => season.Id)
//             .filter((id) => id !== undefined && id !== null);

//         if (seasonIds.length === 0) {
//             return res.json({
//                 success: true,
//                 total: 0,
//                 shows: [],
//                 message: "No seasons were returned by Tessitura."
//             });
//         }

//         // Retrieve performances across all returned seasons.
//         const performances = await browsingClient.get(
//             "/TXN/Performances",
//             {
//                 seasonIds: seasonIds.join(",")
//             }
//         );

//         return res.json({
//             success: true,
//             total: Array.isArray(performances)
//                 ? performances.length
//                 : 0,
//             seasons: seasons.length,
//             shows: Array.isArray(performances)
//                 ? performances
//                 : performances
//                     ? [performances]
//                     : []
//         });
//     } catch (error) {
//         console.error(
//             "TESSITURA ALL SHOWS ERROR:",
//             error.response?.data || error.message
//         );

//         return res.status(500).json({
//             success: false,
//             message: "Failed to retrieve shows from Tessitura.",
//             detail: error.response?.data || error.message
//         });
//     }
// });



// app.post("/api/auth/login", login);
// app.post("/api/auth/forgot-password", forgotPassword);
// app.post("/api/auth/reset-password", resetPassword);
// app.post("/api/auth/register", async (req, res) => {
//     try {
//         const { firstName, lastName, email, password } = req.body;
//         await browsingClient.ensureSession();
//         const regBody = {
//             PrimaryAddress: {
//                 City: "Dallas",
//                 PostalCode: "75230",
//                 StateId: "TX",
//                 Street1: "11700 Preston Road",
//                 Street2: "Suite 660",
//                 CountryId: 1
//             },
//             ConstituentTypeId: 1,
//             PrimaryElectronicAddress: { Address: email },
//             FirstName: firstName,
//             LastName: lastName,
//             OriginalSourceId: 4,
//             WebLogin: {
//                 Login: email,
//                 UserName: email,
//                 LoginTypeId: 1,
//                 Password: password
//             }
//         };
//         const registerResult = await browsingClient.post(`/Web/Registration/${browsingClient.sessionKey}/Register`, regBody);
//         await browsingClient.post(`/Web/Session/${browsingClient.sessionKey}/Login/SendCredentials`, {
//             EmailAddress: email,
//             LoginTypeId: 1
//         });
//         res.json({
//             success: true,
//             msg: "Registration successful. Login email sent.",
//             data: registerResult
//         });
//     }
//     catch (err) {
//         console.error("REGISTER ERROR:", err.response?.data || err);
//         res.status(400).json({
//             success: false,
//             msg: "Registration failed",
//             detail: err.response?.data || err.message
//         });
//     }
// });
// app.get("/api/session", async (req, res) => {
//     try {
//         await tess.ensureSession();
//         res.json({
//             sessionKey: tess.sessionKey,
//             cookie: tess.cookie
//         });
//     }
//     catch (err) {
//         res.status(500).json({ error: "Failed to create session" });
//     }
// });
// app.get("/api/reference/prefixes", async (req, res) => {
//     try {
//         await browsingClient.ensureSession();
//         const list = await browsingClient.get("/ReferenceData/Prefixes");
//         const active = list.filter((p) => !p.Inactive);
//         res.json(active);
//     }
//     catch (err) {
//         console.error("PREFIX ERROR:", err);
//         res.status(500).json({ msg: "Failed to load prefixes" });
//     }
// });
// app.get("/api/reference/suffixes", async (req, res) => {
//     try {
//         await browsingClient.ensureSession();
//         const list = await browsingClient.get("/ReferenceData/Suffixes");
//         const active = list.filter(s => !s.Inactive);
//         console.log("SUFFIXES:", active);
//         res.json(active);
//     }
//     catch (err) {
//         console.log("SUFFIX ERROR:", err);
//         res.status(500).json({ msg: "Failed to load suffixes" });
//     }
// });
// app.get("/api/reference/countries", async (req, res) => {
//     try {
//         await browsingClient.ensureSession();
//         const list = await browsingClient.get("/ReferenceData/Countries");
//         const active = list.filter((c) => !c.Inactive);
//         res.json(active);
//     }
//     catch (err) {
//         console.error("COUNTRIES ERROR:", err);
//         res.status(500).json({ msg: "Failed to load countries" });
//     }
// });

// app.get("/api/reference/states/:countryId", async (req, res) => {
//     try {
//         const countryId = Number(req.params.countryId);
//         if (!countryId)
//             return res.status(400).json({ msg: "Missing countryId" });
//         await browsingClient.ensureSession();
//         const allStates = await browsingClient.get("/ReferenceData/States");
//         const matching = allStates.filter((s) => {
//             return ((s.CountryId && Number(s.CountryId) === countryId) ||
//                 (s.Country && Number(s.Country.Id) === countryId));
//         });
//         res.json(matching);
//     }
//     catch (err) {
//         console.error("STATES ERROR:", err);
//         res.status(500).json({ msg: "Failed to load states" });
//     }
// });

// app.get("/api/auth/me", async (req, res) => {
//     try {
//         const authHeader = req.headers.authorization;
//         if (!authHeader)
//             return res.status(401).json({ msg: "Missing token" });
//         const token = authHeader.replace("Bearer ", "");
//         const decoded = jwt.verify(token, process.env.JWT_SECRET);
//         const constituentId = decoded.constituentId;
//         await browsingClient.ensureSession();
//         const patron = await browsingClient.get(`/CRM/Constituents/${constituentId}`);
//         const emails = await browsingClient.get("/CRM/ElectronicAddresses", {
//             constituentIds: constituentId,
//         });
//         const primaryEmail = emails.find(e => e.PrimaryIndicator) || emails[0];
//         const phones = await browsingClient.get("/CRM/Phones", { constituentId });
//         const mobile = phones.find(p => p.PhoneType?.Description?.toLowerCase().includes("mobile")) ||
//             phones.find(p => p.PhoneType?.Description?.toLowerCase().includes("cell")) ||
//             phones[0];
//         const addresses = await browsingClient.get("/CRM/Addresses", { constituentId });
//         const primaryAddress = addresses.find(a => a.PrimaryIndicator) || addresses[0];
//         const countryId = primaryAddress?.Country?.Id ??
//             primaryAddress?.CountryId ??
//             null;

//         const provinceId =
//             primaryAddress?.State?.Id ??
//             primaryAddress?.StateId ??
//             null;

//         const provinceName =
//             primaryAddress?.State?.Description ??
//             primaryAddress?.State?.Name ??
//             primaryAddress?.StateName ??
//             "";
//         // const provinceId = primaryAddress?.State?.Id ??
//         //     primaryAddress?.StateId ??
//         //     null;
//         return res.json({
//             success: true,
//             user: {
//                 constituentId,
//                 firstName: patron?.FirstName || "",
//                 middleName: patron?.MiddleName || "",
//                 lastName: patron?.LastName || "",
//                 prefixId: patron?.Prefix?.Id ?? null,
//                 prefixLabel: patron?.Prefix?.Description ?? "None",
//                 suffixId: patron?.Suffix?.Id ?? null,
//                 email: primaryEmail?.Address || "",
//                 emailId: primaryEmail?.Id ?? null,
//                 phone: mobile?.PhoneNumber || "",
//                 phoneId: mobile?.Id ?? null,
//                 addressId: primaryAddress?.Id ?? null,
//                 address: {
//                     street1: primaryAddress?.Street1 || "",
//                     city: primaryAddress?.City || "",
//                     provinceId,
//                     province: provinceName,
//                     postalCode: primaryAddress?.PostalCode || "",
//                     countryId,
//                     countryLabel: primaryAddress?.Country?.Description || "",
//                 },
//             },
//         });
//     }
//     catch (err) {
//         console.error("AUTH /ME ERROR:", err);
//         res.status(500).json({ msg: "Failed to load profile" });
//     }
// });

// app.put("/api/account/update", async (req, res) => {
//     try {
//         // const { constituentId, emailId, phoneId, addressId, prefixId, firstName, middleName, lastName, suffixId, email, phone, street1, city, provinceId, postalCode, countryId, } = req.body;
//         const {
//             constituentId, emailId, phoneId, addressId,
//             prefixId, firstName, middleName, lastName, suffixId,
//             email, phone, street1, city, province, postalCode, countryId,
//         } = req.body;
//         await browsingClient.ensureSession();
//         const cid = Number(constituentId);
//         if (emailId && Number(emailId) > 0) {
//             const currentEmail = await browsingClient.get(`/CRM/ElectronicAddresses/${emailId}`);
//             await browsingClient.put(`/CRM/ElectronicAddresses/${emailId}`, {
//                 ...currentEmail,
//                 Address: email,
//                 PrimaryIndicator: true,
//             });
//         }
//         if (phone && phone.trim() !== "") {
//             const phoneTypes = await browsingClient.get("/ReferenceData/PhoneTypes");
//             const active = phoneTypes.filter(t => !t.Inactive);
//             const chosen = active.find(t => t.Description.toLowerCase().includes("mobile")) ||
//                 active.find(t => t.Description.toLowerCase().includes("cell")) ||
//                 active[0];
//             if (phoneId && Number(phoneId) > 0) {
//                 const curr = await browsingClient.get(`/CRM/Phones/${phoneId}`);
//                 await browsingClient.put(`/CRM/Phones/${phoneId}`, {
//                     ...curr,
//                     PhoneNumber: phone,
//                     PhoneType: chosen,
//                     PhoneTypeId: chosen.Id,
//                     Constituent: { Id: cid },
//                     PrimaryIndicator: true,
//                 });
//             }
//             else {
//                 await browsingClient.post("/CRM/Phones", {
//                     Constituent: { Id: cid },
//                     PhoneNumber: phone,
//                     PhoneType: { Id: chosen.Id },
//                     PhoneTypeId: chosen.Id,
//                     PrimaryIndicator: true,
//                 });
//             }
//         }

//         if (addressId && Number(addressId) > 0) {
//             const curr = await browsingClient.get(
//                 `/CRM/Addresses/${addressId}`
//             );

//             const updated = {
//                 ...curr,
//                 Street1: street1,
//                 City: city,
//                 PostalCode: postalCode,
//             };

//             const selectedCountryId = Number(
//                 countryId ?? curr.Country?.Id ?? curr.CountryId
//             );

//             if (Number.isFinite(selectedCountryId) && selectedCountryId > 0) {
//                 updated.Country = { Id: selectedCountryId };
//                 updated.CountryId = selectedCountryId;
//             }

//             const typedProvince = String(province ?? "").trim();

//             if (typedProvince) {
//                 if (!Number.isFinite(selectedCountryId) || selectedCountryId <= 0) {
//                     return res.status(400).json({
//                         success: false,
//                         message: "Please select a valid country before entering a province or state.",
//                     });
//                 }

//                 const allStates = await browsingClient.get(
//                     "/ReferenceData/States"
//                 );

//                 const matchingStates = (Array.isArray(allStates) ? allStates : [])
//                     .filter((state) => {
//                         const stateCountryId =
//                             state.CountryId ?? state.Country?.Id;

//                         return Number(stateCountryId) === selectedCountryId;
//                     });

//                 const normalize = (value) =>
//                     String(value ?? "").trim().toLowerCase();

//                 const matchedState = matchingStates.find((state) => {
//                     return [
//                         state.Description,
//                         state.Name,
//                         state.StateCode,
//                     ].some((name) => normalize(name) === normalize(typedProvince));
//                 });

//                 if (!matchedState) {
//                     return res.status(400).json({
//                         success: false,
//                         message: `Province/state "${typedProvince}" does not match a state registered in Tessitura for the selected country.`,
//                     });
//                 }

//                 updated.State = { Id: Number(matchedState.Id) };
//                 updated.StateId = Number(matchedState.Id);

//                 console.log("MATCHED TESSITURA STATE:", {
//                     entered: typedProvince,
//                     matchedId: matchedState.Id,
//                     matchedDescription: matchedState.Description,
//                     countryId: selectedCountryId,
//                 });
//             } else {
//                 // Preserve the existing state when the field is left blank
//                 if (curr.State) {
//                     updated.State = curr.State;
//                 } else {
//                     delete updated.State;
//                 }

//                 if (curr.StateId !== undefined && curr.StateId !== null) {
//                     updated.StateId = curr.StateId;
//                 } else {
//                     delete updated.StateId;
//                 }
//             }

//             console.log("ADDRESS UPDATE BODY:", updated);

//             const addressResult = await browsingClient.put(
//                 `/CRM/Addresses/${addressId}`,
//                 updated
//             );

//             console.log("ADDRESS UPDATE RESULT:", addressResult);
//         }

//         const full = await browsingClient.get(`/CRM/Constituents/${cid}`);
//         full.FirstName = firstName;
//         full.MiddleName = middleName;
//         full.LastName = lastName;
//         full.Prefix = prefixId ? { Id: Number(prefixId) } : null;
//         full.Suffix = suffixId ? { Id: Number(suffixId) } : null;
//         full.Salutation = `${firstName} ${lastName}`;
//         full.SortName = `${lastName}, ${firstName}`;
//         console.log("FINAL PUT BODY ===>", full);
//         await browsingClient.put(`/CRM/Constituents/${cid}`, full);
//         return res.json({ success: true });
//     }
//     catch (err) {
//         console.error("ACCOUNT UPDATE ERROR:", err.response?.data || err);
//         res.status(500).json(err.response?.data || { msg: "Failed to update account" });
//     }
// });
// app.get("/api/performances", async (req, res) => {
//     try {
//         await browsingClient.ensureSession();
//         console.log("LOADED SESSION FOR PERF LIST:", browsingClient.sessionKey);
//         const seasons = await browsingClient.get("/ReferenceData/Seasons/Summary");
//         const activeSeasonIds = seasons.filter(s => !s.Inactive).map(s => s.Id).join(",");
//         const performances = await browsingClient.get("/TXN/Performances", { seasonIds: activeSeasonIds });
//         const today = new Date();
//         const filtered = performances.filter(p => {
//             const start = new Date(p.PublishWebApiStartDate);
//             const hiddenStatuses = ["Cancelled", "Closed"];
//             return !!p.Date && start <= today && !hiddenStatuses.includes(p.Status?.Description);
//         });
//         const ids = filtered.map(p => p.Id).join(",");
//         const MOS = 4;
//         const allPrices = await browsingClient.get("/TXN/Performances/Prices", {
//             performanceIds: ids,
//             modeOfSaleId: MOS,
//             constituentId: 0
//         });
//         const allAvail = await browsingClient.get("/TXN/Performances/ZoneAvailabilities", {
//             performanceIds: ids,
//             modeOfSaleId: MOS,
//             constituentId: 0
//         });
//         const result = filtered.filter(p => {
//             const priceRows = allPrices.filter(x => x.PerformanceId === p.Id);
//             const zones = allAvail.filter(x => x.PerformanceId === p.Id);
//             const totalAvail = zones.reduce((sum, z) => sum + (z.AvailableCount || 0), 0);
//             return priceRows.length > 0 && totalAvail > 0;
//         }).map(p => ({ performanceId: p.Id, perf: p }));
//         console.log("PERFORMANCES RESULT:", result.length);
//         res.json(result);
//     }
//     catch (err) {
//         console.error("PERFORMANCES LIST ERROR:", err.response?.data || err.message);
//         console.error("PERFORMANCES ERROR:", err.response?.data || err.message);
//         res.status(500).json(err.response?.data || err);
//     }
// });
// app.get("/api/cart/ensure", async (req, res) => {
//     try {
//         const header = req.headers.authorization;
//         if (!header)
//             return res.status(401).json({ msg: "Unauthorized" });
//         const token = header.replace("Bearer ", "");
//         const decoded = jwt.verify(token, process.env.JWT_SECRET);
//         const userKey = `user_${decoded.constituentId}`;
//         if (cartSessions[userKey]) {
//             const sess = cartSessions[userKey];
//             return res.json({
//                 success: true,
//                 cartId: sess.sessionKey
//             });
//         }
//         const c = new TessituraClient();
//         const sessionKey = await c.createSession();
//         await c.put(`/Web/Cart/${sessionKey}/Properties`, {
//             ModeOfSaleId: 4,
//             SourceId: 9350
//         });
//         cartSessions[userKey] = { sessionKey, cookie: c.cookie };
//         cartSessions[sessionKey] = { sessionKey, cookie: c.cookie };
//         saveSessions();
//         return res.json({
//             success: true,
//             cartId: sessionKey
//         });
//     }
//     catch (err) {
//         console.error("CART ENSURE ERROR:", err);
//         res.status(500).json({ msg: "Failed to ensure cart" });
//     }
// });
// app.post("/api/cart/add", async (req, res) => {
//     try {
//         const header = req.headers.authorization;
//         if (!header)
//             return res.status(401).json({ msg: "Unauthorized" });
//         const token = header.replace("Bearer ", "");
//         const decoded = jwt.verify(token, process.env.JWT_SECRET);
//         const userKey = `user_${decoded.constituentId}`;
//         const { performanceId, priceTypeId, zoneId, quantity } = req.body;
//         if (!cartSessions[userKey]) {
//             const c = new TessituraClient();
//             const newSessionKey = await c.createSession();
//             cartSessions[userKey] = { sessionKey: newSessionKey, cookie: c.cookie };
//             cartSessions[newSessionKey] = { sessionKey: newSessionKey, cookie: c.cookie };
//             saveSessions();
//         }
//         const sess = cartSessions[userKey];
//         if (!sess) {
//             return res.status(400).json({ success: false, msg: "Cart session missing" });
//         }
//         const { sessionKey, cookie } = sess;
//         const client = cartClientFor(sessionKey, cookie);
//         await client.put(`/Web/Cart/${sessionKey}/Properties`, {
//             ModeOfSaleId: 4,
//             SourceId: 9350
//         });
//         const cart = await client.get(`/Web/Cart/${sessionKey}`);
//         const existingItem = cart.Products?.find((p) => p.Performance?.Id === Number(performanceId) &&
//             p.Performance?.LineItem?.SubLineItems?.[0]?.PriceType?.Id === Number(priceTypeId));
//         if (existingItem) {
//             const lineItemId = existingItem.Performance.LineItem.Id;
//             const oldQty = existingItem.Performance.LineItem.SubLineItems?.[0]?.Quantity ?? 1;
//             const newQty = oldQty + Number(quantity);
//             console.log(`Updating GA quantity: old=${oldQty}, add=${quantity}, new=${newQty}`);
//             await client.put(`/Web/Cart/${sessionKey}/Tickets/${lineItemId}`, { Quantity: newQty });
//             cartSessions[userKey] = { sessionKey, cookie };
//             cartSessions[sessionKey] = { sessionKey, cookie };
//             saveSessions();
//             return res.json({
//                 success: true,
//                 updated: true,
//                 quantity: newQty,
//                 cartId: sessionKey
//             });
//         }
//         const result = await client.post(`/Web/Cart/${sessionKey}/Tickets`, {
//             PriceType: String(priceTypeId),
//             PerformanceId: Number(performanceId),
//             NumberOfSeats: Number(quantity),
//             ZoneId: Number(zoneId)
//         });
//         cartSessions[userKey] = { sessionKey, cookie };
//         saveSessions();
//         return res.json({
//             success: true,
//             cartId: sessionKey,
//             result
//         });
//     }
//     catch (err) {
//         console.log("CART ADD ERROR:", err.response?.data || err);
//         return res.status(500).json({ success: false, msg: "Add to cart failed" });
//     }
// });
// app.get("/link-cart", (req, res) => {
//     const { cartId } = req.query;
//     if (!cartId) {
//         return res.status(400).send("Missing cartId");
//     }
//     res.cookie("ASP.NET_SessionId", cartId, {
//         domain: "calg-tnew-test.tnhs.cloud",
//         path: "/",
//         httpOnly: false,
//         secure: true,
//         sameSite: "None"
//     });
//     res.redirect("https://calg-tnew-test.tnhs.cloud/cart/details");
// });
// app.delete("/api/cart/:cartId/remove/:lineItemId/:subLineItemId", async (req, res) => {
//     try {
//         const { cartId, lineItemId, subLineItemId } = req.params;
//         const cartSession = cartSessions[cartId];
//         if (!cartSession)
//             return res.status(400).json({ error: "Cart session not found" });
//         const client = new TessituraClient();
//         client.sessionKey = cartSession.sessionKey;
//         client.cookie = cartSession.cookie;
//         client.api.defaults.headers["sessionKey"] = client.sessionKey;
//         client.api.defaults.headers["Cookie"] = client.cookie;
//         const result = await client.delete(`/Web/Cart/${client.sessionKey}/LineItems/${lineItemId}/SubLineItems/${subLineItemId}`);
//         return res.json({ success: true, result });
//     }
//     catch (err) {
//         console.log("REMOVE ERROR:", err.response?.data || err.message);
//         return res.status(500).json({ error: "Unable to remove item" });
//     }
// });
// app.get("/api/cart/details", async (req, res) => {
//     try {
//         await browsingClient.ensureSession();
//         const cart = await browsingClient.get(`/Web/Cart/${browsingClient.sessionKey}`);
//         return res.json({
//             success: true,
//             cartId: browsingClient.sessionKey,
//             cart
//         });
//     }
//     catch (err) {
//         console.log("GET CART ERROR:", err.response?.data || err);
//         res.status(500).json({ success: false, msg: "Failed to load cart" });
//     }
// });
// app.post("/api/cart/checkout", async (req, res) => {
//     try {
//         const { firstName, lastName, email } = req.body;
//         await browsingClient.ensureSession();
//         const payload = {
//             Payments: [{ PaymentMethodId: 1, Amount: 0, IsPrimary: true }],
//             BillingAddress: {
//                 FirstName: firstName,
//                 LastName: lastName,
//                 Email: email
//             }
//         };
//         const result = await browsingClient.post(`/Web/Cart/${browsingClient.sessionKey}/Checkout`, payload);
//         res.json({ success: true, order: result });
//     }
//     catch (err) {
//         console.log("CHECKOUT ERROR:", err.response?.data || err);
//         res.status(500).json({ success: false, msg: "Checkout failed" });
//     }
// });
// app.get("/api/cart/:cartId", async (req, res) => {
//     try {
//         const cartId = req.params.cartId;
//         console.log("\nGET CART REQUEST RECEIVED:", cartId);
//         let sess = cartSessions[cartId];
//         if (!sess) {
//             console.log("⚠ Missing session, trying rehydrate…");
//             try {
//                 const tempClient = new TessituraClient();
//                 tempClient.sessionKey = cartId;
//                 tempClient.api.defaults.headers["sessionKey"] = cartId;
//                 await tempClient.get(`/Web/Session/${cartId}`);
//                 cartSessions[cartId] = {
//                     sessionKey: cartId,
//                     cookie: tempClient.cookie || null
//                 };
//                 saveSessions();
//                 sess = cartSessions[cartId];
//             }
//             catch (err) {
//                 console.log("❌ INVALID SESSION → Creating new cart");
//                 const c = new TessituraClient();
//                 const newSession = await c.createSession();
//                 cartSessions[newSession] = { sessionKey: newSession, cookie: c.cookie };
//                 saveSessions();
//                 return res.json({
//                     expired: true,
//                     newCartId: newSession
//                 });
//             }
//         }
//         const client = cartClientFor(sess.sessionKey, sess.cookie);
//         try {
//             const cart = await client.get(`/Web/Cart/${sess.sessionKey}`);
//             return res.json(cart);
//         }
//         catch (err) {
//             const errMsg = err.response?.data?.[0]?.Description || "";
//             console.log("❌ CART LOAD ERROR:", errMsg);
//             if (errMsg.includes("Seat Locking Problem")) {
//                 console.log("🚨 Seat Locking Problem → Regenerating cart");
//                 const c = new TessituraClient();
//                 const newSession = await c.createSession();
//                 cartSessions[newSession] = {
//                     sessionKey: newSession,
//                     cookie: c.cookie
//                 };
//                 saveSessions();
//                 return res.json({
//                     expired: true,
//                     newCartId: newSession
//                 });
//             }
//             if (err.response?.status === 500 || err.response?.status === 404) {
//                 console.log("⚠ Cart invalid → Creating new session");
//                 const c = new TessituraClient();
//                 const newSession = await c.createSession();
//                 cartSessions[newSession] = {
//                     sessionKey: newSession,
//                     cookie: c.cookie
//                 };
//                 saveSessions();
//                 return res.json({
//                     expired: true,
//                     newCartId: newSession
//                 });
//             }
//             throw err;
//         }
//     }
//     catch (err) {
//         console.error("GET CART ERROR (FATAL):", err.response?.data || err);
//         res.status(500).json({ msg: "Failed to load cart" });
//     }
// });
// app.post("/api/payment/tokenize", async (req, res) => {
//     try {
//         const client = new TessituraClient();
//         await client.ensureSession();
//         const result = await client.post("/Web/Payment/TokenizeCard", req.body);
//         res.json({ success: true, token: result.Token });
//     }
//     catch (err) {
//         console.log("TOKENIZE ERROR:", err.response?.data || err);
//         res.status(500).json({ success: false, msg: "Tokenization failed" });
//     }
// });
// app.post("/api/cart/:cartId/payment", async (req, res) => {
//     try {
//         const { cartId } = req.params;
//         const { token, amount } = req.body;
//         const client = cartClientFor(cartId);
//         const payload = {
//             Payments: [
//                 {
//                     PaymentMethodId: 1,
//                     IsPrimary: true,
//                     Amount: amount,
//                     CardToken: token
//                 }
//             ]
//         };
//         const result = await client.post(`/Web/Cart/${cartId}/Payments`, payload);
//         res.json({ success: true, result });
//     }
//     catch (err) {
//         console.log("ADD PAYMENT ERROR:", err.response?.data || err);
//         res.status(500).json({ success: false, msg: "Add payment failed" });
//     }
// });
// app.post("/api/cart/:cartId/checkout", async (req, res) => {
//     try {
//         const { cartId } = req.params;
//         const client = cartClientFor(cartId);
//         const payload = {
//             Payments: [],
//             BillingAddress: req.body.billing
//         };
//         const result = await client.post(`/Web/Cart/${cartId}/Checkout`, payload);
//         res.json({ success: true, order: result });
//     }
//     catch (err) {
//         console.log("CHECKOUT ERROR:", err.response?.data || err);
//         res.status(500).json({ success: false, msg: "Checkout failed" });
//     }
// });
// const MOS = 4;
// const CID = 0;
// const THEATRE_SECTIONS = {
//     "Second Balcony": ["Zone 4"],
//     "First Balcony": ["Premium"],
//     "Main Floor Back": ["Zone 2"],
//     "Main Floor Front": ["Zone 1"],
// };
// app.get("/api/performances/:id/full", async (req, res) => {
//     console.log("\nGET FULL PERFORMANCE DETAILS:", req.params.id);
//     try {
//         const performanceId = Number(req.params.id);
//         await browsingClient.ensureSession();
//         const [performance] = await browsingClient.get("/TXN/Performances", {
//             performanceIds: performanceId,
//             modeOfSaleId: MOS,
//             constituentId: CID,
//         });
//         const prices = await browsingClient.get("/TXN/Performances/Prices", {
//             performanceIds: performanceId,
//             modeOfSaleId: MOS,
//             constituentId: CID,
//         });
//         const zoneAvailabilities = await browsingClient.get("/TXN/Performances/ZoneAvailabilities", {
//             performanceIds: performanceId,
//             modeOfSaleId: MOS,
//             constituentId: CID,
//         });
//         console.log("RAW ZONES:", zoneAvailabilities.map((z) => z.Zone.Description));
//         const sections = Object.entries(THEATRE_SECTIONS).map(([sectionName, zoneNames]) => {
//             const matchedZones = zoneAvailabilities.filter((z) => zoneNames.includes(z.Zone.Description));
//             const availableCount = matchedZones.reduce((sum, z) => sum + (z.AvailableCount || 0), 0);
//             const pricesForZones = prices.filter((p) => matchedZones.some((z) => z.Zone.Id === p.ZoneId));
//             const minPrice = pricesForZones.length > 0
//                 ? Math.min(...pricesForZones.map((p) => Number(p.Price)))
//                 : null;
//             const maxPrice = pricesForZones.length > 0
//                 ? Math.max(...pricesForZones.map((p) => Number(p.Price)))
//                 : null;
//             return {
//                 sectionName,
//                 availableCount,
//                 minPrice,
//                 maxPrice,
//                 zoneIds: matchedZones.map((z) => z.Zone.Id),
//             };
//         });
//         console.log("FINAL UI SECTIONS:", sections.map((s) => s.sectionName));
//         res.json({
//             performance,
//             sections,
//         });
//     }
//     catch (err) {
//         console.error("FULL ERROR:", err?.response?.data || err);
//         res.status(500).json({ error: "Failed to load performance" });
//     }
// });
// // app.get("/api/performances/:id/prices", async (req, res) => {
// //     try {
// //         const { id } = req.params;
// //         const response = await browsingClient.get('/TXN/Performances/Prices', {
// //             params: {
// //                 performanceIds: id,
// //                 modeOfSaleId: 3,
// //                 expandPerformancePriceType: 'True'
// //             }
// //         });
// //         const prices = response.map(p => ({
// //             priceTypeId: p.PriceType.Id,
// //             description: p.PriceType.Description,
// //             price: p.Price
// //         }));
// //         res.json(prices);
// //     }
// //     catch (err) {
// //         console.error("TESSITURA PRICE ERROR:", err.message);
// //         res.status(500).json([]);
// //     }
// // });


// app.get("/api/performances/:id/prices", async (req, res) => {
//     try {
//         const performanceId = Number(req.params.id);

//         if (!Number.isInteger(performanceId) || performanceId <= 0) {
//             return res.status(400).json({
//                 error: "Invalid performance ID",
//             });
//         }

//         await browsingClient.ensureSession();

//         const response = await browsingClient.get(
//             "/TXN/Performances/Prices",
//             {
//                 performanceIds: performanceId,
//                 modeOfSaleId: MOS,
//                 constituentId: CID,
//                 expandPerformancePriceType: true,
//             }
//         );

//         console.log(
//             "RAW PERFORMANCE PRICES:",
//             JSON.stringify(response, null, 2)
//         );

//         const prices = (Array.isArray(response) ? response : []).map((p) => ({
//             priceTypeId: p.PriceType?.Id ?? p.PriceTypeId ?? null,
//             description:
//                 p.PriceType?.Description ??
//                 p.PriceTypeDescription ??
//                 "",
//             price: p.Price ?? null,
//             zoneId: p.ZoneId ?? p.Zone?.Id ?? null,
//         }));

//         console.log("FORMATTED PERFORMANCE PRICES:", prices);

//         return res.json(prices);
//     } catch (err) {
//         console.error(
//             "TESSITURA PRICE ERROR:",
//             err?.response?.data || err
//         );

//         return res.status(500).json({
//             error: "Failed to load performance prices",
//             prices: [],
//         });
//     }
// });


// app.get("/api/performances/:id/seatmap", async (req, res) => {
//     try {
//         console.log("========== SEATMAP DEBUG ==========");
//         const performanceId = Number(req.params.id);
//         const zoneIds = req.query.zoneId && req.query.zoneId !== ""
//             ? String(req.query.zoneId)
//             : "";
//         const constituentId = req.user?.constituentId ?? CID ?? 0;
//         await browsingClient.ensureSession();
//         const seats = await browsingClient.get(`/TXN/Performances/${performanceId}/Seats`, {
//             modeOfSaleId: 3,
//             constituentId,
//             zoneIds,
//             sectionIds: "",
//             screenIds: "",
//             checkPriceTypeIds: "",
//             returnNonSeats: true,
//         });
//         const rowsMap = {};
//         seats.forEach((s) => {
//             if (!s.Id ||
//                 !s.SeatRow ||
//                 !s.SeatNumber ||
//                 typeof s.XPosition !== "number" ||
//                 typeof s.YPosition !== "number") {
//                 return;
//             }
//             const status = s.SeatStatusId === 0 || s.SeatStatusId === 13
//                 ? "Available"
//                 : "Unavailable";
//             if (!rowsMap[s.SeatRow]) {
//                 rowsMap[s.SeatRow] = {
//                     Row: s.SeatRow,
//                     Seats: [],
//                 };
//             }
//             rowsMap[s.SeatRow].Seats.push({
//                 SeatId: s.Id,
//                 SeatNumber: String(s.SeatNumber),
//                 Status: status,
//                 Price: s.Price ?? null,
//                 XPosition: s.XPosition,
//                 YPosition: s.YPosition,
//             });
//         });
//         const rows = Object.values(rowsMap);
//         console.log("SEATMAP ROW COUNT:", rows.length);
//         res.json({ rows });
//     }
//     catch (err) {
//         console.error("SEAT MAP ERROR:", err?.response?.data || err);
//         res.status(500).json({ rows: [] });
//     }
// });
// app.post("/api/cart/add-seats", async (req, res) => {
//     try {
//         const header = req.headers.authorization;
//         if (!header)
//             return res.status(401).json({ msg: "Unauthorized" });
//         const token = header.replace("Bearer ", "");
//         const decoded = jwt.verify(token, process.env.JWT_SECRET);
//         const userKey = `user_${decoded.constituentId}`;
//         const { performanceId, seats } = req.body;
//         if (!Array.isArray(seats) || seats.length === 0) {
//             return res.status(400).json({ msg: "No seats provided" });
//         }
//         if (!cartSessions[userKey]) {
//             const c = new TessituraClient();
//             const newSessionKey = await c.createSession();
//             cartSessions[userKey] = { sessionKey: newSessionKey, cookie: c.cookie };
//             cartSessions[newSessionKey] = { sessionKey: newSessionKey, cookie: c.cookie };
//             saveSessions();
//         }
//         const { sessionKey, cookie } = cartSessions[userKey];
//         const client = cartClientFor(sessionKey, cookie);
//         await client.put(`/Web/Cart/${sessionKey}/Properties`, {
//             ModeOfSaleId: 4,
//             SourceId: 9350,
//         });
//         for (const seat of seats) {
//             await client.post(`/Web/Cart/${sessionKey}/Tickets`, {
//                 PerformanceId: Number(performanceId),
//                 PriceType: String(seat.priceTypeId),
//                 SeatId: Number(seat.seatId),
//                 ZoneId: Number(seat.zoneId),
//                 NumberOfSeats: 1,
//             });
//         }
//         saveSessions();
//         return res.json({
//             success: true,
//             cartId: sessionKey,
//         });
//     }
//     catch (err) {
//         console.error("ADD RESERVED SEATS ERROR:", err.response?.data || err);
//         return res.status(500).json({ success: false });
//     }
// });
// const PORT = Number(process.env.PORT) || 3000;
// async function startServer() {
//     try {
//         if (!process.env.JWT_SECRET) {
//             throw new Error("JWT_SECRET is missing. Add it to your .env file.");
//         }
//         await connectDB();
//         app.listen(PORT, "0.0.0.0", () => {
//             console.log(`CalgaryOpera API running on http://localhost:${PORT}`);
//             console.log("MongoDB is connected; API startup complete.");
//         });
//     }
//     catch (error) {
//         console.error("API STARTUP FAILED:", error.message);
//         process.exit(1);
//     }
// }
// startServer();