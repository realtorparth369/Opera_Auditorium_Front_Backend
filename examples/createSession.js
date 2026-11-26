import TessituraClient from "../tessituraClient.js";

const client = new TessituraClient();

const run = async () => {
  try {
    const data = await client.createSession();
    console.log("SUCCESS:", data);
  } catch (err) {
    console.error("ERROR:", err.response?.data || err.message);
  }
};

run();
