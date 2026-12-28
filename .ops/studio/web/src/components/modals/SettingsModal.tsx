import { useState } from "react";
import {
  Alert,
  Button,
  Label,
  Modal,
  Separator,
  Switch,
  Tabs,
  toast,
} from "@heroui/react";
import type { StudioSettings, ThemePreference } from "@shared/types";
import { useStudioSettings } from "@/lib/settings";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const { settings, saving, updateSettings } = useStudioSettings();
  const [error, setError] = useState<string | null>(null);

  const applyChange = async (patch: Partial<StudioSettings>) => {
    setError(null);
    try {
      await updateSettings(patch);
      toast.success("设置已更新");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存设置失败，请稍后重试。");
    }
  };

  const delayChoice = settings.penIdleDelayMs > 4000 ? "5000" : "3000";

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="blur"
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading className="text-2xl font-semibold">工作台设置</Modal.Heading>
          </Modal.Header>

          <Modal.Body className="flex flex-col gap-6 pt-2">
            {error ? (
              <Alert status="danger">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description className="text-xs">{error}</Alert.Description>
                </Alert.Content>
              </Alert>
            ) : null}

            <div className="flex flex-col gap-4">
              <Switch
                className="w-full"
                isSelected={settings.autoObserveOnPenIdle}
                isDisabled={saving}
                onChange={(selected) =>
                  void applyChange({ autoObserveOnPenIdle: selected })
                }
              >
                <Switch.Content className="w-full justify-between">
                  <Label className="text-sm font-medium text-foreground">
                    停笔自动看图
                  </Label>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>

              <div className="flex flex-col gap-2">
                <Label
                  id="settings-idle-delay-label"
                  className="text-sm font-medium text-foreground"
                >
                  停笔等待时长
                </Label>
                <Tabs
                  selectedKey={delayChoice}
                  isDisabled={saving || !settings.autoObserveOnPenIdle}
                  onSelectionChange={(key) => {
                    const ms = String(key) === "5000" ? 5000 : 3000;
                    void applyChange({ penIdleDelayMs: ms });
                  }}
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-labelledby="settings-idle-delay-label">
                      <Tabs.Tab id="3000">
                        3 秒
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab id="5000">
                        5 秒
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
              </div>
            </div>

            <Separator />

            <Switch
              className="w-full"
              isSelected={settings.penOnly}
              isDisabled={saving}
              onChange={(selected) => void applyChange({ penOnly: selected })}
            >
              <Switch.Content className="w-full justify-between">
                <Label className="text-sm font-medium text-foreground">
                  仅手写笔绘画
                </Label>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>

            <Separator />

            <div className="flex flex-col gap-2">
              <Label
                id="settings-theme-label"
                className="text-sm font-medium text-foreground"
              >
                外观主题
              </Label>
              <Tabs
                selectedKey={settings.theme}
                isDisabled={saving}
                onSelectionChange={(key) => {
                  const val = String(key);
                  if (val === "system" || val === "light" || val === "dark") {
                    void applyChange({ theme: val as ThemePreference });
                  }
                }}
              >
                <Tabs.ListContainer>
                  <Tabs.List aria-labelledby="settings-theme-label">
                    <Tabs.Tab id="system">
                      跟随系统
                      <Tabs.Indicator />
                    </Tabs.Tab>
                    <Tabs.Tab id="light">
                      浅色
                      <Tabs.Indicator />
                    </Tabs.Tab>
                    <Tabs.Tab id="dark">
                      深色
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            </div>
          </Modal.Body>

          <Modal.Footer>
            <Button variant="primary" onPress={onClose}>
              完成
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
