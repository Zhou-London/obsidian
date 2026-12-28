import { useState } from "react";
import { Alert, Button, Modal, Spinner } from "@heroui/react";
import type { PermissionRequestEvent } from "@shared/types";

interface PermissionModalProps {
  request: PermissionRequestEvent | null;
  onResolve: (requestId: string, decision: "allow_once" | "reject") => Promise<void>;
}

export function PermissionModal({ request, onResolve }: PermissionModalProps) {
  const [submitting, setSubmitting] = useState<"allow_once" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDecision = async (decision: "allow_once" | "reject") => {
    if (!request || submitting) return;
    setSubmitting(decision);
    setError(null);
    try {
      await onResolve(request.requestId, decision);
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交确认失败，请重试。");
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={Boolean(request)}
      isDismissable={false}
      variant="opaque"
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog className="bg-[var(--overlay)] border border-[var(--border)] rounded-xl">
          <Modal.Header className="px-6 py-4 border-b border-[var(--separator)]">
            <Modal.Heading className="text-base md:text-2xl font-medium m-0">
              需要确认操作权限
            </Modal.Heading>
          </Modal.Header>

          <Modal.Body className="p-6 flex flex-col gap-4">
            {error ? (
              <Alert status="danger" className="p-4">
                <Alert.Content>
                  <Alert.Description className="text-xs">{error}</Alert.Description>
                </Alert.Content>
              </Alert>
            ) : null}

            {request ? (
              <>
                <p className="text-sm font-medium text-[var(--foreground)] m-0">
                  {request.title || request.toolName}
                </p>
                {request.description ? (
                  <p className="text-sm text-[var(--muted)] m-0">
                    {request.description}
                  </p>
                ) : null}

                {request.command || request.targetPath ? (
                  <pre className="m-0 rounded-lg border border-[var(--border)] bg-[var(--surface-secondary)] p-4 font-mono text-xs overflow-x-auto whitespace-pre-wrap break-all text-[var(--foreground)]">
                    {request.command ?? request.targetPath}
                  </pre>
                ) : null}
              </>
            ) : null}
          </Modal.Body>

          <Modal.Footer className="px-6 py-4 border-t border-[var(--separator)] flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="md"
              isPending={submitting === "reject"}
              isDisabled={submitting !== null}
              onPress={() => void handleDecision("reject")}
              className="h-12 px-4 text-sm font-medium"
            >
              {submitting === "reject" ? <Spinner size="sm" color="current" /> : null}
              <span>拒绝</span>
            </Button>
            <Button
              variant="primary"
              size="md"
              isPending={submitting === "allow_once"}
              isDisabled={submitting !== null}
              onPress={() => void handleDecision("allow_once")}
              className="h-12 px-6 text-sm font-medium"
            >
              {submitting === "allow_once" ? <Spinner size="sm" color="current" /> : null}
              <span>允许</span>
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
