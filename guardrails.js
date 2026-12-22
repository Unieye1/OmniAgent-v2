export const TOOL_LIMITS = {
  webSearch: 2,
  extractWebpage: 3,
  searchGitHubRepositories: 2,

  // GitHub MCP tools
  get_repository_info: 2,
  list_repository_files: 3,
  read_repository_file: 2,
  // Filesystem MCP tools
  list_directory: 3,
  read_file: 3,
  search_files: 2,
  execute_code: 2,
};

export const MAX_TOTAL_TOOL_CALLS = 8;

export function getAvailableTools(tools, toolCallCounts, totalToolCalls) {
  if (totalToolCalls >= MAX_TOTAL_TOOL_CALLS) {
    return [];
  }

  return tools.filter((tool) => {
    const limit = TOOL_LIMITS[tool.name];

    return limit !== undefined && (toolCallCounts[tool.name] ?? 0) < limit;
  });
}

export function getUnavailableToolCalls(toolCalls, availableTools) {
  const availableToolNames = new Set(availableTools.map((tool) => tool.name));

  return toolCalls.filter((call) => !availableToolNames.has(call.name));
}
