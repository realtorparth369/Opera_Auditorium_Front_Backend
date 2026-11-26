import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";
import {
  listResources,
  getLiveResource,
  syncResource,
  syncAllResources,
  listDatabaseResource,
  getDatabaseRecord,
  updateDatabaseRecord,
} from "../controllers/tessituraDataController.js";

const router = express.Router();

router.use(authMiddleware);
router.get("/resources", listResources);
router.get("/live/:resource", getLiveResource);
router.post("/sync-all", syncAllResources);
router.post("/sync/:resource", syncResource);
router.get("/db/:resource", listDatabaseResource);
router.get("/db/:resource/:externalId", getDatabaseRecord);
router.put("/db/:resource/:externalId", updateDatabaseRecord);

export default router;
