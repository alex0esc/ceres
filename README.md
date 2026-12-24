# Ceres

**Ceres** is a Go-based framework for autonomous AI agents. It connects LLM endpoints (OpenAI-compatible *Responses* API) with tools, scheduled tasks (*wakeups*), and platforms such as Discord and Web.

## Features

- **Multi-agent system** – a main agent plus subagents; tasks can be delegated to subagents in parallel (`subagent_call`), with cycle detection.
- **Tool calling** – the agent invokes tools via the OpenAI Responses API.
- **Per-agent sandbox** - each agent declares its own sandbox container (`sandbox_container_name` in its TOML), so several isolated sandboxes can run side by side; an empty string means the agent has no sandbox. Sandbox tools (bash, file_*, view_image, discord attachments) exec into that container over the Docker API. Docker is optional: if the daemon is unreachable Ceres still starts (warning at boot) and the tools report exactly what's missing ("no sandbox container configured" / "not connected to docker daemon").
- **In-process code tool** - `execute_code` evaluates small, side-effect-free Risor expression programs directly in the Go process without a sandbox: no filesystem, process, or network access exists, and it works even when the agent has no sandbox or Docker is unavailable. It supports `const` bindings, lambdas, higher-order list/map/string methods, typed recursion, and a `math` namespace; execution is bounded by a fixed 10s wall-clock timeout, a fixed maximum depth of 400, and configurable step, allocation-unit, and output limits (`tool_settings.execute_code` in `config/appconfig.toml`); source size is only limited by Risor's built-in 1 MiB cap.
- **Scheduled wakeups** – one-shot (`fire_at`) or recurring (cron). Wakeups created by an agent are persisted in SQLite; external ones (from `wakeups.toml`) are read-only.
- **Persistent memory** – each agent has its own SQLite database (`memory_sql` tool) and a small token-budgeted key-value core memory (`memory_core` tool) that is appended to its system prompt.
- **Web tools** – web search (SearXNG) and content extraction (Firecrawl) returned as Markdown.
- **History compression** – when a token limit is exceeded, the chat is summarized automatically.
- **Usage inspection** – `/usage` shows current context tokens, compression-threshold usage, and an estimated breakdown by system prompt (including tool definitions), reasoning, tool call input/output, agent output, and user prompting. Images are approximated at 1000 tokens each. `/usage json` returns the same data as raw JSON and powers the hover tooltip on the web token counter.
- **Persistent chat history** – each agent's conversation is stored in SQLite and restored on restart.
- **Platforms** – Discord (DM listener with typing indicator, image uploads, slash commands, per-DM agent selection via `/agent list` and `/agent choose`); Web (embedded responsive dashboard UI with optional password login, live history/token streaming via WebSocket, per-tab agent switching, agent sidebar with search, icons and live per-agent working indicators (status and pending count in the tooltip), dark theme, working-state indicator, token counter with hover usage breakdown, drag-and-drop image/file uploads with previews and preserved filenames, image viewer with preview/source/copy-link, public artifact download links, Markdown + LaTeX rendering with marked/DOMPurify/highlight.js/KaTeX, and slash-command autocomplete).
- **Reasoning/thinking** – support for reasoning summaries, shown or hidden via a toggle in the web UI.
- **Headless server** – runs without a terminal; logs go to stderr and `logs/log.txt`, shutdown via SIGINT/SIGTERM.
- **Dynamic TOML config** – missing config values are written automatically with defaults, preserving existing comments and formatting (two-space indentation, multi-line strings, dotted keys).

## Project structure

```
main.go                 Entry point: logging, signal handling
internal/
  app/                  App lifecycle (start/shutdown), config & registry wiring
  agent/                Agent, task queue/worker, agent config (TOML)
  inference/            OpenAI client: streaming, tool calls, history compression
  history/              History data model + SQLite persistence (per agent)
  task/                 Task types (ask, clear, compress, undo)
  wakeup/               Wakeup manager, scheduler, SQLite DB + TOML loader
  tools/                Tool implementations (bash, file_*, web_*, memory_sql, ...)
  platforms/discord/    Discord platform (gateway/DM, slash commands, agent selection)
  platforms/web/        Web platform (embedded UI, WebSocket streaming)
  commands/             Slash commands (help, usage, imagemode, clear, compress, undo, interrupt, wakeup)
  constants/            Paths
pkg/                    Registries & interfaces (tool, command, platform, config, handles)
config/                 TOML config (app, endpoints, wakeups)
agents/                 Agent definitions (TOML)
database/               SQLite DBs (memory per agent, histories, wakeups)
```

## Core concepts

- **Agent** – wraps an LLM client, a task queue, and a worker. Tasks are processed serially; new tasks land in the queue.
- **Task** – the unit of work: `ask`, `clear`, `compress`, or `undo`. Tasks can be queued atomically as batches. Tool and wakeup results also flow through this model.
- **Wakeup** – a scheduled task source (timer or cron) that sends a task to an agent.
- **Tool** – a registered function with a JSON schema; invoked by the LLM, executed with the calling agent's handle (so sandbox tools resolve that agent's container).
- **Platform** – a channel through which messages reach an agent (e.g. Discord) and responses go back.

## Configuration

All configs live in `config/` as TOML:

- `appconfig.toml` – active platforms, platform settings (Discord token/IDs, web address/password/default agent, timeouts), timezone, global tool settings (Discord upload size, `execute_code` limits)
- `endpoints.toml` – LLM endpoints (base URL, API key), infrastructure (sandbox Docker host), and web tool settings (SearXNG, Firecrawl)
- `wakeups.toml` – external/scheduled wakeups

Per-agent tool settings (iteration/result limits, timeouts, wakeup permissions) live in
each agent's file under `[tool_settings.<tool>]`.

When Ceres writes a missing value it inserts only that key: strings containing newlines become multi-line strings, arrays go one element per line, and nested keys use dotted notation under the deepest existing table. See [`CONFIGURATION.md`](CONFIGURATION.md) for the full reference.

Agents are defined in `agents/*.toml` (endpoint, model, enabled tools, system prompt, subagent flag, token limits, compression). Each agent sets `sandbox_container_name` to the sandbox container its sandbox tools connect to (`""` = no sandbox); with `quantity > 1` all instances share that one container.

## Running

Runs via Docker Compose (agent + sandbox container):

```bash
docker compose up --build
```

- `sandbox` – Python container the default agent's sandbox tools exec into (each agent's container is chosen by its `sandbox_container_name`; add more services here for more sandboxes)
- the Docker socket is mounted so Ceres can exec into the sandbox(es)
- Docker is optional – Ceres also runs without it; sandbox tools then just report the missing daemon

Stop with Ctrl+C or `docker compose down` (SIGTERM); both trigger a graceful shutdown.

## Tech stack

Go 1.27 · discordgo · Docker SDK · openai-go v3 · robfig/cron · Risor v3 · modernc.org/sqlite · pelletier/go-toml/v2

---

### Open items / roadmap

- Agentic *graph* system (`GraphTask`): multiple agents as nodes, prompts as edges
- External wakeups should be able to trigger graph tasks as well
- Task variables as input before start, to make graph tasks more flexible
