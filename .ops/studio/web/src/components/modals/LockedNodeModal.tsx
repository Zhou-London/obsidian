import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Chip,
  FieldError,
  Input,
  Label,
  Modal,
  Separator,
  Spinner,
  TextField,
} from "@heroui/react";
import type { RoadmapNode } from "@shared/types";
import { getLevelLabel } from "@/lib/labels";

interface LockedNodeModalProps {
  node: RoadmapNode | null;
  onClose: () => void;
  onPreview: (node: RoadmapNode) => void;
  onWaive: (node: RoadmapNode, reason: string) => Promise<void>;
}

export function LockedNodeModal({
  node,
  onClose,
  onPreview,
  onWaive,
}: LockedNodeModalProps) {
  const [showWaiveForm, setShowWaiveForm] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setShowWaiveForm(false);
    setReason("");
    setReasonError(null);
    setSubmitError(null);
  }, [node?.id]);

  const handleWaiveSubmit = async () => {
    if (!node || isSubmitting) return;
    const trimmed = reason.trim();
    if (trimmed.length < 2) {
      setReasonError("请简单填写已有基础或跳过原因（至少 2 个字）。");
      return;
    }
    setReasonError(null);
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      await onWaive(node, trimmed);
      onClose();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "提交跳过申请失败，请稍后重试。",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={Boolean(node)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="opaque"
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog className="bg-[var(--overlay)] border border-[var(--border)] rounded-xl">
          <Modal.Header className="px-6 py-4 border-b border-[var(--separator)] flex items-center justify-between gap-2">
            <Modal.Heading className="text-base font-medium m-0 truncate">
              {node ? `${node.code} ${node.title}` : ""}
            </Modal.Heading>
            <Modal.CloseTrigger />
          </Modal.Header>

          <Modal.Body className="p-6 flex flex-col gap-4">
            {node && node.unmetPrereqs.length > 0 ? (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium text-[var(--foreground)]">
                  需先完成前置知识
                </span>
                <ul className="m-0 p-0 list-none flex flex-col gap-2">
                  {node.unmetPrereqs.map((pre) => (
                    <li
                      key={pre.id}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface-secondary)] px-4 py-2 flex items-center justify-between gap-2"
                    >
                      <span className="text-sm text-[var(--foreground)] truncate">
                        <span className="font-mono text-xs text-[var(--muted)] mr-2">
                          {pre.code}
                        </span>
                        {pre.title ?? pre.id}
                      </span>
                      <Chip size="sm" variant="soft" color="warning">
                        <Chip.Label className="text-xs font-normal">
                          需达{getLevelLabel(pre.need)}
                        </Chip.Label>
                      </Chip>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {showWaiveForm ? (
              <>
                <Separator />
                {submitError ? (
                  <Alert status="danger" className="p-4">
                    <Alert.Content>
                      <Alert.Description className="text-xs">
                        {submitError}
                      </Alert.Description>
                    </Alert.Content>
                  </Alert>
                ) : null}

                <TextField
                  fullWidth
                  isInvalid={Boolean(reasonError)}
                  value={reason}
                  onChange={(val) => {
                    setReason(val);
                    if (reasonError && val.trim().length >= 2) setReasonError(null);
                  }}
                >
                  <Label className="text-xs font-medium text-[var(--muted)] mb-2 block">
                    跳过基础说明
                  </Label>
                  <Input
                    placeholder="例如：已有实盘经验，熟悉该模块基础"
                    onBlur={() => {
                      if (reason.trim().length > 0 && reason.trim().length < 2) {
                        setReasonError("请至少输入 2 个字说明原因。");
                      }
                    }}
                  />
                  {reasonError ? (
                    <FieldError className="text-xs mt-2">{reasonError}</FieldError>
                  ) : null}
                </TextField>
              </>
            ) : null}
          </Modal.Body>

          <Modal.Footer className="px-6 py-4 border-t border-[var(--separator)] flex flex-wrap items-center justify-end gap-2">
            {node ? (
              <Button
                variant="secondary"
                size="md"
                isDisabled={isSubmitting}
                onPress={() => {
                  onClose();
                  onPreview(node);
                }}
                className="h-12 px-4 text-sm font-medium"
              >
                预览内容
              </Button>
            ) : null}

            {showWaiveForm ? (
              <Button
                variant="primary"
                size="md"
                isPending={isSubmitting}
                isDisabled={isSubmitting}
                onPress={() => void handleWaiveSubmit()}
                className="h-12 px-6 text-sm font-medium"
              >
                {isSubmitting ? <Spinner size="sm" color="current" /> : null}
                <span>确认跳过基础</span>
              </Button>
            ) : (
              <Button
                variant="outline"
                size="md"
                onPress={() => setShowWaiveForm(true)}
                className="h-12 px-4 text-sm font-medium"
              >
                申请跳过基础
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
