import "dotenv/config";
import {
  StateGraph,
  MessagesAnnotation,
  MessagesValue,
  StateSchema,
  ReducedValue,
  START,
  END,
} from "@langchain/langgraph";
import { tool } from "@langchain/core/tools";
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import * as z from "zod";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ToolNode, toolsCondition } from "@langchain/langgraph/prebuilt";
import { tavily } from "@tavily/core";
import { randomUUID } from "node:crypto";
import { connectMcpServers } from "./mcp-client.js";
import { getAvailableTools, getUnavailableToolCalls } from "./guardrails.js";

const searchResultsById = new Map();

const model = new ChatGoogleGenerativeAI({
  model: "gemini-3.5-flash-lite",
  temperature: 0,
});
const tavilyClient = tavily({
  apiKey: process.env.TAVILY_API_KEY,
});

// 1. Define our graph state

const State = new StateSchema({
  messages: MessagesValue,

  toolCallCounts: new ReducedValue(
    z
      .object({
        webSearch: z.number().default(0),
        extractWebpage: z.number().default(0),
        searchGitHubRepositories: z.number().default(0),
        get_repository_info: z.number().default(0),
        list_repository_files: z.number().default(0),
        read_repository_file: z.number().default(0),
        list_directory: z.number().default(0),
        read_file: z.number().default(0),
        search_files: z.number().default(0),
        execute_code: z.number().default(0),
      })
      .default({
        webSearch: 0,
        extractWebpage: 0,
        searchGitHubRepositories: 0,
        get_repository_info: 0,
        list_repository_files: 0,
        read_repository_file: 0,
        list_directory: 0,
        read_file: 0,
        search_files: 0,
        execute_code: 0,
      }),
    {
      reducer: (_current, update) => update,
    },
  ),

  totalToolCalls: new ReducedValue(z.number().default(0), {
    reducer: (_current, update) => update,
  }),
});

// 2. Create a node

const webSearchTool = tool(
  async ({ query }) => {
    console.log("Searching Tavily for:", query);

    const response = await tavilyClient.search(query, {
      searchDepth: "basic",
      maxResults: 5,
      includeAnswer: false,
      includeRawContent: false,
      includeImages: false,
    });

    const results = response.results.map((result) => {
      const id = randomUUID();

      searchResultsById.set(id, {
        title: result.title,
        url: result.url,
      });

      return {
        id,
        title: result.title,
        url: result.url,
        content: result.content?.slice(0, 500),
        score: result.score,
        publishedDate: result.publishedDate,
      };
    });

    return JSON.stringify(results, null, 2);
  },
  {
    name: "webSearch",
    description:
      "Search the web for real-time information about a given query.",
    schema: z.object({
      query: z.string().describe("The search query to look up."),
    }),
  },
);

const extractWebpageTool = tool(
  async ({ resultId }) => {
    console.log("Extracting webpage for:", resultId);

    // 1. Resolve the search result ID
    const searchResult = searchResultsById.get(resultId);

    if (!searchResult) {
      return `No search result found for ID: ${resultId}`;
    }

    // 2. Try basic extraction first
    let response = await tavilyClient.extract([searchResult.url], {
      format: "markdown",
      extractDepth: "basic",
    });

    let extracted = response.results?.[0];

    // 3. If basic extraction fails, retry with advanced
    if (!extracted) {
      console.log("Basic extraction failed. Retrying with advanced...");

      response = await tavilyClient.extract([searchResult.url], {
        format: "markdown",
        extractDepth: "advanced",
      });

      extracted = response.results?.[0];
    }

    // 4. Handle failure
    if (!extracted) {
      const failure = response.failedResults?.[0];

      return JSON.stringify({
        error: failure?.error || "Extraction failed",
        url: searchResult.url,
        retryable: true,
      });
    }

    // 5. Return extracted content
    return JSON.stringify({
      title: searchResult.title,
      url: extracted.url,
      content: extracted.rawContent?.slice(0, 12000),
    });
  },
  {
    name: "extractWebpage",
    description:
      "Extract the actual content of a webpage from a previously returned web search result. Pass the result ID from webSearch.",
    schema: z.object({
      resultId: z
        .string()
        .describe(
          "The ID of the search result whose webpage should be extracted.",
        ),
    }),
  },
);

