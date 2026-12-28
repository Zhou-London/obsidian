import { Button, Card, EmptyState, Modal } from "@heroui/react";
import type { Widget } from "@shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";

interface CollapsedCardsModalProps {
  isOpen: boolean;
  widgets: Widget[];
  slug: string;
  onClose: () => void;
  onRestore: (widgetId: string) => void;
}

export function CollapsedCardsModal({
  isOpen,
  widgets,
  slug,
  onClose,
  onRestore,
}: CollapsedCardsModalProps) {
  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="opaque"
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="bg-[var(--overlay)] border border-[var(--border)] rounded-xl">
          <Modal.Header className="px-6 py-4 border-b border-[var(--separator)] flex items-center justify-between gap-2">
            <Modal.Heading className="text-base md:text-2xl font-medium m-0">
              已替换的旧卡片
            </Modal.Heading>
            <Modal.CloseTrigger />
          </Modal.Header>

          <Modal.Body className="p-6 flex flex-col gap-4">
            {widgets.length === 0 ? (
              <EmptyState className="py-8 text-center">
                <p className="text-sm text-[var(--muted)] m-0">暂无已替换的旧卡片</p>
              </EmptyState>
            ) : (
              widgets.map((w) => (
                <Card
                  key={w.id}
                  variant="default"
                  className="border border-[var(--border)] rounded-xl p-4 flex flex-col gap-4"
                >
                  <Card.Header className="p-0 flex flex-row items-center justify-between gap-2">
                    <Card.Title className="text-sm font-medium m-0 truncate">
                      {w.title}
                    </Card.Title>
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => onRestore(w.id)}
                      className="h-8 px-2 text-xs font-medium shrink-0"
                    >
                      恢复到白板
                    </Button>
                  </Card.Header>
                  {w.type === "knowledge-card" ? (
                    <Card.Content className="p-0 max-h-48 overflow-y-auto">
                      <RichMarkdown markdown={w.data.markdown} slug={slug} />
                    </Card.Content>
                  ) : null}
                </Card>
              ))
            )}
          </Modal.Body>

          <Modal.Footer className="px-6 py-4 border-t border-[var(--separator)] flex items-center justify-end">
            <Button
              variant="primary"
              size="md"
              onPress={onClose}
              className="h-12 px-6 text-sm font-medium"
            >
              关闭
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
