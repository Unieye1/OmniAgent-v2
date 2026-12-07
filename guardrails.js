
export const TOOL_LIMITS = {
  webSearch: 2,
  extractWebpage: 3,
  searchGitHubRepositories: 2,
};

export const MAX_TOTAL_TOOL_CALLS = 5;

export function getAvailableTools(
  tools,
  toolCallCounts,
  totalToolCalls
) {
  if (totalToolCalls >= MAX_TOTAL_TOOL_CALLS) {
    return [];
  }

  return tools.filter((tool) => {
    const limit = TOOL_LIMITS[tool.name];

    return (
      limit !== undefined &&
      (toolCallCounts[tool.name] ?? 0) < limit
    );
  });
}

export function getUnavailableToolCalls(toolCalls, availableTools) {
  const availableToolNames = new Set(
    availableTools.map(tool => tool.name)
  );

  return toolCalls.filter(
    call => !availableToolNames.has(call.name)
  );
}