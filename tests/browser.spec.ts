import { test, expect, type Page } from "@playwright/test";
import { settingsRpc } from "@getpaseo/plugin";
import { fixture, deferred } from "./fixture";
import {
  TASK_LABEL,
  INPUT_LABEL,
  MAX_ATTACHMENT_BYTES,
  NO_PROJECT,
  featuresRpc,
  launchRpc,
  launchSchema,
  projectSchema,
  type TaskLaunch,
} from "../shared/contracts";
import { agentDefaults, type ProviderDefaults } from "../shared/agent-defaults";
import { projectName, sortProjects } from "../shared/projects";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

function configureBrowserHost(page: Page, serverId: string, endpoint: string) {
  return page.addInitScript(
    ({ serverId, endpoint }) => {
      const connection = { id: "direct:" + endpoint, type: "directTcp", endpoint };
      localStorage.setItem(
        "@paseo:daemon-registry",
        JSON.stringify([
          {
            serverId,
            label: "Plugin test",
            connections: [connection],
            preferredConnectionId: connection.id,
            createdAt: new Date(0).toISOString(),
            updatedAt: new Date(0).toISOString(),
          },
        ]),
      );
      localStorage.setItem(
        "@paseo:onboarding",
        JSON.stringify({ completedAt: new Date(0).toISOString() }),
      );
    },
    { serverId, endpoint },
  );
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Defaults = ReturnType<typeof agentDefaults.schema.parse>;

async function readSavedDefaults(f: Fixture) {
  const { read } = settingsRpc(agentDefaults.id);
  const result = read.output.parse(await f.rpc(read.name, {}));
  if (result.status !== "ready") throw new Error(result.error);
  const values = agentDefaults.schema.parse(result.values);
  return { revision: result.revision, values };
}

async function updateSavedDefaults(f: Fixture, patch: Partial<Defaults>) {
  const { write } = settingsRpc(agentDefaults.id);
  const { revision, values } = await readSavedDefaults(f);
  const result = write.output.parse(
    await f.rpc(write.name, { revision, values: { ...values, ...patch } }),
  );
  if (result.status !== "saved") throw new Error(result.error);
  return result.revision;
}

async function openPluginScreen(
  page: Page,
  url: string,
  screenId: "multi-project-agent-defaults" | "multi-project-screen",
) {
  await page.goto(url);
  const screen = page.getByTestId(screenId);
  const allow = page.getByTestId("plugin-execution-approval-allow");
  // Newer Paseo apps ask before loading the test plugin. Older apps render it directly.
  await expect(allow.or(screen).filter({ visible: true }).first()).toBeVisible();
  if (await allow.isVisible()) {
    await expect(page.getByTestId("plugin-execution-approval-plugin")).toContainText(
      "paseo-multi-project",
    );
    await allow.click();
  }
  await expect(screen).toBeVisible();
}

for (const compact of [false, true]) {
  test("stock browser provider defaults, compact=" + compact, async ({ page }) => {
    const f = await fixture(false, undefined, { additionalProviders: true });
    try {
      await page.setViewportSize(
        compact ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      );
      const serverId = f.daemon.daemon.getServerId();
      const endpoint = "127.0.0.1:" + f.daemon.port;
      const origin = "http://" + endpoint;
      const settingsUrl =
        origin + "/settings/hosts/" + serverId + "/plugins/paseo-multi-project/agent-defaults";
      const taskUrl = origin + "/h/" + serverId + "/plugin/paseo-multi-project/surface/tasks";
      const settings = settingsRpc(agentDefaults.id);
      const readDefaults = async () => {
        const { revision, values } = await readSavedDefaults(f);
        return { revision, ...values };
      };
      const writeDefaults = (providers: ProviderDefaults) => updateSavedDefaults(f, { providers });
      const launchRequests: TaskLaunch[] = [];
      const settingsReads = new Set<string>();
      let browserRevision: string | undefined;
      let lostReply: string | undefined;
      let beforeRemoval: (() => Promise<unknown>) | undefined;
      await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
        const server = route.connectToServer();
        route.onMessage(async (data) => {
          if (data.toString().startsWith("{")) {
            const message = findRpc(JSON.parse(data.toString()));
            if (message?.type === "plugin.rpc.invoke.request") {
              if (message.method === settings.read.name) settingsReads.add(message.requestId);
              if (message.method === settings.write.name && beforeRemoval) {
                const update = beforeRemoval;
                beforeRemoval = undefined;
                // Let a second client save after the removal has captured its revision.
                await update();
              }
              if (message.method === "tasks.launch") {
                launchRequests.push(launchSchema.parse(message.input));
                if (launchRequests.length === 1) lostReply = message.requestId;
              }
            }
          }
          server.send(data);
        });
        server.onMessage((data) => {
          if (data.toString().startsWith("{")) {
            const envelope = JSON.parse(data.toString());
            const message = findRpc(envelope);
            if (message?.type === "plugin.rpc.invoke.response") {
              const { requestId, output } = message.payload;
              if (settingsReads.delete(requestId)) {
                const read = settings.read.output.parse(output);
                if (read.status === "ready") browserRevision = read.revision;
              }
              if (requestId === lostReply) {
                expect(output).toHaveProperty("agentId");
                Object.assign(message, {
                  type: "rpc_error",
                  payload: { requestId, error: "Coordinator response lost" },
                });
                lostReply = undefined;
                route.send(JSON.stringify(envelope));
                return;
              }
            }
          }
          route.send(data);
        });
      });
      await configureBrowserHost(page, serverId, endpoint);
      await openPluginScreen(page, settingsUrl, "multi-project-agent-defaults");
      const provider = page.getByRole("combobox", { name: "Provider", exact: true });
      const model = page.getByRole("combobox", { name: "Model", exact: true });
      const mode = page.getByRole("combobox", { name: "Mode", exact: true });
      const thinking = page.getByRole("combobox", { name: "Thinking", exact: true });
      const feature = page.getByRole("switch", { name: "Test feature" });
      const save = page.getByRole("button", { name: "Save", exact: true });
      const remove = page.getByRole("button", { name: "Remove saved default" });
      const defaultIsolation = page.getByRole("combobox", {
        name: "Default isolation",
        exact: true,
      });
      await expect(defaultIsolation).toHaveValue("local");
      await defaultIsolation.selectOption("worktree");
      await expect.poll(async () => (await readDefaults()).isolation).toBe("worktree");
      await provider.selectOption("codex");
      await mode.selectOption("full-access");
      await expect(defaultIsolation).toBeDisabled();
      await thinking.selectOption("high");
      await expect(feature).not.toBeChecked();
      await feature.click();
      await save.click();
      await expect(remove).toBeVisible();
      await provider.selectOption("claude");
      await model.selectOption("sonnet");
      await save.click();
      await expect(remove).toBeVisible();
      const { providers: saved, isolation: savedIsolation } = await readDefaults();
      expect(savedIsolation).toBe("worktree");
      expect(saved).toEqual({
        codex: {
          model: "gpt-5.4-mini",
          modeId: "full-access",
          thinkingOptionId: "high",
          featureValues: { test_feature: true },
        },
        claude: { model: "sonnet" },
      });

      await page.reload();
      await provider.selectOption("codex");
      await expect(mode).toHaveValue("full-access");
      await expect(thinking).toHaveValue("high");
      await expect(feature).toBeChecked();
      await mode.selectOption("auto");
      await page.getByRole("button", { name: "Discard changes" }).click();
      await expect(mode).toHaveValue("full-access");
      await mode.selectOption("auto");
      const updated = {
        codex: { ...saved.codex!, modeId: "bypassPermissions" },
        claude: { model: "haiku" },
      };
      await writeDefaults(updated);
      await save.click();
      await expect(page.getByRole("alert")).toContainText(/changed|conflict/i);
      await expect(mode).toHaveValue("auto");
      expect((await readDefaults()).providers).toEqual(updated);
      await page.getByRole("button", { name: "Retry save" }).click();
      await expect(remove).toBeVisible();
      expect((await readDefaults()).providers).toEqual({
        codex: { model: "gpt-5.4-mini", modeId: "auto", thinkingOptionId: "high" },
        claude: { model: "haiku" },
      });
      await writeDefaults(updated);

      await page.goto(taskUrl);
      const isolation = page.getByRole("combobox", { name: "Isolation", exact: true });
      await expect(isolation).toHaveValue("worktree");
      // Picking Local for one task leaves the saved default alone.
      await isolation.selectOption("local");
      await provider.selectOption("claude");
      await expect(model).toHaveValue("haiku");
      await provider.selectOption("codex");
      await page.getByTestId("multi-project-prompt").fill("Use configured agent options");
      const project = f.request.projects[0]!;
      await page.getByTestId("multi-project-target-" + project.projectId).click();
      await page.getByTestId("multi-project-options-toggle").click();
      await expect(model).toHaveValue("gpt-5.4-mini");
      await expect(mode).toHaveValue("bypassPermissions");
      await expect(thinking).toHaveValue("high");
      await expect(feature).toBeChecked();
      await feature.click();
      await page.getByRole("button", { name: "Reset agent options", exact: true }).click();
      await expect(feature).toBeChecked();
      await feature.click();
      const launch = page.getByTestId("multi-project-launch");
      await launch.click();
      await expect(page.getByTestId("multi-project-error")).toHaveText("Coordinator response lost");
      expect((await readDefaults()).providers).toEqual(updated);
      const newerRevision = await writeDefaults({
        ...updated,
        codex: { ...updated.codex!, modeId: "full-access" },
      });
      await expect.poll(() => browserRevision).toBe(newerRevision);
      await expect(mode).toHaveValue("bypassPermissions");
      await expect(feature).not.toBeChecked();
      await launch.click();
      await expect.poll(() => launchRequests.length).toBe(2);
      expect(launchRequests[1]).toEqual(launchRequests[0]);
      expect(launchRequests[1]!.isolation).toBe("local");
      expect((await readDefaults()).isolation).toBe("worktree");
      expect(launchRequests[1]!.config).toEqual({
        ...updated.codex,
        provider: "codex",
        featureValues: { test_feature: false },
      });
      const agents = (await f.paseo.agents.list()).entries.filter(
        ({ agent }) => agent.labels[TASK_LABEL] === "true",
      );
      expect(agents).toHaveLength(1);
      expect(JSON.parse(agents[0]!.agent.labels[INPUT_LABEL]!).config).toEqual(
        launchRequests[0]!.config,
      );
      const launched = f.launches.find((item) => item.context?.agentId === agents[0]!.agent.id);
      expect(launched?.config).toMatchObject({
        model: "gpt-5.4-mini",
        modeId: "bypassPermissions",
        thinkingOptionId: "high",
      });
      const options =
        Reflect.get(launched!.config, "providerOptions") ??
        Reflect.get(launched!.config, "featureValues");
      expect(options).toMatchObject({ test_feature: false });
      const prompt = await f.firstPrompt.promise;
      const promptText =
        typeof prompt === "string"
          ? prompt
          : prompt
              .filter((block) => block.type === "text")
              .map((block) => block.text)
              .join("\n");
      expect(promptText).toContain(
        "Worker create_agent configuration (JSON):\n\n" +
          JSON.stringify(
            {
              provider: "codex/gpt-5.4-mini",
              settings: {
                modeId: "bypassPermissions",
                thinkingOptionId: "high",
                features: { test_feature: false },
              },
            },
            null,
            2,
          ),
      );

      await page.goto(settingsUrl);
      await provider.selectOption("codex");
      const beforeConflict = (await readDefaults()).providers;
      const newerDefaults = {
        codex: { ...beforeConflict.codex!, modeId: "always-ask" },
        claude: { model: "sonnet" },
      };
      beforeRemoval = () => writeDefaults(newerDefaults);
      await remove.click();
      await expect(page.getByRole("alert")).toContainText(/changed|conflict/i);
      expect((await readDefaults()).providers).toEqual(newerDefaults);
      await page.getByRole("button", { name: "Reload saved values" }).click();
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(mode).toHaveValue("always-ask");
      await remove.click();
      await expect(remove).toHaveCount(0);
      expect((await readDefaults()).providers).toEqual({ claude: newerDefaults.claude });
      await page.goto(taskUrl);
      await provider.selectOption("codex");
      await expect(model).toHaveValue("gpt-5.4-mini");
      await expect(page.getByTestId("multi-project-options-summary")).toHaveText(
        "Default mode · Default thinking",
      );
      await writeDefaults({ codex: { model: "removed-model" }, claude: saved.claude! });
      await page.reload();
      await provider.selectOption("codex");
      await page.getByTestId("multi-project-prompt").fill("Recover from stale agent options");
      await page.getByTestId("multi-project-target-" + project.projectId).click();
      await expect(page.getByRole("alert")).toContainText('Model "removed-model" is unavailable.');
      await expect(launch).toBeDisabled();
      await page.getByRole("button", { name: "Use standard agent options" }).click();
      await expect(model).toHaveValue("gpt-5.4-mini");
      await expect(launch).toBeEnabled();
      expect((await readDefaults()).providers.codex).toEqual({ model: "removed-model" });
    } finally {
      await f.close();
    }
  });
}

