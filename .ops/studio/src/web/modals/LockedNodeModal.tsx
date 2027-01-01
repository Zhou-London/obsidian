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
  Surface,
  TextField,
} from "@heroui/react";
import type { RoadmapNode } from "../../shared/types";
import { getMasteryLevelLabel } from "../../shared/vault-helpers";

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
      variant="blur"
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header className="pe-8">
            <Modal.Heading className="text-base md:text-2xl font-semibold">
              {node ? `${node.code} ${node.title}` : ""}
            </Modal.Heading>
          </Modal.Header>

          <Modal.Body className="flex flex-col gap-4 pt-2">
            {node && node.unmetPrereqs.length > 0 ? (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium text-foreground">
                  需先完成前置知识
                </span>
                <ul className="m-0 p-0 list-none flex flex-col gap-2">
                  {node.unmetPrereqs.map((pre) => (
                    <li key={pre.id}>
                      <Surface
                        variant="secondary"
                        className="rounded-2xl px-4 py-2 flex items-center justify-between gap-2"
                      >
                        <span className="text-sm text-foreground truncate min-w-0">
                          <span className="font-mono text-xs text-muted me-2">
                            {pre.code}
                          </span>
                          {pre.title ?? pre.id}
                        </span>
                        <Chip size="sm" variant="soft" color="warning" className="shrink-0">
                          <Chip.Label>需达{getMasteryLevelLabel(pre.need)}</Chip.Label>
                        </Chip>
                      </Surface>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {showWaiveForm ? (
              <>
                <Separator />
                {submitError ? (
                  <Alert status="danger">
                    <Alert.Indicator />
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
                  <Label>跳过基础说明</Label>
                  <Input
                    variant="secondary"
                    placeholder="例如：已有实盘经验，熟悉该模块基础"
                    onBlur={() => {
                      if (reason.trim().length > 0 && reason.trim().length < 2) {
                        setReasonError("请至少输入 2 个字说明原因。");
                      }
                    }}
                  />
                  {reasonError ? <FieldError>{reasonError}</FieldError> : null}
                </TextField>
              </>
            ) : null}
          </Modal.Body>

          <Modal.Footer>
            {node ? (
              <Button
                variant="secondary"
                isDisabled={isSubmitting}
                onPress={() => {
                  onClose();
                  onPreview(node);
                }}
              >
                预览内容
              </Button>
            ) : null}

            {showWaiveForm ? (
              <Button
                variant="primary"
                isPending={isSubmitting}
                isDisabled={isSubmitting}
                onPress={() => void handleWaiveSubmit()}
              >
                {isSubmitting ? <Spinner size="sm" color="current" /> : null}
                <span>确认跳过基础</span>
              </Button>
            ) : (
              <Button variant="outline" onPress={() => setShowWaiveForm(true)}>
                申请跳过基础
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
