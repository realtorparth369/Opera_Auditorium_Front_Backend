import TessituraClient from "../tessituraClient.js";
import TessituraRecord from "../models/TessituraRecord.js";

const MOS = Number(process.env.TESS_MODE_OF_SALE_ID || 4);
const CID = Number(process.env.TESS_CONSTITUENT_ID || 0);

const RESOURCE_FETCHERS = {
  seasons: async (client) => client.get("/ReferenceData/Seasons/Summary"),
  productions: async (client) => client.get("/TXN/Productions"),
  performances: async (client) => {
    const seasons = await client.get("/ReferenceData/Seasons/Summary");
    const seasonIds = (seasons || []).filter((s) => !s.Inactive).map((s) => s.Id).filter(Boolean).join(",");
    if (!seasonIds) return [];
    return client.get("/TXN/Performances", { seasonIds, modeOfSaleId: MOS, constituentId: CID });
  },
  prices: async (client) => {
    const performances = await RESOURCE_FETCHERS.performances(client);
    const ids = (performances || []).map((p) => p.Id).filter(Boolean).join(",");
    if (!ids) return [];
    return client.get("/TXN/Performances/Prices", {
      performanceIds: ids,
      modeOfSaleId: MOS,
      constituentId: CID,
      expandPerformancePriceType: true,
    });
  },
  zoneAvailability: async (client) => {
    const performances = await RESOURCE_FETCHERS.performances(client);
    const ids = (performances || []).map((p) => p.Id).filter(Boolean).join(",");
    if (!ids) return [];
    return client.get("/TXN/Performances/ZoneAvailabilities", {
      performanceIds: ids,
      modeOfSaleId: MOS,
      constituentId: CID,
    });
  },
  prefixes: async (client) => client.get("/ReferenceData/Prefixes"),
  suffixes: async (client) => client.get("/ReferenceData/Suffixes"),
  countries: async (client) => client.get("/ReferenceData/Countries"),
  states: async (client) => client.get("/ReferenceData/States"),
  phoneTypes: async (client) => client.get("/ReferenceData/PhoneTypes"),
};

function asArray(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.Items)) return data.Items;
  if (data && Array.isArray(data.Results)) return data.Results;
  if (data && typeof data === "object") return [data];
  return [];
}

function externalIdFor(resource, item, index) {
  const possible = [item?.Id, item?.ID, item?.PerformanceId, item?.ProductionId, item?.SeasonId, item?.Zone?.Id, item?.PriceType?.Id];
  const id = possible.find((value) => value !== undefined && value !== null && String(value).trim() !== "");
  if (id !== undefined) {
    const related = [item?.PerformanceId, item?.ZoneId, item?.PriceTypeId, item?.PriceType?.Id].filter((v) => v !== undefined && v !== null).join(":");
    return related ? `${String(id)}:${related}` : String(id);
  }
  const naturalKey = [item?.Description, item?.Name, item?.Date, item?.StartTime, item?.Price, item?.AvailableCount].filter((v) => v !== undefined && v !== null).join("|");
  return naturalKey ? `${resource}:${naturalKey}` : `${resource}:row:${index}`;
}

function displayNameFor(item) {
  return String(
    item?.Description ?? item?.Name ?? item?.Title ?? item?.Production?.Description ?? item?.Performance?.Description ?? item?.Code ?? ""
  );
}

export async function listResources(_req, res) {
  return res.json({
    success: true,
    resources: Object.keys(RESOURCE_FETCHERS).map((name) => ({ name, label: name.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()) })),
  });
}

export async function getLiveResource(req, res) {
  try {
    const resource = String(req.params.resource || "");
    const fetcher = RESOURCE_FETCHERS[resource];
    if (!fetcher) return res.status(404).json({ success: false, message: "Unknown Tessitura resource", availableResources: Object.keys(RESOURCE_FETCHERS) });

    const client = new TessituraClient();
    await client.ensureSession();
    const raw = await fetcher(client);
    const records = asArray(raw);
    return res.json({ success: true, source: "Tessitura", resource, count: records.length, records, rawResponse: raw });
  } catch (error) {
    console.error("TESSITURA LIVE DATA ERROR:", error.response?.data || error.message);
    return res.status(502).json({ success: false, message: "Could not fetch this resource from Tessitura", detail: error.response?.data || error.message });
  }
}

