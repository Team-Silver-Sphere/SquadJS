# syntax=docker/dockerfile:1

FROM node:26-trixie-slim AS dependencies
WORKDIR /app
RUN npm install --global yarn@1.22.22
COPY package.json yarn.lock ./
COPY assets/package.json assets/
COPY core/package.json core/
COPY squad-server/package.json squad-server/
RUN yarn install --production --frozen-lockfile --ignore-engines

FROM node:26-trixie-slim
# Node.js ignores the stop signal when it is the first process of a container, so tini starts it.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies /app ./
COPY . .
# SquadJS looks for config.json in its own folder. /data holds everything that belongs to the user.
RUN ln -s /data/config.json config.json && mkdir /data && chown node:node /data
# Plugins also find packages that are installed in /packages, see README.md.
RUN ln -s /packages/node_modules /node_modules
USER node
# A relative path in the config, such as that of an SQLite database, is then a path in /data.
WORKDIR /data
ENTRYPOINT ["tini", "--", "node", "/app/index.js"]
