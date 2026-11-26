import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import TessituraClient from "../tessituraClient.js";
import User from "../models/User.js";

dotenv.config();

const isValidEmail = (email) =>
  typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

const safeUser = (user) => ({
  id: user._id,
  constituentId: user.constituentId,
  email: user.email,
  firstName: user.firstName || "",
  middleName: user.middleName || "",
  lastName: user.lastName || "",
  phone: user.phone || "",
  address: user.address || {},
  preferences: user.preferences || {},
  accountStatus: user.accountStatus,
});

export const login = async (req, res) => {
  try {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ success: false, msg: "Please enter a valid email and password." });
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error("JWT_SECRET is not configured.");

    const client = new TessituraClient();
    await client.ensureSession();

    const response = await client.post(`/Web/Session/${client.sessionKey}/Login`, {
      UserName: email,
      Password: password,
      LoginTypeId: 1,
    });

    const rawId = response?.LoginInfo?.ConstituentId;
    const constituentId = Number(rawId);
    if (!rawId || !Number.isSafeInteger(constituentId) || constituentId <= 0) {
      return res.status(401).json({ success: false, msg: "Invalid email or password." });
    }

    let user = await User.findOne({ constituentId });
    if (user) {
      if (user.accountStatus !== "active") {
        return res.status(403).json({ success: false, msg: "Your account is disabled. Please contact support." });
      }
      user.email = email;
      user.lastLoginAt = new Date();
      user.profileSyncedAt = new Date();
      await user.save();
    } else {
      user = await User.create({
        constituentId,
        email,
        accountStatus: "active",
        lastLoginAt: new Date(),
        profileSyncedAt: new Date(),
      });
    }

    const token = jwt.sign({ constituentId, email }, secret, { expiresIn: "7d" });

    return res.status(200).json({
      success: true,
      msg: "Login successful.",
      token,
      user: {
        ...safeUser(user),
        // Kept temporarily for compatibility with the current cart frontend.
        sessionKey: client.sessionKey,
        cookie: client.cookie || null,
      },
    });
  } catch (error) {
    // console.error("LOGIN ERROR:", error.response?.data || error.message);
    console.error("LOGIN ERROR DETAILS:", {
  status: error.response?.status ?? null,
  data: error.response?.data ?? null,
  message: error.message,
  code: error.code ?? null,
});
    const status = error.response?.status;
    if ([400, 401, 403].includes(status)) {
      return res.status(401).json({ success: false, msg: "Invalid email or password." });
    }
    return res.status(500).json({ success: false, msg: "Login failed. Please try again later." });
  }
};

export const forgotPassword = async (req, res) => {
  try {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!isValidEmail(email)) {
      return res.status(400).json({ success: false, msg: "Please enter a valid email address." });
    }

    const client = new TessituraClient();
    await client.ensureSession();
    await client.post(`/Web/Session/${client.sessionKey}/Login/SendCredentials`, {
      EmailAddress: email,
      LoginTypeId: 1,
    });

    return res.status(200).json({
      success: true,
      msg: "If the account exists, password-reset instructions will be sent.",
    });
  } catch (error) {
    console.error("FORGOT PASSWORD ERROR:", error.response?.data || error.message);
    return res.status(500).json({ success: false, msg: "Unable to process your password-reset request." });
  }
};

export const resetPassword = async (req, res) => {
  try {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

    if (!isValidEmail(email) || !token || !newPassword) {
      return res.status(400).json({ success: false, msg: "Email, reset token, and new password are required." });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, msg: "Your new password must contain at least 8 characters." });
    }

    const client = new TessituraClient();
    await client.ensureSession();
    const loginResult = await client.post(`/Web/Session/${client.sessionKey}/Login/Token`, {
      EmailAddress: email,
      ForgotLoginToken: token,
      LoginTypeId: 1,
    });

    const rawId = loginResult?.Constituent?.Id;
    if (!rawId || !Number.isSafeInteger(Number(rawId)) || Number(rawId) <= 0) {
      return res.status(400).json({ success: false, msg: "Invalid or expired password-reset token." });
    }

    await client.put(`/Web/Session/${client.sessionKey}/WebLogins`, {
      LoginName: email,
      NewLoginName: email,
      Password: "",
      NewPassword: newPassword,
      EmailAddress: email,
      NewEmailAddress: email,
      LoginTypeId: 1,
    });

    return res.status(200).json({ success: true, msg: "Password updated successfully." });
  } catch (error) {
    console.error("RESET PASSWORD ERROR:", error.response?.data || error.message);
    return res.status(500).json({ success: false, msg: "Unable to reset your password. The token may be invalid or expired." });
  }
};
