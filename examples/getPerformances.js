// // examples/getPerformances.js
// import TessituraClient from "../tessituraClient.js";

// const client = new TessituraClient();

// const run = async () => {
//   try {
//     // Optionally pass query e.g. { seasonIds: '123' }
//     const perfs = await client.listPerformances();
//     console.log(JSON.stringify(perfs, null, 2));
//   } catch (err) {
//     console.error("Error fetching performances:", err.message || err);
//   }
// };

// run();



import TessituraClient from "../tessituraClient.js";

const client = new TessituraClient();

const run = async () => {
  try {
    const data = await client.get("/TXN/Performances", {
      seasonIds: 69     // <<-- change as needed
    });
    console.log(JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("ERROR:", err.response?.data || err.message);
  }
};

run();


// import TessituraClient from "../tessituraClient.js";

// const client = new TessituraClient();

// const run = async () => {
//   try {
//     const data = await client.get("/TXN/Performances/69");
//     console.log("PERFORMANCES:", JSON.stringify(data, null, 2));
//   } catch (err) {
//     console.error("ERROR:", err.response?.data || err.message);
//   }
// };

// run();