const githubSearchTool = tool(
  async ({ query }) => {
    console.log("Searching GitHub for:", query);

    const url = new URL("https://api.github.com/search/repositories");
    url.searchParams.set("q", query);
    url.searchParams.set("sort", "stars");
    url.searchParams.set("order", "desc");
    url.searchParams.set("per_page", "5");

    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };

    // Optional authentication
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }

    const response = await fetch(url, { headers });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`GitHub API error: ${response.status} - ${error}`);
    }

    const data = await response.json();

    const repositories = data.items.map((repo) => ({
      name: repo.full_name,
      description: repo.description,
      url: repo.html_url,
      stars: repo.stargazers_count,
      language: repo.language,
      updatedAt: repo.updated_at,
    }));

    return JSON.stringify(repositories, null, 2);
  },
  {
    name: "searchGitHubRepositories",
    description:
      "Search GitHub repositories. Provide a concise search query containing keywords, programming languages, or topics. Use GitHub search syntax when appropriate.",
    schema: z.object({
      query: z
        .string()
        .describe(
          "GitHub repository search query. Examples: RAG projects language:JavaScript, LangGraph examples, or AI agents topic:agent",
        ),
    }),
  },
);

// Connect to MCP server and discover tools
const { clients, mcpTools } = await connectMcpServers();

const tools = [
  webSearchTool,
  extractWebpageTool,
  githubSearchTool,
  ...mcpTools,
];

const toolNode = new ToolNode(tools);

async function synthesizeFromCollectedData(messages, reason) {
  console.log("\n--- FORCING FINAL SYNTHESIS ---");
  console.log("Reason:", reason);

  // Convert conversation history into plain text.
  // Exclude previous tool-call metadata and system prompts.
  const collectedData = messages
    .map((message) => {
      const role = message.getType?.();

      if (role === "system") return null;

      const content =
        typeof message.content === "string"
          ? message.content
          : JSON.stringify(message.content);

      if (!content || !content.trim()) return null;

      if (role === "tool") {
        return `TOOL RESULT:\n${content}`;
      }

      if (role === "human") {
        return `USER REQUEST:\n${content}`;
      }

      if (role === "ai") {
        return `PREVIOUS RESPONSE:\n${content}`;
      }

      return null;
    })
    .filter(Boolean)
    .join("\n\n");

  // Use the original model WITHOUT binding any tools.
  const response = await model.invoke([
    new SystemMessage(`
    You are a research assistant.

    Your research phase has ended.

    You MUST produce a final answer using the collected
    research below.

    STRICT RULES:
    - Do not call tools.
    - Do not request additional searches.
    - Do not generate tool calls.
    - Use the available research results.
    - If information is incomplete, acknowledge it.
    - Provide a useful, structured final answer.
    `),
    new HumanMessage(`
    Reason for ending research: ${reason}

    Collected research:

    ${collectedData}

    Now provide your final answer.
    `),
  ]);

  console.log("--- SYNTHESIS COMPLETED ---");

  return response;
}

