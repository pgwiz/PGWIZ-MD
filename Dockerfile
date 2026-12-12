# ==========================================
# High-Performance Ultra-Low-Latency Production Dockerfile
# Base: Debian Bookworm Slim, Node 22 LTS (Baileys 7.x is ESM-only; the CJS
# codebase loads it via require(esm), unflagged since Node 22.12 — engines
# in package.json is >=22.12.0. Do not downgrade to Node 20.)
# ==========================================

# Stage 1: Build & Compile Native C++ Addons
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# Install native compilation dependencies for better-sqlite3 and C++ crypto bindings
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    build-essential \
    git \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Copy package manifests first for optimal build cache (explicit names:
# package*.json would also match stray backup lockfiles)
COPY package.json package-lock.json ./

# Reproducible install from the committed lockfile (exact Baileys pin, no
# git dependencies). npm install here previously floated versions per deploy.
RUN npm ci --legacy-peer-deps --omit=dev --no-audit --no-fund

# ==========================================
# Stage 2: Ultra-Low-Latency Production Runner
# ==========================================
FROM node:22-bookworm-slim AS runner

WORKDIR /app

# Install high-performance runtime libraries for media processing & networking
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    webp \
    git \
    curl \
    ca-certificates \
    tzdata \
    && rm -rf /var/lib/apt/lists/*

# Performance Environment Optimization:
# - UV_THREADPOOL_SIZE=16: Eliminates libuv thread contention between crypto, sqlite3, and DNS
# - NODE_ENV=production: Enables V8 optimized inline caching
ENV NODE_ENV=production \
    UV_THREADPOOL_SIZE=16 \
    PORT=5000 \
    DB_URL="./data/baileys_store.db"

# Copy pre-compiled dependencies from builder stage
COPY --from=builder /app/node_modules ./node_modules

# Copy application source files (.dockerignore keeps session/, .env and
# local node_modules out of the image)
COPY . .

# Ensure writable directories for session and database
RUN mkdir -p /app/session /app/data && chmod -R 777 /app/session /app/data

# Expose HTTP healthcheck port
EXPOSE 5000

# Launch with optimized V8 heap (512MB headroom prevents Stop-The-World GC latency spikes)
CMD ["node", "--max-old-space-size=512", "index.js"]
