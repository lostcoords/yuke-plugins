# rex

Show Yuke in the tabs of [Rex](https://www.superlogical.com/rex) as Rex shows Claude Code and Codex.

```sh
yuke plugin add https://github.com/lostcoords/yuke-plugins rex
```

Run `/reload` while idle. The plugin works only when Rex runs the Yuke TUI directly, and does nothing in other
terminals. Inside tmux or over ssh, Rex does not get the reports. The plugin needs `ps`.

## What Rex shows

- **State.** The tab shows a spinner while a turn runs, and a badge when Yuke waits for an answer, finishes a turn,
  or fails. The plugin sends this state with the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)
  (OSC 7501).
- **Title.** The tab shows `🦗` and the title of the session: the first message, and then the summary of the
  [titles](../titles) plugin when you install it. Rex has no Yuke icon, so the mark shows a Yuke tab.
- **Resume.** After a restart, Rex can start `yuke --resume <session>` for the shown session. The plugin sends the
  command with the [Program Resume Protocol](https://www.superlogical.com/rex/docs/build/program-resume) (OSC 7577).

## Let Rex resume Yuke

Rex resumes only the programs that a trust rule names. Add this rule to `~/.config/rex/init.lua`:

```lua
rex.set("resume.trust.yuke", {
  command = { "yuke", "--resume", rex.match.uuid },
})
```

Then run `rex config reload`. `rex config check` lists the rule as `yuke`.

## Limits

- A Yuke plugin cannot write to the terminal, so a child `sh` writes each report to the terminal device of Yuke.
  A report can arrive in the middle of a frame and garble that frame.
- The commands that Yuke runs get `OSC7577_TOKEN`, so such a command can replace the resume command.
- A rename gives no event, so the plugin reads the session title every 3 seconds.
- A tab with a label shows that label and not the title. A rename in Rex and a `window_label` in a Lua script set a
  label. Run `rex window rename ''` in the tab to clear the label.

[MIT](../../LICENSE)
