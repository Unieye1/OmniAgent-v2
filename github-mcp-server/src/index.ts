
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";

// GitHub repository response structure
interface GitHubRepository {
  full_name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  forks_count: number;
  language: string | null;
  default_branch: string;
  open_issues_count: number;
  visibility: string;
  updated_at: string;
}

// Create MCP server
const server = new McpServer({
  name: "github-mcp-server",
  version: "1.0.0",
});

// Register our first tool
server.registerTool(
  "get_repository_info",
  {
    description:
      "Get detailed information about a specific GitHub repository. Requires the repository owner and name.",

    inputSchema: z.object({
      owner: z.string().min(1).describe("GitHub repository owner"),
      repo: z.string().min(1).describe("GitHub repository name"),
    }),
  },

  async ({ owner, repo }) => {
    try {
      const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

      const response = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "OmniAgent-MCP-Server",
        },
      });

      if (!response.ok) {
        return {
          content: [
            {
              type: "text" as const,
              text: `GitHub API error: ${response.status} ${response.statusText}`,
            },
          ],
          isError: true,
        };
      }

      const data = (await response.json()) as GitHubRepository;

      const result = {
        repository: data.full_name,
        description: data.description,
        url: data.html_url,
        stars: data.stargazers_count,
        forks: data.forks_count,
        language: data.language,
        defaultBranch: data.default_branch,
        openIssues: data.open_issues_count,
        visibility: data.visibility,
        lastUpdated: data.updated_at,
      };

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Failed to fetch repository information: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }
  }
);



interface GitHubContent {
  name: string;
  path: string;
  type: string;
  size: number;
  html_url: string;
  download_url: string | null;
}

// Register second MCP tool
server.registerTool(
  "list_repository_files",
  {
    description:
      "List files and directories inside a GitHub repository path. Use an empty path or omit it to list the repository root. Supports optional branch, tag, or commit reference.",

    inputSchema: z.object({
      owner: z.string().min(1).describe("GitHub repository owner"),
      repo: z.string().min(1).describe("GitHub repository name"),
      path: z.string().optional().describe(
        "Directory path to explore, e.g. backend/routes. Defaults to root."
      ),
      ref: z.string().optional().describe(
        "Branch, tag, or commit SHA. Defaults to the repository's default branch."
      ),
    }),
  },

  async ({ owner, repo, path = "", ref }) => {
    try {
      // Encode each path segment while preserving directory separators
      const encodedPath = path
        .split("/")
        .filter(Boolean)
        .map(encodeURIComponent)
        .join("/");

      const url = new URL(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`
      );

      if (ref) {
        url.searchParams.set("ref", ref);
      }

      const response = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "OmniAgent-MCP-Server",
        },
      });

      if (!response.ok) {
        const error = await response.text();

        return {
          content: [
            {
              type: "text" as const,
              text: `GitHub API error: ${response.status} - ${error}`,
            },
          ],
          isError: true,
        };
      }

      const data = (await response.json()) as
        | GitHubContent[]
        | GitHubContent;

      // The Contents API returns an object when the path points to a file.
      if (!Array.isArray(data)) {
        return {
          content: [
            {
              type: "text" as const,
              text: `The path "${path}" points to a file, not a directory.`,
            },
          ],
          isError: true,
        };
      }

      const files = data.map((item) => ({
        name: item.name,
        path: item.path,
        type: item.type,
        size: item.size,
        url: item.html_url,
      }));

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                repository: `${owner}/${repo}`,
                path: path || "/",
                totalItems: files.length,
                files,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Failed to list repository contents: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }
  }
);


// Register third MCP tool
server.registerTool(
  "read_repository_file",
  {
    description:
      "Read the contents of a specific file inside a GitHub repository. Provide the repository owner, repository name, and file path. Supports optional branch, tag, or commit reference.",

    inputSchema: z.object({
      owner: z.string().min(1).describe("GitHub repository owner"),

      repo: z.string().min(1).describe("GitHub repository name"),

      path: z
        .string()
        .min(1)
        .describe("File path inside the repository, e.g. README.md or backend/server.js"),

      ref: z
        .string()
        .optional()
        .describe("Branch, tag, or commit SHA. Defaults to the repository's default branch."),
    }),
  },

  async ({ owner, repo, path, ref }) => {
    try {
      // Encode individual path segments while preserving directory separators
      const encodedPath = path
        .split("/")
        .map(encodeURIComponent)
        .join("/");

      // Construct GitHub Contents API URL
      const url = new URL(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`
      );

      // Optional branch, tag, or commit reference
      if (ref) {
        url.searchParams.set("ref", ref);
      }

      const response = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "OmniAgent-MCP-Server",
        },
      });

      // Handle GitHub API errors
      if (!response.ok) {
        const error = await response.text();

        return {
          content: [
            {
              type: "text" as const,
              text: `GitHub API error: ${response.status} - ${error}`,
            },
          ],
          isError: true,
        };
      }

      const data = await response.json();

      // Ensure the requested path points to a file
      if (data.type !== "file") {
        return {
          content: [
            {
              type: "text" as const,
              text: `The path "${path}" does not point to a regular file. Received type: ${data.type}.`,
            },
          ],
          isError: true,
        };
      }

      // Decode Base64-encoded file content
      if (data.encoding !== "base64" || typeof data.content !== "string") {
        return {
          content: [
            {
              type: "text" as const,
              text: `Unable to decode file content. GitHub returned encoding: ${data.encoding}.`,
            },
          ],
          isError: true,
        };
      }

      const fileContent = Buffer.from(
        data.content.replace(/\s/g, ""),
        "base64"
      ).toString("utf-8");

      // Return file information and readable content
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                repository: `${owner}/${repo}`,
                path: data.path,
                name: data.name,
                size: data.size,
                content: fileContent,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Failed to read repository file: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }
  }
);



// Start MCP server over stdio
void serveStdio(() => server);

console.error("GitHub MCP Server running on stdio");
