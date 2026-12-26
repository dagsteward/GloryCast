# ─────────────────────────────────────────────────────────────────────────────
# GloryCast stream worker — browser ingest and RTMP relay.
#
# Built from the repo ROOT, not this directory: @glorycast/encoder is a
# workspace package, and npm can only resolve the link from where the
# lockfile lives. Built from here, the install fails on a dependency that
# exists but is one directory up.
#
#     docker build -f services/stream-worker/Dockerfile -t glorycast-ingest .
#
# This image transcodes. A browser cannot push RTMP, so the picture arrives
# as WebM over a socket and leaves as H.264 — which is CPU per stream, and
# the reason this does not belong on the same box as the API.
# ─────────────────────────────────────────────────────────────────────────────

FROM node:20-alpine AS base
WORKDIR /app

# ── Dependencies ─────────────────────────────────────────────────────────────
FROM base AS deps
COPY package.json package-lock.json ./
COPY services/stream-worker/package.json services/stream-worker/
COPY packages/encoder/package.json packages/encoder/
RUN npm ci --workspace=@glorycast/stream-worker --include-workspace-root

# ── Build ────────────────────────────────────────────────────────────────────
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/encoder packages/encoder
COPY services/stream-worker services/stream-worker
RUN npm run build --workspace=@glorycast/encoder \
 && npm run build --workspace=@glorycast/stream-worker

# ── Runtime ──────────────────────────────────────────────────────────────────
FROM base AS runner
RUN apk add --no-cache ffmpeg

ENV NODE_ENV=production
ENV PORT=3003

COPY --from=deps  /app/node_modules ./node_modules
COPY --from=build /app/packages/encoder/dist           packages/encoder/dist
COPY --from=build /app/packages/encoder/package.json   packages/encoder/
COPY --from=build /app/services/stream-worker/dist     services/stream-worker/dist
COPY --from=build /app/services/stream-worker/package.json services/stream-worker/
COPY package.json ./

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 worker
USER worker

# 3003 API and ingest socket, 1935 RTMP in, 8088 HLS out.
EXPOSE 3003 1935 8088

CMD ["node", "services/stream-worker/dist/main.js"]
