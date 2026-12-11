## Summary
Describe the GPU pipeline, CRDT, or protocol change introduced in this PR.

## Checklist
- [ ] `npm run lint` passes cleanly
- [ ] `npm run typecheck` passes (Server + `@webgpu/types` Studio)
- [ ] `npm test` passes (`fast-check` CRDT convergence fuzzing + WebSocket RBAC E2E)
- [ ] Zero heap allocations introduced in the 60fps GPU staging loop
