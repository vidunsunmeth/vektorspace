#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVektorServer } from './server/app.js';
import { CapabilityTokenService } from './server/auth.js';
import { MultiplayerRoomHub } from './server/room-hub.js';
import { SqliteRoomStore } from './server/room-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const port = Number(process.env['PORT'] ?? 4420);
  const host = process.env['HOST'] ?? '127.0.0.1';
  const dataDir = path.resolve(process.env['VEKTORSPACE_DATA_DIR'] ?? '.vektorspace');
  const dbPath = path.join(dataDir, 'rooms.sqlite');
  const staticWebDir = path.resolve(__dirname, '../web/dist');

  const store = new SqliteRoomStore(dbPath);
  const auth = new CapabilityTokenService(process.env['VEKTORSPACE_HMAC_SECRET']);
  const hub = new MultiplayerRoomHub(store, auth);
  const { server, wss } = createVektorServer({ store, auth, hub, staticWebDir });

  server.listen(port, host, () => {
    console.log(`\n┌──────────────────────────────────────────────────────────────┐`);
    console.log(`│  VektorSpace — WebGPU Compute & Binary CRDT Multiplayer      │`);
    console.log(`├──────────────────────────────────────────────────────────────┤`);
    console.log(`│  Studio URL   : http://${host}:${port}                         │`);
    console.log(`│  WS Endpoint  : ws://${host}:${port}/ws                        │`);
    console.log(`│  Snapshot DB  : ${dbPath.slice(-43).padEnd(43)}│`);
    console.log(`└──────────────────────────────────────────────────────────────┘\n`);
  });

  const shutdown = async () => {
    await hub.shutdown();
    wss.close();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[VektorSpace] Fatal startup error:', err);
  process.exit(1);
});
