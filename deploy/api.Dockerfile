# Fastify API (F2.3) for the new Autowascenter stack.
# Build context: the repository root.  docker compose -f deploy/compose.yaml build api
#
# Node 22.18 runs the TypeScript sources directly (type stripping), so there is no build step and
# no dev dependency in the image. The API shares its booking rules with the website through
# packages/domain and reuses three website validation modules from src/lib; only those files are
# copied. Never contains .env files: secrets arrive as environment variables at runtime.
#
# Same image, several commands:
#   API (default)      node src/server.ts             never migrates on start-up, never mails
#   e-mail worker      node src/scripts/email-worker.ts   compose service `email-worker` (F4.5)
#   migrations         node src/scripts/migrate.ts    explicit step (compose service `migrate`)
#   catalogue seed     node src/scripts/seed.ts       inserts only missing rows
#   media cleanup      node src/scripts/media-cleanup.ts [--apply]   (F4.11, needs the media volume)

FROM node:22.18.0-alpine
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001

# Production dependencies only, from the backend's own lockfile.
COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
    # src/lib/*.ts resolves `zod` from /app/node_modules: point it at the backend's install.
    && ln -s /app/backend/node_modules /app/node_modules \
    # ES modules for the shared .ts files outside backend/ (same as the root package.json).
    && printf '{ "private": true, "type": "module" }\n' > /app/package.json

COPY packages/domain/src ./packages/domain/src
COPY src/lib/site.ts src/lib/demo-validation.ts src/lib/commercial.ts ./src/lib/
COPY backend/drizzle ./backend/drizzle
COPY backend/src ./backend/src

WORKDIR /app/backend
# F4.11: mount point of the media volume. A new named volume takes this owner and mode, so only
# the `node` user (the API) can read and write the photos; everything else stays root-owned.
RUN mkdir -p /data/media && chown node:node /data/media && chmod 0750 /data/media
# Non-root: the image's unprivileged `node` user (uid 1000). Files stay root-owned (read-only).
USER node
EXPOSE 3001

CMD ["node", "src/server.ts"]
