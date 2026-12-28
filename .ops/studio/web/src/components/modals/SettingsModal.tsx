import { useState } from "react";
import {
  Alert,
  Button,
  Label,
  Modal,
  Radio,
  RadioGroup,
  Separator,
  Switch,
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
      variant="opaque"
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog className="bg-[var(--overlay)] border border-[var(--border)] rounded-xl">
          <Modal.Header className="px-6 py-4 border-b border-[var(--separator)] flex items-center justify-between gap-2">
            <Modal.Heading className="text-base md:text-2xl font-medium m-0">
              工作台设置
            </Modal.Heading>
            <Modal.CloseTrigger />
          </Modal.Header>

          <Modal.Body className="p-6 flex flex-col gap-6">
            {error ? (
              <Alert status="danger" className="p-4">
                <Alert.Content>
                  <Alert.Description className="text-xs">{error}</Alert.Description>
                </Alert.Content>
              </Alert>
            ) : null}

            <div className="flex flex-col gap-4">
              <Switch
                isSelected={settings.autoObserveOnPenIdle}
                isDisabled={saving}
                onChange={(selected) =>
                  void applyChange({ autoObserveOnPenIdle: selected })
                }
              >
                <Switch.Content className="flex items-center justify-between gap-4 w-full">
                  <Label className="text-sm font-medium text-[var(--foreground)]">
                    停笔自动看图
                  </Label>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>

              <RadioGroup
                value={delayChoice}
                isDisabled={saving || !settings.autoObserveOnPenIdle}
                onChange={(val) => {
                  const ms = val === "5000" ? 5000 : 3000;
                  void applyChange({ penIdleDelayMs: ms });
                }}
                className="flex flex-col gap-2"
              >
                <Label className="text-sm font-medium text-[var(--foreground)]">
                  停笔等待时长
                </Label>
                <div className="flex flex-wrap items-center gap-6 pt-2">
                  <Radio value="3000">
                    <Radio.Content className="flex items-center gap-2">
                      <Radio.Control>
                        <Radio.Indicator />
                      </Radio.Control>
                      <Label className="text-sm font-normal">3 秒</Label>
                    </Radio.Content>
                  </Radio>
                  <Radio value="5000">
                    <Radio.Content className="flex items-center gap-2">
                      <Radio.Control>
                        <Radio.Indicator />
                      </Radio.Control>
                      <Label className="text-sm font-normal">5 秒</Label>
                    </Radio.Content>
                  </Radio>
                </div>
              </RadioGroup>
            </div>

            <Separator />

            <Switch
              isSelected={settings.penOnly}
              isDisabled={saving}
              onChange={(selected) => void applyChange({ penOnly: selected })}
            >
              <Switch.Content className="flex items-center justify-between gap-4 w-full">
                <Label className="text-sm font-medium text-[var(--foreground)]">
                  仅手写笔绘画
                </Label>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>

            <Separator />

            <RadioGroup
              value={settings.theme}
              isDisabled={saving}
              onChange={(val) => {
                if (val === "system" || val === "light" || val === "dark") {
                  void applyChange({ theme: val as ThemePreference });
                }
              }}
              className="flex flex-col gap-2"
            >
              <Label className="text-sm font-medium text-[var(--foreground)]">
                外观主题
              </Label>
              <div className="flex flex-wrap items-center gap-6 pt-2">
                <Radio value="system">
                  <Radio.Content className="flex items-center gap-2">
                    <Radio.Control>
                      <Radio.Indicator />
                    </Radio.Control>
                    <Label className="text-sm font-normal">跟随系统</Label>
                  </Radio.Content>
                </Radio>
                <Radio value="light">
                  <Radio.Content className="flex items-center gap-2">
                    <Radio.Control>
                      <Radio.Indicator />
                    </Radio.Control>
                    <Label className="text-sm font-normal">浅色</Label>
                  </Radio.Content>
                </Radio>
                <Radio value="dark">
                  <Radio.Content className="flex items-center gap-2">
                    <Radio.Control>
                      <Radio.Indicator />
                    </Radio.Control>
                    <Label className="text-sm font-normal">深色</Label>
                  </Radio.Content>
                </Radio>
              </div>
            </RadioGroup>
          </Modal.Body>

          <Modal.Footer className="px-6 py-4 border-t border-[var(--separator)] flex items-center justify-end">
            <Button
              variant="primary"
              size="md"
              onPress={onClose}
              className="h-12 px-6 text-sm font-medium"
            >
              完成
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
