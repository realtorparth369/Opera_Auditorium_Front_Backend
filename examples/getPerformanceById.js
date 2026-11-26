import TessituraClient from "../tessituraClient.js";

const client = new TessituraClient();

const run = async () => {
  const id = 69;
  const data = await client.get(`/TXN/Performances/${id}`);
  console.log(JSON.stringify(data, null, 2));
};

run();
