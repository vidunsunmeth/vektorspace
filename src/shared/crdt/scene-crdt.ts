import type {
  ForceFieldKind,
  GlobalShaderParams,
  SpatialForceNode,
  SpatialSceneState,
  Vec3,
} from '../types/scene.js';
import { compareHlc, HybridLogicalClock, type HlcTimestamp } from './hlc.js';

export const GLOBAL_ENTITY_ID = '__globals__';

/**
 * Compact numeric field codes serialized as a single `uint8` byte on the wire.
 */
export const enum CrdtFieldCode {
  // Force-node entity fields (1..15)
  NODE_TOMBSTONE = 1,
  NODE_NAME = 2,
  NODE_KIND = 3,
  NODE_POS_X = 4,
  NODE_POS_Y = 5,
  NODE_POS_Z = 6,
  NODE_STRENGTH = 7,
  NODE_RADIUS = 8,
  NODE_SPIN = 9,
  NODE_COLOR = 10,
  NODE_ENABLED = 11,

  // Global compute/render shader fields (32..47)
  GLOBAL_PARTICLE_COUNT = 32,
  GLOBAL_TURBULENCE = 33,
  GLOBAL_NOISE_SCALE = 34,
  GLOBAL_DAMPING = 35,
  GLOBAL_TIME_SCALE = 36,
  GLOBAL_POINT_SIZE = 37,
  GLOBAL_PRIMARY_HUE = 38,
  GLOBAL_SECONDARY_HUE = 39,
}

export type CrdtRegisterValue = number | string | boolean;

export interface CrdtRegisterOp {
  readonly entityId: string;
  readonly field: CrdtFieldCode;
  readonly value: CrdtRegisterValue;
  readonly hlc: HlcTimestamp;
}

interface RegisterCell {
  value: CrdtRegisterValue;
  hlc: HlcTimestamp;
}

interface UndoTransaction {
  before: Array<{ entityId: string; field: CrdtFieldCode; value: CrdtRegisterValue }>;
  after: Array<{ entityId: string; field: CrdtFieldCode; value: CrdtRegisterValue }>;
}

export const DEFAULT_GLOBALS: GlobalShaderParams = {
  particleCount: 65536,
  turbulence: 1.35,
  noiseScale: 0.42,
  damping: 0.965,
  timeScale: 1.0,
  pointSize: 2.3,
  primaryHue: 195,
  secondaryHue: 280,
};

const VALID_KINDS = new Set<ForceFieldKind>(['attractor', 'vortex', 'repulsor', 'torus']);

/**
 * Fine-Grained Field-Level Delta/State `LWW-Element-Map` CRDT for 3D Spatial Scenes.
 *
 * Algebraic Join-Semilattice Guarantees:
 * - Commutativity : `A.merge(B)` == `B.merge(A)`
 * - Associativity : `(A.merge(B)).merge(C)` == `A.merge(B.merge(C))`
 * - Idempotency   : `A.merge(op); A.merge(op)` == `A.merge(op)`
 *
 * Because each `(entityId, CrdtFieldCode)` cell is an independent HLC-ordered register,
 * two peers concurrently dragging a 3D node's position and tweaking its shader strength
 * during a network partition merge cleanly with ZERO lost updates.
 */
export class SceneCrdtDoc {
  public readonly clock: HybridLogicalClock;
  private readonly registers = new Map<string, Map<CrdtFieldCode, RegisterCell>>();
  private readonly undoStack: UndoTransaction[] = [];
  private readonly redoStack: UndoTransaction[] = [];
  private readonly maxUndoDepth = 50;

  constructor(peerId: string, initialNowMs = Date.now()) {
    this.clock = new HybridLogicalClock(peerId, initialNowMs);
  }

  /**
   * Applies an array of incoming (or local) delta operations.
   * Returns ONLY the subset of operations that strictly advanced local register state
   * (enabling zero-loop delta forwarding on the server hub!).
   */
  public applyOps(ops: ReadonlyArray<CrdtRegisterOp>, nowMs = Date.now()): CrdtRegisterOp[] {
    const winningOps: CrdtRegisterOp[] = [];

    for (const op of ops) {
      if (op.hlc.peerId !== this.clock.peerId) {
        this.clock.observeRemote(op.hlc, nowMs);
      }

      let entityMap = this.registers.get(op.entityId);
      if (!entityMap) {
        entityMap = new Map<CrdtFieldCode, RegisterCell>();
        this.registers.set(op.entityId, entityMap);
      }

      const existing = entityMap.get(op.field);
      if (!existing || compareHlc(op.hlc, existing.hlc) > 0) {
        entityMap.set(op.field, { value: op.value, hlc: op.hlc });
        winningOps.push(op);
      }
    }

    return winningOps;
  }

