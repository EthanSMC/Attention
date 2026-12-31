# An immutable overlay on the same Node 24.11.1 image as the verified reader.
ARG READER_BASE=attention-production-fetcher:e60cd8f248b6937f
FROM ${READER_BASE}
USER root
RUN mkdir -p /var/run/attention-writer /var/lib/attention-writer \
    && chown node:node /var/run/attention-writer /var/lib/attention-writer \
    && chmod 0700 /var/run/attention-writer /var/lib/attention-writer
COPY --chown=node:node index.cjs hl.cjs /app/
USER node
