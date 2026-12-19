// Published Paseo test adapters are used only in integration tests, never in plugin runtime code.
import { createTestPaseoDaemon } from "../node_modules/@getpaseo/server/dist/server/server/test-utils/paseo-daemon.js";
import { launchTask } from "../client/tasks";
import { createTestAgentClient } from "../node_modules/@getpaseo/server/dist/server/server/test-utils/fake-agent-client.js";
import type {
  AgentClient,
  AgentPromptInput,
  AgentLaunchContext,
  AgentSessionConfig,
} from "../node_modules/@getpaseo/server/dist/server/server/agent/agent-sdk-types.js";
import { DaemonClient } from "../node_modules/@getpaseo/server/dist/server/server/test-utils/daemon-client.js";
import { createPaseoApi } from "@getpaseo/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  coordinatorRpc,
  waitForLaunchRpc,
  acknowledgeFailureRpc,
  cancelLaunchRpc,
  type CancelRequest,
  type FailureReceipt,
  type CoordinatorRequest,
  validateLaunchRpc,
  TASK_LABEL,
  PLUGIN_LABEL,
  type TaskLaunch,
} from "../shared/contracts";
// The stock test host version follows the package pin, so dependency updates need no test edits.
export const PASEO_VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).devDependencies["@getpaseo/server"];
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
export async function fixture(
  native = false,
  pluginDirectory = fileURLToPath(new URL("../", import.meta.url)),
  { additionalProviders = false, projectOptions = false } = {},
) {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-multi-project-test-"));
  const workers = deferred();
  const coordinator = deferred();
  const firstSteer = deferred();
  const releaseSteer = deferred();
  const bothDelivered = deferred();
  const launches: Array<{ config: AgentSessionConfig; context?: AgentLaunchContext }> = [];
  const notifications: string[] = [];
  const rejectedOptions: string[] = [];
  const firstPrompt = deferred<AgentPromptInput>();
  const startup = { hold: false, entered: deferred(), release: deferred() };
  const sessionFailures = { remaining: 0 };
  const attachmentDirectory = path.join(root, "plugin-attachments");
  function recordNotification(prompt: unknown) {
    const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
    if (!text.includes("agent-notification")) return;
    notifications.push(text);
    firstSteer.resolve();
    if (
      new Set(
        Array.from(
          notifications.join("\n").matchAll(/source-agent-id="([^"]+)"/g),
          (match) => match[1],
        ),
      ).size === 2
    )
      bothDelivered.resolve();
  }
  const inner = createTestAgentClient("codex", {
    supportsMcpServers: true,
    onStartTurn: (prompt) => {
      firstPrompt.resolve(prompt);
      recordNotification(prompt);
    },
    beforeTurnComplete: async (prompt) => {
      const text = JSON.stringify(prompt);
      if (text.includes("Coordinate this multi-project task")) await coordinator.promise;
      if (text.includes("WORKER")) await workers.promise;
      if (text.includes("agent-notification")) await releaseSteer.promise;
    },
    steerActiveTurn: async (prompt) => {
      recordNotification(prompt);
      return { status: "accepted" };
    },
  });
  function draftFeatures(config: AgentSessionConfig) {
    const values = {
      ...Reflect.get(config, "featureValues"),
      ...config.providerOptions,
    };
    const features = [
      { type: "toggle" as const, id: "test_feature", label: "Test feature" },
      { type: "toggle" as const, id: "optional_feature", label: "Optional option" },
    ];
    if (path.basename(config.cwd) === "alpha") {
      features.push({ type: "toggle", id: "project_feature", label: "Project option" });
      if (values.project_feature === true) {
        features.push({ type: "toggle", id: "dependent_feature", label: "Dependent option" });
      }
    }
    const rejected = Object.keys(values).filter(
      (id) => typeof values[id] !== "boolean" || !features.some((feature) => feature.id === id),
    );
    if (rejected.length) {
      rejectedOptions.push(...rejected);
      throw new Error("Test provider rejected draft options");
    }
    return features.map((feature) => ({ ...feature, value: values[feature.id] === true }));
  }
  const projectOptionAdapter = {
    // The 0.15 stock host asks for features directly. Newer hosts use controls and option values.
    async listFeatures(config: AgentSessionConfig) {
      return draftFeatures(config);
    },
    async listControls(config: AgentSessionConfig) {
      const features = draftFeatures(config);
      return {
        controls: features.map(({ type, id, label }) => ({ type, key: id, label })),
        options: Object.fromEntries(features.map(({ id, value }) => [id, value])),
      };
    },
  };
  const provider: AgentClient = {
    provider: inner.provider,
    capabilities: { ...inner.capabilities, supportsNativePaseoTools: native },
    async createSession(config, context, options) {
      launches.push({ config, context });
      if (startup.hold && context?.agentId) {
        startup.entered.resolve();
        await startup.release.promise;
      }
      if (config.title === "FAIL_COORDINATOR_START" && sessionFailures.remaining > 0) {
        sessionFailures.remaining--;
        throw new Error("Test provider rejected coordinator startup");
      }
      return inner.createSession(config, context, options);
    },
    async resumeSession(handle, config, context, options) {
      return inner.resumeSession(handle, config, context, options);
    },
    isAvailable: () => inner.isAvailable(),
    ...(projectOptions && projectOptionAdapter),
    async fetchCatalog(options, context) {
      const catalog = await inner.fetchCatalog(options, context);
      return additionalProviders
        ? {
            ...catalog,
            models: catalog.models.map((model) => ({
              ...model,
              thinkingOptions: [{ id: "high", label: "High" }],
            })),
          }
        : catalog;
    },
  };
  let daemon: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
  let driver: DaemonClient | undefined;
  const mcps: Client[] = [];
  const previousAttachmentDirectory = process.env.PASEO_MULTI_PROJECT_DATA_DIR;
  process.env.PASEO_MULTI_PROJECT_DATA_DIR = attachmentDirectory;
  try {
    daemon = await createTestPaseoDaemon({
      daemonVersion: PASEO_VERSION,
      paseoHomeRoot: path.join(root, "home"),
      agentClients: {
        codex: provider,
        ...(additionalProviders && { claude: createTestAgentClient("claude") }),
      },
      mcpEnabled: true,
      webUi: {
        enabled: true,
        distDir: fileURLToPath(
          new URL("../node_modules/@getpaseo/server/dist/server/web-ui", import.meta.url),
        ),
      },
      pluginsEnabled: true,
      plugins: {
        "paseo-multi-project": {
          source: "directory",
          path: pluginDirectory,
          enabled: true,
        },
      },
    });
    driver = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: PASEO_VERSION,
      capabilities: { projectless_workspaces: true, workspace_archive_warnings: true },
    });
    await driver.connect();
    const plugin = (await driver.listPlugins()).find((p) => p.id === "paseo-multi-project");
    if (plugin?.error) throw new Error(plugin.error);
    const paseo = createPaseoApi(driver);
    const directories: string[] = [];
    for (const name of ["alpha", "beta", "notes"]) {
      const dir = path.join(root, name);
      await mkdir(dir);
      directories.push(dir);
      if (name !== "notes") {
        execFileSync("git", ["init", "-b", "main", dir]);
        execFileSync("git", [
          "-C",
          dir,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "--allow-empty",
          "-m",
          "Initial",
        ]);
      }
      await driver.addProject(dir);
    }
    const current = await paseo.projects.list();
    const projects = current.projects.map((p) => ({
      projectId: p.projectId,
      projectDisplayName: p.projectDisplayName,
      projectCustomName: p.projectCustomName,
      projectRootPath: p.projectRootPath,
      projectKind: p.projectKind,
    }));
    const request: TaskLaunch = {
      id: "30beb5e0-a914-400a-9396-ec36defca468",
      task: "Update the selected projects",
      projects: projects.filter((p) => p.projectKind === "git"),
      isolation: "local",
      config: { provider: "codex", model: "gpt-5.4-mini", modeId: "bypassPermissions" },
    };
    const rpc = async (method: string, input: unknown) =>
      driver!.invokePluginRpc("paseo-multi-project", method, input);
    const acknowledge = async (receipt: FailureReceipt) =>
      acknowledgeFailureRpc.output.parse(await rpc(acknowledgeFailureRpc.name, receipt));
    const wait = async (input: TaskLaunch) =>
      waitForLaunchRpc.output.parse(await rpc(waitForLaunchRpc.name, input));
    const validate = async (input: TaskLaunch) =>
      validateLaunchRpc.output.parse(await rpc(validateLaunchRpc.name, input));
    const cancel = async (input: CancelRequest) =>
      cancelLaunchRpc.output.parse(await rpc(cancelLaunchRpc.name, input));
    const create = async (input: CoordinatorRequest) =>
      coordinatorRpc.output.parse(await rpc(coordinatorRpc.name, input));
    async function launch(input: TaskLaunch = request) {
      const result = await launchTask(input, paseo, {
        cancel,
        validate,
        create,
        wait,
        acknowledge,
      });
      if ("pending" in result) throw new Error("Coordinator creation is still pending.");
      if ("retryWithNewIdentity" in result) throw new Error(result.error);
      return result;
    }
    async function tools(agentId: string) {
      const launch = launches.findLast((l) => l.context?.agentId === agentId);
      if (native) {
        const catalog = launch?.context?.paseoTools;
        if (!catalog) throw Error("Missing native catalog");
        return {
          names: () => [...catalog.tools.keys()],
          invoke: (name: string, args: Record<string, unknown>) => catalog.executeTool(name, args),
        };
      }
      // Use the stock daemon's agent-scoped connection, including any runtime auth headers.
      const server = launch?.config.mcpServers?.paseo;
      if (server?.type !== "http") throw new Error("Missing agent-scoped HTTP MCP configuration");
      const mcp = new Client({ name: "multi-project-test", version: "1" });
      mcps.push(mcp);
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: server.headers },
        }),
      );
      const names = (await mcp.listTools()).tools.map((t) => t.name);
      return {
        names: () => names,
        invoke: (name: string, args: Record<string, unknown>) =>
          mcp.callTool({ name, arguments: args }),
      };
    }
    return {
      root,
      attachmentDirectory,
      firstPrompt,
      sessionFailures,
      startup,
      daemon,
      driver,
      paseo,
      projects,
      request,
      launch,
      acknowledge,
      wait,
      cancel,
      validate,
      create,
      rpc,
      tools,
      launches,
      rejectedOptions,
      notifications,
      workers,
      coordinator,
      firstSteer,
      releaseSteer,
      bothDelivered,
      async plainAgent() {
        return paseo.agents.create({
          config: { provider: "codex/gpt-5.4-mini", modeId: "bypassPermissions" },
          cwd: directories[0]!,
        });
      },
      async close() {
        startup.release.resolve();
        workers.resolve();
        coordinator.resolve();
        releaseSteer.resolve();
        await Promise.all(mcps.map((m) => m.close()));
        await paseo.dispose();
        await driver!.close();
        await daemon!.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    workers.resolve();
    coordinator.resolve();
    releaseSteer.resolve();
    await driver?.close();
    await daemon?.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  } finally {
    if (previousAttachmentDirectory === undefined) delete process.env.PASEO_MULTI_PROJECT_DATA_DIR;
    else process.env.PASEO_MULTI_PROJECT_DATA_DIR = previousAttachmentDirectory;
  }
}
export { TASK_LABEL, PLUGIN_LABEL };
