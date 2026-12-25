# syntax=docker/dockerfile:1

# Dependabot updates the digest of the base image, on both lines.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS dependencies
WORKDIR /app
RUN npm install --global yarn@1.22.22
COPY package.json yarn.lock ./
COPY assets/package.json assets/
COPY core/package.json core/
COPY squad-server/package.json squad-server/
RUN yarn install --production --frozen-lockfile --ignore-engines

FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
# Node.js ignores the stop signal when it is the first process of a container, so tini starts it.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies /app ./
# Readable for every user, also when the files in the build folder are not.
COPY --chmod=u=rwX,go=rX . .
# SquadJS looks for config.json in its own folder. /data holds everything that belongs to the user.
RUN ln -s /data/config.json config.json && mkdir /data && chown node:node /data
# Plugins also find packages that are installed in /packages, see README.md.
RUN ln -s /packages/node_modules /node_modules
USER node
# A relative path in the config, such as that of an SQLite database, is then a path in /data.
WORKDIR /data
ENTRYPOINT ["tini", "--", "node", "/app/index.js"]
