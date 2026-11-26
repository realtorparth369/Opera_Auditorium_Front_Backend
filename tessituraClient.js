import axios from "axios";
import dotenv from "dotenv";
dotenv.config();

export default class TessituraClient {
  constructor() {
    this.sessionKey = null;
    this.cookie = null;
    const baseURL = String(process.env.TESS_BASE_URL || "").replace(/\/+$/, "");
    if (!baseURL) throw new Error("TESS_BASE_URL is required.");
    if (!process.env.TESS_BASIC_TOKEN) throw new Error("TESS_BASIC_TOKEN is required.");
    this.api = axios.create({
      baseURL,
      timeout: Number(process.env.TESS_TIMEOUT_MS || 20000),
      headers: {
        Authorization: `Basic ${process.env.TESS_BASIC_TOKEN}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/json, application/xml, text/xml",
        "User-Agent": "CalgaryOpera-MobileApp",
        Connection: "keep-alive",
      },
      validateStatus: (status) => status >= 200 && status < 500,
    });
    this.lastResponse = null;
  }


  async createSession() {
    const body = {
      IpAddress: process.env.TESS_SESSION_IP || "0.0.0.0",
      BusinessUnitId: Number(process.env.TESS_BUSINESS_UNIT_ID || 1),
      Organization: process.env.TESS_ORGANIZATION || "impresario",
    };

    const res = await this.api.post("/Web/Session", body);
    this.lastResponse = res;

    if (res.status >= 400 || !res?.data?.SessionKey) {
      const err = new Error(
        `Failed to create Tessitura session (HTTP ${res.status}).`
      );
      err.response = res;
      err.detail = res.data || null;
      throw err;
    }

    this.sessionKey = String(res.data.SessionKey);

    const setCookie = res.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie)
      ? setCookie[0]
      : setCookie;

    this.cookie = cookieHeader
      ? cookieHeader.split(";")[0].trim()
      : null;

    this.api.defaults.headers["sessionKey"] = this.sessionKey;

    if (this.cookie) {
      this.api.defaults.headers.Cookie = this.cookie;
    }

    return this.sessionKey;
  }


  async ensureSession() {
    if (!this.sessionKey) await this.createSession();
    return this.sessionKey;
  }

  async request(method, path, data, config = {}) {
    await this.ensureSession();
    const res = await this.api.request({ method, url: path, data, ...config });
    this.lastResponse = res;
    if (res.status >= 400) {
      const err = new Error(`${method.toUpperCase()} ${path} returned HTTP ${res.status}.`);
      err.response = res;
      throw err;
    }
    return res.data;
  }

  async get(path, params = {}) { return this.request("get", path, undefined, { params }); }
  async post(path, body = {}) { return this.request("post", path, body); }
  async put(path, body = {}) { return this.request("put", path, body); }
  async delete(path) { return this.request("delete", path); }
}







































// // tessituraClient.js
// import axios from "axios";
// import dotenv from "dotenv";
// dotenv.config();

// export default class TessituraClient {
//   constructor() {
//     this.sessionKey = null;
//     this.cookie = null;

//     this.api = axios.create({
//       baseURL: process.env.TESS_BASE_URL,
//       headers: {
//         "Authorization": `Basic ${process.env.TESS_BASIC_TOKEN}`,
//         "Content-Type": "application/json",
//         "Accept": "application/json, text/json",
//         "User-Agent": "CalgaryOpera-MobileApp",
//         "Connection": "keep-alive"
//       },
//       validateStatus: function (status) {
//         // allow inspection of non-2xx responses
//         return true;
//       },
//     });

//     this.lastResponse = null;
//   }

//   async createSession(retries = 2) {
//     const body = { IpAddress: "0.0.0.0", BusinessUnitId: 1 };

//     for (let attempt = 0; attempt <= retries; attempt++) {
//       const res = await this.api.post("/Web/Session", body);
//       this.lastResponse = res;

//       // success must include SessionKey
//       if (res?.data?.SessionKey) {
//         this.sessionKey = res.data.SessionKey;
//         // capture cookie if present
//         const cookieHeader = res.headers["set-cookie"];
//         this.cookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader || null;

//         // IMPORTANT: require cookie (Tessitura web uses cookie to map server session)
//         if (!this.cookie) {
//           // if no cookie, try again (transient edge case). If last attempt, throw.
//           if (attempt < retries) {
//             console.warn("createSession: no cookie received, retrying...", attempt);
//             continue;
//           } else {
//             const err = new Error("Tessitura did NOT return a cookie — cannot create session");
//             err.detail = res.data || res;
//             throw err;
//           }
//         }

//         // apply to future requests
//         this.api.defaults.headers["sessionKey"] = this.sessionKey;
//         this.api.defaults.headers["Cookie"] = this.cookie;

//         return this.sessionKey;
//       } else {
//         // unexpected - retry or fail
//         if (attempt < retries) {
//           console.warn("createSession: no session key returned, retrying...", attempt);
//           continue;
//         } else {
//           const err = new Error("Failed to create session");
//           err.detail = res.data || res;
//           throw err;
//         }
//       }
//     }
//   }

//   async ensureSession() {
//     if (!this.sessionKey) {
//       await this.createSession();
//     }
//   }

//   // generic request helper
//   async request(method, path, body = undefined, opts = {}) {
//     await this.ensureSession();
//     const config = {
//       method,
//       url: path,
//       data: body,
//       ...opts
//     };
//     const res = await this.api.request(config);
//     this.lastResponse = res;

//     // Allow caller to inspect errors; throw if >=400 for convenience
//     if (res.status >= 400) {
//       const e = new Error(`${method.toUpperCase()} ${path} returned ${res.status}`);
//       e.response = res;
//       throw e;
//     }
//     return res.data;
//   }

//   async get(path, params = {}) {
//     await this.ensureSession();
//     const res = await this.api.get(path, { params });
//     this.lastResponse = res;
//     if (res.status >= 400) {
//       const e = new Error(`GET ${path} returned ${res.status}`);
//       e.response = res;
//       throw e;
//     }
//     return res.data;
//   }

//   async post(path, body = {}) {
//     return this.request("post", path, body);
//   }

//   async put(path, body = {}) {
//     return this.request("put", path, body);
//   }

//   async delete(path) {
//     return this.request("delete", path);
//   }
// }















// // tessituraClient.js
// import axios from "axios";
// import dotenv from "dotenv";
// dotenv.config();

// export default class TessituraClient {
//   constructor() {
//     this.sessionKey = null;
//     this.cookie = null;

//     this.api = axios.create({
//       baseURL: process.env.TESS_BASE_URL,
//       headers: {
//         "Authorization": `Basic ${process.env.TESS_BASIC_TOKEN}`,
//         "Content-Type": "application/json",
//         "Accept": "application/json, text/json",
//         "User-Agent": "CalgaryOpera-MobileApp",
//         "Connection": "keep-alive"
//       },
//       // allow axios to return body on non-2xx so we can inspect it
//       validateStatus: function (status) {
//         return true;
//       },
//     });

//     // expose lastResponse for debugging
//     this.lastResponse = null;
//   }

//   async createSession() {
//     const body = { IpAddress: "0.0.0.0", BusinessUnitId: 1 };
//     const res = await this.api.post("/Web/Session", body);
//     this.lastResponse = res;
//     if (!(res?.data?.SessionKey)) {
//       const err = new Error("Failed to create session");
//       err.detail = res.data || res;
//       throw err;
//     }

//     this.sessionKey = res.data.SessionKey;
//     // capture cookie if present
//     this.cookie = res.headers["set-cookie"]?.[0] || null;

//     // apply to future requests
//     this.api.defaults.headers["sessionKey"] = this.sessionKey;
//     if (this.cookie) this.api.defaults.headers["Cookie"] = this.cookie;

//     return this.sessionKey;
//   }

//   async ensureSession() {
//     if (!this.sessionKey) {
//       await this.createSession();
//     }
//   }

//   async get(path, params = {}) {
//     // do not force createSession for all cases, but ensureSession for safety
//     await this.ensureSession();
//     const res = await this.api.get(path, { params });
//     this.lastResponse = res;
//     if (res.status >= 400) {
//       const e = new Error(`GET ${path} returned ${res.status}`);
//       e.response = res;
//       throw e;
//     }
//     return res.data;
//   }

//   async post(path, body = {}) {
//     await this.ensureSession();
//     const res = await this.api.post(path, body);
//     this.lastResponse = res;
//     if (res.status >= 400) {
//       const e = new Error(`POST ${path} returned ${res.status}`);
//       e.response = res;
//       throw e;
//     }
//     return res.data;
//   }

//   async put(path, body = {}) {
//     await this.ensureSession();
//     const res = await this.api.put(path, body);
//     this.lastResponse = res;
//     if (res.status >= 400) {
//       const e = new Error(`PUT ${path} returned ${res.status}`);
//       e.response = res;
//       throw e;
//     }
//     return res.data;
//   }

//   async delete(path) {
//   await this.ensureSession();
//   const res = await this.api.delete(path);

//   this.lastResponse = res;

//   if (res.status >= 400) {
//     const e = new Error(`DELETE ${path} returned ${res.status}`);
//     e.response = res;
//     throw e;
//   }

//   return res.data;
// }

//   // async delete(path) {
//   //   await this.ensureSession();
//   //   const res = await this.api.delete(path);

//   //   this.lastResponse = res;

//   //   if (res.status >= 400) {
//   //     const e = new Error(`DELETE ${path} returned ${res.status}`);
//   //     e.response = res;
//   //     throw e;
//   //   }

//   //   return res.data;
//   // }


// }
