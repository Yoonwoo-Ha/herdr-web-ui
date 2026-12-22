// Ovis fork of getpaseo/paseo@1aef1ec6 packages/relay/src/e2ee.ts (Apache-2.0), modified by Ovis: the legacy channel (createClientChannel, createDaemonChannel, EncryptedChannel) is no longer exported, since encrypted-channel.ts is removed, Transport and TransportMessage come from secure-channel.ts, and the unused types EncryptedChannelEvents and SharedKey are gone.
export {
  openClientSecureChannel,
  openDaemonSecureChannel,
  PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE,
  PROTECTED_MODE_REQUIRED_CLOSE_CODE,
  PROTECTED_MODE_REQUIRED_CLOSE_REASON,
  PROTECTED_RECORD_FAILED_CLOSE_CODE,
  SecureChannelRejectedError,
} from "./secure-channel.js";
export type {
  ClientSecureChannelOptions,
  DaemonSecureChannelOptions,
  SecureChannel,
  SecureChannelEvents,
  SecurityMode,
  Transport,
  TransportMessage,
} from "./secure-channel.js";

export {
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  exportSecretKey,
  importSecretKey,
} from "./crypto.js";
export type { KeyPair } from "./crypto.js";