test("stock browser lists agent defaults when client snapshots have empty entries", async ({
  page,
}) => {
  const f = await fixture(false, undefined, { additionalProviders: true });
  try {
    const serverId = f.daemon.daemon.getServerId();
    const endpoint = `127.0.0.1:${f.daemon.port}`;
    let emptied = 0;
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
      const server = route.connectToServer();
      route.onMessage((data) => server.send(data));
      server.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const envelope = JSON.parse(data.toString());
          const message = findRpc(envelope);
          if (message?.type === "get_providers_snapshot_response") {
            // Connections that keep the compact wire format expose no entries to plugins.
            delete message.payload.compactSnapshot;
            message.payload.entries = [];
            emptied++;
            route.send(JSON.stringify(envelope));
            return;
          }
        }
        route.send(data);
      });
    });
    await configureBrowserHost(page, serverId, endpoint);
    await openPluginScreen(
      page,
      `http://${endpoint}/settings/hosts/${serverId}/plugins/paseo-multi-project/agent-defaults`,
      "multi-project-agent-defaults",
    );
    const provider = page.getByRole("combobox", { name: "Provider", exact: true });
    await provider.selectOption("claude");
    await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(emptied).toBeGreaterThan(0);
  } finally {
    await f.close();
  }
});

test("stock browser uses project context and chosen values for provider options", async ({
  page,
}) => {
  const f = await fixture(false, undefined, { projectOptions: true });
  try {
    const serverId = f.daemon.daemon.getServerId();
    const endpoint = `127.0.0.1:${f.daemon.port}`;
    const origin = `http://${endpoint}`;
    let catalogRequests = 0;
    let failCatalog = false;
    let failedCatalogRequest: string | undefined;
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
      const server = route.connectToServer();
      route.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const message = findRpc(JSON.parse(data.toString()));
          if (message?.type === "plugin.rpc.invoke.request" && message.method === "catalog.read") {
            catalogRequests++;
            if (failCatalog) {
              failCatalog = false;
              failedCatalogRequest = message.requestId;
            }
          }
        }
        server.send(data);
      });
      server.onMessage((data) => {
        if (failedCatalogRequest && data.toString().startsWith("{")) {
          const envelope = JSON.parse(data.toString());
          const message = findRpc(envelope);
          if (
            message?.type === "plugin.rpc.invoke.response" &&
            message.payload.requestId === failedCatalogRequest
          ) {
            Object.assign(message, {
              type: "rpc_error",
              payload: { requestId: failedCatalogRequest, error: "Catalog request failed" },
            });
            failedCatalogRequest = undefined;
            route.send(JSON.stringify(envelope));
            return;
          }
        }
        route.send(data);
      });
    });
    const alpha = f.projects.find((project) => path.basename(project.projectRootPath) === "alpha")!;
    const beta = f.projects.find((project) => path.basename(project.projectRootPath) === "beta")!;
    const provider = page.getByRole("combobox", { name: "Provider", exact: true });
    const projectOption = page.getByRole("switch", { name: "Project option" });
    const dependentOption = page.getByRole("switch", { name: "Dependent option" });
    const commonOption = page.getByRole("switch", { name: "Test feature" });

    await configureBrowserHost(page, serverId, endpoint);
    await openPluginScreen(
      page,
      `${origin}/settings/hosts/${serverId}/plugins/paseo-multi-project/agent-defaults`,
      "multi-project-agent-defaults",
    );
    await provider.selectOption("codex");
    await expect(commonOption).toBeVisible();
    expect(catalogRequests).toBe(0);
    await expect(projectOption).toHaveCount(0);
    await page.getByRole("button", { name: "Choose project context" }).click();
    await page.getByRole("combobox", { name: "Project context" }).selectOption(alpha.projectId);
    await commonOption.click();
    await expect(dependentOption).toHaveCount(0);
    await projectOption.click();
    await expect(dependentOption).toBeVisible();
    await dependentOption.click();
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeEnabled();
    await projectOption.click();
    await expect(dependentOption).toHaveCount(0);
    await expect(save).toBeEnabled();
    await projectOption.click();
    await expect(dependentOption).not.toBeChecked();
    await dependentOption.click();
    await save.click();
    await expect(page.getByRole("button", { name: "Remove saved default" })).toBeVisible();

    const settings = settingsRpc(agentDefaults.id);
    const stored = settings.read.output.parse(await f.rpc(settings.read.name, {}));
    if (stored.status !== "ready") throw new Error(stored.error);
    const { providers } = agentDefaults.schema.parse(stored.values);
    const invalid = {
      codex: {
        ...providers.codex!,
        featureValues: {
          ...providers.codex!.featureValues,
          obsolete_feature: true,
          optional_feature: "old-choice",
        },
      },
    };
    expect(
      await f.rpc(settings.write.name, {
        revision: stored.revision,
        values: { providers: invalid },
      }),
    ).toMatchObject({ status: "saved" });

    await page.goto(`${origin}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`);
    await page.getByTestId("multi-project-prompt").fill("Use project-specific defaults");
    await provider.selectOption("codex");
    await page.getByTestId(`multi-project-target-${alpha.projectId}`).click();
    await page.getByTestId("multi-project-options-toggle").click();
    await expect(projectOption).toBeChecked();
    await expect(dependentOption).toBeChecked();
    const launch = page.getByTestId("multi-project-launch");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText('Agent option "obsolete_feature" is unavailable.');
    await expect(alert).toContainText('Value "old-choice" for "Optional option" is unavailable.');
    expect(f.rejectedOptions).toEqual(
      expect.arrayContaining(["obsolete_feature", "optional_feature"]),
    );
    await expect(launch).toBeDisabled();
    await page.getByRole("button", { name: "Remove unavailable options" }).click();
    await expect(commonOption).toBeChecked();
    await expect(dependentOption).toBeChecked();
    await expect(launch).toBeEnabled();

    await projectOption.click();
    await expect(dependentOption).toHaveCount(0);
    await expect(launch).toBeEnabled();
    await projectOption.click();
    await expect(dependentOption).not.toBeChecked();
    await dependentOption.click();
    await expect(launch).toBeEnabled();

    failCatalog = true;
    const refresh = page.getByTestId("multi-project-refresh");
    await refresh.click();
    await expect(page.getByRole("alert")).toHaveText("Catalog request failed");
    await expect(launch).toBeDisabled();
    await refresh.click();
    await expect(launch).toBeEnabled();

    await page.getByTestId(`multi-project-target-${alpha.projectId}`).click();
    await page.getByTestId(`multi-project-target-${beta.projectId}`).click();
    await expect(page.getByRole("alert")).toContainText(
      'Agent option "project_feature" is unavailable.',
    );
    await expect(launch).toBeDisabled();
    await page.getByRole("button", { name: "Remove unavailable options" }).click();
    await expect(commonOption).toBeChecked();
    await expect(launch).toBeEnabled();
    expect(await f.rpc(settings.read.name, {})).toMatchObject({
      values: {
        providers: {
          codex: invalid.codex,
        },
      },
    });
  } finally {
    await f.close();
  }
});

