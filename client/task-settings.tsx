import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { CompactSelect } from "./compact-select";
import {
  AgentModelSelect,
  AgentOptions,
  AgentProviderSelect,
  agentFieldGrid,
  agentFieldStyle,
  isolationOptions,
  worktreeBaseOptions,
} from "./agent-options";
import type { TaskAgentConfig, TaskCatalog, TaskFeatures, WorktreeBase } from "../shared/contracts";

export function TaskSettings({
  config,
  isolation,
  worktreeBase,
  providers,
  features,
  canWorktree,
  pending,
  defaultsLoading,
  compact,
  theme,
  selectProvider,
  setConfig,
  setFeatureValue,
  setIsolation,
  setWorktreeBase,
}: {
  config: TaskAgentConfig | null;
  isolation: "local" | "worktree";
  worktreeBase: WorktreeBase;
  providers: TaskCatalog["providers"];
  features: TaskFeatures["features"];
  canWorktree: boolean;
  pending: boolean;
  defaultsLoading: boolean;
  compact: boolean;
  theme: PluginScreenProps["theme"];
  selectProvider(id: string): void;
  setConfig(config: TaskAgentConfig): void;
  setFeatureValue(id: string, value: boolean | string | null): void;
  setIsolation(value: "local" | "worktree"): void;
  setWorktreeBase(value: WorktreeBase): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const provider = providers.find((p) => p.id === config?.provider);
  const model = provider?.models.find((m) => m.id === config?.model);
  const field = agentFieldStyle(compact);
  const summary = [
    provider?.modes.find((m) => m.id === config?.modeId)?.label || config?.modeId || "Default mode",
    model?.thinkingOptions.find((t) => t.id === config?.thinkingOptionId)?.label ||
      config?.thinkingOptionId ||
      "Default thinking",
    ...Object.entries(config?.featureValues || {}).map(([id, value]) => {
      const feature = features.find((f) => f.id === id);
      const label = feature?.label || id;
      if (typeof value === "boolean") return `${label}: ${value ? "On" : "Off"}`;
      const option = feature?.type === "select" && feature.options.find((o) => o.id === value);
      return `${label}: ${option ? option.label : (value ?? "Default")}`;
    }),
  ].join(" · ");
  return (
    <View style={{ gap: 8 }}>
      <View style={agentFieldGrid} testID="multi-project-main-settings">
        <View style={field}>
          <CompactSelect
            theme={theme}
            label="Isolation"
            value={isolation}
            options={isolationOptions}
            onValueChange={setIsolation}
            disabled={pending || !canWorktree}
          />
        </View>
        {isolation === "worktree" ? (
          <View style={field}>
            <CompactSelect
              theme={theme}
              label="Worktree base"
              value={worktreeBase}
              options={worktreeBaseOptions}
              onValueChange={setWorktreeBase}
              disabled={pending}
            />
          </View>
        ) : null}
        <View style={field}>
          <AgentProviderSelect
            theme={theme}
            providers={providers}
            value={config?.provider || ""}
            disabled={pending || defaultsLoading}
            onValueChange={selectProvider}
          />
        </View>
        {config ? (
          <View style={field}>
            <AgentModelSelect
              config={config}
              provider={provider}
              theme={theme}
              disabled={pending}
              setConfig={setConfig}
            />
          </View>
        ) : null}
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {canWorktree
          ? "Local uses existing checkouts. Worktree creates a separate Git checkout per project."
          : "Worktree requires every selected project to be a Git repository."}
      </Text>
      {isolation === "worktree" && worktreeBase === "current" ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          Each worktree starts from the branch checked out in its project, including unpushed
          commits. Uncommitted changes are not included.
        </Text>
      ) : null}
      {config ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            testID="multi-project-options-toggle"
            onPress={() => setExpanded((value) => !value)}
            style={{ paddingVertical: 8, gap: 4 }}
          >
            <Text style={{ color: theme.colors.accent }}>
              {expanded ? "Hide agent options" : "Agent options"}
            </Text>
            <Text
              testID="multi-project-options-summary"
              style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}
            >
              {summary}
            </Text>
          </Pressable>
          {expanded ? (
            <AgentOptions
              config={config}
              provider={provider}
              features={features}
              compact={compact}
              theme={theme}
              disabled={pending}
              setConfig={setConfig}
              setFeatureValue={setFeatureValue}
              testID="multi-project-agent-options"
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}
