import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import TessituraClient from "./tessituraClient.js";
import jwt from "jsonwebtoken";


dotenv.config();
const app = express();

app.use(cors());
app.use(express.json());

// init tessitura client
const client = new TessituraClient();

// ========= ROUTES =============


app.post("/api/auth/register", async (req, res) => {
  try {
    const { firstName, lastName, email, password } = req.body;

    await client.ensureSession();
    console.log("Registering user:", email);

    const regBody = {
      PrimaryAddress: {
        City: "Dallas",                 // OR from form
        PostalCode: "75230",
        StateId: "TX",
        Street1: "11700 Preston Road, Ste 660",
        Street2: "PMB 214",
        CountryId: 1
      },

      ConstituentTypeId: 1,

      PrimaryElectronicAddress: {
        Address: email
      },

      FirstName: firstName,
      LastName: lastName,

      OriginalSourceId: 4,

      WebLogin: {
        Login: email,
        LoginTypeId: 1,
        Password: password
      }
    };

    const result = await client.post(
      `/Web/Registration/${client.sessionKey}/Register`,
      regBody
    );

    return res.json({
      success: true,
      data: result
    });

  } catch (err) {
    console.error("REGISTER ERROR:", err.response?.data || err.message);
    res.status(500).json(err.response?.data || err.message);
  }
});



app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    await client.ensureSession();

    const loginBody = {
      Login: email,
      Password: password
    };

    const response = await client.post(
      `/Web/Session/${client.sessionKey}/Login`,
      loginBody
    );

    if (response?.CustomerId) {
      const token = jwt.sign(
        {
          constituentId: response.CustomerId,
          email
        },
        "SECRET_KEY",
        { expiresIn: "7d" }
      );

      return res.json({
        success: true,
        token,
        user: {
          id: response.CustomerId,
          email
        }
      });
    }

    res.status(401).json({ success: false, msg: "Invalid login" });
  } catch (err) {
    res.status(500).json(err.response?.data || err.message);
  }
});


app.get("/api/performances", async (req, res) => {
  try {
    await client.ensureSession();

    // 1. Fetch ALL active seasons (not needed but harmless)
    const seasonSummary = await client.get("/ReferenceData/Seasons/Summary");
    const activeSeasonIds = "116,115,114,113,112,111,110,109,108,107,106,105,104,103,102,101,100,99"; // hardcoded for now
    // const activeSeasonIds = seasonSummary
    //   .filter(s => s.Inactive === false)
    //   .map(s => s.Id)
    //   .join(",");

    // 2. Fetch ALL performances across all active seasons
    const performances = await client.get("/TXN/Performances", {
      seasonIds: activeSeasonIds
    });

    const today = new Date();

    // 3. Filter EXACTLY like TNEW
    const filtered = performances.filter(p => {
      const start = new Date(p.PublishWebApiStartDate);
      const end   = new Date(p.PublishWebApiEndDate);

      const isPublished = start <= today && today <= end;
      const isOnSale = p.Status?.Description === "On Sale";
      const hasValidDate = !!p.Date;

      return isPublished && isOnSale && hasValidDate;
    });

    // 4. Format data like before
    const wrapped = filtered.map((p) => ({
      performanceId: p.Id,
      perf: p,
    }));

    console.log(wrapped)
    res.json(wrapped);

  } catch (err) {
    console.error("PERFORMANCES ERROR:", err.response?.data || err.message);
    res.status(500).json(err.response?.data || err.message);
  }
});



app.get("/api/performances", async (req, res) => {
  try {
    await client.ensureSession();

    // 1. Get all ACTIVE seasons
    const allSeasons = await client.get("/ReferenceData/Seasons/Summary");
    const activeSeasonIds = allSeasons
      .filter(s => s.Inactive === false)
      .map(s => s.Id)
      .join(",");

    // 2. Fetch ALL performances across active seasons
    const performances = await client.get("/TXN/Performances", {
      seasonIds: activeSeasonIds
    });

    const today = new Date();

    // 3. Filter exactly like TNEW
    const filtered = performances.filter(p => {
      const publishStart = new Date(p.PublishWebApiStartDate);
      const publishEnd   = new Date(p.PublishWebApiEndDate);
      const perfDate     = new Date(p.Date);

      const isPublished =
        publishStart <= today && today <= publishEnd;

      // TNEW uses WebAvailabilityStatus NOT Status.Description
      const availability = p.WebAvailabilityStatus?.Id || 0;
      const validAvail = [1, 2, 3]; // Available, Limited, Sold Out

      const isUpcoming =
        perfDate >= today.setHours(0,0,0,0);

      return isPublished && validAvail.includes(availability) && isUpcoming;
    });

    // 4. Wrap into response format you use
    const wrapped = filtered.map(p => ({
      performanceId: p.Id,
      perf: p
    }));

    res.json(wrapped);

  } catch (err) {
    console.error("PERFORMANCES ERROR:", err.response?.data || err.message);
    res.status(500).json(err.response?.data || err.message);
  }
});




