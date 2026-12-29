// opencode-repo-stats — tiny sidebar panel for the CURRENT session's workspace repo.
// Shows: Issues, PRs and time of last main-branch update.
// Hides itself entirely when the workspace has no GitHub remote.
import { createElement as _$createElement, insert as _$insert, insertNode as _$insertNode, setProp as _$setProp } from "@opentui/solid";
import { createSignal, createEffect } from "solid-js";
import { Plugin } from "@opencode/plugin/tui";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

// Cache TTL: issue/PR counts and the main-branch date do not need 5-minute
// freshness. A 5-minute timer over EVERY session directory used to spawn
// ~140 git/gh processes at once and stall TUI input; now a workspace costs
// 1 git + 3 gh per refresh at most, served from cache for REFRESH_MS.
const REFRESH_MS = 30 * 60 * 1000;
// Hard cap on concurrent child processes spawned by this plugin.
const MAX_CONCURRENT = 2;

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

// --- child-process concurrency gate -----------------------------------------
let activeProcs = 0;
const procQueue = [];

function drainQueue() {
  while (activeProcs < MAX_CONCURRENT && procQueue.length > 0) {
    const start = procQueue.shift();
    start();
  }
}

function run(cmd, args, cwd) {
  const bin = cmd === "git" ? GIT_BIN : cmd === "gh" ? GH_BIN : cmd;
  return new Promise((resolve) => {
    const start = () => {
      activeProcs++;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        activeProcs--;
        drainQueue();
        resolve(value);
      };
      try {
        execFile(bin, args, { cwd, timeout: 15000, maxBuffer: 1 << 20, windowsHide: true },
          (err, stdout) => finish(err ? undefined : String(stdout).trim()));
      } catch {
        finish(undefined);
      }
    };
    if (activeProcs < MAX_CONCURRENT) start();
    else procQueue.push(start);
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
    // key: workspace directory -> { issues, prs, main, repo, at }
    const [cache, setCache] = createSignal({});
    const inFlight = new Set();     // directories currently being refreshed
    const activeDirs = new Set();   // directories a sidebar panel has rendered
    const repoStats = new Map();    // repo -> last successful { at, issues, prs, last }
    const repoInFlight = new Map(); // repo -> Promise (dedupes gh calls across worktrees)
    let stopped = false;

    const fresh = (at) => typeof at === "number" && Date.now() - at < REFRESH_MS;

    // GitHub API stats are per repo, not per directory: share them across all
    // worktrees of the same repository.
    const fetchRepoStats = (repo, cwd) => {
      const cached = repoStats.get(repo);
      if (cached && fresh(cached.at)) return Promise.resolve(cached);
      if (repoInFlight.has(repo)) return repoInFlight.get(repo);
      const p = (async () => {
        const [issues, prs, last] = await Promise.all([
          run("gh", ["api", `search/issues?q=repo:${repo}+is:issue+is:open`, "--jq", ".total_count"], cwd),
          run("gh", ["api", `search/issues?q=repo:${repo}+is:pr+is:open`, "--jq", ".total_count"], cwd),
          run("gh", ["api", `repos/${repo}/branches/main`, "--jq", ".commit.commit.committer.date"], cwd),
        ]);
        const entry = { at: Date.now(), issues, prs, last };
        // Only cache good results; failures stay retryable after the dir TTL.
        if (issues !== undefined || prs !== undefined) repoStats.set(repo, entry);
        return entry;
      })().finally(() => repoInFlight.delete(repo));
      repoInFlight.set(repo, p);
      return p;
    };

    const refresh = async (cwd) => {
      if (stopped || !cwd || inFlight.has(cwd)) return;
      const cur = cache()[cwd];
      if (cur && fresh(cur.at)) return;
      inFlight.add(cwd);
      try {
        const remote = await run("git", ["remote", "get-url", "origin"], cwd);
        const repo = repoFromRemote(remote);
        if (stopped) return;
        if (!repo) {
          // No GitHub remote -> mark hidden so the panel hides itself.
          setCache((prev) => ({ ...prev, [cwd]: { hidden: true, repo: "", at: Date.now() } }));
          return;
        }
        const stats = await fetchRepoStats(repo, cwd);
        if (stopped) return;
        setCache((prev) => ({
          ...prev,
          [cwd]: {
            hidden: false,
            // A failed/empty fetch shows a clear unknown state instead of a bare "?".
            // The next refresh re-attempts, so transient errors are not sticky.
            issues: stats.issues || "unknown",
            prs: stats.prs || "unknown",
            main: relativeTime(stats.last),
            repo,
            at: Date.now(),
          },
        }));
      } catch {
        if (!stopped) {
          setCache((prev) => ({
            ...prev,
            [cwd]: { hidden: false, issues: "unknown", prs: "unknown", main: "unknown", repo: prev[cwd]?.repo ?? "", at: Date.now() },
          }));
        }
      } finally {
        inFlight.delete(cwd);
      }
    };

    // Refresh happens on panel render (per session/workspace switch) instead of
    // a polling timer, to avoid spawning many processes and overloading the CPU.
    // activeDirs is still tracked for bookkeeping.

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

        // Kick off a fetch for this workspace the first time the panel renders
        // it (or once the cached entry has expired) — never for other sessions.
        const d = dir();
        if (d) {
          activeDirs.add(d);
          const e = entry();
          if (!e || !fresh(e.at)) void refresh(d);
        }

        // Clicking the repo title opens the repository on GitHub in the user's
        // browser. `a` is the OSC-8 link renderable; `onMouseUp` fires on click.
        const openRepo = () => {
          const repo = entry()?.repo;
          if (!repo) return;
          const url = `https://github.com/${repo}`;
          const cmd = process.platform === "win32"
            ? "cmd"
            : process.platform === "darwin" ? "open" : "xdg-open";
          const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
          execFile(cmd, args, { windowsHide: true }, () => {});
        };

        const colors = themeColors();
        const header = _$createElement("text");
        const link = _$createElement("a");
        _$insert(link, () => `Repo stats · ${entry()?.repo ?? ""}`);
        // Hit-testing resolves layout renderables (text/box), so the click
        // handler lives on the parent text. OSC-8 `href` must be a plain
        // string — `_$setProp` does not unwrap accessors, and passing a
        // function would emit its source text as the link URL.
        _$setProp(header, "onMouseUp", openRepo);
        _$setProp(header, "fg", colors.base);
        _$setProp(link, "fg", colors.base);
        _$insertNode(header, link);
        createEffect(() => {
          const repo = entry()?.repo;
          _$setProp(link, "href", repo ? `https://github.com/${repo}` : undefined);
        });

        const issues = _$createElement("text");
        _$insert(issues, () => `Issues: ${entry()?.issues ?? "…"}`);
        _$setProp(issues, "fg", colors.base);

        const prs = _$createElement("text");
        _$insert(prs, () => `   PRs: ${entry()?.prs ?? "…"}`);
        _$setProp(prs, "fg", colors.base);

        const countsRow = _$createElement("box");
        _$setProp(countsRow, "flexDirection", "row");
        _$insertNode(countsRow, issues);
        _$insertNode(countsRow, prs);

        const main = _$createElement("text");
        _$insert(main, () => `Main update: ${entry()?.main ?? "…"}`);
        _$setProp(main, "fg", colors.base);

        // Text renderables have no textAlign; a full-width row with flex-end
        // justification right-aligns the "Main update" line.
        const mainRow = _$createElement("box");
        _$setProp(mainRow, "flexDirection", "row");
        _$setProp(mainRow, "width", "100%");
        _$setProp(mainRow, "justifyContent", "flex-end");
        _$insertNode(mainRow, main);

        const box = _$createElement("box");
        _$setProp(box, "flexDirection", "column");
        _$setProp(box, "bg", colors.bg);
        for (const el of [header, countsRow, mainRow]) _$insertNode(box, el);

        // Keep colours in sync when the user switches theme or light/dark mode.
        createEffect(() => {
          const t = themeColors();
          for (const el of [header, link, issues, prs, main]) _$setProp(el, "fg", t.base);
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
      release?.();
    };
  },
});
