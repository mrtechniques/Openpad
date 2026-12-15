# OpenPad Architecture & Deployment Guide

## Runtime Architecture (Active Environment)

This runtime container provides Node.js v22 without Docker, PostgreSQL, or Redis daemons. OpenPad is built as a real, production-oriented full-stack application that runs completely inside this environment:

- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind CSS v4 SPA with History API routing (`/` and `/p/:slug`), Tiptap v2 + `Y.XmlFragment` rich-text editor, `Y.Text` plain-text editor, Yjs Awareness collaborator cursors, version history preview/restore, and TXT/Markdown/PDF exports.
- **Backend (`server.ts`, `server/`)**: Express + HTTP + Socket.IO server running on port `3000`.
  - **Real-Time Sync (`server/collab.ts`)**: Real `yjs` + `y-protocols/sync` + `y-protocols/awareness` synchronization over Socket.IO rooms (`pad:<padId>`). Incremental updates are merged conflict-free, buffered, debounced, and persisted to disk.
  - **Persistence (`server/db.ts`)**: Persistent relational storage via Node 22 `node:sqlite` (`data/openpad.db`, WAL mode, foreign keys enabled) across normalized tables: `pads`, `pad_yjs_updates`, `pad_snapshots`, `pad_access`, and `pad_activities`.
  - **Security (`server/security.ts`)**: Argon2id password hashing (`hash-wasm`), SHA-256 hashed capability tokens in `HttpOnly; Secure; SameSite=None; Partitioned` cookies, origin/CSRF validation, rate limiting (`express-rate-limit`), and HTML/URL sanitization (`sanitize-html`).

## Multi-Instance Scale-Out Requirements (PostgreSQL + Redis + NestJS)

When deploying OpenPad across multiple horizontal backend instances behind a load balancer:

1. **PostgreSQL + Prisma**: Apply `/prisma/schema.prisma` (`npx prisma migrate deploy`) using the `docker-compose.yml` PostgreSQL service or a managed PostgreSQL instance. Replace `server/db.ts` SQLite queries with Prisma Client operations against the identical schema (`Pad`, `PadYjsUpdate`, `PadSnapshot`, `PadAccess`, `PadActivity`).
2. **Redis Pub/Sub & Socket.IO Adapter**: Attach `@socket.io/redis-adapter` using the Redis instance from `docker-compose.yml` so Yjs sync frames, awareness updates, and distributed locks/presence synchronize across multiple Node/NestJS workers.
3. **NestJS Gateway Migration**: `server/routes.ts` maps 1:1 to NestJS REST controllers (`PadsController`, `SnapshotsController`) and `server/collab.ts` maps 1:1 to a NestJS `@WebSocketGateway` (`CollabGateway`).
