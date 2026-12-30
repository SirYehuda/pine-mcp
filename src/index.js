#!/usr/bin/env node
// pine-mcp — an MCP server that exposes pine's coding tools to any MCP client.
//
// Tools: list_files, read_file, write_file, edit_file, search_files, run_command,
//        git_status, git_diff, test_runner, web_fetch, pine_models, pine_ask
//
// Config: pine-mcp.json in the working dir, ~/.pine-mcp.json, or PINE_MCP_CONFIG=<path>
//   { "root": "/path/to/project", "readOnly": false, "allowShell": true, "allowNetwork": true }
//
// Env (overrides the config file):
//   PINE_MCP_ROOT=<dir>        project root the tools are confined to (default: cwd)
//   PINE_MCP_READONLY=1        disable write_file / edit_file / run_command
//   PINE_MCP_ALLOW_SHELL=0     disable run_command only
//   PINE_MCP_ALLOW_NETWORK=0   disable web_fetch
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const VERSION = "1.1.0";

function loadConfig() {
  const candidates = [
    process.env.PINE_MCP_CONFIG,
    path.join(process.cwd(), "pine-mcp.json"),
    path.join(os.homedir(), ".pine-mcp.json")
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      /* keep looking */
    }
  }
  return {};
}

const FILE_CFG = loadConfig();
const ROOT = path.resolve(process.env.PINE_MCP_ROOT || FILE_CFG.root || process.cwd());
const READ_ONLY = process.env.PINE_MCP_READONLY === "1" || FILE_CFG.readOnly === true;
const ALLOW_SHELL = process.env.PINE_MCP_ALLOW_SHELL !== "0" && FILE_CFG.allowShell !== false && !READ_ONLY;
const ALLOW_NETWORK = process.env.PINE_MCP_ALLOW_NETWORK !== "0" && FILE_CFG.allowNetwork !== false;
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", "build", ".next", ".pine"]);

const server = new McpServer({ name: "pine-mcp", version: VERSION });

const text = (s) => ({ content: [{ type: "text", text: s }] });
const fail = (s) => ({ content: [{ type: "text", text: s }], isError: true });

function resolveInside(p) {
  const full = path.resolve(ROOT, p || ".");
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) {
    throw new Error(`path is outside the project root (${ROOT})`);
  }
  return full;
}

function walk(dir, limit, depth, level = 1, prefix = "", out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries = entries.filter((e) => !SKIP_DIRS.has(e.name)).slice(0, 80);
  for (const e of entries) {
    if (out.length >= limit) return out;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    out.push(rel + (e.isDirectory() ? "/" : ""));
    if (e.isDirectory() && level < depth) walk(path.join(dir, e.name), limit, depth, level + 1, rel, out);
  }
  return out;
}

// ---------- files ----------

server.tool(
  "list_files",
  "List files in the project directory tree.",
  {
    path: z.string().optional().describe("sub directory (default: project root)"),
    depth: z.number().int().min(1).max(4).optional().describe("how deep to walk (default 2)")
  },
  async ({ path: sub, depth }) => {
    try {
      const dir = resolveInside(sub || ".");
      const out = walk(dir, 800, depth ?? 2);
      return text(out.length ? out.join("\n") : "(empty)");
    } catch (e) {
      return fail(e.message);
    }
  }
);

server.tool(
  "read_file",
  "Read a text file with line numbers.",
  {
    path: z.string().describe("file path relative to the project root"),
    offset: z.number().int().min(1).optional().describe("first line (1-based)"),
    limit: z.number().int().min(1).max(2000).optional().describe("max lines (default 250)")
  },
  async ({ path: p, offset, limit }) => {
    try {
      const file = resolveInside(p);
      const lines = (await fsp.readFile(file, "utf8")).split("\n");
      const start = offset ?? 1;
      const take = limit ?? 250;
      return text(
        lines
          .slice(start - 1, start - 1 + take)
          .map((l, i) => `${start + i}: ${l}`)
          .join("\n")
      );
    } catch (e) {
      return fail(e.message);
    }
  }
);

server.tool(
  "write_file",
  "Create or overwrite a file with the given content.",
  {
    path: z.string().describe("file path relative to the project root"),
    content: z.string().describe("full file contents")
  },
  async ({ path: p, content }) => {
    if (READ_ONLY) return fail("write_file is disabled (PINE_MCP_READONLY=1)");
    try {
      const file = resolveInside(p);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, content, "utf8");
      return text(`Wrote ${content.length} chars to ${path.relative(ROOT, file)}`);
    } catch (e) {
      return fail(e.message);
    }
  }
);

