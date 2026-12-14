# Build from the CMS repository root.
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY docs/release-armor-public-edge-candidate-2026-12-14.json docs/
COPY tools/release-entry/public-gateway/gateway.cjs tools/release-entry/public-gateway/identity.cjs tools/release-entry/public-gateway/server.cjs tools/release-entry/public-gateway/smoke.cjs tools/release-entry/public-gateway/
USER node
CMD ["node", "tools/release-entry/public-gateway/server.cjs"]
