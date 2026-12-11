# Contributing to VektorSpace

Thank you for your interest in contributing to **VektorSpace**!

## Development Setup

1. **Prerequisites:** Node.js `>= 22.5.0` (Node.js **24 LTS** recommended for native `node:sqlite` support).
2. **Install Dependencies:**
   ```bash
   npm install
   npm --prefix web install
   ```
3. **Verify Before Opening a PR:**
   ```bash
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```

## Engineering Invariants

- **CRDT Algebraic Laws:** Any change to `src/shared/crdt/` must preserve Join-Semilattice commutativity, associativity, and idempotency across `tests/crdt-convergence.fuzz.test.ts`.
- **Zero-GC Frame Loop:** Do not allocate objects inside `SpatialGpuEngine`'s 60fps `renderFrame` or `WGSL` uniform staging path; reuse typed `Float32Array` buffers.
- **Conventional Commits:** Prefix commits with `feat:`, `fix:`, `perf:`, `test:`, `docs:`, or `chore:`.
