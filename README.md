# VektorSpace

> **Browser-native 3D spatial force-field & 131K-particle GPU compute studio powered by custom WGSL WebGPU compute shaders (with automatic 60fps WebGL2 fallback) and conflict-free real-time multiplayer editing via Hybrid Logical Clock (HLC) binary CRDTs over WebSockets.**

[![Live Studio](https://img.shields.io/badge/Live_Studio-Railway-0B0D0E?logo=railway&logoColor=white)](https://vektorspace-studio-production.up.railway.app)
[![CI](https://img.shields.io/badge/CI-GitHub_Actions-2088FF?logo=github-actions&logoColor=white)](https://github.com/vidunsunmeth/vektorspace/actions)
[![WebGPU](https://img.shields.io/badge/GPU-WebGPU_WGSL_%40compute-38bdf8)](https://www.w3.org/TR/webgpu/)
[![CRDT](https://img.shields.io/badge/Sync-HLC_Binary_CRDT-34d399)](./src/shared/crdt/scene-crdt.ts)
[![Node](https://img.shields.io/badge/Node.js-24_LTS-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**Live Multiplayer 3D Studio:** **[https://vektorspace-studio-production.up.railway.app](https://vektorspace-studio-production.up.railway.app)**

---

## Why VektorSpace Is Not a Standard 3D or Multiplayer App

Most browser 3D demos animate static meshes on a single client, and most collaborative web apps push verbose JSON blobs over WebSockets with naive "last-packet-arrival-wins" overwrites that corrupt state whenever two users edit concurrently or drop Wi-Fi.

**VektorSpace** combines **low-level GPU compute graphics** with **first-principles distributed systems engineering**:

1. **Parallel WGSL `@compute @workgroup_size(256)` Physics in VRAM:** Simulates up to **131,072 particles** at 60fps directly inside GPU storage buffers—evaluating analytic 3D divergence-free **Curl Noise (`∇ × Ψ`)** superposed with up to 16 interactive 3D spatial force primitives (*Plummer Gravitational Attractors, Helical Vortex Wells, Inverse-Square Magnetic Repulsors, and Harmonic Orbital Torus Rings*) with **zero CPU-GPU readback stalls** and an automatic **WebGL2 fallback renderer**.
2. **First-Principles Hybrid Logical Clock (HLC) Field-Level CRDT:** Every `(entityId, fieldCode)` attribute is an independent HLC-ordered register (`wallMs`, `16-bit logical counter`, `peerId`). If Peer A drags an attractor's 3D coordinates offline while Peer B simultaneously sculpts its curl spin and strength, **both edits survive and merge deterministically** upon partition healing—verified across **120+ randomized `fast-check` adversarial packet-reordering & duplication schedules**.
3. **Zero-JSON Binary Wire Protocol (`DataView` / `Uint8Array`):** Custom Little-Endian binary frame format (`0x56 0x53` magic header + typed IEEE-754 payloads) cuts wire bandwidth by >50% vs. JSON and eliminates JSON parse garbage-collection pauses during 30Hz 3D gizmo sculpting and 3D spatial cursor streaming.
4. **Stateless HMAC-SHA256 Capability RBAC (`Owner` / `Editor` / `Spectator`):** Room owners mint cryptographically signed share links (`timingSafeEqual` verified). Read-only `Spectator` peers stream live 3D camera/cursor beacons and CRDT updates, while forged `CRDT_DELTA` mutation frames are rejected at the binary gateway (`0x08 PROTOCOL_ERROR` code `403`).
5. **Interactive Distributed Systems Chaos Lab Built Into the Studio:** One-click **Autonomous Co-Editor Bot (`SimBot`)** + **Simulate Network Partition** toggle lets any reviewer test concurrent 3D edits, offline operation buffering, and instant mathematical CRDT convergence single-handedly in the browser.

---

## System Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser Client (60fps Zero-GC Loop)"]
        UI["3D Gizmo Viewport & Chaos Lab"]
        CRDT_L["Local HLC SceneCrdtDoc + Causal Undo/Redo"]
        TYPED["Pre-Allocated Float32Array Staging"]
        WGSL["WebGPU WGSL @compute(256) + Instanced Billboards\n(Auto WebGL2 Fallback)"]
    end

    subgraph Wire["Binary Wire Protocol (ws)"]
        BIN["VS v1 Binary Frames (Uint8Array)\nWELCOME | SNAPSHOT | DELTA | PRESENCE_3D | PING"]
    end

    subgraph Backend["Multiplayer Room Engine (Node 24)"]
        HMAC["HMAC-SHA256 Capability Auth\n(Owner / Editor / Spectator)"]
        HUB["RoomHub + Autonomous 3D SimBot\n+ 2MB Backpressure Guard"]
        SQL[("SQLite WAL Store\n(Compacted Binary Snapshots)")]
    end

    UI --> CRDT_L --> TYPED -->|"device.queue.writeBuffer"| WGSL
    CRDT_L <--> BIN <--> HMAC <--> HUB
    HUB <--> SQL
```

---

## Tech Stack

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **GPU Compute & Shaders** | Raw WebGPU API (`WGSL`) + `@webgpu/types` | Direct GPU VRAM storage-buffer physics (`131,072` particles) + additive Gaussian energy billboards without heavy 3D engine overhead. |
| **Hardware Fallback** | Custom WebGL2 Shader Pipeline | Seamless 60fps fallback on browsers/devices where WebGPU is unavailable. |
| **Distributed State** | Custom HLC `LWW-Element-Map` CRDT (`src/shared/crdt`) | Strict total causal ordering `(wallMs, logical, peerId)` + per-peer causal Undo/Redo transactions + tombstone compaction. |
| **Network Protocol** | Custom `DataView` Binary Codec over `ws` | Compact IEEE-754 binary frames for CRDT deltas, 24-byte 3D spatial cursor beacons, and sub-ms RTT `PING`/`PONG`. |
| **Persistence & Auth** | Node.js 24 `node:sqlite` (`WAL`) + `node:crypto` HMAC | `<5ms` binary `BLOB` late-joiner snapshot hydration + constant-time `timingSafeEqual` capability token RBAC. |
| **Testing & CI** | Vitest + `fast-check` + ESLint 9 + GitHub Actions + Docker | Property-based CRDT convergence fuzzing + live multi-client binary WebSocket E2E tests. |

---

## Quick Start (Run Locally)

### Prerequisites
- **Node.js `>= 22.5.0`** (Node.js **24 LTS** recommended)

### 1. Clone & Install
```bash
git clone https://github.com/vidunsunmeth/vektorspace.git
cd vektorspace
npm install
npm --prefix web install
```

### 2. Environment Setup
```bash
cp .env.example .env
```

### 3. Build & Launch the Spatial Studio
```bash
npm run build
npm start
```
Open **[http://127.0.0.1:4420](http://127.0.0.1:4420)** in a WebGPU-capable browser (Chrome / Edge / Brave / Arc, or any WebGL2 browser):
1. Drag in the viewport to orbit in 3D; drag any colored force-field gizmo ring to sculpt the live particle plasma.
2. Click **Spawn Co-Editor Bot** in the top bar to watch a live autonomous server peer sculpt a 3D Lissajous vortex alongside you over binary CRDT frames.
3. Click **Simulate Partition**, make local 3D edits while the bot continues editing remotely, then click **Heal** to watch queued inbound/outbound HLC deltas snap into exact mathematical convergence!
4. Click **Share Room** to mint signed **Editor** or read-only **Spectator** capability URLs and open a second browser tab.

### 4. Run via Docker Compose
```bash
docker compose up --build
```

---

## Verification & Property-Based Fuzz Testing

```bash
# Static lint check
npm run lint

# Strict TypeScript compilation check (Backend + WebGPU types)
npm run typecheck

# Run fast-check CRDT convergence fuzzing, binary codec tests & multi-client WebSocket RBAC E2E tests
npm test
```

---

## Key Engineering Decisions & Tradeoffs

1. **Bridging Asynchronous CRDT Mutations to 60fps GPU VRAM Without GC Pauses:** Naive React + Three.js apps re-allocate JS objects and scene graphs on every incoming WebSocket message, causing frame hitches during 30Hz multiplayer drags. `VektorSpace` materializes canonical CRDT state into pre-allocated `Float32Array(32)` uniform and `Float32Array(128)` storage staging buffers uploaded via `device.queue.writeBuffer`, keeping CPU frame encoding under `1ms`.
2. **Field-Level Registers vs. Whole-Node LWW:** Storing an entire `SpatialForceNode` JSON blob inside one LWW register causes lost updates when Peer A drags `[x, y, z]` and Peer B adjusts `strength` concurrently. Decomposing entities into 11 orthogonal `(entityId, CrdtFieldCode)` cells (`uint8` field tags on the wire) gives conflict-free property merging with minimal metadata overhead.
3. **Causal Per-Peer Undo (`Ctrl+Z`) in a Monotonic CRDT:** Because CRDT timestamps must only move forward, `undo()` cannot roll back the clock or delete another peer's operations. Instead, each local mutation records `{ before, after }` register values on a local stack, and `undo()` mints fresh forward-ticking HLC operations restoring `before` solely for the fields modified by that peer's transaction.

---

## Roadmap

- [ ] WGSL Prefix-Sum + Bitonic Depth Sort for volumetric alpha-blended Gaussian splats (`KHR_gaussian_splatting`)
- [ ] WebRTC `RTCDataChannel` (`unordered, maxRetransmits: 0`) fast-path for sub-10ms P2P 3D cursor frustums
- [ ] Spatial hash-grid GPU neighbor collisions (`@compute` 3-pass cell binning)
- [ ] Export sculpted 3D force-field timelines as deterministic `.vks` binary keyframes

---

## License

MIT © 2026 Vidun Sunmeth Cooray
