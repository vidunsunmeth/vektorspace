import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compareHlc, HybridLogicalClock } from '../src/shared/crdt/hlc.js';
import { type CrdtRegisterOp, SceneCrdtDoc } from '../src/shared/crdt/scene-crdt.js';
import type { ForceFieldKind } from '../src/shared/types/scene.js';

type FuzzAction =
  | {
      type: 'upsert';
      peerIdx: number;
      nodeId: string;
      kind: ForceFieldKind;
      pos: [number, number, number];
      strength: number;
      wallAdvance: number;
    }
  | {
      type: 'patchPos';
      peerIdx: number;
      nodeId: string;
      pos: [number, number, number];
      wallAdvance: number;
    }
  | {
      type: 'patchStrength';
      peerIdx: number;
      nodeId: string;
      strength: number;
      spin: number;
      wallAdvance: number;
    }
  | {
      type: 'delete';
      peerIdx: number;
      nodeId: string;
      wallAdvance: number;
    }
  | {
      type: 'globals';
      peerIdx: number;
      turbulence: number;
      primaryHue: number;
      wallAdvance: number;
    }
  | {
      type: 'undo';
      peerIdx: number;
      wallAdvance: number;
    };

describe('Hybrid Logical Clock & Binary Scene CRDT Algebraic Convergence (Property Fuzzing)', () => {
  it('maintains strict monotonic HLC causality even under backward physical clock skew', () => {
    const clockA = new HybridLogicalClock('peer-a', 1_000_000);
    const t1 = clockA.tickLocal(999_500); // Local clock skewed backward by 500ms
    const t2 = clockA.tickLocal(999_500);
    expect(compareHlc(t2, t1)).toBeGreaterThan(0);

    // Remote peer B has clock 5 seconds ahead
    const remoteFuture = { wallMs: 1_005_000, logical: 7, peerId: 'peer-b' };
    const t3 = clockA.observeRemote(remoteFuture, 1_000_010);
    expect(compareHlc(t3, remoteFuture)).toBeGreaterThan(0);
    expect(t3.wallMs).toBe(1_005_000);
    expect(t3.logical).toBe(8);
  });

  it('preserves concurrent orthogonal field edits across a network partition without data loss', () => {
    const peerA = new SceneCrdtDoc('peer-alpha', 10_000);
    const peerB = new SceneCrdtDoc('peer-beta', 10_000);

    // Initial synced attractor
    const seedOps = peerA.upsertForceNode(
      {
        id: 'node-1',
        name: 'Core Well',
        kind: 'attractor',
        position: [0, 0, 0],
        strength: 5.0,
        radius: 4.0,
        spin: 1.0,
        colorHex: '#38bdf8',
        enabled: true,
      },
      { nowMs: 10_000 },
    );
    peerB.applyOps(seedOps, 10_000);

    // Network Partition begins!
    // Peer A drags 3D position to [7.5, -2.0, 4.25]
    const deltaPosA = peerA.patchForceNode(
      'node-1',
      { position: [7.5, -2.0, 4.25] },
      { nowMs: 10_250 },
    );

    // Concurrently offline, Peer B sculpts strength=14.5 & spin=-8.0 on the SAME node
    const deltaStrengthB = peerB.patchForceNode(
      'node-1',
      { strength: 14.5, spin: -8.0 },
      { nowMs: 10_260 },
    );

    // Partition heals: deltas cross over the wire
    peerA.applyOps(deltaStrengthB, 10_500);
    peerB.applyOps(deltaPosA, 10_500);

    const stateA = peerA.materialize();
    const stateB = peerB.materialize();
    expect(stateA).toEqual(stateB);

    const mergedNode = stateA.nodes[0]!;
    expect(mergedNode.position).toEqual([7.5, -2.0, 4.25]); // Peer A's 3D move survived!
    expect(mergedNode.strength).toBe(14.5); // Peer B's strength edit survived!
    expect(mergedNode.spin).toBe(-8.0); // Peer B's spin edit survived!
  });

  it('converges identically across 4 partitioned peers under 120 randomized out-of-order/duplicated packet schedules', () => {
    const nodeIdArb = fc.constantFrom('n-1', 'n-2', 'n-3', 'n-4');
    const kindArb = fc.constantFrom<ForceFieldKind>('attractor', 'vortex', 'repulsor', 'torus');
    const coordArb = fc.double({ min: -12, max: 12, noNaN: true, noDefaultInfinity: true });

    const actionArb: fc.Arbitrary<FuzzAction> = fc.oneof(
      fc.record({
        type: fc.constant<'upsert'>('upsert'),
        peerIdx: fc.integer({ min: 0, max: 3 }),
        nodeId: nodeIdArb,
        kind: kindArb,
        pos: fc.tuple(coordArb, coordArb, coordArb),
        strength: fc.double({ min: 0.5, max: 18, noNaN: true, noDefaultInfinity: true }),
        wallAdvance: fc.integer({ min: 0, max: 25 }),
      }),
      fc.record({
        type: fc.constant<'patchPos'>('patchPos'),
        peerIdx: fc.integer({ min: 0, max: 3 }),
        nodeId: nodeIdArb,
        pos: fc.tuple(coordArb, coordArb, coordArb),
        wallAdvance: fc.integer({ min: 0, max: 25 }),
      }),
      fc.record({
        type: fc.constant<'patchStrength'>('patchStrength'),
        peerIdx: fc.integer({ min: 0, max: 3 }),
        nodeId: nodeIdArb,
        strength: fc.double({ min: 0.5, max: 18, noNaN: true, noDefaultInfinity: true }),
        spin: fc.double({ min: -10, max: 10, noNaN: true, noDefaultInfinity: true }),
        wallAdvance: fc.integer({ min: 0, max: 25 }),
      }),
      fc.record({
        type: fc.constant<'delete'>('delete'),
        peerIdx: fc.integer({ min: 0, max: 3 }),
        nodeId: nodeIdArb,
        wallAdvance: fc.integer({ min: 0, max: 25 }),
      }),
      fc.record({
        type: fc.constant<'globals'>('globals'),
        peerIdx: fc.integer({ min: 0, max: 3 }),
        turbulence: fc.double({ min: 0, max: 3, noNaN: true, noDefaultInfinity: true }),
        primaryHue: fc.integer({ min: 0, max: 360 }),
        wallAdvance: fc.integer({ min: 0, max: 25 }),
      }),
      fc.record({
        type: fc.constant<'undo'>('undo'),
        peerIdx: fc.integer({ min: 0, max: 3 }),
        wallAdvance: fc.integer({ min: 0, max: 25 }),
      }),
    );

    fc.assert(
      fc.property(
        fc.array(actionArb, { minLength: 8, maxLength: 45 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (actions, shuffleSeed) => {
          const peers = [
            new SceneCrdtDoc('p-0', 50_000),
            new SceneCrdtDoc('p-1', 50_000),
            new SceneCrdtDoc('p-2', 50_000),
            new SceneCrdtDoc('p-3', 50_000),
          ];

          const allEmittedBatches: CrdtRegisterOp[][] = [];
          let clockNow = 50_000;

          for (const act of actions) {
            clockNow += act.wallAdvance;
            const doc = peers[act.peerIdx]!;
            let ops: CrdtRegisterOp[] = [];

            switch (act.type) {
              case 'upsert':
                ops = doc.upsertForceNode(
                  {
                    id: act.nodeId,
                    name: `Node ${act.nodeId}`,
                    kind: act.kind,
                    position: act.pos,
                    strength: act.strength,
                    radius: 4.5,
                    spin: 2.0,
                    colorHex: '#38bdf8',
                    enabled: true,
                  },
                  { nowMs: clockNow },
                );
                break;
              case 'patchPos':
                ops = doc.patchForceNode(act.nodeId, { position: act.pos }, { nowMs: clockNow });
                break;
              case 'patchStrength':
                ops = doc.patchForceNode(
                  act.nodeId,
                  { strength: act.strength, spin: act.spin },
                  { nowMs: clockNow },
                );
                break;
              case 'delete':
                ops = doc.deleteForceNode(act.nodeId, { nowMs: clockNow });
                break;
              case 'globals':
                ops = doc.patchGlobals(
                  { turbulence: act.turbulence, primaryHue: act.primaryHue },
                  { nowMs: clockNow },
                );
                break;
              case 'undo':
                ops = doc.undo(clockNow);
                break;
            }

            if (ops.length > 0) {
              allEmittedBatches.push(ops);
            }
          }

          // Deliver every batch to every peer in a DIFFERENT pseudo-random permutation + duplicate replay (idempotency check)
          const flatOps = allEmittedBatches.flat();
          for (let pIdx = 0; pIdx < peers.length; pIdx++) {
            const permuted = [...flatOps];
            let s = shuffleSeed + pIdx * 7919;
            for (let i = permuted.length - 1; i > 0; i--) {
              s = (s * 1103515245 + 12345) & 0x7fffffff;
              const j = s % (i + 1);
              const tmp = permuted[i]!;
              permuted[i] = permuted[j]!;
              permuted[j] = tmp;
            }
            peers[pIdx]!.applyOps(permuted, clockNow + 100);
            // Replay first half a second time to verify strict idempotency
            peers[pIdx]!.applyOps(permuted.slice(0, Math.ceil(permuted.length / 2)), clockNow + 110);
          }

          const baseline = peers[0]!.materialize();
          expect(peers[1]!.materialize()).toEqual(baseline);
          expect(peers[2]!.materialize()).toEqual(baseline);
          expect(peers[3]!.materialize()).toEqual(baseline);
        },
      ),
      { numRuns: 120 },
    );
  });
});
