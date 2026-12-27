FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 BACKUP_DIR=/data/backups
# pg_dump for Admin → Make a backup, and scripts/backup.js
RUN apk add --no-cache postgresql17-client
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --production --frozen-lockfile && yarn cache clean
COPY server.js ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
