# Build the existing Nestbolt CLI from the user's existing frontend/engine repository.
FROM rust:1.98.1-bookworm AS engine
RUN apt-get update && apt-get install -y --no-install-recommends git build-essential pkg-config ca-certificates && rm -rf /var/lib/apt/lists/*
ARG NESTING_ENGINE_REPOSITORY=https://github.com/EyosiasTekalegn/NestingAi.git
ARG NESTING_ENGINE_REF=main
RUN git clone --filter=blob:none --sparse --depth 1 --branch "${NESTING_ENGINE_REF}" "${NESTING_ENGINE_REPOSITORY}" /opt/nesting-engine \
 && cd /opt/nesting-engine \
 && git sparse-checkout set Cargo.toml Cargo.lock rust-toolchain.toml crates .cargo
WORKDIR /opt/nesting-engine
RUN cargo build --release --locked -p nestbolt-cli
RUN install -D target/release/nestbolt /out/nestbolt

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
COPY --from=engine /out/nestbolt /usr/local/bin/nestbolt
ENV NESTBOLT_BIN=/usr/local/bin/nestbolt
EXPOSE 10000
CMD ["npm", "start"]