test("stock browser disables settings while a launch is pending", async ({ page }) => {
  const f = await fixture();
  const launchGate = deferred();
  try {
    const serverId = f.daemon.daemon.getServerId();
    const endpoint = `127.0.0.1:${f.daemon.port}`;
    const taskUrl = `http://${endpoint}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`;
    let launches = 0;
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
      const server = route.connectToServer();
      route.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const message = findRpc(JSON.parse(data.toString()));
          if (message?.type === "plugin.rpc.invoke.request" && message.method === launchRpc.name) {
            launches++;
            // Hold the request: a delayed response can interrupt a chunked server message.
            void launchGate.promise.then(() => server.send(data));
            return;
          }
        }
        server.send(data);
      });
      server.onMessage((data) => route.send(data));
    });
    await configureBrowserHost(page, serverId, endpoint);
    await openPluginScreen(page, taskUrl, "multi-project-screen");
    const settings = page.getByTestId("multi-project-settings");
    await page.getByTestId("multi-project-prompt").fill("Stay on the task screen");
    await page.getByTestId(`multi-project-target-${f.request.projects[0]!.projectId}`).click();
    await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("codex");
    await expect(settings).toBeEnabled();
    await page.getByTestId("multi-project-launch").click();
    await expect.poll(() => launches).toBe(1);
    await expect(settings).toBeDisabled();
    await settings.click({ force: true });
    await expect(page).toHaveURL(taskUrl);
    launchGate.resolve();
    await expect(page.getByTestId("multi-project-screen")).toHaveCount(0);
    expect(page.url()).not.toContain("/settings/");
  } finally {
    launchGate.resolve();
    await f.close();
  }
});

