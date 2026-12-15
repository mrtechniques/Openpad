# OpenPad Architecture & Deployment Guide

## Runtime Architecture (Active Environment)

This runtime container provides Node.js v22 without Docker, PostgreSQL, or Redis daemons. OpenPad runs completely inside this environment:

- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind CSS v4 SPA.
  - **Entry Screen (`EntryScreen.tsx`)**: Minimal secret-code gate (`Welcome to OpenPad`) with one-click `Create New Pad` secret-code generation and `Open Pad` verification.
  - **Minimal Workspace (`PadWorkspace.tsx`)**: Full-viewport distraction-free editor (`PlainTextEditor.tsx` via `Y.Text` with no formatting toolbar; `RichTextEditor.tsx` via Tiptap + `Y.XmlFragment` + `CollaborationCursor`).
  - **Organized Settings (`SettingsDrawer.tsx`)**: 10-section settings interface (`General`, `Privacy & Access`, `Editor`, `Collaboration`, `Sharing`, `Version History`, `Export`, `Document Lifetime`, `Appearance`, `Danger Zone`).
- **Backend (`server.ts`, `server/`)**: Express + HTTP + Socket.IO server on port `3000`.
  - **Real-Time Sync (`server/collab.ts`)**: `yjs` + `y-protocols/sync` + `y-protocols/awareness` over Socket.IO rooms (`pad:<padId>`), enforcing server-side `collaborationEnabled`, `linkAccessEnabled`, and `allowEditing` (blocking write frames from read-only sockets).
  - **Persistence (`server/db.ts`)**: Persistent relational storage via Node 22 `node:sqlite` (`data/openpad.db`, WAL mode, foreign keys enabled) across normalized tables matching `/prisma/schema.prisma`: `pads`, `document_updates`, `pad_snapshots`, `pad_access`, `anonymous_sessions`, and `pad_activities`.
  - **Security (`server/security.ts`)**: High-entropy `OP-` / `CO-` secret codes stored exclusively as SHA-256 hashes (non-recoverable from database), Argon2id password hashing (`hash-wasm`), `HttpOnly; Secure; SameSite=None; Partitioned` session cookies, origin/CSRF validation, rate limiting, and HTML/URL sanitization.

## Multi-Instance Scale-Out Requirements (PostgreSQL + Redis + NestJS)

When deploying OpenPad across multiple horizontal backend instances behind a load balancer:

1. **PostgreSQL + Prisma**: Apply `/prisma/schema.prisma` (`npx prisma migrate deploy`) using the `docker-compose.yml` PostgreSQL service (`Pad`, `PadAccess`, `PadSnapshot`, `PadActivity`, `AnonymousSession`, `DocumentUpdate`).
2. **Redis Pub/Sub & Socket.IO Adapter**: Attach `@socket.io/redis-adapter` using the Redis instance from `docker-compose.yml` so Yjs sync frames, awareness updates, and distributed session presence synchronize across multiple Node/NestJS workers.
3. **NestJS Gateway Migration**: `server/routes.ts` maps 1:1 to NestJS REST controllers and `server/collab.ts` maps 1:1 to a NestJS `@WebSocketGateway`.
