"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { runClosedSmoke } = require("./smoke.cjs");

const upstreamOrigin = "https://closed-site.example.test";
const responseHeaders = {
  "content-type": "text/html; charset=utf-8",
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "private, no-store",
};
const html = "<!DOCTYPE html><html><head></head><body>Test page</body></html>";

function fakeGateway(headers = responseHeaders, body = html) {
  return (req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/");
    assert.equal(req.headers.host, "actum.ua");
    assert.equal(req.headers.authorization, undefined);
    res.writeHead(200, headers);
    res.end(body);
  };
}

test("closed smoke checks a real loopback HTML response and does not follow the Google sign-in redirect", async () => {
  const result = await runClosedSmoke(fakeGateway(), {
    upstreamOrigin,
    request: async (url, options) => {
      assert.equal(url.href, `${upstreamOrigin}/`);
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "manual");
      assert.equal(options.credentials, "omit");
      assert.equal(options.headers.authorization, undefined);
      return new Response(null, { status: 302, headers: { location: "https://accounts.google.com/signin" } });
    },
  });
  assert.deepEqual(result, { gatewayStatus: 200, noindex: true, noStore: true, originWithoutIdentityStatus: 302 });
});

test("only valid noindex HTML succeeds; missing safeguards stop before the origin check", async () => {
  let originCalls = 0;
  const request = async () => { originCalls++; throw new Error("unexpected"); };
  for (const gateway of [
    fakeGateway({ ...responseHeaders, "x-robots-tag": "index" }),
    fakeGateway({ ...responseHeaders, "cache-control": "max-age=0" }),
    fakeGateway(responseHeaders, "incorrect"),
  ]) {
    await assert.rejects(runClosedSmoke(gateway, { upstreamOrigin, request }),
      { message: "GATEWAY_EXPECTED_200_HTML_NOINDEX_NO_STORE" });
  }
  assert.equal(originCalls, 0);
});

test("refuses an open origin or a non-IAP redirect and accepts standard authentication denials", async () => {
  for (const status of [401, 403]) {
    const result = await runClosedSmoke(fakeGateway(), {
      upstreamOrigin, request: async () => new Response("No credentials", { status }),
    });
    assert.equal(result.originWithoutIdentityStatus, status);
  }
  for (const response of [new Response("unexpected", { status: 200 }),
    new Response(null, { status: 302, headers: { location: "https://other.example.test/login" } })]) {
    await assert.rejects(runClosedSmoke(fakeGateway(), { upstreamOrigin, request: async () => response }),
      { message: "ORIGIN_EXPECTED_IAP_WITHOUT_IDENTITY" });
  }
});

test("timeouts and unexpected transport errors don't disclose content", async () => {
  await assert.rejects(runClosedSmoke((_req, _res) => {}, {
    upstreamOrigin, timeoutMs: 75, request: async () => { throw new Error("not called"); },
  }), { message: "CLOSED_GATEWAY_SMOKE_TIMEOUT" });
  await assert.rejects(runClosedSmoke(fakeGateway(), {
    upstreamOrigin, request: async () => { throw new Error("Untrusted transport details"); },
  }), { message: "CLOSED_GATEWAY_SMOKE_TRANSPORT_ERROR" });
});
