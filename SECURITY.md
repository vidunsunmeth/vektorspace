# Security Policy

## Built-In Security Controls

- **Constant-Time HMAC-SHA256 Capability Tokens:** Room `editor` and read-only `spectator` tokens are verified using `crypto.timingSafeEqual` in `src/server/auth.ts` to prevent timing side-channel attacks.
- **Binary Frame RBAC Enforcement:** Read-only `spectator` sockets are blocked at the binary WebSocket opcode layer (`0x08 PROTOCOL_ERROR` code `403`) before touching CRDT registers.
- **Frame Bounds & Backpressure Guards:** `BinaryReader` rejects truncated or oversized CRDT operation counts (`>100,000` ops) and `maxPayload` caps frames at `512 KB`, while outbound socket buffers enforce a `2 MB` backpressure ceiling.

## Reporting a Vulnerability

Please report security issues privately to **[viduncooray4@gmail.com](mailto:viduncooray4@gmail.com)**.
