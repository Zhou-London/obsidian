import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Chip,
  FieldError,
  Label,
  Modal,
  ScrollShadow,
  Spinner,
  Surface,
  Tabs,
  TextArea,
  TextField,
} from "@heroui/react";
import { CheckCircle2 } from "lucide-react";
import type {
  ArchiveConfirmRequest,
  ArchiveProposal,
  InkGroupWidget,
  SketchWidget,
  Widget,
} from "@vault-study/shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";
import { renderInkGroupToPngDataUrl, renderSketchToPngDataUrl } from "@/lib/media";
import { getLevelLabel } from "../labels";

interface ArchiveModalProps {
  proposal: ArchiveProposal | null;
  widgets: Widget[];
  slug: string;
  assetBaseUrl?: string;
  onConfirm: (payload: ArchiveConfirmRequest) => Promise<void>;
  onDismiss: () => Promise<void>;
}

function isDrawWidget(w: Widget): w is SketchWidget | InkGroupWidget {
  return (
    (w.type === "sketch" || w.type === "ink-group") &&
    typeof w.data === "object" &&
    w.data !== null &&
    Array.isArray((w.data as { strokes?: unknown }).strokes)
  );
}

export function ArchiveModal({
  proposal,
  widgets,
  slug,
  assetBaseUrl,
  onConfirm,
  onDismiss,
}: ArchiveModalProps) {
  const [level, setLevel] = useState<1 | 2 | 3>(2);
  const [noteMarkdown, setNoteMarkdown] = useState("");
  const [selectedSketchIds, setSelectedSketchIds] = useState<string[]>([]);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);

  const sketchPreviews = useMemo(() => {
    if (!proposal) return [];
    const drawWidgets = widgets
      .filter(isDrawWidget)
      .filter((w) => w.data.strokes.length > 0);
    return drawWidgets.map((dw) => ({
      widget: dw,
      pngDataUrl:
        dw.type === "ink-group"
          ? renderInkGroupToPngDataUrl(dw.data.strokes, dw.layout.w, dw.layout.h, "light")
          : renderSketchToPngDataUrl(dw.data.strokes, {
              width: 960,
              height: 640,
              background: dw.data.background ?? "paper",
              theme: "light",
            }),
    }));
  }, [proposal, widgets]);

  const lastProposalIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!proposal) {
      lastProposalIdRef.current = null;
      return;
    }
    if (lastProposalIdRef.current === proposal.id) return;
    lastProposalIdRef.current = proposal.id;
    setLevel(proposal.recommendedLevel);
    setNoteMarkdown(proposal.noteMarkdown);
    const defaultIds =
      proposal.sketchWidgetIds.length > 0
        ? proposal.sketchWidgetIds
        : sketchPreviews.map((sp) => sp.widget.id);
    setSelectedSketchIds(defaultIds);
    setNoteError(null);
    setSubmitError(null);
  }, [proposal, sketchPreviews]);

  const setSketchSelected = (id: string, selected: boolean) => {
    setSelectedSketchIds((prev) =>
      selected ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id),
    );
  };

  const handleConfirm = async () => {
    if (!proposal || isSaving) return;
    const trimmed = noteMarkdown.trim();
    if (!trimmed) {
      setNoteError("归档笔记内容不能为空，请补充或恢复正文后再保存。");
      return;
    }
    setNoteError(null);
    setSubmitError(null);
    setIsSaving(true);
    try {
      const sketches = sketchPreviews
        .filter((sp) => selectedSketchIds.includes(sp.widget.id) && sp.pngDataUrl)
        .map((sp) => ({
          widgetId: sp.widget.id,
          title: sp.widget.title,
          pngBase64: sp.pngDataUrl,
        }));

      await onConfirm({
        proposalId: proposal.id,
        level,
        noteMarkdown: trimmed,
        summary: proposal.summary,
        sketches,
      });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "保存归档失败，请检查服务状态后重试。",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDismiss = async () => {
    if (isDismissing || isSaving) return;
    setIsDismissing(true);
    try {
      await onDismiss();
    } finally {
      setIsDismissing(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={Boolean(proposal)}
      onOpenChange={(open) => {
        if (!open) void handleDismiss();
      }}
      variant="blur"
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header className="pe-8">
            <div className="flex flex-wrap items-center gap-2">
              <Modal.Heading className="text-base md:text-2xl font-semibold">
                归档笔记并点亮节点
              </Modal.Heading>
              {proposal ? (
                <Chip size="sm" color="success" variant="soft">
                  <Chip.Label>建议：{getLevelLabel(proposal.recommendedLevel)}</Chip.Label>
                </Chip>
              ) : null}
            </div>
          </Modal.Header>

          <Modal.Body className="flex flex-col gap-4 pt-2">
            {submitError ? (
              <Alert status="danger">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Title>保存未完成</Alert.Title>
                  <Alert.Description>{submitError}</Alert.Description>
                </Alert.Content>
              </Alert>
            ) : null}

            {proposal?.summary ? (
              <Surface variant="secondary" className="rounded-2xl p-4">
                <RichMarkdown
                  markdown={proposal.summary}
                  slug={slug}
                  assetBaseUrl={assetBaseUrl}
                />
              </Surface>
            ) : null}

            <div className="flex flex-col gap-2">
              <Label id="archive-level-label" className="text-sm font-medium text-foreground">
                掌握等级
              </Label>
              <Tabs
                selectedKey={String(level)}
                onSelectionChange={(key) => {
                  const n = Number(key);
                  if (n === 1 || n === 2 || n === 3) setLevel(n);
                }}
              >
                <Tabs.ListContainer>
                  <Tabs.List aria-labelledby="archive-level-label">
                    {([1, 2, 3] as const).map((lvl) => (
                      <Tabs.Tab key={lvl} id={String(lvl)}>
                        {getLevelLabel(lvl)}
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    ))}
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            </div>

            {sketchPreviews.length > 0 ? (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium text-foreground">
                  随笔记保存的手绘草图
                </span>
                <div className="grid grid-cols-1 xs:grid-cols-2 gap-4">
                  {sketchPreviews.map(({ widget, pngDataUrl }) => {
                    const checked = selectedSketchIds.includes(widget.id);
                    return (
                      <Card
                        key={widget.id}
                        variant={checked ? "default" : "secondary"}
                        className={checked ? "ring-2 ring-accent" : "opacity-75"}
                      >
                        <Card.Content className="gap-2">
                          <img
                            src={pngDataUrl}
                            alt={widget.title}
                            className="w-full max-h-32 object-contain rounded-xl bg-surface"
                          />
                          <Checkbox
                            isSelected={checked}
                            onChange={(sel) => setSketchSelected(widget.id, sel)}
                          >
                            <Checkbox.Content>
                              <Checkbox.Control>
                                <Checkbox.Indicator />
                              </Checkbox.Control>
                              <span className="text-xs font-medium text-foreground truncate">
                                {widget.title}
                              </span>
                            </Checkbox.Content>
                          </Checkbox>
                        </Card.Content>
                      </Card>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <Tabs defaultSelectedKey="preview">
              <Tabs.ListContainer>
                <Tabs.List aria-label="笔记预览与编辑">
                  <Tabs.Tab id="preview">
                    预览笔记
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="edit">
                    编辑正文
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>

              <Tabs.Panel id="preview" className="p-0">
                <Surface variant="secondary" className="rounded-2xl">
                  <ScrollShadow className="max-h-64 p-4">
                    <RichMarkdown
                      markdown={noteMarkdown}
                      slug={slug}
                      assetBaseUrl={assetBaseUrl}
                    />
                  </ScrollShadow>
                </Surface>
              </Tabs.Panel>

              <Tabs.Panel id="edit" className="p-0">
                <TextField
                  fullWidth
                  isInvalid={Boolean(noteError)}
                  value={noteMarkdown}
                  onChange={(val) => {
                    setNoteMarkdown(val);
                    if (noteError && val.trim()) setNoteError(null);
                  }}
                >
                  <Label>笔记正文</Label>
                  <TextArea
                    variant="secondary"
                    rows={10}
                    className="font-mono text-xs"
                  />
                  {noteError ? <FieldError>{noteError}</FieldError> : null}
                </TextField>
              </Tabs.Panel>
            </Tabs>
          </Modal.Body>

          <Modal.Footer>
            <Button
              variant="secondary"
              isPending={isDismissing}
              isDisabled={isSaving || isDismissing}
              onPress={() => void handleDismiss()}
            >
              稍后再说
            </Button>
            <Button
              variant="primary"
              isPending={isSaving}
              isDisabled={isSaving || isDismissing}
              onPress={() => void handleConfirm()}
            >
              {isSaving ? (
                <Spinner size="sm" color="current" />
              ) : (
                <CheckCircle2 className="size-4" aria-hidden="true" />
              )}
              <span>确认保存并点亮节点</span>
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
