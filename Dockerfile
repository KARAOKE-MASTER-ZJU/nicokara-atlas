ARG NODE_IMAGE=node:24.19.0-trixie-slim
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /work
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm fetch --frozen-lockfile

COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm run build
RUN pnpm pm --filter=@atlas/server deploy --prod --offline /release/server
RUN node --input-type=module -e 'import {writeFileSync} from "node:fs"; import {publicRuntimeConfigPath, runtimeConfig} from "./scripts/dev/runtime-config.ts"; writeFileSync("dist" + publicRuntimeConfigPath, JSON.stringify(runtimeConfig("ecs")) + "\n")'

FROM ${NODE_IMAGE} AS site
RUN apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-17 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    PG_DUMP=/usr/lib/postgresql/17/bin/pg_dump \
    PG_RESTORE=/usr/lib/postgresql/17/bin/pg_restore
COPY --from=build /release/server ./server
COPY --from=build /work/apps/server/resources/migrations ./server/migrations
COPY --from=build /work/dist ./dist
USER node
EXPOSE 8788
CMD ["node", "server/dist/main.js"]
