// Smoke test: start the server over stdio, list tools, call a few of them.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pine-mcp-test-"));
fs.writeFileSync(path.join(root, "hello.txt"), "line one\nline two\n");
fs.mkdirSync(path.join(root, "src"));
fs.writeFileSync(path.join(root, "src", "a.js"), "export const x = 1;\n");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.resolve("src/index.js")],
  env: { ...process.env, PINE_MCP_ROOT: root }
});

const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
const expected = [
  "edit_file", "git_diff", "git_status", "list_files", "pine_ask", "pine_models",
  "read_file", "run_command", "search_files", "test_runner", "web_fetch", "write_file"
];
const missing = expected.filter((n) => !names.includes(n));
if (missing.length) throw new Error("missing tools: " + missing.join(", "));

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return (r.content || []).map((c) => c.text).join("\n");
};

const listed = await call("list_files", {});
if (!listed.includes("hello.txt") || !listed.includes("src/")) throw new Error("list_files: " + listed);

const read = await call("read_file", { path: "hello.txt" });
if (!read.includes("1: line one") || !read.includes("2: line two")) throw new Error("read_file: " + read);

const wrote = await call("write_file", { path: "out/new.txt", content: "abc" });
if (!wrote.includes("Wrote 3 chars")) throw new Error("write_file: " + wrote);
if (fs.readFileSync(path.join(root, "out/new.txt"), "utf8") !== "abc") throw new Error("write_file did not write");

const edited = await call("edit_file", { path: "out/new.txt", old_text: "abc", new_text: "xyz" });
if (!edited.includes("Edited")) throw new Error("edit_file: " + edited);
if (fs.readFileSync(path.join(root, "out/new.txt"), "utf8") !== "xyz") throw new Error("edit_file did not edit");

const search = await call("search_files", { pattern: "export const" });
if (!search.includes("src/a.js:1")) throw new Error("search_files: " + search);

const escape = await call("read_file", { path: "../../etc/passwd" });
if (!escape.toLowerCase().includes("outside")) throw new Error("path escape not blocked: " + escape);

const cmd = await call("run_command", { command: "echo hi && pwd" });
if (!cmd.includes("hi") || !cmd.includes(root)) throw new Error("run_command: " + cmd);

const diff = await call("search_files", { pattern: "nothing-matches-this" });
if (!diff.includes("no matches")) throw new Error("empty search: " + diff);

// git + test_runner
spawnSync("git", ["init", "-q"], { cwd: root });
spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"], { cwd: root });
spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: root });
const gs = await call("git_status", {});
if (!/## /.test(gs)) throw new Error("git_status: " + gs);
fs.writeFileSync(path.join(root, "hello.txt"), "changed\n");
const gd = await call("git_diff", { stat: true });
if (!gd.includes("hello.txt")) throw new Error("git_diff: " + gd);

fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "t", scripts: { test: "node -e \"console.log(42)\"" } }));
const tr = await call("test_runner", {});
if (!tr.includes("42")) throw new Error("test_runner: " + tr);

const wf = await call("web_fetch", { url: "https://example.com", max_chars: 500 });
if (!/HTTP 200/.test(wf)) throw new Error("web_fetch: " + wf.slice(0, 120));

await client.close();
fs.rmSync(root, { recursive: true, force: true });
console.log("pine-mcp smoke OK —", names.length, "tools:", names.join(", "));
