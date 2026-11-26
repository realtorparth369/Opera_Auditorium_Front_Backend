import TessituraClient from "../tessituraClient.js";

const client = new TessituraClient();

const run = async () => {
  try {
    const token = await client.authenticate();
    console.log("Authenticated token:", token.substring(0, 60) + "...");
  } catch (err) {
    console.error("Login error:", err.response?.data || err.message);
  }
};

run();
