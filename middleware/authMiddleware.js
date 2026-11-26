import jwt from "jsonwebtoken";
import User from "../models/User.js";

export default async function authMiddleware(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        msg: "Authentication required. Please log in.",
      });
    }

    const token = authHeader.slice("Bearer ".length).trim();
    const secret = process.env.JWT_SECRET;

    if (!secret) {
      console.error("JWT_SECRET is missing.");
      return res.status(500).json({ success: false, msg: "Server configuration error." });
    }

    const decoded = jwt.verify(token, secret);
    const constituentId = Number(decoded.constituentId);

    if (!Number.isSafeInteger(constituentId) || constituentId <= 0) {
      return res.status(401).json({ success: false, msg: "Invalid token." });
    }

    const user = await User.findOne({ constituentId }).select(
      "_id constituentId email firstName lastName accountStatus"
    );

    if (!user) {
      return res.status(401).json({
        success: false,
        msg: "User account is not registered in the application. Please log in again.",
      });
    }

    if (user.accountStatus !== "active") {
      return res.status(403).json({ success: false, msg: "Your account is disabled." });
    }

    req.user = {
      id: user._id,
      constituentId: user.constituentId,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
    };

    return next();
  } catch (error) {
    if (error.name === "TokenExpiredError" || error.name === "JsonWebTokenError") {
      return res.status(401).json({ success: false, msg: "Your session is invalid or expired. Please log in again." });
    }

    console.error("AUTH MIDDLEWARE ERROR:", error.message);
    return res.status(500).json({ success: false, msg: "Authentication failed." });
  }
}