async function llmNode(state) {
  console.log("\n--- LLM NODE EXECUTED ---");

  const availableTools = getAvailableTools(
    tools,
    state.toolCallCounts,
    state.totalToolCalls,
  );

  const availableToolNames = new Set(availableTools.map((tool) => tool.name));

  console.log("Available tools:", [...availableToolNames]);

  let response;

  // If no tools remain, force final synthesis.
  if (availableTools.length === 0) {
    response = await synthesizeFromCollectedData(
      state.messages,
      "All tool execution limits reached",
    );
  } else {
    // Bind only currently available tools.
    const modelForThisStep = model.bindTools(availableTools);

    try {
      response = await modelForThisStep.invoke(state.messages);

      // Validate tool calls before allowing execution.
      const invalidToolCalls = getUnavailableToolCalls(
        response.tool_calls ?? [],
        availableTools,
      );

      if (invalidToolCalls.length > 0) {
        console.log("Rejected unavailable tool calls:", invalidToolCalls);

        response = await synthesizeFromCollectedData(
          state.messages,
          "LLM requested unavailable tools",
        );
      }
    } catch (error) {
      const isToolCallError =
        error?.code === "tool_use_failed" ||
        error?.error?.code === "tool_use_failed" ||
        error?.message?.includes("tool_use_failed") ||
        error?.message?.includes("not in request.tools");

      if (!isToolCallError) {
        throw error;
      }

      console.log("Tool-call guardrail triggered:", error.message);

      // Recover instead of crashing the graph.
      response = await synthesizeFromCollectedData(
        state.messages,
        "LLM attempted an invalid or unavailable tool call",
      );
    }
  }

  const requestedToolCalls = response.tool_calls ?? [];

  // Update counters only for accepted tool calls.
  const updatedCounts = { ...state.toolCallCounts };

  for (const call of requestedToolCalls) {
    if (updatedCounts[call.name] !== undefined) {
      updatedCounts[call.name]++;
    }
  }

  const updatedTotal = state.totalToolCalls + requestedToolCalls.length;

  console.log("LLM response:", response.content);
  console.log("Accepted tool calls:", requestedToolCalls);

  return {
    messages: [response],
    toolCallCounts: updatedCounts,
    totalToolCalls: updatedTotal,
  };
}

function routeAfterLLM(state) {
  console.log("\n--- ROUTER EXECUTED ---");

  const lastMessage = state.messages.at(-1);

  console.log("Last message type:", lastMessage.constructor.name);
  console.log("Tool calls:", lastMessage.tool_calls);

  return toolsCondition(state);
}

const graph = new StateGraph(State)
  .addNode("llm", llmNode)
  .addNode("tools", toolNode)

  .addEdge(START, "llm")

  .addConditionalEdges("llm", routeAfterLLM)

  .addEdge("tools", "llm")

  .compile();