export async function syncResource(req, res) {
  try {
    const resource = String(req.params.resource || "");
    const fetcher = RESOURCE_FETCHERS[resource];
    if (!fetcher) return res.status(404).json({ success: false, message: "Unknown Tessitura resource", availableResources: Object.keys(RESOURCE_FETCHERS) });

    const client = new TessituraClient();
    await client.ensureSession();
    const raw = await fetcher(client);
    const records = asArray(raw);
    const now = new Date();
    let inserted = 0;
    let updated = 0;

    for (let index = 0; index < records.length; index += 1) {
      const item = records[index];
      const externalId = externalIdFor(resource, item, index);
      const existing = await TessituraRecord.exists({ resource, externalId });
      await TessituraRecord.updateOne(
        { resource, externalId },
        { $set: { displayName: displayNameFor(item), rawData: item, lastSyncedAt: now } },
        { upsert: true, runValidators: true }
      );
      if (existing) updated += 1;
      else inserted += 1;
    }

    return res.json({ success: true, resource, fetched: records.length, inserted, updated, lastSyncedAt: now });
  } catch (error) {
    console.error("TESSITURA SYNC ERROR:", error.response?.data || error.message);
    return res.status(502).json({ success: false, message: "Tessitura sync failed", detail: error.response?.data || error.message });
  }
}

export async function syncAllResources(req, res) {
  const results = [];
  for (const resource of Object.keys(RESOURCE_FETCHERS)) {
    const fetcher = RESOURCE_FETCHERS[resource];
    try {
      const client = new TessituraClient();
      await client.ensureSession();
      const raw = await fetcher(client);
      const records = asArray(raw);
      const now = new Date();
      let inserted = 0;
      let updated = 0;
      for (let index = 0; index < records.length; index += 1) {
        const item = records[index];
        const externalId = externalIdFor(resource, item, index);
        const existing = await TessituraRecord.exists({ resource, externalId });
        await TessituraRecord.updateOne({ resource, externalId }, { $set: { displayName: displayNameFor(item), rawData: item, lastSyncedAt: now } }, { upsert: true });
        existing ? updated++ : inserted++;
      }
      results.push({ resource, success: true, fetched: records.length, inserted, updated, lastSyncedAt: now });
    } catch (error) {
      console.error(`TESSITURA SYNC ${resource} ERROR:`, error.response?.data || error.message);
      results.push({ resource, success: false, message: error.response?.data || error.message });
    }
  }
  const failed = results.filter((r) => !r.success).length;
  return res.status(failed === results.length ? 502 : 200).json({ success: failed === 0, results, totalResources: results.length, failedResources: failed });
}