  /**
   * Exports the full state of all registers as an order-independent snapshot array.
   */
  public exportSnapshotOps(): CrdtRegisterOp[] {
    const all: CrdtRegisterOp[] = [];
    for (const [entityId, fields] of this.registers.entries()) {
      for (const [field, cell] of fields.entries()) {
        all.push({
          entityId,
          field,
          value: cell.value,
          hlc: cell.hlc,
        });
      }
    }
    return all;
  }

  /**
   * Garbage-collects tombstoned entities older than `olderThanMs` to bound snapshot size,
   * keeping only the tombstone marker cell so stale resurrected packets remain rejected.
   */
  public compactTombstones(olderThanMs: number): number {
    let compacted = 0;
    for (const [entityId, fields] of this.registers.entries()) {
      if (entityId === GLOBAL_ENTITY_ID) continue;
      const tomb = fields.get(CrdtFieldCode.NODE_TOMBSTONE);
      if (tomb && tomb.value === true && tomb.hlc.wallMs < olderThanMs && fields.size > 1) {
        fields.clear();
        fields.set(CrdtFieldCode.NODE_TOMBSTONE, tomb);
        compacted++;
      }
    }
    return compacted;
  }

  /**
   * Upserts a complete 3D spatial force node (recording a single atomic Undo transaction).
   */
  public upsertForceNode(
    node: SpatialForceNode,
    options: { recordUndo?: boolean; nowMs?: number } = {},
  ): CrdtRegisterOp[] {
    const entries: Array<{ entityId: string; field: CrdtFieldCode; value: CrdtRegisterValue }> = [
      { entityId: node.id, field: CrdtFieldCode.NODE_TOMBSTONE, value: false },
      { entityId: node.id, field: CrdtFieldCode.NODE_NAME, value: node.name.slice(0, 48) },
      { entityId: node.id, field: CrdtFieldCode.NODE_KIND, value: node.kind },
      { entityId: node.id, field: CrdtFieldCode.NODE_POS_X, value: node.position[0] },
      { entityId: node.id, field: CrdtFieldCode.NODE_POS_Y, value: node.position[1] },
      { entityId: node.id, field: CrdtFieldCode.NODE_POS_Z, value: node.position[2] },
      { entityId: node.id, field: CrdtFieldCode.NODE_STRENGTH, value: node.strength },
      { entityId: node.id, field: CrdtFieldCode.NODE_RADIUS, value: node.radius },
      { entityId: node.id, field: CrdtFieldCode.NODE_SPIN, value: node.spin },
      { entityId: node.id, field: CrdtFieldCode.NODE_COLOR, value: node.colorHex },
      { entityId: node.id, field: CrdtFieldCode.NODE_ENABLED, value: node.enabled },
    ];
    return this.commitLocalEntries(entries, options.recordUndo ?? true, options.nowMs);
  }

