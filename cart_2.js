import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import TessituraClient from "./tessituraClient.js";
import jwt from "jsonwebtoken";

dotenv.config();
const app = express();

// CORS for Expo + Web
app.use(
  cors({
    origin: "*",
    methods: "GET,POST",
    allowedHeaders: "Content-Type, Authorization",
  })
);

app.use(express.json());

// init tessitura client
const client = new TessituraClient();

/* =======================
      REGISTER
======================= */

app.post("/api/auth/register", async (req, res) => {
  try {
    const { firstName, lastName, email, password } = req.body;

    await client.ensureSession();

    const regBody = {
      PrimaryAddress: {
        City: "Dallas",
        PostalCode: "75230",
        StateId: "TX",
        Street1: "11700 Preston Road",
        Street2: "Suite 660",
        CountryId: 1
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
      }
    };

    const result = await client.post(
      `/Web/Registration/${client.sessionKey}/Register`,
      regBody
    );

    return res.json({ success: true, data: result });
  } catch (err) {
    console.error("REGISTER ERROR:", err.response?.data || err.message);
    res.status(400).json(err.response?.data || { msg: "Registration failed" });
  }
});

/* =======================
        LOGIN
======================= */
app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    await client.ensureSession();

    const loginBody = {
      UserName: email,     // <-- REQUIRED BY TESSITURA
      Password: password,  // <-- REQUIRED
      LoginTypeId: 1       // <-- REQUIRED
    };

    console.log("Login request body:", loginBody);

    const response = await client.post(
      `/Web/Session/${client.sessionKey}/Login`,
      loginBody
    );

    console.log("Tessitura Login Response:", response);

    if (response?.LoginInfo?.ConstituentId) {
      const token = jwt.sign(
        {
          constituentId: response.LoginInfo.ConstituentId,
          email
        },
        "SECRET_KEY",
        { expiresIn: "7d" }
      );

      return res.json({
        success: true,
        token,
        user: {
          id: response.LoginInfo.ConstituentId,
          email
        }
      });
    }

    return res.status(401).json({ success: false, msg: "Login failed" });

  } catch (err) {
    console.error("TESSITURA LOGIN ERROR:", err.response?.data || err.message);
    return res.status(500).json({ success: false, msg: "Login failed" });
  }
});

app.get("/api/auth/me", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace("Bearer ", "");
    if (!token) return res.status(401).json({ msg: "Missing token" });

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    await client.ensureSession();

    const patron = await client.get(`/CRM/Constituents/${decoded.constituentId}`);

    return res.json({
      success: true,
      user: {
        id: decoded.constituentId,
        email: decoded.email,
        patron
      }
    });
  } catch (err) {
    console.error("AUTH ME ERROR", err.response?.data || err.message);
    res.status(500).json({ msg: "Failed to load profile" });
  }
});


// app.get("/api/performances", async (req, res) => {
//   try {
//     await client.ensureSession();

//     // Load all seasons
//     const seasons = await client.get("/ReferenceData/Seasons/Summary");

//     // Auto-select only active ones
//     const activeSeasonIds = seasons
//       .filter(s => s.Inactive === false)
//       .map(s => s.Id)
//       .join(",");

//     const performances = await client.get("/TXN/Performances", {
//       seasonIds: activeSeasonIds
//     });

//     const today = new Date();
//     const MOS = 4;

//     // Initial filtering
//     const filtered = performances.filter((p) => {
//       const start = new Date(p.PublishWebApiStartDate);

//       // Only hide cancelled or closed performances
//       const hiddenStatuses = ["Cancelled", "Closed"];

//       const isValidStatus = !hiddenStatuses.includes(p.Status?.Description);

//       return (
//         !!p.Date &&
//         start <= today &&   // Already in web publish window
//         isValidStatus
//       );
//     });


//     const finalFiltered = [];

//     for (const p of filtered) {
//       const performanceId = p.Id;

//       // MUST include both modeOfSaleId + constituentId = 0
//       const prices = await client.get("/TXN/Performances/Prices", {
//         performanceIds: performanceId,
//         modeOfSaleId: MOS,
//         constituentId: 0,
//       });

