import { Button, Card, EmptyState, Modal, ScrollShadow } from "@heroui/react";
import type { CardWidget, Widget } from "@vault-study/shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";

interface CollapsedCardsModalProps {
  isOpen: boolean;
  widgets: Widget[];
  slug: string;
  assetBaseUrl?: string;
  onClose: () => void;
  onRestore: (widgetId: string) => void;
}

function isCardLikeWidget(w: Widget): w is CardWidget {
  return w.type === "card" || w.type === "knowledge-card";
}

export function CollapsedCardsModal({
  isOpen,
  widgets,
  slug,
  assetBaseUrl,
  onClose,
  onRestore,
}: CollapsedCardsModalProps) {
  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="blur"
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header className="pe-8">
            <Modal.Heading className="text-base md:text-2xl font-semibold">
              已替换的旧卡片
            </Modal.Heading>
          </Modal.Header>

          <Modal.Body className="flex flex-col gap-4 pt-2">
            {widgets.length === 0 ? (
              <EmptyState className="py-8 text-center">
                <p className="text-sm text-muted m-0">暂无已替换的旧卡片</p>
              </EmptyState>
            ) : (
              widgets.map((w) => (
                <Card key={w.id} variant="secondary">
                  <Card.Header className="flex-row items-center justify-between gap-2">
                    <Card.Title className="truncate min-w-0">{w.title}</Card.Title>
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => onRestore(w.id)}
                      className="shrink-0"
                    >
                      恢复到白板
                    </Button>
                  </Card.Header>
                  {isCardLikeWidget(w) ? (
                    <Card.Content>
                      <ScrollShadow className="max-h-48">
                        <RichMarkdown
                          markdown={w.data.markdown}
                          slug={slug}
                          assetBaseUrl={assetBaseUrl}
                        />
                      </ScrollShadow>
                    </Card.Content>
                  ) : null}
                </Card>
              ))
            )}
          </Modal.Body>

          <Modal.Footer>
            <Button variant="primary" onPress={onClose}>
              关闭
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
