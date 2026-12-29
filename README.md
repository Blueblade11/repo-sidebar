# opencode-repo-stats

A tiny [OpenCode](https://opencode.ai) TUI sidebar plugin that shows GitHub stats for the **current session's workspace**:

- number of open issues, open pull requests, and how long ago the `main` branch was last updated (all on one row, with the relative time at the right end prefixed by 🕒, e.g. `🕒 2h ago`)

The `Repo stats · <owner>/<repo>` header is a clickable (theme link-coloured) title that opens the repository on GitHub in your browser.

It hides itself entirely when the workspace has no GitHub remote, so non-repo sessions stay clean.

## Install

```sh
opencode plugin add opencode-repo-stats
```

Then restart OpenCode. The panel appears in the sidebar showing `Repo stats · <owner>/<repo>`.

Alternatively, add it to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["opencode-repo-stats"]
}
```

Or point at a local clone:

```json
{
  "plugins": ["C:/path/to/repo-sidebar"]
}
```

## Requirements

- OpenCode 2.x with TUI plugin support
- `gh` CLI installed and authenticated (`gh auth login`)
- A git remote named `origin` pointing at a GitHub repository

## Behaviour

- Detects the repo from `git remote get-url origin` in the **session's workspace directory** (not the launch directory), so switching between projects shows the right numbers.
- Uses the GitHub search API (`is:issue is:open` / `is:pr is:open`) via `gh api`, so counts are accurate even with more than 30 open issues.
- Refreshes only the workspace(s) actually rendered in a sidebar panel (never other sessions), with a 30-minute cache TTL per directory and per-repo sharing of GitHub API stats across worktrees.
- Caps concurrent `git`/`gh` child processes at 2, so a refresh cannot spike CPU or stall TUI input.
- Uses hidden console windows on Windows (no console flashes).
- Renders nothing when the workspace is not a GitHub repository.

## License

MIT — see [LICENSE](LICENSE).
