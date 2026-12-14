"use strict";

const http = require("node:http");

const maxHtmlSample = 2048;

function inspectGateway(port, signal) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port, path: "/", signal,
      headers: { host: "actum.ua", accept: "text/html" } }, (response) => {
      const chunks = [];
      let sampled = 0;
      response.on("data", (chunk) => {
        if (sampled === maxHtmlSample) return;
        const length = Math.min(maxHtmlSample - sampled, chunk.length);
        chunks.push(chunk.subarray(0, length));
        sampled += length;
      });
      response.once("error", reject);
      response.once("end", () => {
        const { statusCode, headers } = response;
        const html = /^text\/html(?:\s*;|$)/i.test(headers["content-type"] ?? "") &&
          /<!doctype\s+html\b|<html(?:\s|>)/i.test(Buffer.concat(chunks).toString("utf8"));
        const noindex = /(?:^|,)\s*noindex\s*(?:,|$)/i.test(headers["x-robots-tag"] ?? "");
        const noStore = /(?:^|,)\s*no-store\s*(?:,|$)/i.test(headers["cache-control"] ?? "");
        if (statusCode !== 200 || !html || !noindex || !noStore) {
          return reject(new Error("GATEWAY_EXPECTED_200_HTML_NOINDEX_NO_STORE"));
        }
        resolve({ gatewayStatus: statusCode, noindex, noStore });
      });
    });
    req.once("error", reject);
  });
}

function isGoogleSignIn(location) {
  try {
    const url = new URL(location);
    return url.origin === "https://accounts.google.com" && !url.username && !url.password;
  } catch { return false; }
}

async function checkOriginWithoutIdentity(origin, request, signal) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.href !== `${url.origin}/`) {
    throw new Error("INVALID_SMOKE_UPSTREAM");
  }
  const response = await request(url, {
    method: "GET",
    redirect: "manual",
    credentials: "omit",
    signal,
    headers: { accept: "text/html" },
  });
  if (response.body) await response.body.cancel();
  const status = response.status;
  if (status !== 401 && status !== 403 && !(status === 302 && isGoogleSignIn(response.headers.get("location")))) {
    throw new Error("ORIGIN_EXPECTED_IAP_WITHOUT_IDENTITY");
  }
  return status;
}

async function runClosedSmoke(gateway, { upstreamOrigin, request = fetch, timeoutMs = 20_000 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const server = http.createServer(gateway);
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port: 0, signal }, resolve);
    });
    const result = await inspectGateway(server.address().port, signal);
    const originWithoutIdentityStatus = await checkOriginWithoutIdentity(upstreamOrigin, request, signal);
    return { ...result, originWithoutIdentityStatus };
  } catch (error) {
    if (["GATEWAY_EXPECTED_200_HTML_NOINDEX_NO_STORE", "ORIGIN_EXPECTED_IAP_WITHOUT_IDENTITY",
      "INVALID_SMOKE_UPSTREAM"].includes(error.message)) throw error;
    if (signal.aborted) throw new Error("CLOSED_GATEWAY_SMOKE_TIMEOUT");
    throw new Error("CLOSED_GATEWAY_SMOKE_TRANSPORT_ERROR");
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

module.exports = { runClosedSmoke };