// app.get("/api/shows", async (req, res) => {
//   try {
//     await client.ensureSession();

//     // 1) Get events TNEW uses
//     const events = await client.get("/TXN/Events", {
//       modeOfSaleId: 3
//     });

//     // 2) Filter same as TNEW:
//     // - WebVisible = true
//     // - SaleVisible = true
//     const filteredEvents = events.filter(e =>
//       e.WebVisible === true &&
//       e.SaleVisible === true
//     );

//     // 3) For each event load its performances
//     const results = [];

//     for (const event of filteredEvents) {
//       const perfs = await client.get(`/TXN/Events/${event.Id}/Performances`, {
//         modeOfSaleId: 3
//       });

//       results.push({
//         eventId: event.Id,
//         eventName: event.Description,
//         seasonId: event.SeasonId,
//         startDate: event.StartDate,
//         endDate: event.EndDate,
//         description: event.LongDescription,
//         performances: perfs.map(p => ({
//           id: p.Id,
//           date: p.Date,
//           time: p.Time,
//           subtitle: p.Subtitle,
//           venue: p.Venue?.Description
//         }))
//       });
//     }

//     // 4) Sort events by start date
//     results.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));

//     res.json(results);

//   } catch (err) {
//     console.error(err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });





const possible = [
  "/TXN/Events",
  "/TXN/Events/Summary",
  "/TXN/Events/Expanded",
  "/TXN/Productions",
  "/TXN/Productions/Summary",
  "/TXN/SeasonalEvents",
  "/TXN/SeasonalEvents/Summary",
  "/TXN/EventSeries",
  "/TXN/Packages",
  "/TXN/Web/Events",
  "/Web/Events"
];

app.get("/api/debug/events", async (req, res) => {
  await client.ensureSession();

  const results = {};

  for (const ep of possible) {
    try {
      const data = await client.get(ep, { modeOfSaleId: 4 });
      results[ep] = {
        ok: true,
        count: Array.isArray(data) ? data.length : "OBJECT"
      };
    } catch (err) {
      results[ep] = {
        ok: false,
        error: err.response?.status || err.message
      };
    }
  }

  res.json(results);
});




app.get("/api/shows", async (req, res) => {
  try {
    await client.ensureSession();

    const seasons = await client.get("/ReferenceData/Seasons/Summary");

    const activeSeasonIds = seasons
      .filter(s => s.Id !== 0) 
      .map(s => s.Id)
      .join(",");

    console.log("Active seasons:", activeSeasonIds);

    const performances = await client.get("/TXN/Performances", {
      seasonIds: activeSeasonIds
    });

    console.log("Total performances:", performances.length);

    const grouped = {};

    performances.forEach(p => {
      const eventName =
        p.Event?.Description ||
        p.Description ||
        p.Subtitle ||
        "Untitled Event";

      if (!grouped[eventName]) {
        grouped[eventName] = {
          eventName,
          performances: []
        };
      }

      grouped[eventName].performances.push(p);
    });

    res.json(Object.values(grouped));

  } catch (err) {
    console.error(err.response?.data || err.message);
    res.status(500).json(err.response?.data || err.message);
  }
});



// app.get("/api/shows", async (req, res) => {
//   try {
//     await client.ensureSession();

//     // 1. GET all seasons
//     const seasons = await client.get("/ReferenceData/Seasons/Summary");

//     // Only Active Seasons
//     const activeSeasonIds = seasons
//       .filter(s => s.Inactive === false)
//       .map(s => s.Id)
//       .join(",");

//     if (!activeSeasonIds) {
//       return res.json([]);
//     }

//     // 2. Get ALL performances for ALL active seasons
//     const performances = await client.get("/TXN/Performances", {
//       seasonIds: activeSeasonIds,
//       modeOfSaleId: 3
//     });

//     // 3. TNEW-style filtering
//     const filtered = performances.filter(p => {
//       return (
//         p.Date &&                             // performance has date
//         p.Visible !== false &&                // MUST be visible
//         p.Event?.Description                  // has event
//       );
//     });

//     // 4. Group by EVENT like TNEW
//     const grouped = {};
//     filtered.forEach(p => {
//       const eventName = p.Event.Description;

