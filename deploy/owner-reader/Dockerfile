# Keep all pinned Linux runtime dependencies and the previous static chunks
# for old browser tabs. No node_modules or native binary crosses architectures.
ARG WEB_PARENT=e60cd8f248b6937f
FROM attention-production-web:$WEB_PARENT
USER root
RUN test -d /app/apps/web/.next/server && rm -r /app/apps/web/.next/server
COPY --chown=node:node next/ /app/apps/web/.next/
COPY --chown=node:node server.js /app/apps/web/server.js
USER node