//       if (!prices || prices.length === 0) continue;

//       const availability = await client.get(
//         "/TXN/Performances/ZoneAvailabilities",
//         {
//           performanceIds: performanceId,
//           modeOfSaleId: MOS,
//           constituentId: 0,
//         }
//       );

//       const totalAvailable = availability.reduce(
//         (sum, z) => sum + (z.AvailableCount || 0),
//         0
//       );

//       if (totalAvailable <= 0) continue;

//       finalFiltered.push({
//         performanceId,
//         perf: p,
//       });
//     }

//     console.log("RETURNING EXACT:", finalFiltered.length);
//     res.json(finalFiltered);

//   } catch (err) {
//     console.error("PERFORMANCES ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

app.get("/api/performances", async (req, res) => {
  try {
    await client.ensureSession();

    // 1. Load seasons
    const seasons = await client.get("/ReferenceData/Seasons/Summary");

    const activeSeasonIds = seasons
      .filter(s => !s.Inactive)
      .map(s => s.Id)
      .join(",");

    // 2. Load all performances once
    const performances = await client.get("/TXN/Performances", {
      seasonIds: activeSeasonIds
    });

    const today = new Date();

    const filtered = performances.filter(p => {
      const start = new Date(p.PublishWebApiStartDate);
      const hiddenStatuses = ["Cancelled", "Closed"];
      return (
        !!p.Date &&
        start <= today &&
        !hiddenStatuses.includes(p.Status?.Description)
      );
    });

    // ---- FAST FIX: BULK REQUESTS ----

    const ids = filtered.map(p => p.Id).join(",");

    const MOS = 4;

    // 3. Get ALL prices at once
    const allPrices = await client.get("/TXN/Performances/Prices", {
      performanceIds: ids,
      modeOfSaleId: MOS,
      constituentId: 0
    });

    // 4. Get ALL availability at once
    const allAvail = await client.get(
      "/TXN/Performances/ZoneAvailabilities",
      {
        performanceIds: ids,
        modeOfSaleId: MOS,
        constituentId: 0
      }
    );

    const result = filtered.filter(p => {
      const pid = p.Id;

      // Prices exist?
      const priceRows = allPrices.filter(x => x.PerformanceId === pid);
      if (priceRows.length === 0) return false;

      // Availability exists?
      const zones = allAvail.filter(x => x.PerformanceId === pid);
      const totalAvail = zones.reduce(
        (sum, z) => sum + (z.AvailableCount || 0),
        0
      );
      if (totalAvail <= 0) return false;

      return true;
    }).map(p => ({
      performanceId: p.Id,
      perf: p
    }));

    console.log("RETURNING FAST:", result.length);

    res.json(result);

  } catch (err) {
    console.error("PERFORMANCES ERROR:", err.response?.data || err);
    res.status(500).json(err.response?.data || err.message);
  }
});


app.get("/api/performances/:id/full", async (req, res) => {
  try {
    const id = req.params.id;

    await client.ensureSession();

    const MOS = 4;
    const CID = 0;

    // PERFORMANCE
    const perf = await client.get("/TXN/Performances", {
      performanceIds: id,
      modeOfSaleId: MOS,
      constituentId: CID
    });

    // PRICES
    const prices = await client.get("/TXN/Performances/Prices", {
      performanceIds: id,
      modeOfSaleId: MOS,
      constituentId: CID
    });

    // ZONE AVAILABILITY
    const zones = await client.get(
      "/TXN/Performances/ZoneAvailabilities",
      {
        performanceIds: id,
        modeOfSaleId: MOS,
        constituentId: CID
      }
    );
//     console.log("FULL DETAIL RESPONSE:", JSON.stringify({
//   performance: perf[0] || perf,
//   prices,
//   zones
// }, null, 2));


    res.json({
      performance: perf[0] || perf,
      prices,
      zones
    });

  } catch (err) {
    console.log("FULL DETAILS ERROR:", err.response?.data || err.message);
    res.status(500).json(err.response?.data || err.message);
  }
});