//       if (!grouped[eventName]) {
//         grouped[eventName] = {
//           eventName,
//           eventId: p.Event.Id,
//           longDescription: p.Event.LongDescription,
//           shortDescription: p.Event.ShortDescription,
//           season: p.Season?.Description,
//           startDate: p.Event.StartDate,
//           endDate: p.Event.EndDate,
//           performances: []
//         };
//       }

//       grouped[eventName].performances.push({
//         id: p.Id,
//         date: p.Date,
//         subtitle: p.Subtitle,
//         venue: p.Venue?.Description,
//         time: p.Time,
//         status: p.Status?.Description
//       });
//     });

//     // 5. Sort by Event Start Date
//     const result = Object.values(grouped).sort(
//       (a, b) => new Date(a.startDate) - new Date(b.startDate)
//     );
// console.log(result)
//     res.json(result);

//   } catch (err) {
//     console.error(err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });




// app.get("/api/shows", async (req, res) => {
//   try {
//     await client.ensureSession();

//     const seasonIds = "111,110,109,108,107,106,105,104,103,102,101,100,99";

//     const performances = await client.get("/TXN/Performances", { seasonIds });

//     const today = new Date();
//     const filtered = performances.filter(p => {
//       const start = new Date(p.PublishWebApiStartDate);
//       const end = new Date(p.PublishWebApiEndDate);

//       return (
//         start <= today &&
//         today <= end &&
//         p.Status?.Description === "On Sale" &&
//         !!p.Date
//       );
//     });

//     // GROUP BY EVENT
//     const grouped = {};
//     filtered.forEach(p => {
//       const eventName = p.Event?.Description || p.Description || "Untitled";

//       if (!grouped[eventName]) {
//         grouped[eventName] = {
//           eventName,
//           longDescription: p.Event?.LongDescription,
//           performances: []
//         };
//       }

//       grouped[eventName].performances.push({
//         id: p.Id,
//         date: p.Date,
//         time: p.Time,
//         subtitle: p.Subtitle,
//       });
//     });

//     res.json(Object.values(grouped));

//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });




// GET single performance details
app.get("/api/performances/:id", async (req, res) => {
    try {
        const id = req.params.id;
        await client.ensureSession();

        const perf = await client.get(`/TXN/Performances`, {
            performanceIds: id,
        });

        res.json(perf[0] || perf);
    } catch (err) {
        res.status(500).json(err.response?.data || err.message);
    }
});

// GET prices
app.get("/api/performances/:id/prices", async (req, res) => {
    try {
        await client.ensureSession();
        const MOS = 3;

        const prices = await client.get("/TXN/Performances/Prices", {
            performanceIds: req.params.id,
            modeOfSaleId: MOS,
        });

        res.json(prices);
    } catch (err) {
        res.status(500).json(err.response?.data || err.message);
    }
});

// GET zone availability
app.get("/api/performances/:id/availability", async (req, res) => {
    try {
        await client.ensureSession();
        const MOS = 3;

        const zones = await client.get(
            "/TXN/Performances/ZoneAvailabilities",
            {
                performanceIds: req.params.id,
                modeOfSaleId: MOS,
            }
        );

        res.json(zones);
    } catch (err) {
        res.status(500).json(err.response?.data || err.message);
    }
});

// GET seat map
app.get("/api/performances/:id/seats", async (req, res) => {
    try {
        await client.ensureSession();
        const MOS = 3;

        const seats = await client.get(
            `/TXN/Performances/${req.params.id}/Seats`,
            {
                modeOfSaleId: MOS,
                constituentId: 0,
            }
        );

        res.json(seats);
    } catch (err) {
        res.status(500).json(err.response?.data || err.message);
    }
});

// GET full details (all combined)
// GET full details (all combined)
app.get("/api/performances/:id/full", async (req, res) => {
    try {
        const id = req.params.id;

        // MUST pass together
        const MOS = 3;
        const CID = 1006; // TRY THIS FIRST — if error, try another

        console.log("Fetching full details for performance:", id);

        await client.ensureSession();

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

        // SEATS
        const seats = await client.get(`/TXN/Performances/${id}/Seats`, {
            modeOfSaleId: MOS,
            constituentId: CID
        });

        res.json({
            performance: perf[0] || perf,
            prices,
            zoneAvailability: zones,
            seats,
        });

    } catch (err) {
        console.log("FULL DETAILS ERROR:", err.response?.data || err.message);
        res.status(500).json(err.response?.data || err.message);
    }
});





// app.get("/api/performances/:id/full", async (req, res) => {
//     try {
//         const id = req.params.id;
//         const MOS = 3;
//         console.log("Fetching full details for performance ID:", id);

