# One process, one database file on the volume /data. Build and run:
#   docker build -t gateway .
#   docker run --init -d --name gateway -p 127.0.0.1:8787:8787 -v gateway-data:/data --env-file .env gateway
#   docker exec gateway node scripts/keys.js create my-team
#   docker exec gateway node scripts/backup.mjs /data/backup.db
# --init passes "docker stop" on to node. Publish the port beyond 127.0.0.1 only behind TLS: keys travel in the request.
FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 KIF_DB=/data/ledger.db
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
# .dockerignore is an allowlist: no .env, key, ledger or private note can get in here
COPY . .
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
