# Build the standalone bundle first from the repository root:
#   yarn build && yarn workspace @graphql-mesh/hive-external-composition bundle
# Then build the image:
#   docker build -t ghcr.io/ardatan/mesh-hive-external-composition packages/hive-external-composition

FROM node:26-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3069
ENV HOST=0.0.0.0

COPY --chown=node:node bundle/index.mjs ./index.mjs

USER node

EXPOSE 3069

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3069) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "index.mjs"]