export async function listDatabaseResource(req, res) {
  try {
    const resource = String(req.params.resource || "");
    if (!RESOURCE_FETCHERS[resource]) return res.status(404).json({ success: false, message: "Unknown Tessitura resource" });
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const search = String(req.query.search || "").trim();
    const filter = { resource };
    if (search) filter.$or = [{ displayName: { $regex: search, $options: "i" } }, { externalId: { $regex: search, $options: "i" } }];
    const [records, total] = await Promise.all([
      TessituraRecord.find(filter).sort({ displayName: 1, externalId: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      TessituraRecord.countDocuments(filter),
    ]);
    return res.json({ success: true, source: "MongoDB", resource, records, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    console.error("TESSITURA DB LIST ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Could not read Tessitura records from MongoDB" });
  }
}

export async function getDatabaseRecord(req, res) {
  try {
    const record = await TessituraRecord.findOne({ resource: req.params.resource, externalId: req.params.externalId }).lean();
    if (!record) return res.status(404).json({ success: false, message: "Record not found in MongoDB" });
    return res.json({ success: true, record });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Could not load record" });
  }
}

export async function updateDatabaseRecord(req, res) {
  try {
    const allowed = { displayName: req.body?.displayName, rawData: req.body?.rawData };
    const update = {};
    if (typeof allowed.displayName === "string") update.displayName = allowed.displayName;
    if (allowed.rawData && typeof allowed.rawData === "object" && !Array.isArray(allowed.rawData)) update.rawData = allowed.rawData;
    if (!Object.keys(update).length) return res.status(400).json({ success: false, message: "Send displayName and/or rawData" });
    const record = await TessituraRecord.findOneAndUpdate(
      { resource: req.params.resource, externalId: req.params.externalId },
      { $set: update },
      { new: true, runValidators: true }
    ).lean();
    if (!record) return res.status(404).json({ success: false, message: "Record not found in MongoDB" });
    return res.json({ success: true, message: "MongoDB record updated. Tessitura was not changed.", record });
  } catch (error) {
    console.error("TESSITURA DB UPDATE ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Could not update MongoDB record" });
  }
}
































// import TessituraClient from "../tessituraClient.js";
// import TessituraRecord from "../models/TessituraRecord.js";

// const MOS = Number(process.env.TESS_MODE_OF_SALE_ID || 4);
// const CID = Number(process.env.TESS_CONSTITUENT_ID || 0);

// const RESOURCE_FETCHERS = {
//   seasons: async (client) => client.get("/ReferenceData/Seasons/Summary"),
//   productions: async (client) => client.get("/TXN/Productions"),
//   performances: async (client) => {
//     const seasons = await client.get("/ReferenceData/Seasons/Summary");
//     const seasonIds = (seasons || []).filter((s) => !s.Inactive).map((s) => s.Id).filter(Boolean).join(",");
//     if (!seasonIds) return [];
//     return client.get("/TXN/Performances", { seasonIds, modeOfSaleId: MOS, constituentId: CID });
//   },
//   prices: async (client) => {
//     const performances = await RESOURCE_FETCHERS.performances(client);
//     const ids = (performances || []).map((p) => p.Id).filter(Boolean).join(",");
//     if (!ids) return [];
//     return client.get("/TXN/Performances/Prices", {
//       performanceIds: ids,
//       modeOfSaleId: MOS,
//       constituentId: CID,
//       expandPerformancePriceType: true,
//     });
//   },
//   zoneAvailability: async (client) => {
//     const performances = await RESOURCE_FETCHERS.performances(client);
//     const ids = (performances || []).map((p) => p.Id).filter(Boolean).join(",");
//     if (!ids) return [];
//     return client.get("/TXN/Performances/ZoneAvailabilities", {
//       performanceIds: ids,
//       modeOfSaleId: MOS,
//       constituentId: CID,
//     });
//   },
//   prefixes: async (client) => client.get("/ReferenceData/Prefixes"),
//   suffixes: async (client) => client.get("/ReferenceData/Suffixes"),
//   countries: async (client) => client.get("/ReferenceData/Countries"),
//   states: async (client) => client.get("/ReferenceData/States"),
//   phoneTypes: async (client) => client.get("/ReferenceData/PhoneTypes"),
// };

// function asArray(data) {
//   if (Array.isArray(data)) return data;
//   if (data && Array.isArray(data.Items)) return data.Items;
//   if (data && Array.isArray(data.Results)) return data.Results;
//   if (data && typeof data === "object") return [data];
//   return [];
// }

// function externalIdFor(resource, item, index) {
//   const possible = [item?.Id, item?.ID, item?.PerformanceId, item?.ProductionId, item?.SeasonId, item?.Zone?.Id, item?.PriceType?.Id];
//   const id = possible.find((value) => value !== undefined && value !== null && String(value).trim() !== "");
//   if (id !== undefined) {
//     const related = [item?.PerformanceId, item?.ZoneId, item?.PriceTypeId, item?.PriceType?.Id].filter((v) => v !== undefined && v !== null).join(":");
//     return related ? `${String(id)}:${related}` : String(id);
//   }
//   const naturalKey = [item?.Description, item?.Name, item?.Date, item?.StartTime, item?.Price, item?.AvailableCount].filter((v) => v !== undefined && v !== null).join("|");
//   return naturalKey ? `${resource}:${naturalKey}` : `${resource}:row:${index}`;
// }

// function displayNameFor(item) {
//   return String(
//     item?.Description ?? item?.Name ?? item?.Title ?? item?.Production?.Description ?? item?.Performance?.Description ?? item?.Code ?? ""
//   );
// }

// export async function listResources(_req, res) {
//   return res.json({
//     success: true,
//     resources: Object.keys(RESOURCE_FETCHERS).map((name) => ({ name, label: name.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()) })),
//   });
// }

// export async function getLiveResource(req, res) {
//   try {
//     const resource = String(req.params.resource || "");
//     const fetcher = RESOURCE_FETCHERS[resource];
//     if (!fetcher) return res.status(404).json({ success: false, message: "Unknown Tessitura resource", availableResources: Object.keys(RESOURCE_FETCHERS) });

//     const client = new TessituraClient();
//     await client.ensureSession();
//     const raw = await fetcher(client);
//     const records = asArray(raw);
//     return res.json({ success: true, source: "Tessitura", resource, count: records.length, records, rawResponse: raw });
//   } catch (error) {
//     console.error("TESSITURA LIVE DATA ERROR:", error.response?.data || error.message);
//     return res.status(502).json({ success: false, message: "Could not fetch this resource from Tessitura", detail: error.response?.data || error.message });
//   }
// }

// export async function syncResource(req, res) {
//   try {
//     const resource = String(req.params.resource || "");
//     const fetcher = RESOURCE_FETCHERS[resource];
//     if (!fetcher) return res.status(404).json({ success: false, message: "Unknown Tessitura resource", availableResources: Object.keys(RESOURCE_FETCHERS) });

//     const client = new TessituraClient();
//     await client.ensureSession();
//     const raw = await fetcher(client);
//     const records = asArray(raw);
//     const now = new Date();
//     let inserted = 0;
//     let updated = 0;

//     for (let index = 0; index < records.length; index += 1) {
//       const item = records[index];
//       const externalId = externalIdFor(resource, item, index);
//       const existing = await TessituraRecord.exists({ resource, externalId });
//       await TessituraRecord.updateOne(
//         { resource, externalId },
//         { $set: { displayName: displayNameFor(item), rawData: item, lastSyncedAt: now } },
//         { upsert: true, runValidators: true }
//       );
//       if (existing) updated += 1;
//       else inserted += 1;
//     }

//     return res.json({ success: true, resource, fetched: records.length, inserted, updated, lastSyncedAt: now });
//   } catch (error) {
//     console.error("TESSITURA SYNC ERROR:", error.response?.data || error.message);
//     return res.status(502).json({ success: false, message: "Tessitura sync failed", detail: error.response?.data || error.message });
//   }
// }

// export async function syncAllResources(req, res) {
//   const results = [];
//   for (const resource of Object.keys(RESOURCE_FETCHERS)) {
//     const fetcher = RESOURCE_FETCHERS[resource];
//     try {
//       const client = new TessituraClient();
//       await client.ensureSession();
//       const raw = await fetcher(client);
//       const records = asArray(raw);
//       const now = new Date();
//       let inserted = 0;
//       let updated = 0;
//       for (let index = 0; index < records.length; index += 1) {
//         const item = records[index];
//         const externalId = externalIdFor(resource, item, index);
//         const existing = await TessituraRecord.exists({ resource, externalId });
//         await TessituraRecord.updateOne({ resource, externalId }, { $set: { displayName: displayNameFor(item), rawData: item, lastSyncedAt: now } }, { upsert: true });
//         existing ? updated++ : inserted++;
//       }
//       results.push({ resource, success: true, fetched: records.length, inserted, updated, lastSyncedAt: now });
//     } catch (error) {
//       console.error(`TESSITURA SYNC ${resource} ERROR:`, error.response?.data || error.message);
//       results.push({ resource, success: false, message: error.response?.data || error.message });
//     }
//   }
//   const failed = results.filter((r) => !r.success).length;
//   return res.status(failed === results.length ? 502 : 200).json({ success: failed === 0, results, totalResources: results.length, failedResources: failed });
// }

// export async function listDatabaseResource(req, res) {
//   try {
//     const resource = String(req.params.resource || "");
//     if (!RESOURCE_FETCHERS[resource]) return res.status(404).json({ success: false, message: "Unknown Tessitura resource" });
//     const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
//     const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
//     const search = String(req.query.search || "").trim();
//     const filter = { resource };
//     if (search) filter.$or = [{ displayName: { $regex: search, $options: "i" } }, { externalId: { $regex: search, $options: "i" } }];
//     const [records, total] = await Promise.all([
//       TessituraRecord.find(filter).sort({ displayName: 1, externalId: 1 }).skip((page - 1) * limit).limit(limit).lean(),
//       TessituraRecord.countDocuments(filter),
//     ]);
//     return res.json({ success: true, source: "MongoDB", resource, records, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
//   } catch (error) {
//     console.error("TESSITURA DB LIST ERROR:", error.message);
//     return res.status(500).json({ success: false, message: "Could not read Tessitura records from MongoDB" });
//   }
// }

// export async function getDatabaseRecord(req, res) {
//   try {
//     const record = await TessituraRecord.findOne({ resource: req.params.resource, externalId: req.params.externalId }).lean();
//     if (!record) return res.status(404).json({ success: false, message: "Record not found in MongoDB" });
//     return res.json({ success: true, record });
//   } catch (error) {
//     return res.status(500).json({ success: false, message: "Could not load record" });
//   }
// }

// export async function updateDatabaseRecord(req, res) {
//   try {
//     const allowed = { displayName: req.body?.displayName, rawData: req.body?.rawData };
//     const update = {};
//     if (typeof allowed.displayName === "string") update.displayName = allowed.displayName;
//     if (allowed.rawData && typeof allowed.rawData === "object" && !Array.isArray(allowed.rawData)) update.rawData = allowed.rawData;
//     if (!Object.keys(update).length) return res.status(400).json({ success: false, message: "Send displayName and/or rawData" });
//     const record = await TessituraRecord.findOneAndUpdate(
//       { resource: req.params.resource, externalId: req.params.externalId },
//       { $set: update },
//       { new: true, runValidators: true }
//     ).lean();
//     if (!record) return res.status(404).json({ success: false, message: "Record not found in MongoDB" });
//     return res.json({ success: true, message: "MongoDB record updated. Tessitura was not changed.", record });
//   } catch (error) {
//     console.error("TESSITURA DB UPDATE ERROR:", error.message);
//     return res.status(500).json({ success: false, message: "Could not update MongoDB record" });
//   }
// }
