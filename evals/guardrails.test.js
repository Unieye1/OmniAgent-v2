
import test from "node:test";
import assert from "node:assert/strict";

import {
  TOOL_LIMITS,
  MAX_TOTAL_TOOL_CALLS,
  getAvailableTools,
  getUnavailableToolCalls,
} from "../guardrails.js";

// Mock tools: no API calls are made.
const mockTools = [
  { name: "webSearch" },
  { name: "extractWebpage" },
  { name: "searchGitHubRepositories" },
];

test("all tools are available initially", () => {
  const available = getAvailableTools(
    mockTools,
    {},
    0
  );

  assert.deepEqual(
    available.map(tool => tool.name),
    [
      "webSearch",
      "extractWebpage",
      "searchGitHubRepositories",
    ]
  );
});

test("exhausted individual tool is filtered out", () => {
  const available = getAvailableTools(
    mockTools,
    { searchGitHubRepositories: TOOL_LIMITS.searchGitHubRepositories },
    2
  );

  assert.equal(
    available.some(tool => tool.name === "searchGitHubRepositories"),
    false
  );

  assert.equal(available.length, 2);
});

test("all tools are unavailable when total limit is reached", () => {
  const available = getAvailableTools(
    mockTools,
    {},
    MAX_TOTAL_TOOL_CALLS
  );

  assert.deepEqual(available, []);
});

test("unknown tools are not exposed", () => {
  const available = getAvailableTools(
    [...mockTools, { name: "unknownTool" }],
    {},
    0
  );

  assert.equal(
    available.some(tool => tool.name === "unknownTool"),
    false
  );
});


test("detects tool calls for unavailable tools", () => {
  const toolCalls = [
    { name: "webSearch" },
    { name: "searchGitHubRepositories" },
  ];

  const availableTools = [
    { name: "webSearch" },
    { name: "extractWebpage" },
  ];

  const unavailable = getUnavailableToolCalls(
    toolCalls,
    availableTools
  );

  assert.deepEqual(
    unavailable.map(call => call.name),
    ["searchGitHubRepositories"]
  );
});
