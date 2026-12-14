"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { test } = require("node:test");
const { createGateway } = require("./gateway.cjs");

const PUBLIC_HOST = "actum.ua";
const PUBLIC_ORIGIN = `https://${PUBLIC_HOST}`;
const FORM = "/api/site-forms/client/submit";
const SYNTHETIC_TOKENS = { iapToken: "synthetic.iap.identity", originToken: "synthetic.origin.identity" };

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

function close(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(resolve));
}

function call(port, path, options = {}) {
  const body = options.body === undefined ? undefined : Buffer.from(options.body);
  const headers = { host: PUBLIC_HOST, ...options.headers };
  if (body && !("content-length" in headers) && !("transfer-encoding" in headers)) {
    headers["content-length"] = body.length;
  }

  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: "127.0.0.1",
      port,
      path,
      method: options.method ?? "GET",
      headers,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    });
    request.once("error", reject);
    request.setTimeout(5_000, () => request.destroy(new Error("Local gateway test timed out")));
    request.end(body);
  });
}

async function withGateway(run, respond = (_request, response) => response.end("Synthetic public response"),
  gatewayOptions = {}) {
  const seen = [];
  let issued = 0;
  const upstream = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const observed = { method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks) };
      seen.push(observed);
      respond(observed, response);
    });
  });
  const upstreamPort = await listen(upstream);
  let gateway;
  try {
    gateway = http.createServer(createGateway({
      upstreamOrigin: `http://127.0.0.1:${upstreamPort}`,
      issueToken: async () => { issued++; return SYNTHETIC_TOKENS; },
      requestUpstream: http.request,
      ...gatewayOptions,
    }));
    const port = await listen(gateway);
    await run({ port, upstreamPort, seen, issueCount: () => issued });
  } finally {
    if (gateway?.listening) await close(gateway);
    await close(upstream);
  }
}

function assertPilotHeaders(headers) {
  assert.match(headers["x-robots-tag"], /(?:^|,\s*)noindex(?:\s*,|$)/i);
  assert.match(headers["cache-control"], /\bno-store\b/i);
}

test("public HTML preserves campaign transport and rebuilds the trust headers", async () => {
  await withGateway(async ({ port, upstreamPort, seen, issueCount }) => {
    const path = "/ru/services/example?utm_source=google&gclid=demo&_rsc=next-transport";
    const result = await call(port, path, { headers: {
      accept: "text/x-component",
      rsc: "1",
      "next-router-state-tree": "synthetic-tree",
      cookie: "synthetic-preview=private",
      authorization: "Bearer inbound-identity",
      "proxy-authorization": "Bearer inbound-proxy-identity",
      "x-serverless-authorization": "Bearer inbound-platform-identity",
      "x-goog-iap-jwt-assertion": "incoming-synthetic-assertion",
      "x-goog-authenticated-user-email": "accounts.google.com:invalid@example.invalid",
      "x-forwarded-host": "untrusted.example.invalid",
      "x-forwarded-proto": "http",
      "x-forwarded-for": "192.0.2.1",
    }});

    assert.equal(result.status, 200);
    assertPilotHeaders(result.headers);
    assert.equal(result.headers["set-cookie"], undefined);
    assert.equal(seen.length, 1);
    assert.equal(issueCount(), 1);
    const [{ headers, url }] = seen;
    assert.equal(url, path);
    assert.equal(headers.host, `127.0.0.1:${upstreamPort}`);
    assert.equal(headers["x-forwarded-host"], PUBLIC_HOST);
    assert.equal(headers["x-forwarded-proto"], "https");
    assert.equal(headers.authorization, `Bearer ${SYNTHETIC_TOKENS.originToken}`);
    assert.equal(headers["proxy-authorization"], `Bearer ${SYNTHETIC_TOKENS.iapToken}`);
    assert.equal(headers.accept, "text/x-component");
    assert.equal(headers.rsc, "1");
    assert.equal(headers["next-router-state-tree"], "synthetic-tree");
    for (const name of ["cookie", "x-serverless-authorization", "x-goog-iap-jwt-assertion", "x-goog-authenticated-user-email", "x-forwarded-for"]) {
      assert.equal(headers[name], undefined, name);
    }
  }, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/x-component",
      "Set-Cookie": "synthetic-upstream=private; Secure",
      "Cache-Control": "public, max-age=3600",
      "X-Robots-Tag": "index, follow",
    });
    response.end("Synthetic public response");
  });
});

test("private, preview, unsupported form and mismatched-host requests never reach upstream", async () => {
  await withGateway(async ({ port, seen, issueCount }) => {
    for (const [path, options] of [
      ["/", { headers: { host: "actum.com.ua", "x-forwarded-host": PUBLIC_HOST } }],
      ["/ru/admin"], ["/api/preview/enter"], ["/en/cms-preview-render"],
      ["/api/revalidate", { method: "POST" }], ["/api/cms-cache/office-map", { method: "POST" }],
      ["/api/public/office-map/activations", { method: "POST" }],
      ["/services?cmsPreview=1"], ["/services?utm_source=ads&PR%45VIEWTOKEN=demo"],
      ["/services?broken=%ZZ"],
      ["/api/site-forms/client", { method: "POST" }],
      [FORM, { method: "POST", body: "{}", headers: { "content-type": "application/json", origin: "https://actum.com.ua" } }],
      [FORM], ["/services", { method: "POST" }],
    ]) {
      const result = await call(port, path, options);
      assert.ok(result.status >= 400 && result.status < 500, `${path}: ${result.status}`);
      assertPilotHeaders(result.headers);
    }
    assert.deepEqual(seen, []);
    assert.equal(issueCount(), 0);
  });
});

