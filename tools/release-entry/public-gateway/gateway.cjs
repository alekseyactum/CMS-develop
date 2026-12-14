"use strict";

const https = require("node:https");
const { pipeline } = require("node:stream");
const policy = require("../../../docs/release-armor-public-edge-candidate-2026-12-14.json");
const { validBearer } = require("./identity.cjs");

const publicHost = "actum.ua";
const publicOrigin = `https://${publicHost}`;
const [previewRule, readRule, formRule] = policy.rules.map((rule) => rule.match.expr?.expression);
const pathPattern = (rule) => new RegExp(rule.match(/request\.path\.matches\('([^']+)'\)/)[1]);
const readPath = pathPattern(readRule);
const formPath = pathPattern(formRule);
const previewQuery = new RegExp(previewRule.match(/request\.query\.urlDecode\(\)\.matches\('\(\?i\)([^']+)'\)/)[1], "i");

const requestHeaders = ["accept", "accept-encoding", "accept-language", "content-type", "range", "if-none-match",
  "if-modified-since", "if-range", "user-agent", "rsc", "next-router-prefetch", "next-router-segment-prefetch",
  "next-router-state-tree"];
const responseHeaders = ["accept-ranges", "content-type", "content-encoding", "content-length", "content-range",
  "content-disposition", "content-security-policy", "etag", "last-modified", "permissions-policy", "referrer-policy",
  "strict-transport-security", "vary", "x-cms-media-id", "x-content-type-options", "x-frame-options"];
const redirects = new Set([301, 302, 303, 307, 308]);
const pilotHeaders = { "x-robots-tag": "noindex, nofollow", "cache-control": "private, no-store" };
const limitJson = 100 * 1024;
const limitCareerMultipart = 11 * 1024 * 1024;

function pickHeaders(source, names) {
  return Object.fromEntries(names.filter((name) => typeof source[name] === "string").map((name) => [name, source[name]]));
}

function respond(res, status, message) {
  if (res.destroyed) return;
  res.writeHead(status, { ...pilotHeaders, "content-type": "text/plain; charset=utf-8" });
  res.end(message);
}

function inspectPath(url) {
  if (typeof url !== "string" || url.length > 8192 || !url.startsWith("/") || url.startsWith("//") ||
      /[\x00-\x20\x7f#\\]/.test(url)) return null;
  const [path, ...search] = url.split("?");
  try {
    const decodedPath = decodeURIComponent(path);
    if (/%(?:2f|5c)/i.test(path) || /[\x00-\x1f\x7f\\]/.test(decodedPath) ||
        decodedPath.split("/").some((part) => part === "." || part === "..") ||
        previewQuery.test(decodeURIComponent(search.join("?")))) return null;
  } catch { return null; }
  return path;
}

function vettedLocation(value) {
  if (typeof value !== "string" || /[\x00-\x20\x7f\\]/.test(value)) return null;
  const target = value.startsWith(`${publicOrigin}/`) ? value.slice(publicOrigin.length) : value;
  const path = inspectPath(target);
  return path && readPath.test(path) ? value : null;
}

function formLimit(path, contentType) {
  if (/^application\/json(?:\s*;|$)/i.test(contentType || "")) return limitJson;
  if (path === "/api/site-forms/career/submit" && /^multipart\/form-data\s*;/i.test(contentType || "")) {
    return limitCareerMultipart;
  }
  return 0;
}

async function readForm(req, maxBytes) {
  const chunks = [];
  let bytes = 0;
  // Leave the stream available for the handler's bounded rejection, without forwarding partial input.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function validToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

function createGateway({ upstreamOrigin, issueToken, requestUpstream = https.request, upstreamTimeoutMs = 85_000 }) {
  const upstream = new URL(upstreamOrigin);
  // The production entry point pins HTTPS to the existing origin. Transport injection is for loopback tests.
  if (upstream.href !== `${upstream.origin}/` || (requestUpstream === https.request && upstream.protocol !== "https:")) {
    throw new Error("Invalid gateway upstream configuration");
  }

  return async (req, res) => {
    const path = inspectPath(req.url);
    const write = req.method === "POST" && path && formPath.test(path);
    const read = (req.method === "GET" || req.method === "HEAD") && path && readPath.test(path);
    if (req.headers.host !== publicHost || (!read && !write)) return respond(res, 403, "Forbidden");

    let body;
    let outbound;
    try {
      if (write) {
        if (req.headers.origin !== publicOrigin) return respond(res, 403, "Forbidden");
        const maxBytes = formLimit(path, req.headers["content-type"]);
        if (!maxBytes) return respond(res, 415, "Unsupported media type");
        if (Number(req.headers["content-length"]) > maxBytes) return respond(res, 413, "Request too large");
        body = await readForm(req, maxBytes);
        if (!body) return respond(res, 413, "Request too large");
      }
      const { iapToken, originToken } = await issueToken();
      if (!validBearer(iapToken) || !validToken(originToken)) throw new Error("Missing service identities");
      if (req.aborted || res.destroyed) return;

      const headers = {
        ...pickHeaders(req.headers, requestHeaders),
        host: upstream.host,
        "x-forwarded-host": publicHost,
        "x-forwarded-proto": "https",
        authorization: `Bearer ${originToken}`,
        "proxy-authorization": `Bearer ${iapToken}`,
        ...(write ? { origin: publicOrigin, "content-length": body.length } : {}),
      };

      outbound = requestUpstream(upstream, { method: req.method, path: req.url, headers }, (result) => {
        if (res.destroyed) return result.destroy();
        const status = result.statusCode ?? 503;
        const location = redirects.has(status) ? vettedLocation(result.headers.location) : null;
        const json = /^application\/json\b/i.test(result.headers["content-type"] ?? "");
        if (status >= 500 || status === 401 || (status === 403 && !json) || (redirects.has(status) && !location)) {
          result.destroy();
          return respond(res, 503, "Site temporarily unavailable");
        }
        res.writeHead(status, { ...pickHeaders(result.headers, responseHeaders), ...pilotHeaders,
          ...(location ? { location } : {}) });
        pipeline(result, res, () => {});
      });
      outbound.on("error", () => {
        if (!res.headersSent) respond(res, 503, "Site temporarily unavailable");
        else res.destroy();
      });
      outbound.setTimeout(upstreamTimeoutMs, () => outbound.destroy());
      res.once("close", () => { if (!res.writableFinished) outbound.destroy(); });
      outbound.end(body);
    } catch {
      if (outbound) outbound.destroy();
      if (!res.headersSent) respond(res, 503, "Site temporarily unavailable");
    }
  };
}

module.exports = { createGateway };
