// Smoke test: start the server over stdio, list tools, call a few of them.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
const expected = ["edit_file", "list_files", "pine_ask", "read_file", "run_command", "search_files", "write_file"];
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

await client.close();
fs.rmSync(root, { recursive: true, force: true });
console.log("pine-mcp smoke OK —", names.length, "tools:", names.join(", "));