// GET /api/seatmap/:id
app.get("/api/seatmap/:id", async (req, res) => {
  try {
    const performanceId = Number(req.params.id);

    await client.ensureSession();

    const sessionKey = client.sessionKey;

    // Tessitura Web API Seatmap (through server ONLY)
    const seatmap = await client.get(
      `/Web/Cart/${sessionKey}/Seats`,
      { performanceId }
    );

    res.json(seatmap);

  } catch (err) {
    console.log("SEATMAP ERROR:", err.response?.data || err);
    res.status(500).json(err.response?.data || err);
  }
});

app.post("/api/session/create", async (req, res) => {
  try {
    const session = await client.post("/Web/Session", {
      IpAddress: "",
      BusinessUnitId: 1,
      Organization: "impresario"
    });

    res.json(session);
  } catch (err) {
    res.status(500).json(err.response?.data || err.message);
  }
});


app.post("/api/cart/set-mos", async (req, res) => {
  const { sessionKey } = req.body;

  try {
    const result = await client.put(`/Web/Cart/${sessionKey}/Properties`, {
      ModeOfSaleId: 4,
      SourceId: 20
    });

    res.json(result);
  } catch (err) {
    res.status(500).json(err.response?.data || err.message);
  }
});


function createCartClient() {
  return new TessituraClient(); // new session every time
}


// app.post("/api/cart/create", async (req, res) => {
//   try {
//     await client.ensureSession();

//     // Create web cart
//     const sessionKey = client.sessionKey;

//     const cart = {
//       sessionKey,
//       cartId: sessionKey // we use same key for cart
//     };

//     res.json(cart);
//   } catch (err) {
//     console.log("CREATE CART ERROR:", err);
//     res.status(500).json(err);
//   }
// });

// app.post("/api/cart/create", async (req, res) => {
//   try {
//     // Create a brand-new independent Tessitura session for THIS CART only
//     const cartSessionKey = await client.createSession(); 
// console.log("New cart session key:", cartSessionKey);
//     return res.json({
//       success: true,
//       sessionKey: cartSessionKey,
//       cartId: cartSessionKey
//     });

//   } catch (err) {
//     console.log("CREATE CART ERROR:", err);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });


app.post("/api/cart/create", async (req, res) => {
  const cartClient = createCartClient();
  const sessionKey = await cartClient.createSession();

  return res.json({
    success: true,
    cartId: sessionKey
  });
});



// app.post("/api/cart/add", async (req, res) => {
//   const { sessionKey, performanceId, priceTypeId, zoneId, quantity } = req.body;

//   try {
//     const result = await client.post(`/Web/Cart/${sessionKey}/Tickets`, {
//       PriceType: String(priceTypeId),
//       PerformanceId: Number(performanceId),
//       NumberOfSeats: Number(quantity),
//       ZoneId: Number(zoneId)
//     });
// console.log("ADD TO CART RESULT:", result);
//     res.json(result);
//   } catch (err) {
//     console.log("ADD TO CART ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

// app.post("/api/cart/add", async (req, res) => {
//   try {
//     await client.ensureSession(); // ensures VALID session

//     const sessionKey = client.sessionKey;  // ALWAYS use internal session key

//     const { performanceId, priceTypeId, zoneId, quantity } = req.body;
// console.log("ADD TO CART REQ BODY:", req.body);
//     const result = await client.post(`/Web/Cart/${sessionKey}/Tickets`, {
//       PriceType: String(priceTypeId),
//       PerformanceId: Number(performanceId),
//       NumberOfSeats: Number(quantity),
//       ZoneId: Number(zoneId)
//     });
// console.log("ADD TO CART RESULT:", result);
//     res.json({ success: true, sessionKey, result });

//   } catch (err) {
//     console.log("ADD TO CART ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });


