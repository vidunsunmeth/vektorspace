import type { CrdtFieldCode, CrdtRegisterOp, CrdtRegisterValue } from '../crdt/scene-crdt.js';
import type { PeerPresenceState, RoomRole } from '../types/scene.js';

/**
 * Custom Zero-JSON Binary Wire Protocol (`Uint8Array` + `DataView`).
 *
 * Frame Header Layout (4 bytes):
 *   Byte 0 : Magic 0x56 ('V')
 *   Byte 1 : Magic 0x53 ('S')
 *   Byte 2 : Protocol Version 0x01
 *   Byte 3 : PacketOpcode (0x01 .. 0x09)
 *
 * All multi-byte numbers are encoded in Little-Endian IEEE-754 / two's-complement order,
 * matching x86_64 and ARM64 GPU native endianness.
 */
const MAGIC_0 = 0x56;
const MAGIC_1 = 0x53;
const PROTOCOL_VERSION = 0x01;

export const enum PacketOpcode {
  WELCOME = 0x01,
  CRDT_SNAPSHOT = 0x02,
  CRDT_DELTA = 0x03,
  PRESENCE_UPDATE = 0x04,
  PEER_LEAVE = 0x05,
  PING = 0x06,
  PONG = 0x07,
  PROTOCOL_ERROR = 0x08,
  BOT_CONTROL = 0x09,
}

const enum ValueTag {
  FLOAT64 = 1,
  STRING = 2,
  BOOL_FALSE = 3,
  BOOL_TRUE = 4,
}

export type DecodedWirePacket =
  | {
      opcode: PacketOpcode.WELCOME;
      peerId: string;
      roomId: string;
      role: RoomRole;
      botActive: boolean;
    }
  | {
      opcode: PacketOpcode.CRDT_SNAPSHOT | PacketOpcode.CRDT_DELTA;
      ops: CrdtRegisterOp[];
    }
  | {
      opcode: PacketOpcode.PRESENCE_UPDATE;
      presence: PeerPresenceState;
    }
  | {
      opcode: PacketOpcode.PEER_LEAVE;
      peerId: string;
    }
  | {
      opcode: PacketOpcode.PING | PacketOpcode.PONG;
      clientTimestampMs: number;
    }
  | {
      opcode: PacketOpcode.PROTOCOL_ERROR;
      code: number;
      message: string;
    }
  | {
      opcode: PacketOpcode.BOT_CONTROL;
      enabled: boolean;
    };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

class BinaryWriter {
  private buf: Uint8Array;
  private view: DataView;
  private offset = 0;

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extraBytes: number): void {
    if (this.offset + extraBytes <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < this.offset + extraBytes) nextCap *= 2;
    const grown = new Uint8Array(nextCap);
    grown.set(this.buf);
    this.buf = grown;
    this.view = new DataView(this.buf.buffer);
  }

  public writeHeader(opcode: PacketOpcode): void {
    this.ensure(4);
    this.buf[this.offset++] = MAGIC_0;
    this.buf[this.offset++] = MAGIC_1;
    this.buf[this.offset++] = PROTOCOL_VERSION;
    this.buf[this.offset++] = opcode;
  }

  public writeU8(val: number): void {
    this.ensure(1);
    this.view.setUint8(this.offset, val & 0xff);
    this.offset += 1;
  }

  public writeU16(val: number): void {
    this.ensure(2);
    this.view.setUint16(this.offset, val & 0xffff, true);
    this.offset += 2;
  }

  public writeU32(val: number): void {
    this.ensure(4);
    this.view.setUint32(this.offset, val >>> 0, true);
    this.offset += 4;
  }

  public writeF32(val: number): void {
    this.ensure(4);
    this.view.setFloat32(this.offset, val, true);
    this.offset += 4;
  }

  public writeF64(val: number): void {
    this.ensure(8);
    this.view.setFloat64(this.offset, val, true);
    this.offset += 8;
  }

  public writeShortString(str: string): void {
    const encoded = textEncoder.encode(str);
    if (encoded.length > 255) {
      const sliced = encoded.subarray(0, 255);
      this.writeU8(255);
      this.ensure(255);
      this.buf.set(sliced, this.offset);
      this.offset += 255;
      return;
    }
    this.writeU8(encoded.length);
    this.ensure(encoded.length);
    this.buf.set(encoded, this.offset);
    this.offset += encoded.length;
  }

  public finish(): Uint8Array {
    return this.buf.slice(0, this.offset);
  }
}

