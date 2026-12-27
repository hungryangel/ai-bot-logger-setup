# SPDX-License-Identifier: MIT
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /opt/logger
ENV NODE_ENV=production LOGGER_CONTAINER=1 LOGGER_DIR=/data/state
RUN mkdir -p /data/state && chown -R node:node /data && chmod 700 /data/state
COPY package.json LICENSE ./
COPY scripts/serve.mjs scripts/diagnose.mjs scripts/robots.mjs ./scripts/
COPY scripts/lib/*.mjs ./scripts/lib/
COPY scripts/studio/*.mjs ./scripts/studio/
COPY scripts/vendor/html.mjs scripts/vendor/*.LICENSE scripts/vendor/NOTICE.md ./scripts/vendor/
COPY templates/node/*.mjs ./templates/node/
COPY templates/studio/index.html templates/studio/style.css templates/studio/view.mjs templates/studio/briefing.mjs templates/studio/briefing.css ./templates/studio/
COPY templates/referral/index.mjs templates/referral/schema.sql ./templates/referral/
COPY templates/cloudflare-receiver/schema.sql ./templates/cloudflare-receiver/
COPY templates/cloudflare-receiver/src/*.mjs ./templates/cloudflare-receiver/src/
COPY references/bot-tokens.tsv references/bot-purposes.json ./references/
USER node
EXPOSE 8787
ENTRYPOINT ["node","scripts/serve.mjs"]
