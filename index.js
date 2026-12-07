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
import { ChatGroq } from "@langchain/groq";
import { ToolNode, toolsCondition } from "@langchain/langgraph/prebuilt";
import { tavily } from "@tavily/core";
import { randomUUID } from "node:crypto";
import {
  TOOL_LIMITS,
  MAX_TOTAL_TOOL_CALLS,
  getAvailableTools,
} from "./guardrails.js";

const searchResultsById = new Map();

const model = new ChatGroq({
  model: "openai/gpt-oss-20b",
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
      })
      .default({
        webSearch: 0,
        extractWebpage: 0,
        searchGitHubRepositories: 0,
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

const tools = [webSearchTool, extractWebpageTool, githubSearchTool];

const TOOL_LIMITS = {
  webSearch: 2,
  extractWebpage: 3,
  searchGitHubRepositories: 2,
};

const MAX_TOTAL_TOOL_CALLS = 5;

function getAvailableTools(toolCallCounts, totalToolCalls) {
  if (totalToolCalls >= MAX_TOTAL_TOOL_CALLS) {
    return [];
  }

  return tools.filter((tool) => {
    const limit = TOOL_LIMITS[tool.name];

    return limit !== undefined && (toolCallCounts[tool.name] ?? 0) < limit;
  });
}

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
      const invalidToolCalls = (response.tool_calls ?? []).filter(
        (call) => !availableToolNames.has(call.name),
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

const result = await graph.invoke({
  messages: [
    [
      "system",
      `You are a research assistant.

You have access to the following tools:

1. webSearch: Search the internet for relevant information.
2. extractWebpage: Extract content from a webpage using a search result ID.
3. searchGitHubRepositories: Search GitHub repositories for open-source projects and codebases.

Choose the appropriate tool based on the user's request.

When researching open-source projects, use GitHub search.
When researching general information, use webSearch.
When you need more details about a webpage, use extractWebpage.

You can use multiple tools when necessary.
After gathering sufficient information, provide a clear and helpful answer.`,
    ],
    [
      "human",
      "Research about this repo by using github search tool and  tell me what this does https://github.com/unieye1/documind ",
    ],
  ],
});

const finalMessage = result.messages.at(-1);

console.log("\n--- FINAL ANSWER ---\n");
console.log(finalMessage.content);
