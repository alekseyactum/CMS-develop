"use strict";

const http = require("node:http");
const { createGateway } = require("./gateway.cjs");
const { createIssueToken } = require("./identity.cjs");
const { runClosedSmoke } = require("./smoke.cjs");

const upstreamOrigin = "https://site-front-release-2ubpwinuqq-lm.a.run.app";
const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
const issueToken = createIssueToken({ upstreamOrigin, iapClientId: process.env.IAP_UPSTREAM_CLIENT_ID });
const gateway = createGateway({ upstreamOrigin, issueToken });

const server = http.createServer({
  requestTimeout: 30_000,
  headersTimeout: 10_000,
  connectionsCheckingInterval: 5000,
  maxHeaderSize: 16 * 1024,
}, gateway);
async function start() {
  if (process.env.GATEWAY_RUN_CLOSED_SMOKE === "1") {
    const result = await runClosedSmoke(gateway, { upstreamOrigin });
    console.log(JSON.stringify({ event: "closed-gateway-smoke-passed", ...result }));
  }
  server.listen(port, "0.0.0.0");
}

start().catch((error) => {
  const reason = /^CLOSED_SMOKE_[A-Z_]+(?::[0-9]{3})?$/.test(error.message) ? error.message : "CLOSED_SMOKE_FAILED";
  console.error(JSON.stringify({ event: "closed-gateway-smoke-failed", reason }));
  process.exitCode = 1;
});
process.once("SIGTERM", () => {
  server.close();
  setTimeout(() => server.closeAllConnections(), 8000).unref();
});
