# Web app (TanStack Start SSR on Node) for the new Autowascenter site.
# Build context: the repository root.  docker compose -f deploy/compose.yaml build web
#
# Stage 1 installs with Bun (bun.lock is the lockfile Lovable maintains; `npm install` fails on
# the package overrides) and builds with the node-server Nitro preset. Stage 2 contains only the
# self-contained .output bundle: no sources, no dev dependencies, no lockfiles, no .env.

FROM node:22.18.0-alpine AS build
WORKDIR /app

# Bun is only the installer here; Vite itself runs on Node, the production runtime.
RUN npm install -g bun@1.4.5 --no-audit --no-fund

# Dependencies first, so this layer is reused while only sources change.
# bunfig.toml keeps the 24h minimum-release-age supply-chain guard active in the image too.
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile

COPY tsconfig.json vite.config.ts nitro.config.ts components.json ./
COPY public ./public
COPY src ./src
# Shared booking domain (prices, rules, zones, durations) imported by src/lib/booking.ts.
COPY packages ./packages

# Outside a Lovable build, NITRO_PRESET overrides the Cloudflare default of
# @lovable.dev/vite-tanstack-config, so vite.config.ts stays untouched.
RUN NITRO_PRESET=node-server node node_modules/vite/bin/vite.js build

# ---------------------------------------------------------------------------------------
FROM node:22.18.0-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

COPY --from=build --chown=node:node /app/.output ./.output

# Non-root: the image's unprivileged `node` user (uid 1000).
USER node
EXPOSE 3000

CMD ["node", ".output/server/index.mjs"]
