# opencode-repo-stats

A tiny OpenCode TUI sidebar plugin that shows GitHub stats for the **current session's workspace**:

- number of open issues
- number of open pull requests
- how long ago the `main` branch was last updated

It hides itself entirely when the workspace has no GitHub remote, so non-repo sessions stay clean.

## Install

Add the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["github:Blueblade11/repo-sidebar"]
}
```

Or for local development, point at a cloned folder:

```json
{
  "plugins": ["C:/path/to/repo-sidebar"]
}
```

Restart OpenCode. The panel appears in the sidebar showing `Repo stats · <owner>/<repo>`.

## Behaviour

- Detects the repo from `git remote get-url origin` in the session's workspace directory (not the launch directory), so switching between projects shows the right numbers.
- Refreshes every 5 minutes.
- Uses `gh` (must be installed and authenticated) with hidden console windows on Windows.
- Renders nothing when the workspace is not a GitHub repository.
