# OpenPad Architecture & Deployment Guide

## Runtime Architecture (Active Environment)

This runtime container provides Node.js v22 without Docker, PostgreSQL, or Redis daemons. OpenPad runs completely inside this environment:

- **Frontend (`src/`, `shared/path.ts`)**: React 19 + TypeScript + Tailwind CSS v4 SPA.
  - **Catch-All URL Routing (`App.tsx`, `shared/path.ts`)**: Every valid URL path maps directly to an independent writing space (`/` → `root`, `/123` → `123`, `/aj/23` → `aj/23`, `/team/meeting/2026` → `team/meeting/2026`). Visiting `/` or any nested path immediately opens a functional editor with no welcome, login, or pad-selection screen.
  - **Minimal Workspace (`PadWorkspace.tsx`)**: Full-viewport distraction-free editor (`PlainTextEditor.tsx` via `Y.Text` with keyboard-activated Find & Replace and optional line numbers; `RichTextEditor.tsx` via Tiptap + `Y.XmlFragment` + `CollaborationCursor`).
  - **10-Section Settings (`SettingsDrawer.tsx`)**: `General` (title, canonical path, owner recovery key, anonymous identity), `Privacy & Access`, `Editor`, `Collaboration`, `Sharing`, `Version History`, `Export`, `Document Expiration`, `Appearance`, and `Danger Zone`.
- **Backend (`server.ts`, `server/`)**: Express + HTTP + Socket.IO server on port `3000`.
  - **Atomic Path Resolution (`server/routes.ts`, `server/db.ts`)**: `POST /api/pads/resolve` normalizes canonical paths, atomically creates unseen documents (`INSERT OR IGNORE` on `UNIQUE(canonical_path)`), and issues an `HttpOnly` owner capability cookie exclusively to the document creator's browser.
  - **Real-Time Sync (`server/collab.ts`)**: `yjs` + `y-protocols/sync` + `y-protocols/awareness` over Socket.IO rooms (`pad:<padId>`), enforcing `visibility` (`UNLISTED`, `PUBLIC`, `PRIVATE`, `PASSWORD_PROTECTED`), `collaborationEnabled`, `linkAccessEnabled`, and `allowEditing` (blocking write frames from read-only sockets).
  - **Persistence (`server/db.ts`)**: Persistent relational storage via Node 22 `node:sqlite` (`data/openpad.db`, WAL mode, foreign keys enabled) across normalized tables matching `/prisma/schema.prisma`: `pads`, `document_updates`, `pad_snapshots`, `pad_access`, `anonymous_sessions`, and `pad_activities`.
  - **Security (`server/security.ts`)**: SHA-256 hashed owner capability tokens and `OPR-` owner recovery keys, Argon2id password hashing (`hash-wasm`), `HttpOnly; Secure; SameSite=None; Partitioned` cookies, origin/CSRF validation, rate limiting, and HTML/URL sanitization.

## Multi-Instance Scale-Out Requirements (PostgreSQL + Redis + NestJS)

When deploying OpenPad across multiple horizontal backend instances behind a load balancer:

1. **PostgreSQL + Prisma**: Apply `/prisma/schema.prisma` (`npx prisma migrate deploy`) using the `docker-compose.yml` PostgreSQL service (`Pad`, `PadAccess`, `PadSnapshot`, `PadActivity`, `AnonymousSession`, `DocumentUpdate`).
2. **Redis Pub/Sub & Socket.IO Adapter**: Attach `@socket.io/redis-adapter` using the Redis instance from `docker-compose.yml` so Yjs sync frames, awareness updates, and distributed session presence synchronize across multiple Node/NestJS workers.
3. **NestJS Gateway Migration**: `server/routes.ts` maps 1:1 to NestJS REST controllers and `server/collab.ts` maps 1:1 to a NestJS `@WebSocketGateway`.
