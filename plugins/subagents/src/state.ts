import type { SessionId } from "yuke:protocol";

/** A subagent of this process, as the server part shows it to the clients. */
export interface Subagent {
  readonly id: SessionId;
  readonly label: string;
  readonly model: string;
  /** The start of its run, in milliseconds since the Unix epoch. A subagent without a run has none. */
  readonly startedAt?: number;
}

/** The state of the plugin in one session. */
export type State =
  /** A parent, with its subagents, the oldest first. */
  | { readonly kind: "parent"; readonly subagents: readonly Subagent[] }
  /** A subagent, also one of an earlier process, which no parent state lists. */
  | { readonly kind: "subagent" };
