#!/usr/bin/env node
// pine-mcp — an MCP server that exposes pine's coding tools to any MCP client.
//
// Tools: list_files, read_file, write_file, edit_file, search_files, run_command, pine_ask
//
// Env:
//   PINE_MCP_ROOT=<dir>      project root the tools are confined to (default: cwd)
//   PINE_MCP_READONLY=1      disable write_file / edit_file / run_command
//   PINE_MCP_ALLOW_SHELL=0   disable run_command only
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

const VERSION = "1.0.0";
const ROOT = path.resolve(process.env.PINE_MCP_ROOT || process.cwd());
const READ_ONLY = process.env.PINE_MCP_READONLY === "1";
const ALLOW_SHELL = process.env.PINE_MCP_ALLOW_SHELL !== "0" && !READ_ONLY;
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
