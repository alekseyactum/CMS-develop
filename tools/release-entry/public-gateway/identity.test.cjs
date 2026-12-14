"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createIssueToken } = require("./identity.cjs");

const upstreamOrigin = "https://closed-origin.example.test";
const iapClientId = "synthetic-client.apps.googleusercontent.com";
const jwt = (aud, exp) => `synthetic.${Buffer.from(JSON.stringify({ aud, exp })).toString("base64url")}.signature`;
const reply = (value, headers = { "Metadata-Flavor": "Google" }) => new Response(value, { headers });

test("mints one pair with distinct audiences, coalesces requests, and refreshes near expiry", async () => {
  let clock = 1_000_000;
  const requests = [];
  const issue = createIssueToken({ upstreamOrigin, iapClientId, now: () => clock,
    request: async (url, options) => {
      const audience = url.searchParams.get("audience");
      requests.push(audience);
      assert.equal(url.origin, "http://metadata.google.internal");
      assert.equal(url.pathname, "/computeMetadata/v1/instance/service-accounts/default/identity");
      assert.equal(url.searchParams.get("format"), "full");
      assert.equal(options.headers["Metadata-Flavor"], "Google");
      assert.equal(options.redirect, "error");
      return reply(jwt(audience, clock / 1000 + (audience === iapClientId ? 360 : 220)));
    },
  });
  const [first, concurrent] = await Promise.all([issue(), issue()]);
  assert.equal(first, concurrent);
  assert.deepEqual(first, { iapToken: jwt(iapClientId, 1360), originToken: jwt(upstreamOrigin, 1220) });
  assert.deepEqual(requests, [iapClientId, upstreamOrigin]);
  clock += 159_000;
  assert.equal(await issue(), first);
  clock += 1000;
  assert.notEqual(await issue(), first);
  assert.deepEqual(requests, [iapClientId, upstreamOrigin, iapClientId, upstreamOrigin]);
});

test("invalid explicit programmatic IAP client and unsafe upstream fail at startup", () => {
  assert.throws(() => createIssueToken({ upstreamOrigin, iapClientId: "unapproved-format" }), /IAP OAuth client/);
  assert.throws(() => createIssueToken({ upstreamOrigin: `${upstreamOrigin}/path`, iapClientId }), /Cloud Run audience/);
  assert.throws(() => createIssueToken({ upstreamOrigin: "http://origin.example.test", iapClientId }), /Cloud Run audience/);
});

test("default IAP access token uses only the required scopes; the Cloud Run bearer remains audience-bound", async () => {
  const requests = [];
  const issue = createIssueToken({ upstreamOrigin, now: () => 1_000_000,
    request: async (url, options) => {
      requests.push(url.pathname);
      assert.equal(url.origin, "http://metadata.google.internal");
      assert.equal(options.headers["Metadata-Flavor"], "Google");
      if (url.pathname.endsWith("/token")) {
        assert.equal(url.searchParams.get("scopes"), "openid,https://www.googleapis.com/auth/userinfo.email");
        return reply(JSON.stringify({ access_token: "synthetic-oauth-token", token_type: "Bearer", expires_in: 290 }));
      }
      assert.equal(url.searchParams.get("audience"), upstreamOrigin);
      return reply(jwt(upstreamOrigin, 1300));
    },
  });
  assert.deepEqual(await issue(), { iapToken: "synthetic-oauth-token", originToken: jwt(upstreamOrigin, 1300) });
  assert.equal(requests.length, 2);
});

test("rejects malformed OAuth tokens without falling back to an identity with broader scopes", async () => {
  const issue = createIssueToken({ upstreamOrigin, now: () => 1_000_000,
    request: async (url) => url.pathname.endsWith("/token")
      ? reply(JSON.stringify({ access_token: "invalid token", token_type: "Bearer", expires_in: 290 }))
      : reply(jwt(upstreamOrigin, 1300)),
  });
  await assert.rejects(issue(), /Could not establish both upstream identities/);
});

test("rejects untrusted, mismatched or expiring identity without returning stale credentials", async () => {
  let clock = 1_000_000;
  let fault;
  const issue = createIssueToken({ upstreamOrigin, iapClientId, now: () => clock,
    request: async (url) => {
      const aud = url.searchParams.get("audience");
      if (aud === iapClientId) {
        if (fault === "metadata") return reply(jwt(aud, clock / 1000 + 300), {});
        if (fault === "audience") return reply(jwt(upstreamOrigin, clock / 1000 + 300));
        if (fault === "expiry") return reply(jwt(aud, clock / 1000 + 10));
      }
      return reply(jwt(aud, clock / 1000 + 300));
    },
  });
  const first = await issue();
  clock += 250_000;
  for (fault of ["metadata", "audience", "expiry"]) {
    await assert.rejects(issue(), /Could not establish both upstream identities/);
  }
  fault = undefined;
  assert.notEqual(await issue(), first);
});
