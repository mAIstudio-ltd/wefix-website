FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server ./server
COPY locales ./locales
COPY assets ./assets
COPY css ./css
COPY js ./js
COPY index.html privacy.html terms.html acceptable-use.html cookies.html 404.html ./
ARG RELEASE_TAG=v0.0.0
ARG RELEASE_SHA=0000000000000000000000000000000000000000
LABEL org.opencontainers.image.version=$RELEASE_TAG org.opencontainers.image.revision=$RELEASE_SHA
ENV NODE_ENV=production PORT=3000 RELEASE_TAG=$RELEASE_TAG RELEASE_SHA=$RELEASE_SHA
USER node
EXPOSE 3000
CMD ["node","server/index.mjs"]
