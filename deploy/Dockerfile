# Super nó do TheAnonyBay. Build a partir da raiz do repositório:
#   docker build -f deploy/Dockerfile -t anonybay-node .
FROM node:24-slim

WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev && npm cache clean --force

COPY server/src server/src
COPY shared shared

ENV NODE_ENV=production \
    HOST=127.0.0.1 \
    PORT=4000 \
    DATA_DIR=/data
VOLUME /data
EXPOSE 4000

# Dados do nó (banco, chave do nó, .torrent, capas) ficam no volume /data
CMD ["node", "server/src/index.js"]
