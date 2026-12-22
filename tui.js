// opencode-repo-stats — tiny sidebar panel for the CURRENT session's workspace repo.
// Shows: Issues, PRs and time of last main-branch update.
// Hides itself entirely when the workspace has no GitHub remote.
import { createElement as _$createElement, insert as _$insert, insertNode as _$insertNode, setProp as _$setProp } from "@opentui/solid";
import { createSignal, createEffect } from "solid-js";
import { Plugin } from "@opencode/plugin/tui";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

const REFRESH_MS = 5 * 60 * 1000;

// Resolve tool binaries to absolute paths when possible. The OpenCode host process
// may not have `git`/`gh` on PATH (ENOENT), which previously made every count
// render as a bare "?". Known install locations are tried first; bare names are
// kept as a last resort so a working PATH still wins.
const BIN_CANDIDATES = {
  git: ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\git.exe", "git"],
  gh: ["C:\\Program Files\\GitHub CLI\\gh.exe", "gh"],
};

function resolveBin(fallback, candidates) {
  for (const c of candidates) {
    if (/[\\/]/.test(c)) {
      try {
        if (existsSync(c)) return c;
      } catch {
        // ignore and try next candidate
      }
    } else {
      // Bare name: defer to PATH resolution at exec time.
      return c;
    }
  }
  return fallback;
}

const GIT_BIN = resolveBin("git", BIN_CANDIDATES.git);
const GH_BIN = resolveBin("gh", BIN_CANDIDATES.gh);

function run(cmd, args, cwd) {
  const bin = cmd === "git" ? GIT_BIN : cmd === "gh" ? GH_BIN : cmd;
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, timeout: 15000, maxBuffer: 1 << 20, windowsHide: true },
      (err, stdout) => resolve(err ? undefined : String(stdout).trim()));
  });
}

function relativeTime(iso) {
  if (!iso) return "unknown";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "unknown";
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function repoFromRemote(remote) {
  if (!remote) return undefined;
  const m = String(remote).match(/github\.com[:/]([^\s/]+\/[^\s/]+?)(?:\.git)?\/?$/);
  return m ? m[1] : undefined;
}

export default Plugin.define({
  id: "repo-stats",
  setup(context) {
    // key: workspace directory -> { issues, prs, main, repo }
    const [cache, setCache] = createSignal({});
    const inFlight = new Set();
    let stopped = false;

    const refresh = async (cwd) => {
      if (stopped || !cwd || inFlight.has(cwd)) return;
      inFlight.add(cwd);
      try {
        const remote = await run("git", ["remote", "get-url", "origin"], cwd);
        const repo = repoFromRemote(remote);
        if (!repo) {
          // No GitHub remote -> mark hidden so the panel hides itself.
          setCache((prev) => ({ ...prev, [cwd]: { hidden: true, repo: "" } }));
          return;
        }
        // Use the search API: `gh issue list` defaults to 30/page, so --json length
        // undercounts any repo with more than 30 open issues.
        const [issues, prs, last] = await Promise.all([
          run("gh", ["api", `search/issues?q=repo:${repo}+is:issue+is:open`, "--jq", ".total_count"], cwd),
          run("gh", ["api", `search/issues?q=repo:${repo}+is:pr+is:open`, "--jq", ".total_count"], cwd),
          run("gh", ["api", `repos/${repo}/branches/main`, "--jq", ".commit.commit.committer.date"], cwd),
        ]);
        if (stopped) return;
        setCache((prev) => ({
          ...prev,
          [cwd]: {
            hidden: false,
            // A failed/empty fetch shows a clear unknown state instead of a bare "?".
            // The next refresh re-attempts, so transient errors are not sticky.
            issues: issues || "unknown",
            prs: prs || "unknown",
            main: relativeTime(last),
            repo,
          },
        }));
      } finally {
        inFlight.delete(cwd);
      }
    };

    const timer = setInterval(() => {
      const s = context.data.session.list?.() ?? [];
      for (const sess of s) {
        const dir = sess?.location?.directory;
        if (dir) void refresh(dir);
      }
    }, REFRESH_MS);

    // Read theme tokens reactively (context.theme is a live accessor). Reading
    // them once at setup froze the colours of whichever mode was active when the
    // plugin loaded, so after a light -> dark switch the text kept the light-mode
    // navy on the dark panel background (unreadable contrast).
    // context.theme.text.* are RGBA instances from @opentui/core, accepted
    // directly by `fg`; avoid text.muted (too low contrast on light surfaces)
    // and use text.base for every line.
    const themeColors = () => ({
      base: context.theme?.text?.base ?? (context.themeMode === "light" ? "#0d2a4a" : "#e8faff"),
      bg: context.theme?.background?.raised?.base ?? context.theme?.background?.base,
    });

    const release = context.ui.slot({
      append: "sidebar.content",
      render: ({ sessionID }) => {
        // The session's own workspace directory, not the launch directory.
        const dir = () => context.data.session.get(sessionID)?.location?.directory;
        const entry = () => cache()[dir() ?? ""];

        // Kick off a fetch for this workspace the first time the panel renders it.
        const d = dir();
        if (d && !entry()) void refresh(d);

        const colors = themeColors();
        const header = _$createElement("text");
        _$insert(header, () => `Repo stats · ${entry()?.repo ?? ""}`);
        _$setProp(header, "fg", colors.base);

        const issues = _$createElement("text");
        _$insert(issues, () => `Issues: ${entry()?.issues ?? "…"}`);
        _$setProp(issues, "fg", colors.base);

        const prs = _$createElement("text");
        _$insert(prs, () => `PRs: ${entry()?.prs ?? "…"}`);
        _$setProp(prs, "fg", colors.base);

        const main = _$createElement("text");
        _$insert(main, () => `Main update: ${entry()?.main ?? "…"}`);
        _$setProp(main, "fg", colors.base);

        const box = _$createElement("box");
        _$setProp(box, "flexDirection", "column");
        _$setProp(box, "bg", colors.bg);
        for (const el of [header, issues, prs, main]) _$insertNode(box, el);

        // Keep colours in sync when the user switches theme or light/dark mode.
        createEffect(() => {
          const t = themeColors();
          for (const el of [header, issues, prs, main]) _$setProp(el, "fg", t.base);
          _$setProp(box, "bg", t.bg);
        });

        // Reactively hide the whole panel when this workspace has no GitHub remote.
        createEffect(() => {
          const e = entry();
          _$setProp(box, "visible", Boolean(e && !e.hidden));
        });

        return box;
      },
    });

    return () => {
      stopped = true;
      clearInterval(timer);
      release?.();
    };
  },
});
