import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { CollaborationManager } from './server/collab.ts';
import { OpenPadDatabase } from './server/db.ts';
import { createApiRouter } from './server/routes.ts';

dotenv.config();

export function createOpenPadServer(options?: { dbPath?: string }) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '512kb' }));
  app.use(cookieParser());

  const db = new OpenPadDatabase(options?.dbPath);
  const collab = new CollaborationManager(db);

  app.use('/api', createApiRouter(db, collab));

  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    path: '/socket.io',
    maxHttpBufferSize: 1_000_000,
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
      if (!origin) {
        callback(null, true);
        return;
      }
      try {
        const originHost = new URL(origin).host;
        if (host && originHost === host) {
          callback(null, true);
          return;
        }
        const extra = (process.env.OPENPAD_ALLOWED_ORIGINS || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (extra.includes(origin)) {
          callback(null, true);
          return;
        }
        callback('Origin not allowed', false);
      } catch {
        callback('Invalid origin', false);
      }
    },
  });

  collab.attachSocketServer(io);

  return { app, server, io, db, collab };
}

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';
  const { app, server, db, collab } = createOpenPadServer();

  // Periodically prune expired pads every 5 minutes
  const pruneInterval = setInterval(() => {
    db.purgeExpiredPads();
  }, 5 * 60 * 1000);

  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(port, '0.0.0.0', () => {
    console.log(`OpenPad server listening on http://0.0.0.0:${port}`);
  });

  const gracefulShutdown = () => {
    clearInterval(pruneInterval);
    collab.shutdown();
    db.close();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
}

// Only start HTTP listener when executed directly (not when imported by Vitest)
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start OpenPad server:', err);
    process.exit(1);
  });
}
