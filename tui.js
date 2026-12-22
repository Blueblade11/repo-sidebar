// opencode-repo-stats — tiny sidebar panel for the CURRENT session's workspace repo.
// Shows: Issues, PRs and time of last main-branch update.
// Hides itself entirely when the workspace has no GitHub remote.
import { createElement as _$createElement, insert as _$insert, insertNode as _$insertNode, setProp as _$setProp } from "@opentui/solid";
import { createSignal, createEffect } from "solid-js";
import { Plugin } from "@opencode/plugin/tui";
import { execFile } from "node:child_process";

const REFRESH_MS = 5 * 60 * 1000;

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 15000, maxBuffer: 1 << 20, windowsHide: true },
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
          [cwd]: { hidden: false, issues: issues ?? "?", prs: prs ?? "?", main: relativeTime(last), repo },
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

    const muted = context.theme?.text?.muted ?? "#8b8b93";
    const base = context.theme?.text?.base ?? "#d4d4d8";

    const release = context.ui.slot({
      append: "sidebar.content",
      render: ({ sessionID }) => {
        // The session's own workspace directory, not the launch directory.
        const dir = () => context.data.session.get(sessionID)?.location?.directory;
        const entry = () => cache()[dir() ?? ""];

        // Kick off a fetch for this workspace the first time the panel renders it.
        const d = dir();
        if (d && !entry()) void refresh(d);

        const header = _$createElement("text");
        _$insert(header, () => `Repo stats · ${entry()?.repo ?? ""}`);
        _$setProp(header, "fg", muted);

        const issues = _$createElement("text");
        _$insert(issues, () => `Issues: ${entry()?.issues ?? "…"}`);
        _$setProp(issues, "fg", base);

        const prs = _$createElement("text");
        _$insert(prs, () => `PRs: ${entry()?.prs ?? "…"}`);
        _$setProp(prs, "fg", base);

        const main = _$createElement("text");
        _$insert(main, () => `Main update: ${entry()?.main ?? "…"}`);
        _$setProp(main, "fg", muted);

        const box = _$createElement("box");
        _$setProp(box, "flexDirection", "column");
        for (const el of [header, issues, prs, main]) _$insertNode(box, el);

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