server.tool(
  "edit_file",
  "Replace an exact text block in a file (must match exactly once).",
  {
    path: z.string(),
    old_text: z.string().describe("exact text to find"),
    new_text: z.string().describe("replacement text")
  },
  async ({ path: p, old_text, new_text }) => {
    if (READ_ONLY) return fail("edit_file is disabled (PINE_MCP_READONLY=1)");
    try {
      const file = resolveInside(p);
      const src = await fsp.readFile(file, "utf8");
      const first = src.indexOf(old_text);
      if (first === -1) return fail("old_text not found in file");
      if (src.indexOf(old_text, first + 1) !== -1) return fail("old_text matches more than once");
      const next = src.slice(0, first) + new_text + src.slice(first + old_text.length);
      await fsp.writeFile(file, next, "utf8");
      return text(`Edited ${path.relative(ROOT, file)}`);
    } catch (e) {
      return fail(e.message);
    }
  }
);

server.tool(
  "search_files",
  "Search file contents for a text or regular-expression pattern.",
  {
    pattern: z.string().describe("text or regex"),
    path: z.string().optional().describe("sub directory to search")
  },
  async ({ pattern, path: sub }) => {
    let rx = null;
    try {
      rx = new RegExp(pattern);
    } catch {
      rx = null;
    }
    const hits = [];
    const scan = (dir) => {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (hits.length >= 200) return;
        if (SKIP_DIRS.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          scan(full);
          continue;
        }
        let body = "";
        try {
          body = fs.readFileSync(full, "utf8");
        } catch {
          continue;
        }
        body.split("\n").forEach((line, i) => {
          if (hits.length < 200 && (rx ? rx.test(line) : line.includes(pattern))) {
            hits.push(`${path.relative(ROOT, full)}:${i + 1}: ${line.trim()}`);
          }
        });
      }
    };
    try {
      scan(resolveInside(sub || "."));
    } catch (e) {
      return fail(e.message);
    }
    return text(hits.length ? hits.join("\n") : "(no matches)");
  }
);

// ---------- shell ----------

server.tool(
  "run_command",
  "Run a shell command in the project directory and return its output.",
  {
    command: z.string().describe("shell command"),
    timeout: z.number().int().min(1).max(600).optional().describe("seconds (default 120)")
  },
  async ({ command, timeout }) => {
    if (!ALLOW_SHELL) return fail("run_command is disabled (PINE_MCP_ALLOW_SHELL=0 or read-only mode)");
    const r = spawnSync("sh", ["-c", command], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: (timeout ?? 120) * 1000,
      maxBuffer: 8 * 1024 * 1024
    });
    if (r.error) return fail(String(r.error.message || r.error));
    const out = (r.stdout || "") + (r.stderr ? `\n[stderr]\n${r.stderr}` : "");
    return text(out.trim() ? out : `(exit ${r.status})`);
  }
);

// ---------- git ----------

function git(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
  if (r.error) return fail(`git: ${r.error.message || r.error}`);
  const out = `${r.stdout || ""}${r.stderr ? `\n${r.stderr}` : ""}`.trim();
  return text(out || `(exit ${r.status})`);
}

server.tool(
  "git_status",
  "Show the working tree status (git status --short --branch).",
  {},
  async () => git(["status", "--short", "--branch"])
);

server.tool(
  "git_diff",
  "Show uncommitted changes, optionally for one path, staged only, or just the summary.",
  {
    path: z.string().optional().describe("limit to this path"),
    stat: z.boolean().optional().describe("only the summary (--stat)"),
    staged: z.boolean().optional().describe("show staged changes (--cached)")
  },
  async ({ path: p, stat, staged }) => {
    const args = ["--no-pager", "diff"];
    if (stat) args.push("--stat");
    if (staged) args.push("--cached");
    if (p) args.push(p);
    return git(args);
  }
);

// ---------- tests ----------

/** Detect the project's test command from the files it has. */
function detectTestCommand() {
  const has = (f) => fs.existsSync(path.join(ROOT, f));
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
      if (pkg.scripts && pkg.scripts.test) return "npm test";
    } catch {
      /* ignore */
    }
  }
  if (has("Cargo.toml")) return "cargo test";
  if (has("pyproject.toml") || has("pytest.ini") || has("tests")) return "python3 -m pytest -q";
  if (has("go.mod")) return "go test ./...";
  if (has("Makefile")) return "make test";
  if (has("Gemfile")) return "bundle exec rspec";
  return null;
}