test("stock browser starts the coordinator in the configured project", async ({ page }) => {
  const f = await fixture();
  try {
    const serverId = f.daemon.daemon.getServerId();
    const endpoint = `127.0.0.1:${f.daemon.port}`;
    const origin = `http://${endpoint}`;
    const settingsUrl = `${origin}/settings/hosts/${serverId}/plugins/paseo-multi-project/agent-defaults`;
    const taskUrl = `${origin}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`;
    const readValues = async () => (await readSavedDefaults(f)).values;
    const notes = f.projects.find((project) => project.projectKind !== "git")!;
    const [first] = f.request.projects;
    const featureDirectories: (string | undefined)[] = [];
    const launchRequests: TaskLaunch[] = [];
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
      const server = route.connectToServer();
      route.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const message = findRpc(JSON.parse(data.toString()));
          if (message?.type === "plugin.rpc.invoke.request") {
            if (message.method === featuresRpc.name)
              featureDirectories.push(featuresRpc.input.parse(message.input).cwd);
            if (message.method === launchRpc.name)
              launchRequests.push(launchSchema.parse(message.input));
          }
        }
        server.send(data);
      });
      server.onMessage((data) => route.send(data));
    });
    await configureBrowserHost(page, serverId, endpoint);
    await openPluginScreen(page, settingsUrl, "multi-project-agent-defaults");
    const coordinator = page.getByRole("combobox", { name: "Coordinator project", exact: true });
    const provider = page.getByRole("combobox", { name: "Provider", exact: true });
    const isolation = page.getByRole("combobox", { name: "Default isolation", exact: true });
    await expect(coordinator).toHaveValue("");
    await expect(coordinator.locator("option").first()).toHaveText("First selected project");
    await coordinator.selectOption(notes.projectId);
    await expect
      .poll(async () => (await readValues()).coordinatorProject)
      .toMatchObject({ projectId: notes.projectId });
    await isolation.selectOption("worktree");
    await expect.poll(async () => (await readValues()).isolation).toBe("worktree");
    const defaultBase = page.getByRole("combobox", { name: "Default worktree base", exact: true });
    await expect(defaultBase).toHaveValue("default");
    await defaultBase.selectOption("current");
    await expect.poll(async () => (await readValues()).worktreeBase).toBe("current");

    const defaultCleanup = page
      .getByTestId("multi-project-default-archive-workspaces")
      .getByRole("switch");
    await expect(defaultCleanup).not.toBeChecked();
    await defaultCleanup.click();
    await expect.poll(async () => (await readValues()).archiveEmptyWorkspaces).toBe(true);
    await expect(defaultCleanup).toBeChecked();

    // Saving and removing provider defaults keeps the setting.
    await provider.selectOption("codex");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const remove = page.getByRole("button", { name: "Remove saved default" });
    await expect(remove).toBeVisible();
    expect(await readValues()).toMatchObject({
      providers: { codex: {} },
      coordinatorProject: { projectId: notes.projectId },
    });
    await remove.click();
    await expect(remove).toHaveCount(0);
    const saved = await readValues();
    expect(saved).toEqual({
      providers: {},
      isolation: "worktree",
      worktreeBase: "current",
      archiveEmptyWorkspaces: true,
      coordinatorProject: expect.objectContaining({
        projectId: notes.projectId,
        projectRootPath: notes.projectRootPath,
        projectKind: notes.projectKind,
      }),
    });
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/coordinator-setting.png", fullPage: true });

    await page.goto(taskUrl);
    const status = page.getByTestId("multi-project-coordinator");
    await expect(status).toContainText(`The coordinator starts in ${projectName(notes)}.`);
    await page.getByTestId("multi-project-prompt").fill("Start from a neutral project");
    await provider.selectOption("codex");
    await page.getByTestId(`multi-project-target-${first!.projectId}`).click();
    const taskIsolation = page.getByRole("combobox", { name: "Isolation", exact: true });
    await expect(taskIsolation).toBeEnabled();
    await expect(taskIsolation).toHaveValue("worktree");
    const taskBase = page.getByRole("combobox", { name: "Worktree base", exact: true });
    await expect(taskBase).toHaveValue("current");
    await expect(page.getByText("Uncommitted changes are not included.")).toBeVisible();
    await taskIsolation.selectOption("local");
    await expect(taskBase).toHaveCount(0);
    await taskIsolation.selectOption("worktree");
    await expect(taskBase).toHaveValue("current");
    await expect(page.getByTestId(`multi-project-target-${notes.projectId}`)).not.toBeChecked();
    const launch = page.getByTestId("multi-project-launch");
    await expect(launch).toBeEnabled();
    expect(featureDirectories.at(-1)).toBe(notes.projectRootPath);
    expect(featureDirectories).not.toContain(first!.projectRootPath);
    await page.screenshot({ path: "artifacts/coordinator-form.png", fullPage: true });
    await launch.click();
    await expect(page).not.toHaveURL(taskUrl);
    expect(launchRequests).toHaveLength(1);
    expect(launchRequests[0]).toMatchObject({
      isolation: "worktree",
      worktreeBase: "current",
      projects: [{ projectId: first!.projectId }],
      coordinatorProject: saved.coordinatorProject,
    });
    const agents = (await f.paseo.agents.list()).entries;
    expect(agents.map(({ agent }) => agent.cwd)).toEqual([notes.projectRootPath]);

    // A removed project blocks the launch until another setting is chosen.
    await f.driver.removeProject(notes.projectId);
    await page.goto(taskUrl);
    await page.getByTestId("multi-project-prompt").fill("Do not fall back");
    await provider.selectOption("codex");
    await page.getByTestId(`multi-project-target-${first!.projectId}`).click();
    await expect(status.getByRole("alert")).toContainText("is no longer registered");
    await expect(launch).toBeDisabled();
    await page.goto(settingsUrl);
    await expect(page.getByRole("alert")).toContainText("is no longer registered");
    await expect(coordinator.locator("option:checked")).toHaveText(
      `${projectName(notes)} (unavailable)`,
    );
    await coordinator.selectOption("");
    await expect
      .poll(async () => await readValues())
      .toEqual({
        providers: {},
        isolation: "worktree",
        worktreeBase: "current",
        archiveEmptyWorkspaces: true,
      });
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.goto(taskUrl);
    await page.getByTestId("multi-project-prompt").fill("Use the first selected project again");
    await provider.selectOption("codex");
    await page.getByTestId(`multi-project-target-${first!.projectId}`).click();
    await expect(status).toHaveCount(0);
    await expect(launch).toBeEnabled();
    expect(featureDirectories.at(-1)).toBe(first!.projectRootPath);

    // A changed project keeps its ID, and selecting it again replaces the outdated entry.
    await updateSavedDefaults(f, {
      coordinatorProject: { ...first!, projectRootPath: "/moved" },
    });
    await expect(status.getByRole("alert")).toContainText("changed");
    await expect(launch).toBeDisabled();
    await page.goto(settingsUrl);
    await expect(page.getByRole("alert")).toContainText("changed");
    await coordinator.selectOption(first!.projectId);
    await expect
      .poll(async () => (await readValues()).coordinatorProject)
      .toMatchObject({ projectRootPath: first!.projectRootPath });
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    await f.close();
  }
});

