import TessituraClient from "../tessituraClient.js";

const client = new TessituraClient();
const MOS = 3;  // Mode Of Sale ID from your Postman collection

const run = async () => {
  try {
    const seasonId = 69;

    console.log("Fetching performances for season:", seasonId);

    const performances = await client.get("/TXN/Performances", {
      seasonIds: seasonId
    });

    const output = [];

    for (const perf of performances) {
      const perfId =
        perf.Id ||
        perf.id ||
        perf.PerformanceId ||
        perf.performanceId ||
        perf.PerfId;

      console.log(`\n===== PERFORMANCE ${perfId} =====`);
      console.log("Title:", perf.Description || perf.Name);

      // 1) PRICES
      let prices = [];
      try {
        prices = await client.get("/TXN/Performances/Prices", {
          performanceIds: perfId,
          modeOfSaleId: MOS
        });
      } catch (e) {
        console.log("Prices error:", e.response?.data || e.message);
      }

      // 2) ZONE AVAILABILITY
      let zoneAvailability = [];
      try {
        zoneAvailability = await client.get(
          "/TXN/Performances/ZoneAvailabilities",
          { performanceIds: perfId, modeOfSaleId: MOS }
        );
      } catch (e) {
        console.log("Zone availability error:", e.response?.data || e.message);
      }

      // 3) SEATS
      let seats = [];
      try {
        seats = await client.get(`/TXN/Performances/${perfId}/Seats`, {
          modeOfSaleId: MOS,
          constituentId: 0
        });
      } catch (e) {
        console.log("Seats error:", e.response?.data || e.message);
      }

      output.push({
        performanceId: perfId,
        performance: perf,
        prices,
        zoneAvailability,
        seats
      });
    }

    console.log("\n===== FINAL OUTPUT =====\n");
    console.dir(output, { depth: null, colors: true });

  } catch (err) {
    console.error("ERROR:", err.response?.data || err.message);
  }
};

run();
