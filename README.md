# OmniAgent V2 — Tool-Using AI Agent

OmniAgent V2 is an AI-powered agent built with **LangGraph, MCP (Model Context Protocol), and LLM-based tool calling**. It can independently decide which tools to use to research information, inspect GitHub repositories, explore local projects, read source code, and execute JavaScript inside isolated Docker containers.

The project explores how an LLM can interact with external tools and services through a structured agent workflow, rather than functioning only as a conversational chatbot.

## Features

- **Autonomous Tool Selection:** The LLM decides which available tools are relevant to a user's request.
- **LangGraph Orchestration:** Implements an agent loop that alternates between LLM reasoning and tool execution.
- **MCP Integration:** Connects to multiple MCP servers and dynamically discovers their tools.
- **Web Research:** Searches the internet and extracts webpage content.
- **GitHub Research:** Searches repositories, retrieves repository metadata, explores directory structures, and reads source files.
- **Local Filesystem Access:** Lists directories, searches for files, and reads files within an authorized workspace.
- **Code Execution:** Executes JavaScript in temporary Docker containers with execution and output limits.
- **Tool Guardrails:** Enforces individual tool-call limits and a maximum total tool-call budget.
- **Execution Tracing:** Uses LangSmith to inspect LLM calls, tool execution, latency, and workflow behavior.

## Architecture

OmniAgent V2 follows a tool-using agent architecture.

```text
                  User Request
                       |
                       v
                 LangGraph Agent
                       |
                       v
                    LLM Node
                       |
              Tool Selection?
                 /         \
               Yes          No
                |            |
                v            v
            Tool Node     Final Answer
                |
                v
          Execute Selected
              Tools
                |
                v
          Return Tool Results
                |
                v
             LLM Node
```

The agent can repeat the reasoning and tool-execution cycle until it has gathered sufficient information, reaches its execution limits, or produces a final response.

## MCP Server Integrations

The project uses separate MCP servers to expose tools to the agent.

### 1. GitHub MCP Server

Provides access to remote GitHub repositories.

| Tool | Description |
|---|---|
| `get_repository_info` | Retrieves repository metadata. |
| `list_repository_files` | Explores repository files and directories. |
| `read_repository_file` | Reads source files from a repository. |

### 2. Filesystem MCP Server

Provides controlled access to the local workspace.

| Tool | Description |
|---|---|
| `list_directory` | Lists files and directories. |
| `read_file` | Reads a file's contents. |
| `search_files` | Recursively searches for files by filename. |

### 3. Code Execution MCP Server

Provides JavaScript execution through Docker.

| Tool | Description |
|---|---|
| `execute_code` | Executes supplied JavaScript source code inside a Docker container and returns execution output. |

The MCP client dynamically discovers available tools from connected servers and makes them available to the LangGraph agent.

## Native Tools

In addition to MCP tools, the agent has native tools for web research:

- `webSearch` — Searches the internet.
- `extractWebpage` — Extracts content from relevant webpages.
- `searchGitHubRepositories` — Discovers GitHub repositories.

## Guardrails and Execution Limits

OmniAgent V2 implements application-level controls to prevent uncontrolled tool execution.

- Individual tool-call limits.
- Maximum total tool-call budget.
- Dynamic filtering of unavailable or exhausted tools.
- Validation of requested tool calls against the currently available tools.
- Tool execution limits and output restrictions for code execution.

These controls are enforced in the application workflow rather than relying solely on the LLM's instructions.

## Technology Stack

| Technology | Purpose |
|---|---|
| JavaScript | Application development |
| Node.js | Runtime |
| LangGraph | Agent workflow orchestration |
| MCP | External tool integration |
| TypeScript | MCP server development |
| Docker | Isolated code execution |
| Gemini | LLM integration |
| LangSmith | Tracing and debugging |
| GitHub REST API | Repository access |

## Project Structure

```text
OmniAgent-V2/
├── code-execution-mcp-server/
├── filesystem-mcp-server/
├── github-mcp-server/
├── evals/
├── workspace/
├── guardrails.js
├── index.js
├── mcp-client.js
├── package.json
└── .env
```

## Getting Started

### Prerequisites

- Node.js
- npm
- Docker Desktop
- A Gemini API key
- Tavily API key (for web search)
- LangSmith API key (for tracing, optional)

### Installation

Clone the repository:

```bash
git clone https://github.com/unieye1/OmniAgent-v2.git
cd OmniAgent-v2
```

Install dependencies:

```bash
npm install
```

Build the MCP servers:

```bash
cd github-mcp-server
npm install
npm run build

cd ../filesystem-mcp-server
npm install
npm run build

cd ../code-execution-mcp-server
npm install
npm run build

cd ..
```

Configure the required environment variables in `.env` using the variable names expected by the application.

Start the agent:

```bash
node index.js
```

Ensure Docker Desktop is running before using the code execution tool.

## Observability

LangSmith tracing provides visibility into:

- LLM invocations.
- Tool selection and execution.
- Agent iteration cycles.
- Execution latency.
- Tool errors and final responses.

This makes it possible to inspect how the agent reasons through tasks and identify inefficiencies in its workflow.

## Project Goal

OmniAgent V2 was built to explore the engineering foundations of tool-using AI agents: autonomous tool selection, MCP integration, graph-based orchestration, execution controls, and external system interaction.

It serves as the foundation for further experimentation with more advanced agent architectures.