test("stock browser saves No project, refreshes provider options, and reopens its coordinator", async ({
  page,
}) => {
  const f = await fixture();
  try {
    const serverId = f.daemon.daemon.getServerId();
    const endpoint = `127.0.0.1:${f.daemon.port}`;
    const origin = `http://${endpoint}`;
    const settingsUrl = `${origin}/settings/hosts/${serverId}/plugins/paseo-multi-project/agent-defaults`;
    const taskUrl = `${origin}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`;
    const [target] = f.request.projects;
    let featureRequests = 0;
    let failedRequest: string | undefined;
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
      const server = route.connectToServer();
      route.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const message = findRpc(JSON.parse(data.toString()));
          if (
            message?.type === "plugin.rpc.invoke.request" &&
            message.method === featuresRpc.name
          ) {
            expect(featuresRpc.input.parse(message.input).cwd).toBeUndefined();
            if (++featureRequests === 1) failedRequest = message.requestId;
          }
        }
        server.send(data);
      });
      server.onMessage((data) => {
        if (failedRequest && data.toString().startsWith("{")) {
          const envelope = JSON.parse(data.toString());
          const message = findRpc(envelope);
          if (
            message?.type === "plugin.rpc.invoke.response" &&
            message.payload.requestId === failedRequest
          ) {
            Object.assign(message, {
              type: "rpc_error",
              payload: { requestId: failedRequest, error: "Provider options request failed" },
            });
            failedRequest = undefined;
            route.send(JSON.stringify(envelope));
            return;
          }
        }
        route.send(data);
      });
    });
    await configureBrowserHost(page, serverId, endpoint);
    await openPluginScreen(page, settingsUrl, "multi-project-agent-defaults");
    const coordinator = page.getByRole("combobox", { name: "Coordinator project", exact: true });
    await expect(coordinator.locator("option:checked")).toHaveText("First selected project");
    await coordinator.selectOption({ label: "No project" });
    await expect
      .poll(async () => (await readSavedDefaults(f)).values.coordinatorProject)
      .toBe(NO_PROJECT);
    await expect(coordinator.locator("option:checked")).toHaveText("No project");

    await page.goto(taskUrl);
    const title = "Start in a managed directory";
    await page.getByTestId("multi-project-prompt").fill(title);
    await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("codex");
    await page.getByTestId(`multi-project-target-${target!.projectId}`).click();
    await expect(page.getByTestId("multi-project-coordinator")).toContainText(
      "The coordinator starts in a Paseo-managed directory with no project.",
    );
    await expect(page.getByRole("combobox", { name: "Isolation", exact: true })).toHaveValue(
      "local",
    );
    const launch = page.getByTestId("multi-project-launch");
    await expect(page.getByRole("alert")).toContainText("Provider options request failed");
    await expect(launch).toBeDisabled();
    await page.getByTestId("multi-project-refresh").click();
    await expect(launch).toBeEnabled();
    expect(featureRequests).toBeGreaterThan(1);
    await launch.click();
    await expect(page).not.toHaveURL(taskUrl);
    const opened = new URL(page.url()).pathname;
    const [{ agent, project }] = (await f.paseo.agents.list()).entries;
    expect(project).toBeNull();
    expect(JSON.parse(agent.labels[INPUT_LABEL]!)).toMatchObject({
      coordinatorProject: NO_PROJECT,
      projects: [{ projectId: target!.projectId }],
    });
    await page.goto(taskUrl);
    const card = page.getByTestId(`multi-project-task-${agent.id}`);
    await expect(card).toContainText(title);
    await card.getByRole("button", { name: new RegExp(`^${title}`) }).click();
    await expect(page).toHaveURL((current) => current.pathname === opened);
  } finally {
    await f.close();
  }
});

for (const screen of ["multi-project-screen", "multi-project-agent-defaults"] as const) {
  test(`stock browser accepts a coordinator project registered while ${screen} is open`, async ({
    page,
  }) => {
    const f = await fixture();
    const directory = await mkdtemp(path.join(tmpdir(), "multi-project-coordinator-"));
    try {
      const serverId = f.daemon.daemon.getServerId();
      const endpoint = `127.0.0.1:${f.daemon.port}`;
      const origin = `http://${endpoint}`;
      const isForm = screen === "multi-project-screen";
      await configureBrowserHost(page, serverId, endpoint);
      await openPluginScreen(
        page,
        isForm
          ? `${origin}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`
          : `${origin}/settings/hosts/${serverId}/plugins/paseo-multi-project/agent-defaults`,
        screen,
      );
      const coordinator = page.getByRole("combobox", { name: "Coordinator project", exact: true });
      if (!isForm) await expect(coordinator).toBeEnabled();

      await f.driver.addProject(directory);
      const known = new Set(f.projects.map((project) => project.projectId));
      const added = (await f.paseo.projects.list()).projects.find(
        (project) => !known.has(project.projectId),
      )!;
      await updateSavedDefaults(f, { coordinatorProject: projectSchema.parse(added) });
      if (isForm)
        await expect(page.getByTestId("multi-project-coordinator")).toContainText(
          `The coordinator starts in ${projectName(added)}.`,
        );
      else await expect(coordinator).toHaveValue(added.projectId);
      await expect(page.getByRole("alert")).toHaveCount(0);

      // A project that is really gone is still reported after the reload.
      await updateSavedDefaults(f, {
        coordinatorProject: { ...projectSchema.parse(added), projectId: "missing" },
      });
      await expect(page.getByRole("alert")).toContainText("is no longer registered");
    } finally {
      await f.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test("stock browser keeps a launch retry unchanged when the coordinator setting loads late", async ({
  page,
}) => {
  const f = await fixture();
  try {
    const serverId = f.daemon.daemon.getServerId();
    const endpoint = `127.0.0.1:${f.daemon.port}`;
    const settings = settingsRpc(agentDefaults.id);
    const notes = f.projects.find((project) => project.projectKind !== "git")!;
    const [first] = f.request.projects;
    await updateSavedDefaults(f, { coordinatorProject: notes });
    let failReads = false;
    const failed = new Map<string, string>();
    const launchRequests: TaskLaunch[] = [];
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
      const server = route.connectToServer();
      route.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const message = findRpc(JSON.parse(data.toString()));
          if (message?.type === "plugin.rpc.invoke.request") {
            if (message.method === settings.read.name && failReads)
              failed.set(message.requestId, "Settings read failed");
            if (message.method === launchRpc.name) {
              launchRequests.push(launchSchema.parse(message.input));
              if (launchRequests.length === 1)
                failed.set(message.requestId, "Coordinator response lost");
            }
          }
        }
        server.send(data);
      });
      server.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const envelope = JSON.parse(data.toString());
          const message = findRpc(envelope);
          if (message?.type === "plugin.rpc.invoke.response") {
            const { requestId } = message.payload;
            const error = failed.get(requestId);
            if (error) {
              failed.delete(requestId);
              Object.assign(message, { type: "rpc_error", payload: { requestId, error } });
              route.send(JSON.stringify(envelope));
              return;
            }
          }
        }
        route.send(data);
      });
    });
    await configureBrowserHost(page, serverId, endpoint);
    await openPluginScreen(
      page,
      `http://${endpoint}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`,
      "multi-project-screen",
    );
    const launch = page.getByTestId("multi-project-launch");
    const status = page.getByTestId("multi-project-coordinator");
    async function fillForm() {
      await page.getByTestId("multi-project-prompt").fill("Retry with a late setting");
      await page.getByTestId(`multi-project-target-${first!.projectId}`).click();
      await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("codex");
    }
    const unreadable = page.getByText("Could not load saved agent defaults");
    await fillForm();
    await expect(status).toContainText(projectName(notes));
    await expect(launch).toBeEnabled();
    // A later read failure must not leave the previously loaded project launchable.
    failReads = true;
    await updateSavedDefaults(f, { isolation: "worktree" });
    await expect(unreadable).toBeVisible();
    await expect(launch).toBeDisabled();
    await expect(status).toHaveCount(0);

    await page.reload();
    await fillForm();
    await expect(unreadable).toBeVisible();
    // The unknown setting blocks the launch until the user decides or it loads.
    await expect(launch).toBeDisabled();
    await page
      .getByRole("button", { name: "Start the coordinator in the first selected project" })
      .click();
    await expect(launch).toBeEnabled();
    await launch.click();
    await expect(page.getByTestId("multi-project-error")).toHaveText("Coordinator response lost");
    failReads = false;
    await page.getByRole("button", { name: "Retry loading agent defaults" }).click();
    await expect(status).toContainText("The coordinator starts in the first selected project.");
    await expect(status.getByRole("button", { name: "Use the current setting" })).toBeVisible();
    await launch.click();
    await expect.poll(() => launchRequests.length).toBe(2);
    expect(launchRequests[1]).toEqual(launchRequests[0]);
    expect(launchRequests[1]).not.toHaveProperty("coordinatorProject");
    await expect(page.getByTestId("multi-project-screen")).toHaveCount(0);
    const agents = (await f.paseo.agents.list()).entries;
    expect(agents.map(({ agent }) => agent.cwd)).toEqual([first!.projectRootPath]);
  } finally {
    await f.close();
  }
});