//         await client.ensureSession();

//         const perf = await client.get("/TXN/Performances", {
//             performanceIds: id,
//         });

//         const prices = await client.get("/TXN/Performances/Prices", {
//             performanceIds: id,
//             modeOfSaleId: MOS,
//         });

//         const zones = await client.get(
//             "/TXN/Performances/ZoneAvailabilities",
//             {
//                 performanceIds: id,
//                 modeOfSaleId: MOS,
//             }
//         );

//         const seats = await client.get(`/TXN/Performances/${id}/Seats`, {
//             modeOfSaleId: MOS,
//             constituentId: 0,
//         });

//         res.json({
//             performance: perf[0] || perf,
//             prices,
//             zoneAvailability: zones,
//             seats,
//         });
//     } catch (err) {
//         res.status(500).json(err.response?.data || err.message);
//     }
// });

// ========= START SERVER =============
app.listen(3000, () => {
    console.log("Server running on http://localhost:3000");
});





















// REGISTER USER

// helper to probe multiple endpoints and return first valid array
// async function probeList(endpoints = []) {
//   for (const ep of endpoints) {
//     try {
//       const result = await client.get(ep);
//       if (result && Array.isArray(result) && result.length > 0) {
//         return result;
//       }
//     } catch (e) {
//       // ignore and try next
//       // console.warn("probeList failed for", ep, e?.response?.data || e.message);
//     }
//   }
//   return null;
// }

// // new register route
// app.post("/api/auth/register", async (req, res) => {
//   try {
//     const { firstName, lastName, email, password } = req.body;
//     if (!firstName || !lastName || !email || !password) {
//       return res.status(400).json({ error: "Missing required fields" });
//     }

//     // make sure session exists and headers (Basic + Cookie) are set by TessituraClient
//     await client.ensureSession();

//     // 1) Find a valid SourceId
//     const sourceList = await probeList([
//       "/CRM/Constituents/Sources",
//       "/SYS/Sources",
//       "/CRM/Sources", // some tenants use other paths
//     ]);

//     let sourceId = null;
//     if (sourceList) {
//       // choose first active or first item
//       const active = sourceList.find((s) => (s.Inactive === false) || (s.Inactive === "false") || (s.Active === true));
//       sourceId = active ? active.Id : sourceList[0].Id;
//     }

//     // 2) Find a valid EmarketIndicatorId
//     const emarketList = await probeList([
//       "/CRM/Constituents/EmarketIndicators",
//       "/SYS/EmarketIndicators",
//       "/SYS/Indicators", // fallback
//     ]);

//     let emarketId = null;
//     if (emarketList) {
//       const activeE = emarketList.find((e) => (e.Inactive === false) || (e.Inactive === "false") || (e.Active === true));
//       emarketId = activeE ? activeE.Id : emarketList[0].Id;
//     }

//     // 3) If either is null, you can either return an error (explicit),
//     // or attempt a safe default (not recommended unless you know tenant).
//     if (!sourceId) {
//       return res.status(400).json({
//         error: "No valid SourceId found in Tessitura. Please run GET /CRM/Constituents/Sources in Postman to confirm.",
//       });
//     }
//     if (!emarketId) {
//       // some tenants accept omitting EmarketIndicator; if you want strict, return error:
//       return res.status(400).json({
//         error: "No valid EmarketIndicator found in Tessitura. Please run GET /CRM/Constituents/EmarketIndicators in Postman to confirm.",
//       });
//     }

//     // 4) Build registration body using discovered IDs
//     const regBody = {
//       PrimaryAddress: {
//         AddressTypeId: 1,
//         City: "Unknown",
//         PostalCode: "00000",
//         StateId: "",
//         Street1: "Unknown",
//         Street2: "",
//         CountryId: 1,
//       },
//       Affiliates: [],
//       ConstituentTypeId: 1,
//       PrimaryElectronicAddress: {
//         Address: email,
//         ElectronicAddressTypeId: 1,
//         AllowHtmlFormat: true,
//         AllowMarketing: true,
//       },
//       EmarketIndicatorId: emarketId,
//       FirstName: firstName,
//       Gender: null,
//       LastName: lastName,
//       MailIndicatorId: 1,
//       MiddleName: "",
//       NameStatusId: 1,
//       OriginalSourceId: sourceId,
//       PhoneIndicatorId: 1,
//       Phones: [],
//       PrefixId: 1,
//       Salutation: null,
//       SortName: "",
//       SuffixId: 1,
//       WebLogin: {
//         Login: email,
//         LoginTypeId: 1,
//         Password: password,
//       },
//       SourceId: sourceId,
//     };

