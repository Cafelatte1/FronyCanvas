FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.mjs ./
COPY frontend ./frontend
COPY shared ./shared
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV FRONYCANVAS_HOST=0.0.0.0 PORT=5001 FRONYCANVAS_DATA_DIR=/data NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY backend ./backend
COPY shared ./shared
EXPOSE 5001
CMD ["node", "backend/index.mjs"]
