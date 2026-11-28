# docker build --build-arg APP=shop|analytics .

# Only the app and the workspace packages it depends on
FROM node:24-alpine AS prune
ARG APP
WORKDIR /app
COPY . .
RUN npx -y turbo@2.11.13 prune @outbox/${APP} --docker

# Build stage
FROM node:24-alpine AS build
ARG APP
WORKDIR /app
COPY --from=prune /app/out/json/ .
RUN npm ci
COPY --from=prune /app/out/full/ .
COPY tsconfig.base.json .
RUN npx turbo run build --filter=@outbox/${APP}

FROM node:24-alpine
ARG APP
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prune /app/out/json/ .
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/apps/${APP}/dist apps/${APP}/dist
COPY --from=build /app/apps/${APP}/prisma apps/${APP}/prisma
WORKDIR /app/apps/${APP}
USER node
CMD ["node", "dist/src/main.js"]