//     // 5) register via Tessitura
//     const result = await client.post(`/Web/Registration/${client.sessionKey}/Register`, regBody);

//     // return created resource to client
//     return res.json({ success: true, data: result });
//   } catch (err) {
//     console.error("REGISTER ERROR:", err.response?.data || err.message);
//     return res.status(500).json(err.response?.data || err.message);
//   }
// });






// app.post("/api/auth/register", async (req, res) => {
//   try {
//     const { firstName, lastName, email, password } = req.body;

//     await client.ensureSession();

//     const regBody = {
//       PrimaryAddress: {
//         AddressTypeId: 1,
//         City: "Unknown",
//         PostalCode: "00000",
//         StateId: "",
//         Street1: "Unknown",
//         Street2: "",
//         CountryId: 1
//       },
//       Affiliates: [],
//       ConstituentTypeId: 1,
//       PrimaryElectronicAddress: {
//         Address: email,
//         ElectronicAddressTypeId: 1,
//         AllowHtmlFormat: true,
//         AllowMarketing: true
//       },
//       EmarketIndicatorId: 1,
//       FirstName: firstName,
//       Gender: null,
//       LastName: lastName,
//       MailIndicatorId: 1,
//       MiddleName: "",
//       NameStatusId: 1,
//       OriginalSourceId: 4,
//       PhoneIndicatorId: 1,
//       Phones: [],
//       PrefixId: 1,
//       Salutation: null,
//       SortName: "",
//       SuffixId: 1,
//       WebLogin: {
//         Login: email,
//         LoginTypeId: 1,
//         Password: password
//       },
//       SourceId: 9350
//     };

//     const result = await client.post(
//       `/Web/Registration/${client.sessionKey}/Register`,
//       regBody
//     );

//     res.json({ success: true, data: result });

//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });














// GET all performances (filtered by season)
// app.get("/api/performances", async (req, res) => {
//     try {
//         console.log("hhhheeyyy")
//         // const seasonId = 69; // default season
//         const seasonId = 111; // default season
//         // const seasonId = 1959; // default season
//         await client.ensureSession();

//         const performances = await client.get("/TXN/Performances", {
//             seasonIds: seasonId,
//         });

//         // res.json(performances);
//         const wrapped = performances.map((p) => ({
//             performanceId: p.Id || p.PerformanceId,
//             perf: p,
//         }));
//         console.log("wrapped:", wrapped);
//         res.json(wrapped);

//     } catch (err) {
//         res.status(500).json(err.response?.data || err.message);
//     }
// });

// app.get("/api/performances", async (req, res) => {
//   try {
//     await client.ensureSession();

//     // 1. Fetch season summary
//     const seasonSummary = await client.get("/ReferenceData/Seasons/Summary");

//     // 2. Select only active seasons (Inactive: false)
//     const activeSeasons = seasonSummary
//       .filter(s => s.Inactive === false)
//       .map(s => s.Id);

//     if (activeSeasons.length === 0) {
//       return res.status(404).json({ error: "No active seasons found" });
//     }

//     // Convert into comma-separated string for Tessitura
//     const seasonIds = activeSeasons.join(",");

//     console.log("Fetching performances for seasons:", seasonIds);

//     // 3. Fetch all performances for all active seasons
//     const performances = await client.get("/TXN/Performances", {
//       seasonIds
//     });

//     // 4. Wrap results (your original format)
//     const wrapped = performances.map((p) => ({
//       performanceId: p.Id || p.PerformanceId,
//       perf: p,
//     }));

//     res.json(wrapped);

//   } catch (err) {
//     console.error("PERFORMANCES ERROR:", err.response?.data || err.message);
//     res.status(500).json(err.response?.data || err.message);
//   }
// });















// app.get("/api/performances", async (req, res) => {
//   try {
//     await client.ensureSession();

//     // Accept multiple seasons from query
//     // Example: ?seasonIds=111,110
//     let seasonIds = req.query.seasonIds;

//     // Default seasons if none provided
//     if (!seasonIds) {
//       // YOU CAN SET MULTIPLE DEFAULT SEASONS HERE
//       seasonIds = "111,110"; // 2025-2026 + 2024-2025
//     }

//     // Fetch performances
//     const performances = await client.get("/TXN/Performances", {
//       seasonIds
//     });

//     const wrapped = performances.map((p) => ({
//       performanceId: p.Id || p.PerformanceId,
//       perf: p,
//     }));

//     res.json(wrapped);

//   } catch (err) {
//     res.status(500).json(err.response?.data || err.message);
//   }
// });

