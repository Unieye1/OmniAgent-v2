
import { McpServer} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

// Create MCP server
const server = new McpServer({
  name: "code-execution-mcp-server",
  version: "1.0.0",
});

// Docker execution configuration
const EXECUTION_TIMEOUT = 20_000;
const MAX_CODE_LENGTH = 20_000;
const MAX_OUTPUT_LENGTH = 64_000;
const DOCKER_IMAGE = "node:22-alpine";

// Execute JavaScript inside an isolated Docker container
function executeInDocker(code: string): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number | null;
}> {
  return new Promise((resolve, reject) => {
    const containerName = `omniagent-${randomUUID()}`;

    const dockerArgs = [
      "run",
      "--rm",
      "--name", containerName,
      "-i",

      // Isolation
      "--network", "none",
      "--read-only",
      "--user", "1000:1000",
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges:true",

      // Resource restrictions
      "--memory", "128m",
      "--cpus", "0.5",
      "--pids-limit", "64",

      // Temporary writable storage
      "--tmpfs", "/tmp:rw,noexec,nosuid,size=16m",

      DOCKER_IMAGE,
      "node",
      "-"
    ];

    const child = spawn("docker", dockerArgs, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let outputExceeded = false;
    let timedOut = false;
    let settled = false;

    const cleanup = (): Promise<void> => {
  return new Promise((resolve) => {
    const cleanupProcess = spawn(
      "docker",
      ["rm", "-f", containerName],
      {
        stdio: "ignore",
        windowsHide: true,
      }
    );

    // Cleanup is best-effort. Resolve even if the
    // container has already been removed.
    cleanupProcess.on("error", () => resolve());
    cleanupProcess.on("close", () => resolve());
  });
};

    const finish = async (
  error?: Error,
  exitCode: number | null = null
): Promise<void> => {
  if (settled) return;

  settled = true;

  clearTimeout(timer);

  if (error) {
    await cleanup();
    reject(error);
    return;
  }

  resolve({ stdout, stderr, exitCode });
};

    const timer = setTimeout(() => {
  timedOut = true;

  void finish(
    new Error("Execution timed out after 20 seconds.")
  );
}, EXECUTION_TIMEOUT);

    const appendOutput = (
  current: string,
  chunk: Buffer
): string => {
  const remaining =
    MAX_OUTPUT_LENGTH - stdout.length - stderr.length;

  return (
    current +
    chunk.toString("utf8").slice(
      0,
      Math.max(0, remaining)
    )
  );
};

   child.stdout.on("data", (chunk: Buffer) => {
  stdout = appendOutput(stdout, chunk);

  if (
    stdout.length + stderr.length >= MAX_OUTPUT_LENGTH &&
    !outputExceeded
  ) {
    outputExceeded = true;

    void finish(
      new Error("Maximum output limit exceeded.")
    );
  }
});

    child.stderr.on("data", (chunk: Buffer) => {
  stderr = appendOutput(stderr, chunk);

  if (
    stdout.length + stderr.length >= MAX_OUTPUT_LENGTH &&
    !outputExceeded
  ) {
    outputExceeded = true;

    void finish(
      new Error("Maximum output limit exceeded.")
    );
  }
});

    child.on("error", (error) => {
      finish(
        new Error(`Docker execution failed: ${error.message}`)
      );
    });

    child.on("close", (code) => {
      if (timedOut || outputExceeded || settled) return;

      finish(undefined, code);
    });

    // Send source code through stdin, not through shell arguments.
    child.stdin.on("error", () => {
      // Docker may close stdin during termination.
    });

    child.stdin.end(code);
  });
}

// Register execute_code tool
server.registerTool(
  "execute_code",
  {
    description:
      "Execute JavaScript code inside a temporary, resource-limited Docker container. Network access and host filesystem access are disabled.",

    inputSchema: z.object({
      code: z.string()
        .min(1)
        .max(MAX_CODE_LENGTH)
        .describe("JavaScript source code to execute."),
    }),
  },

  async ({ code }) => {
    try {
      const result = await executeInDocker(code);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
        isError: result.exitCode !== 0,
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: error instanceof Error
              ? error.message
              : String(error),
          },
        ],
        isError: true,
      };
    }
  }
);

// Start MCP server
void serveStdio(() => server);
console.error("Code Execution MCP Server running on stdio");
