"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const edge = require("../../docs/release-armor-public-edge-candidate-2026-12-14.json");
const backend = require("../../docs/release-armor-public-waf-candidate-2026-12-14.json");

const [previewDeny, publicReads, productionForms, defaultEdge] = edge.rules;
const [sqli, xss, formThrottle, defaultBackend] = backend.rules;
const publicReadExpression = publicReads.match.expr.expression;
const formExpression = productionForms.match.expr.expression;
const readPath = new RegExp(publicReadExpression.match(/request\.path\.matches\('([^']+)'\)/)[1]);
const formPath = new RegExp(formExpression.match(/request\.path\.matches\('([^']+)'\)/)[1]);
const previewQuery = new RegExp(previewDeny.match.expr.expression.match(/request\.query\.urlDecode\(\)\.matches\('\(\?i\)([^']+)'\)/)[1], "i");

// A local contract test for the declared expressions, not a GCP CEL evaluator or live smoke.
function expectedEdgeDecision({ method, hostname = "actum.ua", path, query = "" }) {
  if (hostname !== "actum.ua" || previewQuery.test(decodeURIComponent(query))) return "deny(403)";
  if (/^(?:GET|HEAD)$/.test(method) && readPath.test(path)) return "allow";
  if (method === "POST" && formPath.test(path)) return "allow";
  return "deny(403)";
}

test("the candidate is apex-only and denies any request not explicitly allowed", () => {
  assert.equal(edge.type, "CLOUD_ARMOR_EDGE");
  assert.match(edge.name, /-candidate$/);
  assert.deepEqual(edge.rules.map(({ priority }) => priority), [100, 200, 210, 2147483647]);
  assert.equal(previewDeny.action, "deny(403)");
  assert.match(publicReadExpression, /^request\.headers\['host'\] == 'actum\.ua' && request\.method\.matches\('\^\(\?:GET\|HEAD\)\$'\) && request\.path\.matches\('/);
  assert.match(formExpression, /^request\.headers\['host'\] == 'actum\.ua' && request\.method == 'POST' && request\.path\.matches\('/);
  assert.equal(defaultEdge.action, "deny(403)");
  for (const hostname of ["actum.com.ua", "www.actum.com.ua", "www.actum.ua", "site-front-release-2ubpwinuqq-lm.a.run.app"]) {
    assert.equal(expectedEdgeDecision({ hostname, method: "GET", path: "/" }), "deny(403)");
  }
});

test("supported pages, localized routes, signed media, search files and form sessions pass", () => {
  for (const path of ["/", "/ru/", "/en", "/ru/about", "/en/lviv/services", "/ru/dnipro/services/practice/service/problem", "/ru/cases/example", "/lawyers", "/media/abc-1/image.webp", "/sitemap.xml", "/robots.txt", "/_next/static/chunks/main.js", "/_next/image", "/images/logo.svg", "/icons/info.svg", "/api/site-forms/session"]) {
    for (const method of ["GET", "HEAD"]) assert.equal(expectedEdgeDecision({ method, path }), "allow", path);
  }
  assert.equal(expectedEdgeDecision({ method: "GET", path: "/ru/services/example", query: "utm_source=ads&gclid=cid&wbraid=wid" }), "allow");
  assert.equal(expectedEdgeDecision({ method: "GET", path: "/media/abc-1/image.webp", query: "token=demo" }), "allow");
  assert.equal(expectedEdgeDecision({ method: "GET", path: "/_next/image", query: "url=%2Fimages%2Flogo.svg&w=128&q=75" }), "allow");
});

test("only the three production form POST routes pass; private and sandbox routes stay closed", () => {
  for (const kind of ["client", "career", "partnership"]) {
    assert.equal(expectedEdgeDecision({ method: "POST", path: `/api/site-forms/${kind}/submit` }), "allow");
    assert.equal(expectedEdgeDecision({ method: "GET", path: `/api/site-forms/${kind}/submit` }), "deny(403)");
    assert.equal(expectedEdgeDecision({ method: "POST", path: `/api/site-forms/${kind}` }), "deny(403)");
  }
  for (const path of ["/admin", "/ru/admin", "/cms-preview-render", "/en/cms-preview-render", "/api/preview/enter", "/api/revalidate", "/api/cms-cache/office-map", "/api/public/office-map/activations", "/api/public/office-map/activations/123/events", "/health", "/api/health", "/api/public/routes/resolve"]) {
    for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) assert.equal(expectedEdgeDecision({ method, path }), "deny(403)", path);
  }
});

test("preview query denial precedes public allow rules and works on forms too", () => {
  for (const query of ["cmsPreview=1", "utm_source=ads&previewToken=value", "PR%45VIEWPAGEID=demo", "utm_source=ads;previewid=1"]) {
    assert.equal(expectedEdgeDecision({ method: "GET", path: "/services", query }), "deny(403)");
    assert.equal(expectedEdgeDecision({ method: "POST", path: "/api/site-forms/client/submit", query }), "deny(403)");
  }
});

test("WAF and form-only IP rate are Preview, with no default block", () => {
  assert.equal(backend.type, "CLOUD_ARMOR");
  assert.match(backend.name, /-candidate$/);
  assert.deepEqual(backend.rules.map(({ priority }) => priority), [100, 110, 200, 2147483647]);
  assert.equal(sqli.match.expr.expression, "evaluatePreconfiguredWaf('sqli-v422-stable', {'sensitivity': 1})");
  assert.equal(xss.match.expr.expression, "evaluatePreconfiguredWaf('xss-v422-stable', {'sensitivity': 1})");
  assert.deepEqual([sqli.preview, xss.preview, formThrottle.preview], [true, true, true]);
  assert.equal(formThrottle.match.expr.expression, formExpression.split(" && ").slice(1).join(" && "));
  assert.equal(formThrottle.action, "throttle");
  assert.equal(formThrottle.rateLimitOptions.enforceOnKey, "IP");
  assert.equal(formThrottle.rateLimitOptions.exceedAction, "deny(429)");
  assert.equal(defaultBackend.action, "allow");
});
