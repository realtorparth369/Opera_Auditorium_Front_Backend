import mongoose from "mongoose";

const tessituraRecordSchema = new mongoose.Schema(
  {
    resource: { type: String, required: true, trim: true, index: true },
    externalId: { type: String, required: true, trim: true },
    displayName: { type: String, default: "" },
    rawData: { type: mongoose.Schema.Types.Mixed, required: true },
    lastSyncedAt: { type: Date, default: Date.now },
  },
  { timestamps: true, minimize: false }
);

tessituraRecordSchema.index({ resource: 1, externalId: 1 }, { unique: true });

const TessituraRecord = mongoose.models.TessituraRecord || mongoose.model("TessituraRecord", tessituraRecordSchema);
export default TessituraRecord;
