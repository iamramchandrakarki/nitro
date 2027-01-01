# Dockhold

> Deploy Nitro apps to Dockhold, a Docker host, using the standard Node server.

**Preset:** `node-server`

:read-more{title="Dockhold" to="https://dockhold.eu/docs/concepts/dockerfiles"}

## Set up a Dockerfile

Dockhold builds and runs your application from a `Dockerfile` and routes traffic to the port exposed via `PORT` on `0.0.0.0`.

```dockerfile [Dockerfile]
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ENV NITRO_PRESET=node-server
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/.output ./.output
ENV NITRO_HOST=0.0.0.0
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
```

## Deploy

1. Push your repository with the `Dockerfile` to GitHub.
2. Create a new app in [Dockhold](https://dockhold.eu) and connect the repository.
3. Dockhold injects `PORT` at runtime. The Node server reads it automatically.
