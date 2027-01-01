import { useEffect, useMemo, useState } from "react";
import { ListBox, Select, toast } from "@heroui/react";
import { Bot } from "lucide-react";
import type { AcpAgentProfile } from "open-board/core";
import { api, useStudioSettings } from "open-board/web";

interface AgentSelectorProps {
  value?: string | null;
  onChange?: (agentId: string, agentName: string) => void | Promise<void>;
  compact?: boolean;
  isDisabled?: boolean;
}

export function AgentSelector({
  value,
  onChange,
  compact = false,
  isDisabled = false,
}: AgentSelectorProps) {
  const { settings, saving, updateSettings } = useStudioSettings();
  const [agents, setAgents] = useState<AcpAgentProfile[]>([]);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .getAgents()
      .then((res) => {
        if (active && Array.isArray(res.agents)) {
          setAgents(res.agents);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const installedAgents = useMemo(() => agents.filter((a) => a.installed), [agents]);

  const effectiveId = useMemo(() => {
    const candidate = value ?? settings.defaultAgentId;
    if (candidate && installedAgents.some((a) => a.id === candidate)) {
      return candidate;
    }
    return installedAgents[0]?.id ?? null;
  }, [value, settings.defaultAgentId, installedAgents]);

  const selectedAgent = useMemo(
    () => installedAgents.find((a) => a.id === effectiveId) ?? null,
    [installedAgents, effectiveId],
  );

  if (installedAgents.length === 0 || !effectiveId || !selectedAgent) {
    return null;
  }

  const triggerLabel = selectedAgent.name.replace(/\s*\([^)]*\)\s*$/, "").trim() || selectedAgent.name;

  const handleSelect = async (nextId: string) => {
    if (!nextId || nextId === effectiveId) return;
    const found = installedAgents.find((a) => a.id === nextId);
    const label = found?.name ?? nextId;
    setSwitching(true);
    try {
      if (onChange) {
        await onChange(nextId, label);
      } else {
        await updateSettings({ defaultAgentId: nextId });
        toast.success(`已切换默认 ACP 助手：${label}`);
      }
    } catch (err) {
      toast.danger(err instanceof Error ? err.message : "切换 ACP 助手失败");
    } finally {
      setSwitching(false);
    }
  };

  return (
    <Select
      aria-label="选择 ACP 助手"
      variant="secondary"
      value={effectiveId}
      isDisabled={isDisabled || saving || switching}
      onChange={(val) => {
        if (val) void handleSelect(String(val));
      }}
      className={compact ? "w-36" : "w-36 xs:w-40"}
    >
      <Select.Trigger className={compact ? "h-8 min-h-8 text-xs" : undefined}>
        <div className="flex items-center gap-1.5 min-w-0">
          <Bot className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          <Select.Value className="truncate">{() => triggerLabel}</Select.Value>
        </div>
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover placement="bottom end" className="min-w-52">
        <ListBox>
          {installedAgents.map((agent) => (
            <ListBox.Item key={agent.id} id={agent.id} textValue={agent.name}>
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="truncate">{agent.name}</span>
                <span className="font-mono text-xs text-muted shrink-0">{agent.id}</span>
              </div>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}
