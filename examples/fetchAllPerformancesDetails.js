// examples/fetchAllPerformancesDetails.js
import fs from "fs/promises";
import TessituraClient from "../tessituraClient.js";
import dotenv from "dotenv";
dotenv.config();

const client = new TessituraClient();

const MODE_OF_SALE_ID = process.env.MODE_OF_SALE_ID || undefined;
const CONSTITUENT_ID = process.env.CONSTITUENT_ID || undefined;

const outputFile = "performances-with-availability.json";

async function fetchAll() {
  try {
    console.log("Logging in...");
    await client.login();

    console.log("Fetching performances...");
    // Depending on your Tessitura config this may return a big list or paginated list.
    // The API supports filtering using seasonIds, etc. If you need only upcoming,
    // add appropriate query parameters to listPerformances() call.
    const performances = await client.listPerformances();

    // If the response is wrapped (e.g. { items: [...] }) try to normalize
    const perfArray = (() => {
      if (!performances) return [];
      if (Array.isArray(performances)) return performances;
      if (performances.performances) return performances.performances;
      if (performances.items) return performances.items;
      // fallback: if it's single performance object, wrap it
      if (typeof performances === "object") return [performances];
      return [];
    })();

    console.log(`Found ${perfArray.length} performance(s)`);

    const result = [];

    // We'll process sequentially to avoid overloading the Tessitura API
    for (const perf of perfArray) {
      try {
        const perfId = perf.id ?? perf.performanceId ?? perf.performanceID ?? perf.PerformanceId ?? perf.Performance_Id;
        if (!perfId) {
          console.warn("Skipping performance with no id:", perf);
          continue;
        }
        console.log(`Processing performance ${perfId} - ${perf.title ?? perf.Name ?? perf.name ?? ""}`);

        // 1) Get prices for this performance (prices endpoint supports multiple ids, but we'll query per performance)
        let prices = null;
        try {
          prices = await client.getPerformancePrices([perfId]);
        } catch (e) {
          console.warn(`Could not fetch prices for ${perfId}:`, e.message || e);
        }

        // 2) Get zone availabilities
        let zoneAvail = null;
        try {
          zoneAvail = await client.getPerformanceZoneAvailabilities([perfId], MODE_OF_SALE_ID, CONSTITUENT_ID);
        } catch (e) {
          console.warn(`Could not fetch zone availabilities for ${perfId}:`, e.message || e);
        }

        // 3) Get seats summary (shows seat counts per section/zone/screen)
        let seatsSummary = null;
        try {
          seatsSummary = await client.getSeatsSummary(perfId, {
            modeOfSaleId: MODE_OF_SALE_ID,
            constituentId: CONSTITUENT_ID
          });
        } catch (e) {
          console.warn(`Could not fetch seats summary for ${perfId}:`, e.message || e);
        }

        result.push({
          performance: perf,
          performanceId: perfId,
          prices,
          zoneAvailability: zoneAvail,
          seatsSummary
        });

        // Small delay between requests (polite)
        await new Promise((r) => setTimeout(r, 250));
      } catch (perfErr) {
        console.error("Error processing one performance:", perfErr.message || perfErr);
      }
    }

    // Write to file
    await fs.writeFile(outputFile, JSON.stringify(result, null, 2), "utf8");
    console.log(`Saved results to ${outputFile} (${result.length} entries)`);
  } catch (err) {
    console.error("Fatal error:", err.message || err);
    process.exit(1);
  }
}

fetchAll();
