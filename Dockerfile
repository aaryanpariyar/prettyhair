FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_FILE=/data/barber.db
WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY scripts ./scripts
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
