import express from 'express';
import http from 'http';
import cors from 'cors';
import compression from 'compression';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import { SessionStore } from './SessionStore.js';
import { YjsRoomManager } from './YjsRoomManager.js';
import { sessionsRouter } from './routes/sessions.js';

const PORT = parseInt(process.env.PORT ?? '3001', 10);
const CLIENT_URL = process.env.CLIENT_URL ?? 'http://localhost:5173';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const httpServer = http.createServer(app);
const store = new SessionStore();

// Socket.IO — attach to the HTTP server
const io = new Server(httpServer, {
  cors: { origin: CLIENT_URL },
});

const roomManager = new YjsRoomManager(io, store);

app.use(compression()); // the map and the game are text: about a quarter of the size on the wire
app.use(cors({ origin: CLIENT_URL }));
app.use(express.json());

// API routes
app.use('/api/sessions', sessionsRouter(store));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

// ---- Socket.IO: session rooms ----

// Track which socket created each session
const sessionCreators = new Map<string, string>(); // sessionId → socketId

// Grace period timers for creator disconnects (allows refresh without destroying session)
const creatorGraceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const CREATOR_GRACE_MS = 10_000; // 10 seconds to rejoin
const MAX_SESSION_USERS = 10;

// Track users per session: sessionId → Map<socketId, UserInfo>
interface UserInfo { id: string; name: string; color: string }
const sessionUsers = new Map<string, Map<string, UserInfo>>();

const COLOR_NAMES: Array<{ hex: string; label: string }> = [
  { hex: '#b0b0b0', label: 'Silver' },
  { hex: '#808080', label: 'Grey' },
  { hex: '#d0d0d0', label: 'Light' },
  { hex: '#606060', label: 'Dark' },
  { hex: '#9a9a9a', label: 'Ash' },
  { hex: '#c8c8c8', label: 'Pearl' },
  { hex: '#707070', label: 'Steel' },
  { hex: '#e0e0e0', label: 'Snow' },
];
const ANIMALS = ['Fox','Owl','Bear','Wolf','Deer','Hawk','Lynx','Hare','Crow','Pike'];

function randomUser(socketId: string): UserInfo {
  const c = COLOR_NAMES[Math.floor(Math.random() * COLOR_NAMES.length)];
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  return { id: socketId, name: `${c.label} ${animal}`, color: c.hex };
}

function getUserList(sessionId: string): UserInfo[] {
  return Array.from(sessionUsers.get(sessionId)?.values() ?? []);
}