  /**
   * Mutates only the specified fields of an existing force node (e.g., 30Hz 3D gizmo drag
   * emits ONLY 3 float registers: POS_X, POS_Y, POS_Z!).
   */
  public patchForceNode(
    nodeId: string,
    patch: Partial<Omit<SpatialForceNode, 'id'>>,
    options: { recordUndo?: boolean; nowMs?: number } = {},
  ): CrdtRegisterOp[] {
    const entries: Array<{ entityId: string; field: CrdtFieldCode; value: CrdtRegisterValue }> = [];
    if (patch.name !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_NAME, value: patch.name.slice(0, 48) });
    }
    if (patch.kind !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_KIND, value: patch.kind });
    }
    if (patch.position !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_POS_X, value: patch.position[0] });
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_POS_Y, value: patch.position[1] });
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_POS_Z, value: patch.position[2] });
    }
    if (patch.strength !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_STRENGTH, value: patch.strength });
    }
    if (patch.radius !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_RADIUS, value: patch.radius });
    }
    if (patch.spin !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_SPIN, value: patch.spin });
    }
    if (patch.colorHex !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_COLOR, value: patch.colorHex });
    }
    if (patch.enabled !== undefined) {
      entries.push({ entityId: nodeId, field: CrdtFieldCode.NODE_ENABLED, value: patch.enabled });
    }

    return this.commitLocalEntries(entries, options.recordUndo ?? true, options.nowMs);
  }

  /**
   * Marks a force node deleted via an HLC causal tombstone.
   */
  public deleteForceNode(
    nodeId: string,
    options: { recordUndo?: boolean; nowMs?: number } = {},
  ): CrdtRegisterOp[] {
    return this.commitLocalEntries(
      [{ entityId: nodeId, field: CrdtFieldCode.NODE_TOMBSTONE, value: true }],
      options.recordUndo ?? true,
      options.nowMs,
    );
  }

  /**
   * Patches global WGSL compute/render shader parameters.
   */
  public patchGlobals(
    patch: Partial<GlobalShaderParams>,
    options: { recordUndo?: boolean; nowMs?: number } = {},
  ): CrdtRegisterOp[] {
    const entries: Array<{ entityId: string; field: CrdtFieldCode; value: CrdtRegisterValue }> = [];
    if (patch.particleCount !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_PARTICLE_COUNT,
        value: patch.particleCount,
      });
    }
    if (patch.turbulence !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_TURBULENCE,
        value: patch.turbulence,
      });
    }
    if (patch.noiseScale !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_NOISE_SCALE,
        value: patch.noiseScale,
      });
    }
    if (patch.damping !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_DAMPING,
        value: patch.damping,
      });
    }
    if (patch.timeScale !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_TIME_SCALE,
        value: patch.timeScale,
      });
    }
    if (patch.pointSize !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_POINT_SIZE,
        value: patch.pointSize,
      });
    }
    if (patch.primaryHue !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_PRIMARY_HUE,
        value: patch.primaryHue,
      });
    }
    if (patch.secondaryHue !== undefined) {
      entries.push({
        entityId: GLOBAL_ENTITY_ID,
        field: CrdtFieldCode.GLOBAL_SECONDARY_HUE,
        value: patch.secondaryHue,
      });
    }
    return this.commitLocalEntries(entries, options.recordUndo ?? true, options.nowMs);
  }

  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /**
   * Reverts this peer's latest causal transaction by minting fresh forward-moving HLC deltas,
   * preserving CRDT monotonicity across all connected peers.
   */
  public undo(nowMs = Date.now()): CrdtRegisterOp[] {
    const tx = this.undoStack.pop();
    if (!tx) return [];
    this.redoStack.push(tx);
    return this.emitRawEntries(tx.before, nowMs);
  }

  public redo(nowMs = Date.now()): CrdtRegisterOp[] {
    const tx = this.redoStack.pop();
    if (!tx) return [];
    this.undoStack.push(tx);
    return this.emitRawEntries(tx.after, nowMs);
  }

  /**
   * Materializes the deterministic `SpatialSceneState` snapshot sorted canonically by `node.id`
   * so any two converged peers produce byte-for-byte identical GPU uniform buffers.
   */
  public materialize(): SpatialSceneState {
    const globalsMap = this.registers.get(GLOBAL_ENTITY_ID);
    const readGlobalNum = (code: CrdtFieldCode, fallback: number): number => {
      const v = globalsMap?.get(code)?.value;
      return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    };

    const globals: GlobalShaderParams = {
      particleCount: Math.round(
        readGlobalNum(CrdtFieldCode.GLOBAL_PARTICLE_COUNT, DEFAULT_GLOBALS.particleCount),
      ),
      turbulence: readGlobalNum(CrdtFieldCode.GLOBAL_TURBULENCE, DEFAULT_GLOBALS.turbulence),
      noiseScale: readGlobalNum(CrdtFieldCode.GLOBAL_NOISE_SCALE, DEFAULT_GLOBALS.noiseScale),
      damping: readGlobalNum(CrdtFieldCode.GLOBAL_DAMPING, DEFAULT_GLOBALS.damping),
      timeScale: readGlobalNum(CrdtFieldCode.GLOBAL_TIME_SCALE, DEFAULT_GLOBALS.timeScale),
      pointSize: readGlobalNum(CrdtFieldCode.GLOBAL_POINT_SIZE, DEFAULT_GLOBALS.pointSize),
      primaryHue: readGlobalNum(CrdtFieldCode.GLOBAL_PRIMARY_HUE, DEFAULT_GLOBALS.primaryHue),
      secondaryHue: readGlobalNum(CrdtFieldCode.GLOBAL_SECONDARY_HUE, DEFAULT_GLOBALS.secondaryHue),
    };

    const nodes: SpatialForceNode[] = [];
    const sortedEntityIds = Array.from(this.registers.keys()).sort();

    for (const entityId of sortedEntityIds) {
      if (entityId === GLOBAL_ENTITY_ID) continue;
      const fields = this.registers.get(entityId)!;
      if (fields.get(CrdtFieldCode.NODE_TOMBSTONE)?.value === true) continue;

      const rawKind = fields.get(CrdtFieldCode.NODE_KIND)?.value;
      if (typeof rawKind !== 'string' || !VALID_KINDS.has(rawKind as ForceFieldKind)) {
        // Incomplete partial entity without a kind register is ignored safely
        continue;
      }

      const num = (c: CrdtFieldCode, fb: number) => {
        const val = fields.get(c)?.value;
        return typeof val === 'number' && Number.isFinite(val) ? val : fb;
      };
      const str = (c: CrdtFieldCode, fb: string) => {
        const val = fields.get(c)?.value;
        return typeof val === 'string' ? val : fb;
      };
      const bool = (c: CrdtFieldCode, fb: boolean) => {
        const val = fields.get(c)?.value;
        return typeof val === 'boolean' ? val : fb;
      };

      const position: Vec3 = [
        num(CrdtFieldCode.NODE_POS_X, 0),
        num(CrdtFieldCode.NODE_POS_Y, 0),
        num(CrdtFieldCode.NODE_POS_Z, 0),
      ];

      nodes.push({
        id: entityId,
        name: str(CrdtFieldCode.NODE_NAME, entityId),
        kind: rawKind as ForceFieldKind,
        position,
        strength: num(CrdtFieldCode.NODE_STRENGTH, 4.0),
        radius: Math.max(0.2, num(CrdtFieldCode.NODE_RADIUS, 4.5)),
        spin: num(CrdtFieldCode.NODE_SPIN, 2.0),
        colorHex: str(CrdtFieldCode.NODE_COLOR, '#38bdf8'),
        enabled: bool(CrdtFieldCode.NODE_ENABLED, true),
      });
    }

    return { globals, nodes };
  }

  private commitLocalEntries(
    entries: Array<{ entityId: string; field: CrdtFieldCode; value: CrdtRegisterValue }>,
    recordUndo: boolean,
    nowMs = Date.now(),
  ): CrdtRegisterOp[] {
    if (entries.length === 0) return [];

    if (recordUndo) {
      const before: UndoTransaction['before'] = [];
      for (const item of entries) {
        const existingCell = this.registers.get(item.entityId)?.get(item.field);
        if (existingCell !== undefined) {
          before.push({
            entityId: item.entityId,
            field: item.field,
            value: existingCell.value,
          });
        } else if (item.entityId !== GLOBAL_ENTITY_ID) {
          // Undoing a brand-new entity creation tombstones it cleanly
          before.push({
            entityId: item.entityId,
            field: CrdtFieldCode.NODE_TOMBSTONE,
            value: true,
          });
        }
      }

      if (before.length > 0) {
        this.undoStack.push({ before, after: entries });
        if (this.undoStack.length > this.maxUndoDepth) {
          this.undoStack.shift();
        }
        this.redoStack.length = 0;
      }
    }

    return this.emitRawEntries(entries, nowMs);
  }

  private emitRawEntries(
    entries: ReadonlyArray<{ entityId: string; field: CrdtFieldCode; value: CrdtRegisterValue }>,
    nowMs = Date.now(),
  ): CrdtRegisterOp[] {
    const ops: CrdtRegisterOp[] = [];
    for (const entry of entries) {
      const hlc = this.clock.tickLocal(nowMs);
      ops.push({
        entityId: entry.entityId,
        field: entry.field,
        value: entry.value,
        hlc,
      });
    }
    this.applyOps(ops, nowMs);
    return ops;
  }
}
