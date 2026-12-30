# pine-mcp

An MCP server that exposes **pine's coding tools** — read/write/edit files, search, shell — to any MCP client (Claude Desktop, Claude Code, Cursor, pine itself…).

```
list_files · read_file · write_file · edit_file · search_files · run_command
git_status · git_diff · test_runner · web_fetch · pine_models · pine_ask
```

`pine_ask` hands a task to your local [pine](https://github.com/SirYehuda/pine) agent and returns its answer.

## Install

```sh
npm install -g pine-mcp        # or: npx pine-mcp
```

The server speaks MCP over stdio and is confined to a **root directory** (`PINE_MCP_ROOT`, default: the directory it is started in). Every path is checked against that root.

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "pine": {
      "command": "npx",
      "args": ["-y", "pine-mcp"],
      "env": { "PINE_MCP_ROOT": "/Users/you/code/project" }
    }
  }
}
```

### Claude Code

```sh
claude mcp add pine -- npx -y pine-mcp
```

### pine itself

`~/.pine/mcp.json`:

```json
{
  "mcpServers": {
    "pine": {
      "command": "npx",
      "args": ["-y", "pine-mcp"],
      "env": { "PINE_MCP_ROOT": "/Users/you/code/project" }
    }
  }
}
```

## Tools

| Tool | What it does |
| --- | --- |
| `list_files` | List the project tree (`path`, `depth` 1–4) |
| `read_file` | Read a file with line numbers (`path`, `offset`, `limit`) |
| `write_file` | Create or overwrite a file (`path`, `content`) |
| `edit_file` | Replace an exact block that matches once (`path`, `old_text`, `new_text`) |
| `search_files` | Text or regex search across the project (`pattern`, `path`) |
| `run_command` | Run a shell command in the project root (`command`, `timeout`) |
| `git_status` | `git status --short --branch` |
| `git_diff` | Uncommitted changes (`path`, `stat`, `staged`) |
| `test_runner` | Runs the project's tests — auto-detects npm / cargo / pytest / go / make / rspec, or pass `command` |
| `web_fetch` | Fetch a URL as text (`url`, `max_chars`) |
| `pine_models` | Models on the endpoint pine is connected to (`filter`) |
| `pine_ask` | Ask the local `pine` agent to do a task (`prompt`, `cwd`) |

Plus one resource: `pine://project` — the root path and its top-level file list.

## Config file

`pine-mcp.json` in the working directory, `~/.pine-mcp.json`, or `PINE_MCP_CONFIG=<path>`:

```json
{
  "root": "/Users/you/code/project",
  "readOnly": false,
  "allowShell": true,
  "allowNetwork": true
}
```

Env variables override the file (below).

## Safety switches

| Env | Effect |
| --- | --- |
| `PINE_MCP_ROOT` | directory the tools may touch (default: cwd) |
| `PINE_MCP_READONLY=1` | disables `write_file`, `edit_file`, `run_command` |
| `PINE_MCP_ALLOW_SHELL=0` | disables only `run_command` |
| `PINE_MCP_ALLOW_NETWORK=0` | disables `web_fetch` |
| `PINE_MCP_CONFIG=<path>` | path to `pine-mcp.json` |
| `PINE_BIN` | path to the `pine` binary used by `pine_ask` (default: `pine` on PATH) |

Paths outside the root are rejected (`path is outside the project root`), `.git`, `node_modules`, `target`, `dist`, `build`, `.next` and `.pine` are skipped by the walkers.

## Test

```sh
npm test
```

Starts the server over stdio, lists the tools, and exercises every file tool plus `run_command` and the path-escape guard.

## License

MIT
