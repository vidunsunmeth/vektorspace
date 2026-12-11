import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { SPATIAL_PRESETS } from '../shared/presets/scenes.js';
import { type CapabilityTokenService, sanitizeRoomId } from './auth.js';
import type { MultiplayerRoomHub } from './room-hub.js';
import type { SqliteRoomStore } from './room-store.js';

export interface VektorServerContext {
  store: SqliteRoomStore;
  auth: CapabilityTokenService;
  hub: MultiplayerRoomHub;
  staticWebDir?: string;
}

const MintTokenSchema = z.object({
  role: z.enum(['editor', 'spectator']),
  ttlHours: z.number().min(0.1).max(720).default(72),
});

const ApplyPresetSchema = z.object({
  presetId: z.string().min(1),
});

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage, maxBytes = 64_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('Payload too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function createVektorServer(ctx: VektorServerContext): {
  server: http.Server;
  wss: WebSocketServer;
} {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        });
        res.end();
        return;
      }

      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          status: 'ok',
          service: 'vektorspace',
          version: '1.0.0',
          protocol: 'VS-Binary-CRDT-v1',
          ...ctx.hub.getStats(),
          uptimeSec: Math.round(process.uptime()),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/presets') {
        sendJson(res, 200, {
          presets: SPATIAL_PRESETS.map((p) => ({
            id: p.id,
            title: p.title,
            description: p.description,
            nodeCount: p.scene.nodes.length,
            particleCount: p.scene.globals.particleCount,
          })),
        });
        return;
      }

      // Mint a signed HMAC-SHA256 room capability token for sharing Editor or Spectator links
      const tokenMatch = /^\/api\/rooms\/([^/]+)\/tokens$/.exec(pathname);
      if (req.method === 'POST' && tokenMatch) {
        const roomId = sanitizeRoomId(decodeURIComponent(tokenMatch[1]!));
        const body = MintTokenSchema.parse(await readJsonBody(req));
        const exp = Date.now() + Math.round(body.ttlHours * 3600 * 1000);
        const token = ctx.auth.signToken({ roomId, role: body.role, exp });
        sendJson(res, 200, { roomId, role: body.role, exp, token });
        return;
      }

      // Apply a curated 3D spatial force-field preset to an active room
      const presetMatch = /^\/api\/rooms\/([^/]+)\/preset$/.exec(pathname);
      if (req.method === 'POST' && presetMatch) {
        const roomId = sanitizeRoomId(decodeURIComponent(presetMatch[1]!));
        const body = ApplyPresetSchema.parse(await readJsonBody(req));
        const ok = ctx.hub.applyPresetToRoom(roomId, body.presetId);
        if (!ok) {
          sendJson(res, 404, { error: `Unknown preset: ${body.presetId}` });
          return;
        }
        sendJson(res, 200, { status: 'applied', roomId, presetId: body.presetId });
        return;
      }

      // Serve production WebGPU Studio frontend assets
      if (ctx.staticWebDir && fs.existsSync(ctx.staticWebDir)) {
        const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(ctx.staticWebDir, safeRel);
        if (
          resolved.startsWith(path.resolve(ctx.staticWebDir)) &&
          fs.existsSync(resolved) &&
          fs.statSync(resolved).isFile()
        ) {
          const ext = path.extname(resolved).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
          });
          fs.createReadStream(resolved).pipe(res);
          return;
        }

        if (!pathname.startsWith('/api/') && !pathname.startsWith('/ws')) {
          const indexHtml = path.join(ctx.staticWebDir, 'index.html');
          if (fs.existsSync(indexHtml)) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            fs.createReadStream(indexHtml).pipe(res);
            return;
          }
        }
      }

      sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof z.ZodError) {
        sendJson(res, 400, { error: 'Validation failed', issues: err.issues });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Server error' });
    }
  });

  // Upgrade `/ws` HTTP requests to Binary CRDT WebSockets
  server.on('upgrade', (req, socket, head) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (parsed.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      ctx.hub.handleConnection(ws, parsed.searchParams);
    });
  });

  return { server, wss };
}
