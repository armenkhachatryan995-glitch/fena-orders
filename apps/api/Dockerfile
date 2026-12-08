# One image for three roles: `migrate`, `api` and `worker` (see docker-compose.yml).
# Build context is the repository root, because the API depends on the
# `packages/shared` workspace:  docker build -f apps/api/Dockerfile .
#
# Debian slim, not Alpine: Prisma ships prebuilt engines for glibc + OpenSSL 3
# and picks the right one ("native") for the platform the image is built on,
# so the same file works on Intel and Apple Silicon without extra settings.

# ---- build: install everything, compile TypeScript -------------------------
FROM node:20-bookworm-slim AS build
# Prisma loads the system OpenSSL; the slim image does not include it.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Manifests first, so the slow `npm ci` layer is reused until dependencies change.
# The Prisma schema is needed here too: the root `postinstall` generates the client.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/api/prisma/schema.prisma apps/api/prisma/
# Only the API and the shared package; the web app's dependencies are not needed.
RUN npm ci --workspace @fena/api --workspace @fena/shared --include-workspace-root

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
# Builds packages/shared first, then the API (see the script in apps/api/package.json).
RUN npm run build --workspace @fena/api

# ---- runtime: what is needed to run, nothing from the build tooling cache ---
FROM node:20-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
# No "new npm version" notice in the logs of the migrate job.
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app

# node_modules is copied whole, development packages included, on purpose: the
# `migrate` role needs the Prisma CLI and `tsx` (for the seed), and one image
# for all three roles is simpler to reason about than two. A production image
# would run migrations from a separate job and prune this one.
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/shared/package.json packages/shared/
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api apps/api

# The official image comes with an unprivileged `node` user; nothing here needs root.
USER node
WORKDIR /app/apps/api
EXPOSE 3000
# Node is started directly (not through npm) so that SIGTERM from
# `docker compose stop` reaches it and the shutdown hooks run.
CMD ["node", "dist/main.js"]