app.post("/api/cart/add", async (req, res) => {
  try {
    const cartClient = createCartClient();  // independent session
    cartClient.sessionKey = req.body.sessionKey;
    cartClient.api.defaults.headers["sessionKey"] = req.body.sessionKey;

    const { performanceId, priceTypeId, zoneId, quantity } = req.body;

    const payload = {
      PriceType: String(priceTypeId),
      PerformanceId: Number(performanceId),
      NumberOfSeats: Number(quantity),
      ZoneId: Number(zoneId)
    };

    const result = await cartClient.post(`/Web/Cart/${req.body.sessionKey}/Tickets`, payload);

    res.json({ success: true, result });

  } catch (err) {
    console.log("ADD TO CART ERROR:", err.response?.data || err.message);
    res.status(500).json(err.response?.data || err.message);
  }
});


// app.post("/api/cart/add", async (req, res) => {
//   try {
//     await client.ensureSession();

//     const { performanceId, priceTypeId, zoneId, quantity } = req.body;

//     const payload = {
//       PerformanceId: Number(performanceId),
//       PriceTypeId: Number(priceTypeId),
//       ZoneId: Number(zoneId),
//       Quantity: Number(quantity)
//     };

//     const response = await client.post(
//       `/Web/Cart/${client.sessionKey}/AddTickets`,
//       payload
//     );

//     res.json(response);
//   } catch (err) {
//     console.log("ADD TO CART ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });



// app.get("/api/cart/:sessionKey", async (req, res) => {
//   try {
//     const cart = await client.get(`/Web/Cart/${req.params.sessionKey}`);
//     console.log("CART DETAILS:", cart);
//     res.json(cart);
//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

app.get("/api/cart/:sessionKey", async (req, res) => {
  try {
    const cartClient = createCartClient();
    cartClient.sessionKey = req.params.sessionKey;
    cartClient.api.defaults.headers["sessionKey"] = req.params.sessionKey;

    const cart = await cartClient.get(`/Web/Cart/${req.params.sessionKey}`);

    res.json(cart);
  } catch (err) {
    console.log("GET CART ERROR:", err.response?.data || err.message);
    res.status(500).json(err.response?.data || err.message);
  }
});




// app.post("/api/cart/add", async (req, res) => {
//   try {
//     await client.ensureSession();

//     const { performanceId, priceTypeId, zoneId, quantity } = req.body;
// console.log("ADD TO CART REQ BODY:", req.body);
//     const payload = {
//       Items: [
//         {
//           PerformanceId: Number(performanceId),
//           PriceTypeId: Number(priceTypeId),
//           ZoneId: Number(zoneId),
//           Quantity: Number(quantity),
//           AppliedMembershipId: 0
//         }
//       ],
//       ModeOfSaleId: 4
//     };

//     // FIRST ADD automatically CREATES or UPDATES cart
//     const response = await client.post("/TXN/Cart", payload);

//     res.json({
//       cartId: response.CartId,
//       ...response
//     });

//   } catch (err) {
//     console.log("ADD TO CART ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });


// app.get("/api/cart/:id", async (req, res) => {
//   try {
//     await client.ensureSession();
//     const cart = await client.get(`/TXN/Cart/${req.params.id}`);
//     res.json(cart);
//   } catch (err) {
//     console.log("GET CART ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });





app.get("/debug/find", async (req, res) => {
  try {
    await client.ensureSession();

    const results = await client.get("/CRM/Constituents", {
      emailAddress: req.query.email
    });

    res.json(results);
  } catch (err) {
    res.status(500).json(err.response?.data || err.message);
  }
});


/* =======================
  START SERVER
======================= */

app.listen(3000, () => {
  console.log("Server running on http://localhost:3000");
});











// import express from "express";
// import cors from "cors";
// import dotenv from "dotenv";
// import TessituraClient from "./tessituraClient.js";
// import jwt from "jsonwebtoken";


// dotenv.config();
// const app = express();

// // app.use(cors());
// app.use(
//   cors({
//     origin: "*",
//     methods: "GET,POST,PUT,DELETE",
//     allowedHeaders: "Content-Type, Authorization",
//   })
// );

// app.use(express.json());

// // init tessitura client
// const client = new TessituraClient();

// // ========= ROUTES =============


