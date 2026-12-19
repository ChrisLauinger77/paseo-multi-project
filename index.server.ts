import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  uploadAttachmentRpc,
  importAttachmentRpc,
  catalogRpc,
  prepareRpc,
  validateLaunchRpc,
  coordinatorRpc,
  waitForLaunchRpc,
  cancelLaunchRpc,
  featuresRpc,
} from "./shared/contracts";
import { AttachmentStore } from "./server/attachments";
import { sessionOpenHook } from "./server/session-hook";
import {
  validateLaunch,
  coordinatorLaunches,
  recordLaunchDirectory,
  verifyCoordinatorDirectory,
} from "./server/tasks";
import { readCatalog, readFeatures } from "./server/catalog";
import { agentDefaults } from "./shared/agent-defaults";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(agentDefaults);
  const attachments = new AttachmentStore();
  server.handle(uploadAttachmentRpc, (input) => attachments.upload(input));
  server.handle(importAttachmentRpc, (input) => attachments.importFile(input.path, input.maxBytes));
  server.handle(prepareRpc, () => ({ id: randomUUID() }));
  server.handle(catalogRpc, (_input, { paseo }) => readCatalog(paseo));
  server.handle(featuresRpc, (input, { paseo }) => readFeatures(input, paseo));
  server.handle(validateLaunchRpc, (input, { paseo }) => validateLaunch(input, paseo, attachments));
  const launches = coordinatorLaunches(attachments);
  server.handle(waitForLaunchRpc, (input) => launches.wait(input));
  server.handle(coordinatorRpc, (input, { paseo }) => launches.create(input, paseo));
  server.handle(cancelLaunchRpc, (input, { paseo }) => launches.cancel(input, paseo));
  const removeDirectory = server.addHook("workspace.create.after", recordLaunchDirectory);
  const removeCreate = server.addHook("agent.create.before", verifyCoordinatorDirectory);
  const removeOpen = server.addHook("agent.open.before", sessionOpenHook(attachments));
  return async () => {
    await launches.dispose();
    removeDirectory();
    removeCreate();
    removeOpen();
  };
}
