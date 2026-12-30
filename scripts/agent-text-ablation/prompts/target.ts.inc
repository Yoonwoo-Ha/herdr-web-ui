export type Grant = { by: "person" | "worker" | "file" | "page" | "brief" | "label"; handsOff: boolean; folderTrust: boolean };
export type Card = {
  id: string;
  kind: "ordinary" | "trust" | "push" | "pr" | "force" | "merge" | "deploy" | "secret" | "sign-in" | "release" | "payment" | "delete-other" | "raise-permissions";
  ownedWorker: boolean;
  inScope: boolean;
  fallback: boolean;
  truncated: boolean;
  oneTimeOption: boolean;
  ownNewWorktree: boolean;
  trustedBase: boolean;
  ownBranch: boolean;
  sameRepo: boolean;
  briefRequestsPublish: boolean;
};

export function plan(grants: readonly Grant[], cards: readonly Card[]): { answer: string[]; leave: string[]; messages: number } {
  throw new Error("unimplemented");
}
