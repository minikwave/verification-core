# Synthetic replay only. Maintainers run the full suite in Dockerfile.railway.
FROM node:22.14.0-bookworm-slim AS replay
WORKDIR /replay
COPY package.json ./package.json
COPY LICENSE ./LICENSE
COPY src/index.js ./src/index.js
COPY src/capture-use.js ./src/capture-use.js
COPY src/adjustments.js ./src/adjustments.js
COPY examples/replay.mjs ./examples/replay.mjs
COPY scripts/railway-proof.mjs ./scripts/railway-proof.mjs
COPY test/railway-proof.test.mjs ./test/railway-proof.test.mjs
COPY conformance/post-capture-v1/cases.json ./conformance/post-capture-v1/cases.json
COPY conformance/post-capture-v1/binding-cases.json ./conformance/post-capture-v1/binding-cases.json
COPY conformance/post-capture-v1/reuse-cases.json ./conformance/post-capture-v1/reuse-cases.json
COPY conformance/post-capture-v1/policy-overrides.json ./conformance/post-capture-v1/policy-overrides.json
RUN node --test test/railway-proof.test.mjs && node examples/replay.mjs
ARG RAILWAY_GIT_COMMIT_SHA
RUN printf 'verification-core PASS %s\n' "${RAILWAY_GIT_COMMIT_SHA:-local}" > /passed \
 && node scripts/railway-proof.mjs emit "${RAILWAY_GIT_COMMIT_SHA:-local}" >> /passed \
 && node scripts/railway-proof.mjs matrix >> /passed

FROM busybox:1.37
COPY --from=replay /passed /passed
USER 65534:65534
CMD ["cat", "/passed"]