server.tool(
  "test_runner",
  "Run the project's test suite (auto-detected, or pass a command) and return the output.",
  {
    command: z.string().optional().describe("override the detected command"),
    timeout: z.number().int().min(1).max(900).optional().describe("seconds (default 300)")
  },
  async ({ command, timeout }) => {
    const cmd = command || detectTestCommand();
    if (!cmd) return fail("no test command detected — pass `command`");
    const r = spawnSync("sh", ["-c", cmd], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: (timeout ?? 300) * 1000,
      maxBuffer: 8 * 1024 * 1024
    });
    if (r.error) return fail(String(r.error.message || r.error));
    const tail = `${r.stdout || ""}${r.stderr ? `\n[stderr]\n${r.stderr}` : ""}`.trim();
    const lines = tail.split("\n");
    const shown =
      lines.length > 120 ? [...lines.slice(0, 60), `… ${lines.length - 120} lines …`, ...lines.slice(-60)] : lines;
    return text(`$ ${cmd}\n${shown.join("\n") || "(no output)"}\nexit ${r.status}`);
  }
);

// ---------- network ----------

server.tool(
  "web_fetch",
  "Fetch a URL and return its body as text (truncated). Disable with PINE_MCP_ALLOW_NETWORK=0.",
  {
    url: z.string().url().describe("http(s) URL"),
    max_chars: z.number().int().min(200).max(200000).optional().describe("truncate output (default 20000)")
  },
  async ({ url, max_chars }) => {
    if (!ALLOW_NETWORK) return fail("web_fetch is disabled (PINE_MCP_ALLOW_NETWORK=0)");
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": `pine-mcp/${VERSION}` },
        signal: AbortSignal.timeout(20_000)
      });
      const body = await res.text();
      const limit = max_chars ?? 20000;
      return text(`HTTP ${res.status}\n\n${body.slice(0, limit)}${body.length > limit ? "\n…(truncated)" : ""}`);
    } catch (e) {
      return fail(`fetch failed: ${e.message || e}`);
    }
  }
);

// ---------- pine endpoint ----------

/** Endpoint settings written by the pine CLI (base URL, model, key). */
function pineSettings() {
  try {
    return JSON.parse(fs.readFileSync(path.join(os.homedir(), ".pine", "config.json"), "utf8"));
  } catch {
    return {};
  }
}

server.tool(
  "pine_models",
  "List the models available on the endpoint pine is connected to (reads the pine config).",
  { filter: z.string().optional().describe("only show ids containing this text") },
  async ({ filter }) => {
    const cfg = pineSettings();
    const base = String(cfg.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/models`, {
        headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {},
        signal: AbortSignal.timeout(20_000)
      });
      if (!res.ok) return fail(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      const ids = (data.data || data.models || [])
        .map((m) => (typeof m === "string" ? m : m.id || m.name))
        .filter(Boolean)
        .filter((id) => !filter || id.toLowerCase().includes(String(filter).toLowerCase()));
      const head = cfg.model ? `current: ${cfg.model}\n\n` : "";
      return text(head + (ids.slice(0, 200).join("\n") || "(no models)"));
    } catch (e) {
      return fail(`could not list models: ${e.message || e}`);
    }
  }
);

// ---------- the pine agent itself ----------

server.tool(
  "pine_ask",
  "Ask the local pine coding agent to do a task in the project (one-shot, non-interactive).",
  {
    prompt: z.string().describe("task for the agent"),
    cwd: z.string().optional().describe("sub directory to work in")
  },
  async ({ prompt, cwd }) => {
    const dir = cwd ? resolveInside(cwd) : ROOT;
    const bin = process.env.PINE_BIN || "pine";
    const r = spawnSync(bin, ["-y", "-p", prompt], {
      cwd: dir,
      encoding: "utf8",
      timeout: 300_000,
      maxBuffer: 8 * 1024 * 1024
    });
    if (r.error) {
      return fail(
        `could not run "${bin}" (${r.error.code || r.error.message}). Install pine: brew install pine | cargo install --path . | npm link`
      );
    }
    const out = (r.stdout || "").trim();
    return out ? text(out) : fail((r.stderr || "pine returned no output").trim());
  }
);

// ---------- resources ----------

server.resource(
  "project",
  "pine://project",
  { description: "Project root and top-level file list", mimeType: "text/plain" },
  async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/plain", text: `root: ${ROOT}\n\n${walk(ROOT, 200, 1).join("\n")}` }]
  })
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`pine-mcp ${VERSION} ready — root ${ROOT}${READ_ONLY ? " (read-only)" : ""}`);
