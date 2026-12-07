# subagents

Let the agent delegate work to subagents with separate context and receive their reports.

## Installation

```sh
yuke plugin add https://github.com/lostcoords/yuke-plugins subagents
```

Run `/reload` while idle.

## Usage

Ask the agent to delegate an independent task, such as a review or research question. It can start subagents, send follow-up instructions, and stop them.

Running subagents appear below the composer, after a `main` row for the parent. `●` marks the shown session:

- **Down** on the composer's last row selects a row. In a subagent, **Up** or **Down** selects one.
- **Enter** shows the selected subagent, or the parent on `main`. The list opens again on that row.
- **x** stops the selected subagent. **Esc** closes the list, and in a subagent a second **Esc** returns to the parent.
- A shown subagent that ends keeps its row, marked `done`, until you leave it.

Use `/subagents:models` to choose models. Quitting or reloading stops running subagents. The end of a run closes the
subagent and stops its background commands, so start a long-lived process, such as a dev server, from the parent. The
report names the jobs that stopped.

[MIT](../../LICENSE)