test("production form POST forwards exactly one unchanged payload and real public Origin", async () => {
  await withGateway(async ({ port, seen }) => {
    const requestBody = " {\"name\":\"Synthetic test only\"} \n";
    const result = await call(port, FORM, { method: "POST", body: requestBody, headers: {
      "content-type": "application/json; charset=utf-8",
      origin: PUBLIC_ORIGIN,
    }});

    assert.equal(result.status, 200);
    assertPilotHeaders(result.headers);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, FORM);
    assert.equal(seen[0].headers.origin, PUBLIC_ORIGIN);
    assert.equal(seen[0].headers["content-type"], "application/json; charset=utf-8");
    assert.equal(seen[0].body.toString(), requestBody);
  });
});

test("form admission bounds declared and streamed input before issuing credentials", async () => {
  await withGateway(async ({ port, seen, issueCount }) => {
    const body = Buffer.alloc(100 * 1024 + 1, 0x20);
    const headers = { "content-type": "application/json", origin: PUBLIC_ORIGIN };
    for (const [options, expected] of [
      [{ body, headers }, 413],
      [{ body, headers: { ...headers, "transfer-encoding": "chunked" } }, 413],
      [{ body: "{}", headers: { ...headers, "content-type": "text/plain" } }, 415],
    ]) {
      const result = await call(port, FORM, { ...options, method: "POST" });
      assert.equal(result.status, expected);
      assertPilotHeaders(result.headers);
    }
    assert.equal(issueCount(), 0);
    assert.deepEqual(seen, []);
  });
});

test("retains a valid public redirect but never passes an IAP/offsite redirect", async () => {
  const location = `${PUBLIC_ORIGIN}/contacts?gclid=demo&utm_source=test`;
  await withGateway(async ({ port, seen }) => {
    const good = await call(port, "/about");
    assert.equal(good.status, 301);
    assert.equal(good.headers.location, location);
    assertPilotHeaders(good.headers);

    const relative = await call(port, "/license");
    assert.equal(relative.status, 301);
    assert.equal(new URL(relative.headers.location, PUBLIC_ORIGIN).href, `${PUBLIC_ORIGIN}/contacts`);
    assertPilotHeaders(relative.headers);

    const unsafe = await call(port, "/career");
    assert.equal(unsafe.status, 503);
    assert.equal(unsafe.headers.location, undefined);
    assertPilotHeaders(unsafe.headers);
    assert.ok(!unsafe.body.toString().includes("accounts.google.com"));
    assert.equal(seen.length, 3);
  }, (request, response) => {
    if (request.url === "/about") return response.writeHead(301, { Location: location }).end();
    if (request.url === "/license") return response.writeHead(301, { Location: "/contacts" }).end();
    response.writeHead(302, { Location: "https://accounts.google.com/example-oauth" }).end();
  });
});

test("keeps an application's form rejection but replaces transport-level rejections", async () => {
  await withGateway(async ({ port }) => {
    const app = await call(port, FORM, { method: "POST", body: "{}", headers: {
      "content-type": "application/json",
      origin: PUBLIC_ORIGIN,
    }});
    assert.equal(app.status, 403);
    assert.deepEqual(JSON.parse(app.body.toString()), { code: "FORM_REJECTED" });
    assertPilotHeaders(app.headers);

    const transport = await call(port, "/contacts");
    assert.equal(transport.status, 503);
    assert.equal(transport.body.toString(), "Site temporarily unavailable");
    assert.equal(transport.headers["www-authenticate"], undefined);
    assertPilotHeaders(transport.headers);
  }, (request, response) => {
    if (request.url === FORM) {
      return response.writeHead(403, { "Content-Type": "application/json" }).end('{"code":"FORM_REJECTED"}');
    }
    response.writeHead(403, { "Content-Type": "text/html", "WWW-Authenticate": "Synthetic private transport" });
    response.end("Synthetic transport diagnostic");
  });
});

test("an upstream timeout closes only the stalled request", async () => {
  await withGateway(async ({ port, seen }) => {
    const timedOut = await call(port, "/contacts");
    assert.equal(timedOut.status, 503);
    assertPilotHeaders(timedOut.headers);

    const next = await call(port, "/about");
    assert.equal(next.status, 200);
    assert.equal(next.body.toString(), "Synthetic public response");
    assert.deepEqual(seen.map(({ url }) => url), ["/contacts", "/about"]);
  }, (request, response) => {
    if (request.url === "/about") response.end("Synthetic public response");
  }, { upstreamTimeoutMs: 250 });
});

test("signed media query and public file bytes are not rewritten", async () => {
  const path = "/media/example-id/resource.pdf?token=synthetic-token%2Bvalue";
  const file = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 0xff]);
  await withGateway(async ({ port, seen }) => {
    const result = await call(port, path);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, file);
    assert.equal(result.headers["content-type"], "application/pdf");
    assert.equal(result.headers["content-disposition"], "inline; filename=resource.pdf");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, path);
  }, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Length": file.length,
      "Content-Disposition": "inline; filename=resource.pdf",
    });
    response.end(file);
  });
});
