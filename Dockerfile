FROM node:24.16.0-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS admin-ui
COPY admin-ui/ admin-ui/
COPY src/ src/
COPY vite.admin.config.ts tsconfig.json ./
RUN ./node_modules/.bin/vite build --config vite.admin.config.ts

FROM dependencies AS application
COPY src/ src/
COPY scripts/ scripts/
COPY fixtures/ fixtures/
COPY tsconfig.json vite.config.ts report.sql .prettierrc.json ./
RUN npm run build && mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]

FROM node:24.16.0-bookworm-slim AS knowledge
WORKDIR /app
COPY knowledge/ knowledge/
COPY src/field-schema.ts src/field-schema.ts
COPY src/domain/knowledge.ts src/domain/knowledge.ts
ENV KNOWLEDGE_DIR=/data/knowledge KNOWLEDGE_PORT=4191
EXPOSE 4191
CMD ["node", "knowledge/entrypoint.mjs"]

FROM mcr.microsoft.com/playwright:v1.65.2-noble AS checks
WORKDIR /app
COPY --from=application /app /app
COPY --from=admin-ui /app/admin-ui/dist /app/admin-ui/dist
COPY agent/admin-http.mjs agent/
COPY knowledge/ knowledge/
COPY tests/ tests/
COPY e2e/ e2e/
COPY fixtures/ fixtures/
COPY playwright.config.ts ./
# Both HTTP builds are already present, including the device-login page used by Playwright.
CMD ["sh", "-c", "npm run check && npm run test:built"]

FROM node:24.16.0-bookworm-slim AS agent
WORKDIR /opt/pi-service
COPY agent/package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY agent/*.mjs ./
COPY --from=admin-ui /app/admin-ui/dist ./admin-ui
RUN install -d -m 0700 -o node -g node /run/pi-auth
USER node
ENV NODE_ENV=production PI_OFFLINE=1 AGENT_PORT=8787
EXPOSE 8787 8788
CMD ["node","server.mjs"]