io.on('connection', (socket) => {
  let currentSession: string | null = null;
  let userInfo: UserInfo | null = null;

  socket.on('create-session', async (sessionId: string) => {
    const session = await store.getSession(sessionId);
    if (!session) return;

    currentSession = sessionId;
    userInfo = randomUser(socket.id);
    sessionCreators.set(sessionId, socket.id);

    if (!sessionUsers.has(sessionId)) sessionUsers.set(sessionId, new Map());
    sessionUsers.get(sessionId)!.set(socket.id, userInfo);

    socket.join(sessionId);

    // Yjs: create/restore doc and bind socket
    await roomManager.getOrCreateDoc(sessionId);
    roomManager.bindSocket(socket, sessionId);

    socket.emit('session-joined', { sessionId, role: 'creator', user: userInfo, maxUsers: MAX_SESSION_USERS });
    io.to(sessionId).emit('users-updated', getUserList(sessionId));
  });

  socket.on('join-session', async (sessionId: string) => {
    const session = await store.getSession(sessionId);
    if (!session) {
      socket.emit('session-error', 'Session not found or expired');
      return;
    }

    const currentCount = sessionUsers.get(sessionId)?.size ?? 0;
    if (currentCount >= MAX_SESSION_USERS) {
      socket.emit('session-error', `Session is full (max ${MAX_SESSION_USERS} users)`);
      return;
    }

    currentSession = sessionId;
    userInfo = randomUser(socket.id);

    if (!sessionUsers.has(sessionId)) sessionUsers.set(sessionId, new Map());
    sessionUsers.get(sessionId)!.set(socket.id, userInfo);

    socket.join(sessionId);

    // Yjs: ensure doc exists and bind socket (sends full state to joiner)
    await roomManager.getOrCreateDoc(sessionId);
    roomManager.bindSocket(socket, sessionId);

    socket.emit('session-joined', { sessionId, role: 'collaborator', user: userInfo, maxUsers: MAX_SESSION_USERS });
    io.to(sessionId).emit('users-updated', getUserList(sessionId));
  });

  // Creator rejoining after refresh — reclaim ownership
  socket.on('rejoin-session', async (sessionId: string) => {
    const session = await store.getSession(sessionId);
    if (!session) {
      socket.emit('session-error', 'Session not found or expired');
      return;
    }

    // Cancel grace timer if pending
    const timer = creatorGraceTimers.get(sessionId);
    if (timer) { clearTimeout(timer); creatorGraceTimers.delete(sessionId); }

    currentSession = sessionId;
    userInfo = randomUser(socket.id);
    sessionCreators.set(sessionId, socket.id);

    if (!sessionUsers.has(sessionId)) sessionUsers.set(sessionId, new Map());
    sessionUsers.get(sessionId)!.set(socket.id, userInfo);

    socket.join(sessionId);

    // Yjs: restore doc and bind socket
    await roomManager.getOrCreateDoc(sessionId);
    roomManager.bindSocket(socket, sessionId);

    socket.emit('session-joined', { sessionId, role: 'creator', user: userInfo, maxUsers: MAX_SESSION_USERS });
    io.to(sessionId).emit('users-updated', getUserList(sessionId));
  });

  // Name change
  socket.on('update-name', (newName: string) => {
    if (!currentSession || !userInfo) return;
    const trimmed = String(newName).trim().slice(0, 24);
    if (!trimmed) return;
    userInfo.name = trimmed;
    sessionUsers.get(currentSession)?.set(socket.id, userInfo);
    io.to(currentSession).emit('users-updated', getUserList(currentSession));
  });

  // Cursor position — relay to others in room (throttled by client)
  socket.on('cursor-move', (pos: { x: number; y: number; z: number }) => {
    if (!currentSession || !userInfo) return;
    socket.to(currentSession).emit('cursor-move', {
      userId: socket.id,
      color: userInfo.color,
      name: userInfo.name,
      x: pos.x, y: pos.y, z: pos.z,
    });
  });

  socket.on('disconnect', () => {
    // Unbind Yjs listeners
    roomManager.unbindSocket(socket);
    if (!currentSession) return;
    const sid = currentSession;

    // Remove user from tracking
    sessionUsers.get(sid)?.delete(socket.id);

    if (sessionCreators.get(sid) === socket.id) {
      // Creator disconnected — start grace period (allows refresh)
      const timer = setTimeout(async () => {
        creatorGraceTimers.delete(sid);
        // If no one reclaimed creator role, destroy the session
        if (sessionCreators.get(sid) === socket.id) {
          io.to(sid).emit('session-closed', 'Creator left — session ended.');
          sessionCreators.delete(sid);
          sessionUsers.delete(sid);
          await roomManager.destroyRoom(sid);
          await store.deleteSession(sid);
        }
      }, CREATOR_GRACE_MS);
      creatorGraceTimers.set(sid, timer);
      io.to(sid).emit('users-updated', getUserList(sid));
    } else {
      io.to(sid).emit('users-updated', getUserList(sid));
    }
  });
});

// ---- Static file serving ----

const clientDist = process.env.CLIENT_DIST ?? path.resolve(__dirname, 'client');
const indexFile = path.join(clientDist, 'index.html');
let indexHtml: string | null = null;

/** Link previews (LinkedIn and others) need absolute addresses, so fill in the one this was asked for on. */
function sendIndex(req: express.Request, res: express.Response): void {
  indexHtml ??= readFileSync(indexFile, 'utf8');
  const host = req.get('host') ?? '';
  const proto = req.get('x-forwarded-proto')?.split(',')[0] === 'https' ? 'https' : req.protocol;
  const origin = /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? `${proto}://${host}` : '';
  res.set('Cache-Control', 'no-cache').type('html').send(indexHtml.replaceAll('__ORIGIN__', origin));
}

app.get(['/', '/index.html'], sendIndex);
app.use(express.static(clientDist, {
  index: false,
  setHeaders: (res, file) => {
    // Built files carry a hash in their name and never change.
    if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  },
}));
app.get('{*path}', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  sendIndex(req, res);
});

httpServer.listen(PORT, () => {
  console.log(`[TCWD Server] listening on :${PORT}`);
  console.log(`[TCWD Server] serving client from: ${clientDist}`);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('[TCWD Server] shutting down...');
  httpServer.close();
  await store.disconnect();
  process.exit(0);
});

export { app, httpServer as server, store, io };
