# The web app as static files behind nginx. nginx is also the single entrance
# to the API (see nginx.conf), which is what lets the API run as several
# instances. Build context is the repository root:
#   docker build -f apps/web/Dockerfile .

# ---- build: compile the React app to static files --------------------------
FROM node:20-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
# --ignore-scripts: the root `postinstall` generates the Prisma client, which
# belongs to the API and is not installed here.
RUN npm ci --workspace @fena/web --workspace @fena/shared --include-workspace-root --ignore-scripts

COPY tsconfig.base.json ./
# The shared package is bundled straight from its source (see vite.config.ts).
COPY packages/shared packages/shared
COPY apps/web apps/web

# The API address is fixed into the bundle at build time. `/api` is a path on
# the same origin as the page (nginx forwards it), so the bundle does not
# depend on which host ports the stack is published on, and no CORS is involved.
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build --workspace @fena/web

# ---- runtime: nginx with the files and one config ---------------------------
FROM nginx:1.27-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
# 80: the web app (and /api). 3000: the API alone, for Swagger and curl.
EXPOSE 80 3000