test("stock browser waits for the saved cleanup default before offering Archive", async ({
  page,
}) => {
  const f = await fixture();
  const settingsGate = deferred();
  try {
    const serverId = f.daemon.daemon.getServerId();
    const endpoint = `127.0.0.1:${f.daemon.port}`;
    const settings = settingsRpc(agentDefaults.id);
    await updateSavedDefaults(f, { archiveEmptyWorkspaces: true });
    const coordinator = await f.launch();
    const held = new Set<string>();
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
      const server = route.connectToServer();
      route.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const message = findRpc(JSON.parse(data.toString()));
          if (
            message?.type === "plugin.rpc.invoke.request" &&
            message.method === settings.read.name
          )
            held.add(message.requestId);
        }
        server.send(data);
      });
      server.onMessage((data) => {
        if (data.toString().startsWith("{")) {
          const message = findRpc(JSON.parse(data.toString()));
          if (
            message?.type === "plugin.rpc.invoke.response" &&
            held.has(message.payload.requestId)
          ) {
            void settingsGate.promise.then(() => route.send(data));
            return;
          }
        }
        route.send(data);
      });
    });
    await configureBrowserHost(page, serverId, endpoint);
    await openPluginScreen(
      page,
      `http://${endpoint}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`,
      "multi-project-screen",
    );
    await expect(page.getByTestId(`multi-project-task-${coordinator.agentId}`)).toBeVisible();
    expect(held.size).toBeGreaterThan(0);
    const archive = page.getByTestId(`multi-project-archive-${coordinator.agentId}`);
    await expect(archive).toBeDisabled();
    settingsGate.resolve();
    await expect(archive).toBeEnabled();
    await archive.click();
    await expect(
      page.getByTestId("multi-project-archive-workspaces").getByRole("switch"),
    ).toBeChecked();
  } finally {
    settingsGate.resolve();
    await f.close();
  }
});

for (const observationFails of [false, true]) {
  test(`reads tasks after observation settles, observation failure=${observationFails}`, async ({
    page,
  }) => {
    const f = await fixture();
    try {
      const serverId = f.daemon.daemon.getServerId();
      const endpoint = `127.0.0.1:${f.daemon.port}`;
      let observationRequestId: string | undefined;
      let releaseObservation: (() => void) | undefined;
      let observationSettled = false;
      let taskReads = 0;
      const readsBeforeObservation: string[] = [];
      await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
        const server = route.connectToServer();
        route.onMessage((data) => {
          const text = data.toString();
          if (text.startsWith("{")) {
            const message = findRpc(JSON.parse(text));
            if (message?.type === "plugin.rpc.invoke.request") {
              if (message.method === "tasks.list") {
                taskReads++;
                if (!observationSettled) readsBeforeObservation.push(message.requestId);
              }
            }
            if (
              message?.type === "fetch_agents_request" &&
              message.subscribe &&
              !message.filter &&
              !message.page &&
              !observationRequestId
            ) {
              observationRequestId = message.requestId;
              releaseObservation = () => server.send(data);
              return;
            }
          }
          server.send(data);
        });
        server.onMessage((data) => {
          const text = data.toString();
          if (text.startsWith("{")) {
            const envelope = JSON.parse(text);
            const message = findRpc(envelope);
            // Only the initial snapshot can reveal the task created during the gap.
            if (message?.type === "agent_update") return;
            if (
              message?.type === "fetch_agents_response" &&
              message.payload.requestId === observationRequestId
            ) {
              observationSettled = true;
              if (observationFails)
                Object.assign(message, {
                  type: "rpc_error",
                  payload: {
                    requestId: observationRequestId,
                    error: "Test observation unavailable",
                  },
                });
              route.send(JSON.stringify(envelope));
              return;
            }
          }
          route.send(data);
        });
      });
      await configureBrowserHost(page, serverId, endpoint);
      await openPluginScreen(
        page,
        `http://${endpoint}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`,
        "multi-project-screen",
      );
      await expect.poll(() => Boolean(releaseObservation)).toBe(true);
      expect(taskReads).toBe(0);
      const coordinator = await f.launch({ ...f.request, task: "Task created before observation" });
      releaseObservation!();
      await expect(page.getByTestId(`multi-project-task-${coordinator.agentId}`)).toBeVisible();
      expect(readsBeforeObservation).toEqual([]);
      expect(taskReads).toBe(1);
      if (observationFails)
        await expect(page.getByRole("alert")).toContainText("Test observation unavailable");
    } finally {
      await f.close();
    }
  });
}

