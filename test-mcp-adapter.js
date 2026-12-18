
import { connectGitHubMcpServer } from "./mcp-client.js";

const { client, mcpTools } = await connectGitHubMcpServer();

try {
  console.log("\nTotal MCP tools:", mcpTools.length);

  const repositoryInfoTool = mcpTools.find(
    (tool) => tool.name === "get_repository_info"
  );

  const result = await repositoryInfoTool.invoke({
    owner: "unieye1",
    repo: "DocuMind",
  });

  console.log("\nRepository information:");
  console.log(result);

} finally {
  await client.close();
}
