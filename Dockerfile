# The gatekeeper service.
#
# Build context is the REPO ROOT, not gatekeeper/: server.ts imports
# ../../chain/src/audit.js, so chain/src has to be inside the image. chain/src
# pulls in no runtime dependencies of its own — abi.ts is pure data and audit.ts
# imports only viem *types*, which are erased — so gatekeeper/node_modules is the
# only install needed.
FROM node:24-slim

WORKDIR /app

# Dependencies first, so edits to src/ do not re-run npm ci.
COPY gatekeeper/package.json gatekeeper/package-lock.json ./gatekeeper/
RUN cd gatekeeper && npm ci

COPY chain/src ./chain/src
COPY gatekeeper/src ./gatekeeper/src
COPY gatekeeper/tsconfig.json ./gatekeeper/

# Encrypted blobs live here. Mount a persistent volume on this path, or every
# redeploy loses the manifest and the project has to be re-seeded.
ENV IPFS_CACHE_DIR=/data/store
RUN mkdir -p /data/store

WORKDIR /app/gatekeeper

# tsx runs the TypeScript directly; there is no build step to keep in sync.
CMD ["npm", "run", "serve"]
