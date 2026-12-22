/** The relay's room (core.ts) on the real server proof, pass check and random bytes. */
import { deriveServerId, proofKey, serverChallenge, verifyServerProof } from "../../packages/crypto/relay-server-proof.ts";
import { RoomCore, type RoomHost } from "./core.ts";
import { checkPass } from "./pass.ts";

const randomHex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export class Room<S extends object> extends RoomCore<S> {
  constructor(host: RoomHost<S>) {
    super(host, { deriveServerId, proofKey, serverChallenge, verifyServerProof, checkPass, randomHex });
  }
}