class BinaryReader {
  private readonly buf: Uint8Array;
  private readonly view: DataView;
  private offset = 0;

  constructor(bytes: Uint8Array) {
    this.buf = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private assertRemaining(bytesNeeded: number): void {
    if (this.offset + bytesNeeded > this.buf.byteLength) {
      throw new Error(
        `Truncated VektorSpace binary frame at offset ${this.offset} (need ${bytesNeeded}B, total ${this.buf.byteLength}B)`,
      );
    }
  }

  public readHeader(): PacketOpcode {
    this.assertRemaining(4);
    const m0 = this.buf[this.offset++];
    const m1 = this.buf[this.offset++];
    const ver = this.buf[this.offset++];
    const op = this.buf[this.offset++]!;
    if (m0 !== MAGIC_0 || m1 !== MAGIC_1) {
      throw new Error('Invalid VektorSpace binary frame magic header');
    }
    if (ver !== PROTOCOL_VERSION) {
      throw new Error(`Unsupported binary protocol version: ${ver}`);
    }
    return op as PacketOpcode;
  }

  public readU8(): number {
    this.assertRemaining(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  public readU16(): number {
    this.assertRemaining(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  public readU32(): number {
    this.assertRemaining(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  public readF32(): number {
    this.assertRemaining(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  public readF64(): number {
    this.assertRemaining(8);
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  public readShortString(): string {
    const len = this.readU8();
    this.assertRemaining(len);
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return textDecoder.decode(slice);
  }
}

function roleToByte(role: RoomRole): number {
  return role === 'owner' ? 0 : role === 'editor' ? 1 : 2;
}

function byteToRole(b: number): RoomRole {
  return b === 0 ? 'owner' : b === 1 ? 'editor' : 'spectator';
}

export function encodeWelcomeFrame(params: {
  peerId: string;
  roomId: string;
  role: RoomRole;
  botActive: boolean;
}): Uint8Array {
  const w = new BinaryWriter(96);
  w.writeHeader(PacketOpcode.WELCOME);
  w.writeShortString(params.peerId);
  w.writeShortString(params.roomId);
  w.writeU8(roleToByte(params.role));
  w.writeU8(params.botActive ? 1 : 0);
  return w.finish();
}

export function encodeCrdtOpsFrame(
  opcode: PacketOpcode.CRDT_SNAPSHOT | PacketOpcode.CRDT_DELTA,
  ops: ReadonlyArray<CrdtRegisterOp>,
): Uint8Array {
  const w = new BinaryWriter(16 + ops.length * 36);
  w.writeHeader(opcode);
  w.writeU32(ops.length);

  for (const op of ops) {
    w.writeShortString(op.entityId);
    w.writeU8(op.field);
    w.writeF64(op.hlc.wallMs);
    w.writeU16(op.hlc.logical);
    w.writeShortString(op.hlc.peerId);

    if (typeof op.value === 'number') {
      w.writeU8(ValueTag.FLOAT64);
      w.writeF64(op.value);
    } else if (typeof op.value === 'boolean') {
      w.writeU8(op.value ? ValueTag.BOOL_TRUE : ValueTag.BOOL_FALSE);
    } else {
      w.writeU8(ValueTag.STRING);
      w.writeShortString(op.value);
    }
  }

  return w.finish();
}

export function encodePresenceFrame(p: PeerPresenceState): Uint8Array {
  const w = new BinaryWriter(96);
  w.writeHeader(PacketOpcode.PRESENCE_UPDATE);
  w.writeShortString(p.peerId);
  w.writeShortString(p.displayName);
  w.writeU8(roleToByte(p.role));
  w.writeShortString(p.colorHex);
  w.writeF32(p.cameraPos[0]);
  w.writeF32(p.cameraPos[1]);
  w.writeF32(p.cameraPos[2]);
  w.writeF32(p.cursorWorld[0]);
  w.writeF32(p.cursorWorld[1]);
  w.writeF32(p.cursorWorld[2]);
  w.writeShortString(p.selectedNodeId ?? '');
  w.writeU8(p.isBot ? 1 : 0);
  w.writeF64(p.updatedAt);
  return w.finish();
}

export function encodePeerLeaveFrame(peerId: string): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeHeader(PacketOpcode.PEER_LEAVE);
  w.writeShortString(peerId);
  return w.finish();
}

export function encodePingFrame(clientTimestampMs: number): Uint8Array {
  const w = new BinaryWriter(12);
  w.writeHeader(PacketOpcode.PING);
  w.writeF64(clientTimestampMs);
  return w.finish();
}

export function encodePongFrame(clientTimestampMs: number): Uint8Array {
  const w = new BinaryWriter(12);
  w.writeHeader(PacketOpcode.PONG);
  w.writeF64(clientTimestampMs);
  return w.finish();
}

export function encodeProtocolErrorFrame(code: number, message: string): Uint8Array {
  const w = new BinaryWriter(128);
  w.writeHeader(PacketOpcode.PROTOCOL_ERROR);
  w.writeU16(code);
  w.writeShortString(message);
  return w.finish();
}

export function encodeBotControlFrame(enabled: boolean): Uint8Array {
  const w = new BinaryWriter(8);
  w.writeHeader(PacketOpcode.BOT_CONTROL);
  w.writeU8(enabled ? 1 : 0);
  return w.finish();
}

export function decodeWireFrame(bytes: Uint8Array): DecodedWirePacket {
  const r = new BinaryReader(bytes);
  const opcode = r.readHeader();

  switch (opcode) {
    case PacketOpcode.WELCOME: {
      const peerId = r.readShortString();
      const roomId = r.readShortString();
      const role = byteToRole(r.readU8());
      const botActive = r.readU8() === 1;
      return { opcode, peerId, roomId, role, botActive };
    }

    case PacketOpcode.CRDT_SNAPSHOT:
    case PacketOpcode.CRDT_DELTA: {
      const count = r.readU32();
      if (count > 100_000) {
        throw new Error(`CRDT op count exceeds protocol safety cap: ${count}`);
      }
      const ops: CrdtRegisterOp[] = [];
      for (let i = 0; i < count; i++) {
        const entityId = r.readShortString();
        const field = r.readU8() as CrdtFieldCode;
        const wallMs = r.readF64();
        const logical = r.readU16();
        const peerId = r.readShortString();
        const tag = r.readU8() as ValueTag;

        let value: CrdtRegisterValue;
        if (tag === ValueTag.FLOAT64) {
          value = r.readF64();
        } else if (tag === ValueTag.BOOL_TRUE) {
          value = true;
        } else if (tag === ValueTag.BOOL_FALSE) {
          value = false;
        } else if (tag === ValueTag.STRING) {
          value = r.readShortString();
        } else {
          throw new Error(`Unknown binary value tag: ${tag}`);
        }

        ops.push({
          entityId,
          field,
          value,
          hlc: { wallMs, logical, peerId },
        });
      }
      return { opcode, ops };
    }

    case PacketOpcode.PRESENCE_UPDATE: {
      const peerId = r.readShortString();
      const displayName = r.readShortString();
      const role = byteToRole(r.readU8());
      const colorHex = r.readShortString();
      const cx = r.readF32();
      const cy = r.readF32();
      const cz = r.readF32();
      const wx = r.readF32();
      const wy = r.readF32();
      const wz = r.readF32();
      const sel = r.readShortString();
      const isBot = r.readU8() === 1;
      const updatedAt = r.readF64();

      return {
        opcode,
        presence: {
          peerId,
          displayName,
          role,
          colorHex,
          cameraPos: [cx, cy, cz],
          cursorWorld: [wx, wy, wz],
          selectedNodeId: sel.length > 0 ? sel : null,
          isBot,
          updatedAt,
        },
      };
    }

    case PacketOpcode.PEER_LEAVE:
      return { opcode, peerId: r.readShortString() };

    case PacketOpcode.PING:
    case PacketOpcode.PONG:
      return { opcode, clientTimestampMs: r.readF64() };

    case PacketOpcode.PROTOCOL_ERROR: {
      const code = r.readU16();
      const message = r.readShortString();
      return { opcode, code, message };
    }

    case PacketOpcode.BOT_CONTROL:
      return { opcode, enabled: r.readU8() === 1 };

    default:
      throw new Error(`Unrecognized VektorSpace packet opcode: 0x${Number(opcode).toString(16)}`);
  }
}
