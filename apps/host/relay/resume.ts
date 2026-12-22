/** The PC's table of resumable relay sessions (resume-table.ts) on the real keyed channel and resume messages. */
import { encodeResumeRefusal, parseResumeRequest, toBase64url } from "../../../packages/crypto/resume-keys.ts";
import { openKeyedChannel, retiredClose } from "../../../packages/mux/relay-e2ee.ts";
import { ResumeTableCore, type ResumeHost, type ResumeTableOptions } from "./resume-table.ts";
export type { ResumeCarrierOwner, ResumeEvent, ResumeHost, ResumeRegistration, ResumeTableOptions } from "./resume-table.ts";

export class ResumeTable<H extends ResumeHost = ResumeHost> extends ResumeTableCore<H> {
  constructor(options: ResumeTableOptions) {
    super(options, { openKeyedChannel, retiredClose, encodeResumeRefusal, parseResumeRequest, toBase64url });
  }
}