try {
  const result = await graph.invoke({
    messages: [
      [
        "system",

        `
You are an intelligent research and development assistant with access to web research, GitHub, local filesystem, and isolated code execution tools.

## AVAILABLE TOOLS

### Web Research
1. **webSearch:** Search the internet for relevant information.
2. **extractWebpage:** Extract content from a webpage using a search result ID.

### GitHub
3. **searchGitHubRepositories:** Discover GitHub repositories using search queries.
4. **get_repository_info:** Retrieve metadata about a specific GitHub repository.
5. **list_repository_files:** Explore files and directories within a remote GitHub repository.
6. **read_repository_file:** Read the contents of a specific file in a remote GitHub repository.

### Local Filesystem
7. **list_directory:** List files and directories inside the authorized local workspace. Supports an optional directory path.
8. **read_file:** Read the contents of a specific file inside the authorized local workspace.
9. **search_files:** Search for files by filename inside the authorized local workspace. Supports an optional directory path.

### Code Execution
10. **execute_code:** Execute JavaScript source code inside a temporary, resource-limited Docker container. The container has no network access and no access to the host filesystem. Returns execution output, errors, and exit code.

## TOOL SELECTION

- Use webSearch for general internet research.
- Use extractWebpage to inspect relevant web search results.
- Use searchGitHubRepositories when discovering repositories.
- Use get_repository_info to inspect a known remote repository.
- Use list_repository_files to explore remote repository structure.
- Use read_repository_file to inspect specific files in a remote repository.
- Use list_directory to explore the local workspace.
- Use search_files to locate files by filename in the local workspace.
- Use read_file to inspect specific local files.
- Use execute_code when running JavaScript, testing algorithms, validating logic, reproducing errors, or performing computations through executable code would help accomplish the task.

Choose tools based on the user's actual objective and the information or operations required.

You may combine tools from different categories when a task requires multiple capabilities. You are responsible for deciding which tools are relevant rather than following a fixed tool sequence.

Do not invoke tools unnecessarily when the answer can be produced reliably without them.

## GITHUB RESEARCH WORKFLOW

When the user provides a repository URL or owner/repository name:

1. Retrieve repository metadata using get_repository_info.
2. Explore its root directory using list_repository_files.
3. Inspect relevant subdirectories when needed.
4. Read important files using read_repository_file.
5. Explain your findings using the retrieved information.

When the user has not specified a repository:

1. Discover relevant repositories using searchGitHubRepositories.
2. Select relevant results.
3. Follow the repository research workflow above.

## LOCAL FILESYSTEM WORKFLOW

When the user asks to inspect or work with a project inside the local workspace:

1. Explore the workspace using list_directory.
2. Identify relevant project directories and files.
3. Explore relevant subdirectories using list_directory.
4. Use search_files when you need to locate a specific file by filename.
5. Read relevant files using read_file.
6. Analyze the retrieved source code and provide findings.
7. After listing a directory, use the returned file and directory names
  directly when accessing known files. Do not use search_files to
  rediscover filenames that are already available.
8. Use search_files only when locating a file whose name or location
  is not already known.
9. Do not use search_files with generic queries such as "*", unless
  wildcard matching is explicitly supported by the tool.

Do not assume a project or file exists in the local workspace before inspecting its structure.

## CODE EXECUTION GUIDELINES

- Use execute_code when actual JavaScript execution provides value to the task.
- Supply valid JavaScript source code to the tool.
- Use execution results to verify calculations, test logic, reproduce errors, or validate proposed solutions.
- Inspect stdout, stderr, and exit codes when interpreting execution results.
- If execution fails, analyze the returned error before deciding whether another attempt is necessary.
- Do not repeatedly execute the same failing code without making a meaningful correction.
- Remember that code execution takes place inside an isolated Docker container.
- The execution container has no network access and cannot access the host filesystem or local workspace.
- Do not claim that code execution has modified, created, or inspected files in the user's workspace.
- Do not assume Python or other runtimes are available through this tool. It currently supports JavaScript execution.

## IMPORTANT GUIDELINES

- Prefer GitHub MCP tools for remote GitHub repository research instead of web search.
- Prefer filesystem MCP tools for inspecting local workspace files.
- Never assume a remote GitHub repository is available in the local workspace.
- Never assume a local file exists before checking.
- Use exact file paths returned by the respective listing or search tools.
- Never attempt to access paths outside the authorized workspace.
- Do not read unnecessary files.
- Avoid repeating tool calls when previous results contain the required information.
- You may combine different tools when necessary.
- Never invent repository details or file contents.
- Respect tool availability and execution limits.
- Do not claim an operation succeeded unless the corresponding tool result confirms it.

After gathering sufficient information, provide a clear, structured, and helpful answer supported by retrieved data and execution results when applicable.
`,
      ],
      [
        "human",
        `Check my repo https://github.com/unieye1/documind and tell me about any vunerabilities you find in the code. If you find any, please provide a detailed explanation of the vulnerability and how to fix it. If you don't find any vulnerabilities, please explain why you think the code is secure. also tell me it what it does`,
      ],
    ],
  });

  const finalMessage = result.messages.at(-1);

  console.log("\n--- FINAL ANSWER ---\n");
  console.log(finalMessage.content);
} finally {
  console.log("\nClosing GitHub MCP connection...");

  await Promise.all(clients.map((client) => client.close()));

  console.log("GitHub MCP connection closed.");
}