for (const compact of [false, true]) {
  test(`stock browser ${compact ? "compact" : "desktop"}: compact form, refresh, launch and archive recovery`, async ({
    page,
  }) => {
    const f = await fixture();
    try {
      await page.setViewportSize(
        compact ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      );
      for (let index = 0; index < 16; index++) {
        const directory = path.join(f.root, `extra-project-${index}`);
        await mkdir(directory);
        await f.driver.addProject(directory);
      }
      const serverId = f.daemon.daemon.getServerId();
      const endpoint = `127.0.0.1:${f.daemon.port}`;
      const featureRequests: unknown[] = [];
      let refreshWaiter: { requestId?: string; done(): void } | undefined;
      let archiveFailureAgentId: string | undefined;
      let injectCleanupWarning = false;
      let cleanupRequestId: string | undefined;
      await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
        const server = route.connectToServer();
        route.onMessage((data) => {
          const text = data.toString();
          if (text.startsWith("{")) {
            const envelope = JSON.parse(text);
            const message = findRpc(envelope);
            if (message?.type === "plugin.rpc.invoke.request") {
              if (message.method === "features.read") featureRequests.push(message.input);
              if (message.method === "catalog.read" && refreshWaiter)
                refreshWaiter.requestId = message.requestId;
              if (message.method === "tasks.archive" && archiveFailureAgentId) {
                // Send one stale target through the real server's validation, then allow retry.
                message.input.agentId = archiveFailureAgentId;
                archiveFailureAgentId = undefined;
                server.send(JSON.stringify(envelope));
                return;
              }
              if (message.method === "tasks.archive" && injectCleanupWarning) {
                cleanupRequestId = message.requestId;
                injectCleanupWarning = false;
              }
            }
          }
          server.send(data);
        });
        server.onMessage((data) => {
          let response = data;
          if (cleanupRequestId && data.toString().startsWith("{")) {
            const envelope = JSON.parse(data.toString());
            const message = findRpc(envelope);
            if (
              message?.type === "plugin.rpc.invoke.response" &&
              message.payload.requestId === cleanupRequestId
            ) {
              // Preserve the real archive result and simulate a lost cleanup response.
              message.payload.output = {
                ...(message.payload.output as Record<string, unknown>),
                workspaceCleanupErrors: ["Workspace cleanup response lost."],
              };
              cleanupRequestId = undefined;
              response = JSON.stringify(envelope);
            }
          }
          route.send(response);
          if (refreshWaiter?.requestId && data.toString().includes(refreshWaiter.requestId)) {
            refreshWaiter.done();
            refreshWaiter = undefined;
          }
        });
      });
      await configureBrowserHost(page, serverId, endpoint);
      const url = `http://${endpoint}/h/${serverId}/plugin/paseo-multi-project/surface/tasks`;
      await openPluginScreen(page, url, "multi-project-screen");
      const refreshed = deferred();
      refreshWaiter = { done: () => refreshed.resolve() };
      await page.getByTestId("multi-project-refresh").click();
      let refreshTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          refreshed.promise,
          new Promise<never>((_, reject) => {
            refreshTimer = setTimeout(
              () => reject(new Error("Refresh catalog response not observed")),
              5000,
            );
          }),
        ]);
      } finally {
        clearTimeout(refreshTimer);
      }
      expect(featureRequests).toEqual([]);
      await expect(page.getByRole("alert")).toHaveCount(0);
      const picker = await page.getByTestId("multi-project-projects").boundingBox();
      expect(picker!.height).toBeLessThanOrEqual(compact ? 201 : 241);
      // Isolation can be chosen while the form is still empty.
      await page.getByRole("combobox", { name: "Isolation", exact: true }).selectOption("worktree");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const prompt = page.getByTestId("multi-project-prompt");
      await prompt.fill("Coordinate the test repositories");
      const requirements = {
        name: "requirements.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("Shared requirements for every worker."),
      };
      const png = {
        name: "reference.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
          "base64",
        ),
      };
      const chooserPromise = page.waitForEvent("filechooser");
      await page.getByTestId("multi-project-attach-files").click();
      await (await chooserPromise).setFiles(requirements);
      await expect(
        page.getByRole("button", { name: "Remove attachment requirements.md", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Remove attachment requirements.md", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "Remove attachment requirements.md", exact: true }),
      ).toHaveCount(0);
      await page.getByLabel("Attach files", { exact: true }).setInputFiles([requirements, png]);
      await expect(
        page.getByRole("button", { name: "Remove attachment reference.png", exact: true }),
      ).toBeVisible();
      const transfer = await page.evaluateHandle(() => {
        const data = new DataTransfer();
        data.items.add(
          new File(["Shared extra context."], "shared-context.txt", { type: "text/plain" }),
        );
        return data;
      });
      if (compact)
        await page.getByTestId("multi-project-prompt").evaluate((element, clipboardData) => {
          element.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
          );
        }, transfer);
      else
        await page
          .getByTestId("multi-project-screen")
          .dispatchEvent("drop", { dataTransfer: transfer });
      await transfer.dispose();
      await expect(
        page.getByRole("button", { name: "Remove attachment shared-context.txt", exact: true }),
      ).toBeVisible();
      const projectNames = page.getByTestId("multi-project-target-name");
      const registered = sortProjects((await f.paseo.projects.list()).projects);
      await expect(projectNames).toHaveCount(19);
      expect(await projectNames.allInnerTexts()).toEqual(registered.map(projectName));
      const search = page.getByTestId("multi-project-project-search");
      await search.fill("does-not-match");
      await expect(page.getByText("No matching projects.")).toBeVisible();
      for (const project of f.request.projects) {
        await search.fill(project.projectDisplayName);
        await page.getByTestId(`multi-project-target-${project.projectId}`).click();
      }
      const selectionCount = page.getByTestId("multi-project-selection-count");
      const selectedOnly = page.getByTestId("multi-project-selected-only");
      const projectList = page.getByTestId("multi-project-projects");
      const clearSearch = page.getByRole("button", { name: "Clear search", exact: true });
      await clearSearch.click();
      await expect(search).toHaveValue("");
      await expect(selectionCount).toContainText("2 selected");
      await selectedOnly.click();
      await expect(projectList.getByRole("checkbox")).toHaveCount(2);

      const firstProject = f.request.projects[0];
      await search.fill(firstProject.projectDisplayName);
      await page.getByRole("button", { name: "Clear selection", exact: true }).click();
      await expect(selectionCount).toContainText("0 selected");
      await expect(selectedOnly).not.toBeChecked();
      await expect(search).toHaveValue(firstProject.projectDisplayName);
      await expect(
        page.getByTestId(`multi-project-target-${firstProject.projectId}`),
      ).not.toBeChecked();

      await clearSearch.click();
      for (const project of f.request.projects) {
        await page.getByTestId(`multi-project-target-${project.projectId}`).click();
      }
      await expect(page.getByRole("combobox", { name: "Isolation", exact: true })).toHaveValue(
        "worktree",
      );
      const notes = f.projects.find((p) => p.projectKind !== "git")!;
      await search.fill(notes.projectDisplayName);
      await page.getByTestId(`multi-project-target-${notes.projectId}`).click();
      await expect(page.getByRole("combobox", { name: "Isolation", exact: true })).toHaveValue(
        "local",
      );
      await expect(page.getByRole("combobox", { name: "Isolation", exact: true })).toBeDisabled();
      await expect(
        page.getByText("Worktree requires every selected project to be a Git repository."),
      ).toBeVisible();
      await page.getByTestId(`multi-project-target-${notes.projectId}`).click();
      await search.fill("");
      await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("codex");
      await expect(page.getByRole("combobox", { name: "Model", exact: true })).toHaveValue(
        "gpt-5.4-mini",
      );
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByTestId("multi-project-agent-options")).toHaveCount(0);
      await page.getByTestId("multi-project-options-toggle").click();
      await expect(page.getByTestId("multi-project-agent-options")).toBeVisible();
      await page.getByRole("combobox", { name: "Mode", exact: true }).selectOption("auto");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.getByTestId("multi-project-options-toggle").click();
      await expect(page.getByTestId("multi-project-options-summary")).toContainText("Auto");
      const launch = page.getByTestId("multi-project-launch");
      await expect(launch).toBeEnabled();
      await page.getByRole("button", { name: "Clear description", exact: true }).click();
      await expect(prompt).toHaveValue("");
      await expect(selectionCount).toContainText("2 selected");
      await expect(
        page.getByRole("button", { name: "Remove attachment reference.png", exact: true }),
      ).toBeVisible();
      await expect(launch).toBeDisabled();
      await prompt.fill("Coordinate the test repositories");
      await expect(launch).toBeEnabled();
      await page.getByLabel("Attach files", { exact: true }).setInputFiles({
        name: "too-large.txt",
        mimeType: "text/plain",
        buffer: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1),
      });
      await expect(page.getByTestId("multi-project-attachment-error")).toContainText("5 MiB");
      await expect(page.getByTestId("multi-project-launch")).toBeDisabled();
      await page.getByRole("button", { name: "Dismiss attachment error", exact: true }).click();
      await expect(page.getByTestId("multi-project-launch")).toBeEnabled();
      await page.getByTestId("multi-project-attach-host").click();
      await page.getByTestId("multi-project-host-file-path").fill(path.join(f.root, "missing.txt"));
      await page.getByTestId("multi-project-host-file-add").click();
      await expect(page.getByTestId("multi-project-attachment-error")).toBeVisible();
      await expect(page.getByTestId("multi-project-launch")).toBeDisabled();
      const hostFile = path.join(f.root, "host-notes.md");
      await writeFile(hostFile, "Host file context.");
      await page.getByTestId("multi-project-host-file-path").fill(hostFile);
      await page.getByTestId("multi-project-host-file-add").click();
      await expect(
        page.getByRole("button", { name: "Remove attachment host-notes.md", exact: true }),
      ).toBeVisible();
      await expect(page.getByTestId("multi-project-attachment-error")).toHaveCount(0);
      await expect(page.getByTestId("multi-project-launch")).toBeEnabled();
      await mkdir("artifacts", { recursive: true });
      await page.screenshot({
        path: `artifacts/${compact ? "compact" : "desktop"}-form.png`,
        fullPage: true,
      });
      // The settings button opens Agent defaults; going back keeps the unfinished task.
      await page.getByTestId("multi-project-settings").click();
      await expect(page.getByTestId("multi-project-agent-defaults")).toBeVisible();
      // Paseo 0.23 moved plugin settings from /settings/hosts to /plugins/hosts.
      const settingsUrls = [
        `http://${endpoint}/settings/hosts/${serverId}/plugins/paseo-multi-project/agent-defaults`,
        `http://${endpoint}/plugins/hosts/${serverId}/paseo-multi-project/agent-defaults`,
      ];
      await expect(page).toHaveURL((current) => settingsUrls.includes(current.href));
      await page.goBack();
      await expect(prompt).toBeVisible();
      await expect(prompt).toHaveValue("Coordinate the test repositories");
      await expect(selectionCount).toContainText("2 selected");
      await expect(launch).toBeEnabled();
      await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
      await page.getByTestId("multi-project-launch").click();
      await expect(page.getByTestId("multi-project-error")).toContainText("Enable Paseo tools");
      expect((await f.paseo.agents.list()).entries).toEqual([]);
      await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: true } });
      await page.getByTestId("multi-project-launch").click();
      await expect(page).not.toHaveURL(url);
      const agents = (await f.paseo.agents.list()).entries.filter(
        (e) => e.agent.labels[TASK_LABEL] === "true",
      );
      expect(agents).toHaveLength(1);
      const coordinator = agents[0]!.agent;
      expect(coordinator.currentModeId).toBe("auto");
      expect(
        JSON.parse(coordinator.labels[INPUT_LABEL]!).attachments.map(
          (file: { fileName: string }) => file.fileName,
        ),
      ).toEqual(["requirements.md", "reference.png", "shared-context.txt", "host-notes.md"]);
      const workers = [];
      for (const project of f.request.projects) {
        const workspace = await f.paseo.workspaces.create({
          source: {
            kind: "directory",
            path: project.projectRootPath,
            projectId: project.projectId,
          },
        });
        workers.push(
          await workspace.agents.create({
            config: { provider: "codex/gpt-5.4-mini" },
            parent: coordinator.id,
            title: `${project.projectDisplayName} worker`,
          }),
        );
      }
      const unrelated = await f.plainAgent();
      await page.goto(url);
      const task = page.getByTestId(`multi-project-task-${coordinator.id}`);
      await expect(task).toContainText("2 workers");
      await page.screenshot({
        path: `artifacts/${compact ? "compact" : "desktop"}.png`,
        fullPage: true,
      });
      await page.getByTestId(`multi-project-archive-${coordinator.id}`).click();
      await expect(page.getByText("Archive task and workers", { exact: true })).toBeVisible();
      const cleanup = page.getByTestId("multi-project-archive-workspaces").getByRole("switch");
      await expect(cleanup).not.toBeChecked();
      await cleanup.click();
      await expect(cleanup).toBeChecked();
      await page.getByTestId("multi-project-archive-cancel").click();
      await expect(task).toBeVisible();
      expect((await f.paseo.agents.ref(coordinator.id).refresh())!.agent.archivedAt).toBeNull();
      // The saved default preselects the choice, which stays editable without changing the default.
      // An open dialog keeps its choice. The form behind it shows when the update has arrived.
      const archiveButton = page.getByTestId(`multi-project-archive-${coordinator.id}`);
      const coordinatorStatus = page.getByTestId("multi-project-coordinator");
      await expect(coordinatorStatus).toHaveCount(0);
      await archiveButton.click();
      await expect(cleanup).not.toBeChecked();
      await updateSavedDefaults(f, {
        archiveEmptyWorkspaces: true,
        coordinatorProject: NO_PROJECT,
      });
      await expect(coordinatorStatus).toContainText("with no project");
      await expect(cleanup).not.toBeChecked();
      await page.getByTestId("multi-project-archive-cancel").click();
      await archiveButton.click();
      await expect(cleanup).toBeChecked();
      await cleanup.click();
      await expect(cleanup).not.toBeChecked();
      await page.getByTestId("multi-project-archive-cancel").click();
      expect((await readSavedDefaults(f)).values.archiveEmptyWorkspaces).toBe(true);
      await page.getByTestId(`multi-project-archive-${coordinator.id}`).click();
      await expect(cleanup).toBeChecked();
      archiveFailureAgentId = unrelated.id;
      await page.getByTestId("multi-project-archive-confirm").click();
      await expect(page.getByTestId("multi-project-archive-error")).toContainText(
        "not a multi-project task coordinator",
      );
      await expect(page.getByTestId("multi-project-archive-confirm")).toBeEnabled();
      await expect(cleanup).toBeChecked();
      await page.screenshot({
        path: `artifacts/${compact ? "compact" : "desktop"}-archive.png`,
        fullPage: true,
      });
      injectCleanupWarning = compact;
      await page
        .getByTestId(compact ? "multi-project-archive-keep" : "multi-project-archive-confirm")
        .click();
      await expect(task).toHaveCount(0);
      await expect(page.getByText("Your multi-project tasks will appear here.")).toBeVisible();
      for (const worker of workers) {
        const snapshot = (await worker.refresh())!.agent;
        expect(snapshot.archivedAt).toEqual(compact ? null : expect.any(String));
        if (compact) expect(snapshot.labels["paseo.parent-agent-id"]).toBeUndefined();
      }
      expect((await unrelated.refresh())!.agent.archivedAt).toBeNull();
      const cleanupError = page.getByTestId("multi-project-workspace-cleanup-error");
      if (compact) {
        await expect(cleanupError).toContainText("Task archived.");
        await expect(cleanupError).toContainText("Workspace cleanup response lost.");
        await cleanupError.getByRole("button", { name: "Dismiss" }).click();
      }
      await expect(cleanupError).toHaveCount(0);
      await expect
        .poll(async () => await f.paseo.workspaces.ref(coordinator.workspaceId!).refresh())
        .toBeNull();
      for (const worker of workers) {
        const workspaceId = (await worker.refresh())!.agent.workspaceId!;
        const workspace = await f.paseo.workspaces.ref(workspaceId).refresh();
        if (compact) expect(workspace).not.toBeNull();
        else expect(workspace).toBeNull();
      }
    } finally {
      await f.close();
    }
  });
}

type BrowserRpc =
  | {
      type: "plugin.rpc.invoke.request";
      method: string;
      requestId: string;
      input: { agentId?: string };
    }
  | { type: "plugin.rpc.invoke.response"; payload: { requestId: string; output: unknown } }
  | {
      type: "fetch_agents_request";
      requestId: string;
      subscribe?: object;
      filter?: object;
      page?: object;
    }
  | { type: "fetch_agents_response"; payload: { requestId: string } }
  | { type: "agent_update" }
  | {
      type: "get_providers_snapshot_response";
      payload: { entries: unknown[]; compactSnapshot?: unknown };
    };

function findRpc(value: unknown): BrowserRpc | undefined {
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if (
    [
      "plugin.rpc.invoke.request",
      "plugin.rpc.invoke.response",
      "fetch_agents_request",
      "fetch_agents_response",
      "agent_update",
      "get_providers_snapshot_response",
    ].includes(record.type as string)
  )
    return value as BrowserRpc;
  for (const child of Object.values(record)) {
    const rpc = findRpc(child);
    if (rpc) return rpc;
  }
}
