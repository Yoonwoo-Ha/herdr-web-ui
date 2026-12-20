### Changed
- Terminal output batching adapts between 16 ms interactive bursts and 75 ms unattended coalescing,
  cutting frame count and improving zstd compression during continuous agent output while keeping
  keystroke echo immediate.
- Client `pty-ack` frames and host `hc` `FRAME_CREDIT` updates are coalesced by byte threshold and
  quiet timer, reducing upstream flow-control messages under heavy output.
- Encrypted relay records, `outboundWireByteLength`, and uncompressed `pty-data` serialization avoid
  redundant buffer copies and double `JSON.stringify` passes.
- Default E2EE session resume grace window is raised from 60 s to 300 s, host relay wake handling
  probes open control sockets for 3 s before redialing, and Bun WebSocket servers explicitly pin
  `perMessageDeflate: false`.