// app.post("/api/auth/register", async (req, res) => {
//   try {
//     const { firstName, lastName, email, password } = req.body;

//     await client.ensureSession();
//     console.log("Registering user:", email);

//     const regBody = {
//       PrimaryAddress: {
//         City: "Dallas",                 // OR from form
//         PostalCode: "75230",
//         StateId: "TX",
//         Street1: "11700 Preston Road, Ste 660",
//         Street2: "PMB 214",
//         CountryId: 1
//       },

//       ConstituentTypeId: 1,

//       PrimaryElectronicAddress: {
//         Address: email
//       },

//       FirstName: firstName,
//       LastName: lastName,

//       OriginalSourceId: 4,

//       WebLogin: {
//         Login: email,
//         LoginTypeId: 1,
//         Password: password
//       }
//     };

//     const result = await client.post(
//       `/Web/Registration/${client.sessionKey}/Register`,
//       regBody
//     );
// console.log("Registration successful for user:", email);
//     return res.json({
//       success: true,
//       data: result
//     });

//   } catch (err) {
//     console.error("REGISTER ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });



// app.post("/api/auth/login", async (req, res) => {
//   try {
//     const { email, password } = req.body;

//     await client.ensureSession();

//     const loginBody = {
//       Login: email,
//       Password: password
//     };

//     const response = await client.post(
//       `/Web/Session/${client.sessionKey}/Login`,
//       loginBody
//     );

//     if (response?.CustomerId) {
//       const token = jwt.sign(
//         {
//           constituentId: response.CustomerId,
//           email
//         },
//         "SECRET_KEY",
//         { expiresIn: "7d" }
//       );

//       return res.json({
//         success: true,
//         token,
//         user: {
//           id: response.CustomerId,
//           email
//         }
//       });
//     }

//     res.status(401).json({ success: false, msg: "Invalid login" });
//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });





// app.get("/api/performances", async (req, res) => {
//   try {
//     await client.ensureSession();

//     // 1. Fetch ALL active seasons (not needed but harmless)
//     const seasonSummary = await client.get("/ReferenceData/Seasons/Summary");
//     const activeSeasonIds = "116,115,114,113,112,111,110,109,108,107,106,105,104,103,102,101,100,99"; // hardcoded for now
//     // const activeSeasonIds = seasonSummary
//     //   .filter(s => s.Inactive === false)
//     //   .map(s => s.Id)
//     //   .join(",");

//     // 2. Fetch ALL performances across all active seasons
//     const performances = await client.get("/TXN/Performances", {
//       seasonIds: activeSeasonIds
//     });

//     const today = new Date();

//     // 3. Filter EXACTLY like TNEW
//     const filtered = performances.filter(p => {
//       const start = new Date(p.PublishWebApiStartDate);
//       const end = new Date(p.PublishWebApiEndDate);

//       const isPublished = start <= today && today <= end;
//       const isOnSale = p.Status?.Description === "On Sale";
//       const hasValidDate = !!p.Date;

//       return isPublished && isOnSale && hasValidDate;
//     });

//     // 4. Format data like before
//     const wrapped = filtered.map((p) => ({
//       performanceId: p.Id,
//       perf: p,
//     }));

//     console.log(wrapped)
//     res.json(wrapped);

//   } catch (err) {
//     console.error("PERFORMANCES ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });


// const possible = [
//   "/TXN/Events",
//   "/TXN/Events/Summary",
//   "/TXN/Events/Expanded",
//   "/TXN/Productions",
//   "/TXN/Productions/Summary",
//   "/TXN/SeasonalEvents",
//   "/TXN/SeasonalEvents/Summary",
//   "/TXN/EventSeries",
//   "/TXN/Packages",
//   "/TXN/Web/Events",
//   "/Web/Events"
// ];

// app.get("/api/debug/events", async (req, res) => {
//   await client.ensureSession();

//   const results = {};

//   for (const ep of possible) {
//     try {
//       const data = await client.get(ep, { modeOfSaleId: 4 });
//       results[ep] = {
//         ok: true,
//         count: Array.isArray(data) ? data.length : "OBJECT"
//       };
//     } catch (err) {
//       results[ep] = {
//         ok: false,
//         error: err.response?.status || err.message
//       };
//     }
//   }
//   res.json(results);
// });


