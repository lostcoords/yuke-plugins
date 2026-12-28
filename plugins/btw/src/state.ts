/** The state of the plugin in a session. A session without a round has none. */
export interface State {
  /** The session has a round, so a side question has a context. */
  readonly canAsk: true;
}
