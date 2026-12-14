"use strict";

const metadataAccount = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default";
const cacheMargin = 60;
const maxTokenLength = 8192;
const iapScopes = "openid,https://www.googleapis.com/auth/userinfo.email";

function validBearer(value) {
  return typeof value === "string" && value.length <= maxTokenLength && /^[A-Za-z0-9._~+/-]+=*$/.test(value);
}

function createIssueToken({ upstreamOrigin, iapClientId, request = fetch, now = Date.now }) {
  if (iapClientId !== undefined && !/^[a-z0-9-]+\.apps\.googleusercontent\.com$/.test(iapClientId)) {
    throw new Error("Invalid approved IAP OAuth client ID");
  }
  const upstream = new URL(upstreamOrigin);
  if (upstream.protocol !== "https:" || upstream.href !== `${upstream.origin}/`) {
    throw new Error("Invalid Cloud Run audience");
  }
  let saved;
  let pending;
  const seconds = () => Math.floor(now() / 1000);

  async function readMetadata(url) {
    const response = await request(url, {
      headers: { "Metadata-Flavor": "Google" },
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok || response.headers.get("metadata-flavor") !== "Google") {
      throw new Error("Metadata identity unavailable");
    }
    return response;
  }

  async function mint(audience) {
    const url = new URL(`${metadataAccount}/identity`);
    url.searchParams.set("audience", audience);
    url.searchParams.set("format", "full");
    const response = await readMetadata(url);
    const value = (await response.text()).trim();
    if (value.length > maxTokenLength || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error("Invalid metadata identity");
    }
    const { aud, exp } = JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8"));
    if (aud !== audience || !Number.isSafeInteger(exp) || exp <= seconds() + cacheMargin) {
      throw new Error("Unexpected metadata identity audience or expiry");
    }
    return { value, exp };
  }

  async function mintIapAccessToken() {
    const url = new URL(`${metadataAccount}/token`);
    url.searchParams.set("scopes", iapScopes);
    const { access_token: value, token_type: type, expires_in: expiresIn } = await (await readMetadata(url)).json();
    if (!validBearer(value) || typeof type !== "string" || type.toLowerCase() !== "bearer" ||
        !Number.isSafeInteger(expiresIn) || expiresIn <= cacheMargin) {
      throw new Error("Invalid metadata OAuth access token");
    }
    return { value, exp: seconds() + expiresIn };
  }

  return async () => {
    if (saved && saved.exp > seconds() + cacheMargin) return saved.tokens;
    if (!pending) {
      pending = Promise.allSettled([iapClientId ? mint(iapClientId) : mintIapAccessToken(), mint(upstream.origin)])
        .then(([iap, run]) => {
          if (iap.status !== "fulfilled" || run.status !== "fulfilled") {
            throw new Error("Could not establish both upstream identities");
          }
          const tokens = Object.freeze({ iapToken: iap.value.value, originToken: run.value.value });
          saved = { tokens, exp: Math.min(iap.value.exp, run.value.exp) };
          return tokens;
        })
        .finally(() => { pending = undefined; });
    }
    return pending;
  };
}

module.exports = { createIssueToken, validBearer };
