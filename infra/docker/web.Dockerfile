# The web image. Build context is the repository root (compose sets `context: ../..`).
#
# As with the api image, the build stage *is* the DoD gate — typecheck, lint, tests and the
# production build. The runtime stage serves the standalone output.
#
# Only `NEXT_PUBLIC_*` values are build arguments: Next inlines those into the browser bundle, so
# they have to be known at build time. `API_PROXY_TARGET` is deliberately NOT one — it is read at
# runtime by the route handler, so the same image runs against a different api host without a
# rebuild.

# --- build stage: the gate ---
FROM public.ecr.aws/docker/library/node:20-bookworm-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /web

# Browser-facing configuration, inlined at build time.
ARG NEXT_PUBLIC_API_BASE_URL=/api
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL
# "dev" (stub principal) or "component-auth" (identity-service password grant).
ARG NEXT_PUBLIC_AUTH_MODE=dev
ENV NEXT_PUBLIC_AUTH_MODE=$NEXT_PUBLIC_AUTH_MODE
ARG NEXT_PUBLIC_IDENTITY_BASE_URL=
ENV NEXT_PUBLIC_IDENTITY_BASE_URL=$NEXT_PUBLIC_IDENTITY_BASE_URL
ARG NEXT_PUBLIC_IDENTITY_CLIENT_ID=
ENV NEXT_PUBLIC_IDENTITY_CLIENT_ID=$NEXT_PUBLIC_IDENTITY_CLIENT_ID

COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/ ./
# A skill's guides are read off disk by `src/lib/guides.ts` (ADR-0029) at `../skills` from the working
# directory: here for the tests, in the runtime stage for the pages, which render per request.
COPY skills/ /skills/
RUN npm run typecheck && npm run lint && npm test && npm run build

# --- runtime stage ---
FROM public.ecr.aws/docker/library/node:20-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /web

# The runtime runs `node` and nothing else, so it carries Debian's security fixes and no npm. The
# base image lags Debian's point releases, and its bundled npm ships its own (vulnerable) copy of
# `tar`; publish-images scans this stage and a fixable critical blocks the push.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY --from=build --chown=node:node /web/.next/standalone ./
COPY --from=build --chown=node:node /web/.next/static ./.next/static
COPY --from=build --chown=node:node /web/public ./public
COPY --from=build --chown=node:node /skills /skills

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=5 \
  CMD node -e "require('http').get('http://127.0.0.1:3000/nl',r=>process.exit(r.statusCode<500?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server.js"]
