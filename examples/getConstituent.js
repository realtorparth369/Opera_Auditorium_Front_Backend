import TessituraClient from "../tessituraClient.js";

const client = new TessituraClient();

const run = async () => {
  const id = 12345;
  const data = await client.get(`/CRM/Constituents/${id}`);
  console.log(data);
};

run();
