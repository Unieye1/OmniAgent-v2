import { McpServer } from "@modelcontextprotocol/server";

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Create MCP server
const server = new McpServer({
  name: "filesystem-mcp-server",
  version: "1.0.0",
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WORKSPACE_ROOT = path.resolve(__dirname, "../../workspace");

server.registerTool(
  "list_directory",
  {
    description:
      "List files and subdirectories inside the authorized workspace. Optionally specify a relative directory path.",
    inputSchema: z.object({
      path: z
        .string()
        .optional()
        .describe(
          "Relative directory path inside the workspace. Defaults to the workspace root.",
        ),
    }),
  },
  async ({ path: relativePath = "" }) => {
    try {
      const targetPath = path.resolve(WORKSPACE_ROOT, relativePath);

      // Prevent directory traversal outside the workspace
      if (
        targetPath !== WORKSPACE_ROOT &&
        !targetPath.startsWith(WORKSPACE_ROOT + path.sep)
      ) {
        throw new Error("Access denied: path is outside the workspace.");
      }

      const entries = await readdir(targetPath, {
        withFileTypes: true,
      });

      const results = entries.map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? "directory" : "file",
      }));

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(results, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Failed to list directory: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }
  },
);

server.registerTool(
  "read_file",
  {
    description: "Read the contents of a file inside the authorized workspace.",
    inputSchema: z.object({
      path: z
        .string()
        .min(1)
        .describe(
          "Relative file path inside the workspace, e.g. backend/server.js",
        ),
    }),
  },
  async ({ path: relativePath }) => {
    try {
      const targetPath = path.resolve(WORKSPACE_ROOT, relativePath);

      // Prevent directory traversal outside workspace
      if (
        targetPath !== WORKSPACE_ROOT &&
        !targetPath.startsWith(WORKSPACE_ROOT + path.sep)
      ) {
        throw new Error("Access denied: path is outside the workspace.");
      }

      const content = await readFile(targetPath, "utf-8");

      return {
        content: [
          {
            type: "text",
            text: content,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Failed to read file: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }
  },
);

server.registerTool(
  "search_files",
  {
    description:
      "Recursively search for files by filename inside the authorized workspace. " +
      "The query argument is required and must contain a filename or partial filename. " +
      "Use list_directory when you want to explore directory contents instead of searching by filename.",
    inputSchema: z.object({
      query: z
        .string()
        .min(1)
        .describe("Filename or partial filename to search for."),
      path: z
        .string()
        .optional()
        .describe(
          "Optional relative directory to search inside. Defaults to workspace root.",
        ),
    }),
  },
  async ({ query, path: relativePath = "" }) => {
    try {
      const searchRoot = path.resolve(WORKSPACE_ROOT, relativePath);

      // Prevent directory traversal
      if (
        searchRoot !== WORKSPACE_ROOT &&
        !searchRoot.startsWith(WORKSPACE_ROOT + path.sep)
      ) {
        throw new Error("Access denied: path is outside the workspace.");
      }

      const matches: string[] = [];
      const MAX_RESULTS = 100;

      async function searchDirectory(directory: string): Promise<void> {
        if (matches.length >= MAX_RESULTS) return;

        const entries = await readdir(directory, {
          withFileTypes: true,
        });

        for (const entry of entries) {
          if (matches.length >= MAX_RESULTS) break;

          const fullPath = path.join(directory, entry.name);

          if (entry.isDirectory()) {
            // Skip dependency and generated directories
            if ([".git", "node_modules", "dist"].includes(entry.name)) {
              continue;
            }

            await searchDirectory(fullPath);
          } else if (
            entry.isFile() &&
            entry.name.toLowerCase().includes(query.toLowerCase())
          ) {
            matches.push(path.relative(WORKSPACE_ROOT, fullPath));
          }
        }
      }

      await searchDirectory(searchRoot);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                query,
                totalResults: matches.length,
                results: matches,
                truncated: matches.length === MAX_RESULTS,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Failed to search files: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }
  },
);

// Start MCP server over stdio
void serveStdio(() => server);

console.error("GitHub MCP Server running on stdio");
