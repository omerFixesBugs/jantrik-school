# syntax=docker/dockerfile:1
# Production images (docs/deploy.md). One file, three targets, built from the repo root:
#   api      the API (node dist/main.js). The same image runs the queue worker
#            (node dist/worker-main.js) and the device receiver (node dist/ingest-main.js).
#   web      the Next.js app (standalone server). It calls the API at /api on its own origin.
#   migrate  one shot, as the owner role: prisma migrate deploy, then the templates; also the
#            platform:admin CLI (node dist/cli/main.js).
# deploy/docker-compose.prod.yml builds and runs them.

# Keep in step with .nvmrc.
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
# pnpm at the version in package.json ("packageManager").
RUN corepack enable
WORKDIR /repo

# Dependencies first, from the manifests only: this layer is rebuilt only when one of them changes.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/device-sim/package.json packages/device-sim/
COPY packages/eslint-config/package.json packages/eslint-config/
COPY packages/shared/package.json packages/shared/
COPY packages/typescript-config/package.json packages/typescript-config/
RUN --mount=type=cache,id=jantrik-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

FROM deps AS source
COPY . .
RUN pnpm --filter @jantrik/db db:generate

# The API and the packages it uses, then a copy with production dependencies only.
FROM source AS build-api
RUN pnpm --filter "@jantrik/api..." run build
RUN --mount=type=cache,id=jantrik-pnpm-store,target=/pnpm/store \
    pnpm --filter @jantrik/api deploy --prod --store-dir /pnpm/store /out/api

# The db package with the Prisma CLI (a devDependency), the migrations and the CLIs.
FROM build-api AS build-migrate
RUN --mount=type=cache,id=jantrik-pnpm-store,target=/pnpm/store \
    pnpm --filter @jantrik/db deploy --store-dir /pnpm/store /out/db
RUN rm -rf /out/db/prisma /out/db/prisma.config.ts \
 && cp -r packages/db/prisma packages/db/prisma.config.ts /out/db/

# The web app as a standalone server. NEXT_PUBLIC_* values are inlined into the browser code here.
# The browser calls the API at /api on its own origin (Caddy sends it on; plan C): no API address
# is baked in. NEXT_OUTPUT=standalone also turns Next's /api rewrite off, and the build refuses
# JANTRIK_API_UPSTREAM (apps/web/src/lib/api/rewrites.ts).
FROM source AS build-web
# The public admission form's Turnstile site key (empty: a stand-in only the tests' fake verifier accepts).
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY=
# The demo server's build only (docs/deploy-demo.md): 1 adds the "Demo" strip, the try page and the
# demo inbox. Empty everywhere else.
ARG NEXT_PUBLIC_JANTRIK_DEMO=
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY \
    NEXT_PUBLIC_JANTRIK_DEMO=$NEXT_PUBLIC_JANTRIK_DEMO \
    NEXT_OUTPUT=standalone
RUN pnpm --filter "@jantrik/web..." run build

FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production
RUN apk add --no-cache tini
ENTRYPOINT ["/sbin/tini", "--"]

FROM runtime AS api
WORKDIR /app
COPY --from=build-api --chown=root:root /out/api/package.json ./
COPY --from=build-api --chown=root:root /out/api/node_modules ./node_modules
COPY --from=build-api --chown=root:root /out/api/dist ./dist
# The export volume's mount point (docs/exit.md): a new named volume takes this folder's owner and
# mode, so the API and the worker (user node) can write there and nobody else can read it.
RUN mkdir -p /var/lib/jantrik/exports && chown node:node /var/lib/jantrik/exports   && chmod 700 /var/lib/jantrik/exports
USER node
EXPOSE 4000 4080
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]

FROM runtime AS migrate
ENV CHECKPOINT_DISABLE=1
WORKDIR /app
COPY --from=build-migrate --chown=root:root /out/db ./
USER node
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node dist/cli/seed-templates.js"]

FROM runtime AS web
WORKDIR /app
ENV PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=build-web --chown=root:root /repo/apps/web/.next/standalone ./
COPY --from=build-web --chown=root:root /repo/apps/web/.next/static ./apps/web/.next/static
# public/ holds the in-app help pages the build made (public/help/bn); the standalone output
# leaves it out, as it does .next/static.
COPY --from=build-web --chown=root:root /repo/apps/web/public ./apps/web/public
# Next's own cache is the only place the server writes to.
RUN mkdir -p apps/web/.next/cache && chown node:node apps/web/.next/cache
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
