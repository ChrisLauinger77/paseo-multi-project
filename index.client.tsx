import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { AgentDefaultsScreen } from "./client/agent-defaults-screen";
import { TaskScreen } from "./client/screen";
import { TaskSidebarItem } from "./client/sidebar";

const SETTINGS_SCREEN = "agent-defaults";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({
    id: SETTINGS_SCREEN,
    title: "Agent defaults",
    icon: "Settings",
    Component: AgentDefaultsScreen,
  });
  client.addScreen({
    id: "tasks",
    title: "Multi-project tasks",
    Component: (props: PluginScreenProps) => (
      <TaskScreen {...props} openSettings={() => client.openSettings(SETTINGS_SCREEN)} />
    ),
  });
  client.addSidebarHeaderItem({
    id: "tasks",
    title: "Multi-project tasks",
    Component: TaskSidebarItem,
  });
  client.addCommandCenterItem({
    id: "open-tasks",
    title: "Multi-project tasks",
    icon: "Network",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "tasks" });
    },
  });
  return () => {};
}