// app.get("/api/shows", async (req, res) => {
//   try {
//     await client.ensureSession();

//     const seasons = await client.get("/ReferenceData/Seasons/Summary");

//     const activeSeasonIds = seasons
//       .filter(s => s.Id !== 0)
//       .map(s => s.Id)
//       .join(",");

//     console.log("Active seasons:", activeSeasonIds);

//     const performances = await client.get("/TXN/Performances", {
//       seasonIds: activeSeasonIds
//     });

//     console.log("Total performances:", performances.length);

//     const grouped = {};

//     performances.forEach(p => {
//       const eventName =
//         p.Event?.Description ||
//         p.Description ||
//         p.Subtitle ||
//         "Untitled Event";

//       if (!grouped[eventName]) {
//         grouped[eventName] = {
//           eventName,
//           performances: []
//         };
//       }

//       grouped[eventName].performances.push(p);
//     });

//     res.json(Object.values(grouped));

//   } catch (err) {
//     console.error(err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });


// // GET single performance details
// app.get("/api/performances/:id", async (req, res) => {
//   try {
//     const id = req.params.id;
//     await client.ensureSession();

//     const perf = await client.get(`/TXN/Performances`, {
//       performanceIds: id,
//     });

//     res.json(perf[0] || perf);
//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

// // GET prices
// app.get("/api/performances/:id/prices", async (req, res) => {
//   try {
//     await client.ensureSession();
//     const MOS = 3;

//     const prices = await client.get("/TXN/Performances/Prices", {
//       performanceIds: req.params.id,
//       modeOfSaleId: MOS,
//     });

//     res.json(prices);
//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

// // GET zone availability
// app.get("/api/performances/:id/availability", async (req, res) => {
//   try {
//     await client.ensureSession();
//     const MOS = 3;

//     const zones = await client.get(
//       "/TXN/Performances/ZoneAvailabilities",
//       {
//         performanceIds: req.params.id,
//         modeOfSaleId: MOS,
//       }
//     );

//     res.json(zones);
//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

// // GET seat map
// app.get("/api/performances/:id/seats", async (req, res) => {
//   try {
//     await client.ensureSession();
//     const MOS = 3;

//     const seats = await client.get(
//       `/TXN/Performances/${req.params.id}/Seats`,
//       {
//         modeOfSaleId: MOS,
//         constituentId: 0,
//       }
//     );

//     res.json(seats);
//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

// // GET full details (all combined)
// app.get("/api/performances/:id/full", async (req, res) => {
//   try {
//     const id = req.params.id;

//     // MUST pass together
//     const MOS = 3;
//     const CID = 1006; // TRY THIS FIRST — if error, try another

//     console.log("Fetching full details for performance:", id);

//     await client.ensureSession();

//     // PERFORMANCE
//     const perf = await client.get("/TXN/Performances", {
//       performanceIds: id,
//       modeOfSaleId: MOS,
//       constituentId: CID
//     });

//     // PRICES
//     const prices = await client.get("/TXN/Performances/Prices", {
//       performanceIds: id,
//       modeOfSaleId: MOS,
//       constituentId: CID
//     });

//     // ZONE AVAILABILITY
//     const zones = await client.get(
//       "/TXN/Performances/ZoneAvailabilities",
//       {
//         performanceIds: id,
//         modeOfSaleId: MOS,
//         constituentId: CID
//       }
//     );

//     // SEATS
//     const seats = await client.get(`/TXN/Performances/${id}/Seats`, {
//       modeOfSaleId: MOS,
//       constituentId: CID
//     });

//     res.json({
//       performance: perf[0] || perf,
//       prices,
//       zoneAvailability: zones,
//       seats,
//     });

//   } catch (err) {
//     console.log("FULL DETAILS ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });


// // ========= START SERVER =============
// app.listen(3000, () => {
//   console.log("Server running on http://localhost:3000");
// });