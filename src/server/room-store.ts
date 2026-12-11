import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CrdtRegisterOp } from '../shared/crdt/scene-crdt.js';
import {
  decodeWireFrame,
  encodeCrdtOpsFrame,
  PacketOpcode,
} from '../shared/protocol/binary-codec.js';

export interface StoredRoomSummary {
  roomId: string;
  opCount: number;
  byteSize: number;
  updatedAt: number;
}

/**
 * Persists compacted binary CRDT room snapshots in Node 24 native SQLite (`WAL` mode).
 * Late-joining peers hydrate full 3D force-field scenes directly from binary `BLOB` columns
 * in `<5ms` without replaying unbounded historical edit logs.
 */
export class SqliteRoomStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS crdt_rooms (
        room_id TEXT PRIMARY KEY,
        snapshot_blob BLOB NOT NULL,
        op_count INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  public saveRoomSnapshot(roomId: string, ops: ReadonlyArray<CrdtRegisterOp>, nowMs = Date.now()): void {
    if (this.closed) return;
    const binaryBlob = encodeCrdtOpsFrame(PacketOpcode.CRDT_SNAPSHOT, ops);
    this.db
      .prepare(
        `
        INSERT INTO crdt_rooms (room_id, snapshot_blob, op_count, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(room_id) DO UPDATE SET
          snapshot_blob = excluded.snapshot_blob,
          op_count = excluded.op_count,
          updated_at = excluded.updated_at
      `,
      )
      .run(roomId, binaryBlob, ops.length, nowMs);
  }

  public loadRoomSnapshot(roomId: string): CrdtRegisterOp[] | null {
    const row = this.db
      .prepare(`SELECT snapshot_blob FROM crdt_rooms WHERE room_id = ?`)
      .get(roomId) as unknown as { snapshot_blob: Uint8Array } | undefined;

    if (!row || !row.snapshot_blob) return null;
    const bytes = new Uint8Array(
      row.snapshot_blob.buffer,
      row.snapshot_blob.byteOffset,
      row.snapshot_blob.byteLength,
    );
    const decoded = decodeWireFrame(bytes);
    if (decoded.opcode !== PacketOpcode.CRDT_SNAPSHOT) return null;
    return decoded.ops;
  }

  public listRooms(): StoredRoomSummary[] {
    const rows = this.db
      .prepare(
        `SELECT room_id, op_count, LENGTH(snapshot_blob) AS byte_size, updated_at FROM crdt_rooms ORDER BY updated_at DESC LIMIT 50`,
      )
      .all() as unknown as Array<{
      room_id: string;
      op_count: number;
      byte_size: number;
      updated_at: number;
    }>;

    return rows.map((r) => ({
      roomId: r.room_id,
      opCount: r.op_count,
      byteSize: r.byte_size,
      updatedAt: r.updated_at,
    }));
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
