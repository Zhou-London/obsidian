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
  ArchiveWriteMode,
  Widget,
} from "../../shared/types";
import {
  getMasteryLevelLabel,
  isBlankNoteScaffold,
  isDrawingWidget,
} from "../../shared/vault-helpers";
import { RichMarkdown } from "open-board/web";
import { renderDrawingToPngDataUrl } from "../drawing";

interface ArchiveModalProps {
  proposal: ArchiveProposal | null;
  widgets: Widget[];
  slug: string;
  assetBaseUrl?: string;
  existingNoteMarkdown?: string | null;
  onConfirm: (payload: ArchiveConfirmRequest) => Promise<void>;
  onDismiss: () => Promise<void>;
}

export function ArchiveModal({
  proposal,
  widgets,
  slug,
  assetBaseUrl,
  existingNoteMarkdown,
  onConfirm,
  onDismiss,
}: ArchiveModalProps) {
  const hasExistingNote = useMemo(
    () => !isBlankNoteScaffold(existingNoteMarkdown),
    [existingNoteMarkdown],
  );
  const [level, setLevel] = useState<1 | 2 | 3>(2);
  const [writeMode, setWriteMode] = useState<ArchiveWriteMode>("replace");
  const [noteMarkdown, setNoteMarkdown] = useState("");
  const [selectedSketchIds, setSelectedSketchIds] = useState<string[]>([]);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);

  const sketchPreviews = useMemo(() => {
    if (!proposal) return [];
    return widgets
      .filter(isDrawingWidget)
      .filter((w) => w.data.strokes.length > 0)
      .map((dw) => ({
        widget: dw,
        pngDataUrl: renderDrawingToPngDataUrl(dw),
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
    setWriteMode(hasExistingNote ? "append" : "replace");
    setNoteMarkdown(proposal.noteMarkdown);
    const defaultIds =
      proposal.sketchWidgetIds.length > 0
        ? proposal.sketchWidgetIds
        : sketchPreviews.map((sp) => sp.widget.id);
    setSelectedSketchIds(defaultIds);
    setNoteError(null);
    setSubmitError(null);
  }, [proposal, sketchPreviews, hasExistingNote]);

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
        writeMode: hasExistingNote ? writeMode : "replace",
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
                  <Chip.Label>建议：{getMasteryLevelLabel(proposal.recommendedLevel)}</Chip.Label>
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

            {hasExistingNote ? (
              <Alert status="warning">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Title>该节点已有 Obsidian 笔记</Alert.Title>
                  <Alert.Description className="text-xs">
                    默认以「追加」写入，避免覆盖你在 Obsidian 中的手写批注；若本次草稿已整合全文，也可手动切换为覆盖正文。
                  </Alert.Description>
                </Alert.Content>
              </Alert>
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
                        {getMasteryLevelLabel(lvl)}
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    ))}
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            </div>

            {hasExistingNote ? (
              <div className="flex flex-col gap-2">
                <Label id="archive-write-mode-label" className="text-sm font-medium text-foreground">
                  笔记写入方式
                </Label>
                <Tabs
                  selectedKey={writeMode}
                  onSelectionChange={(key) => {
                    const val = String(key);
                    if (val === "append" || val === "replace") setWriteMode(val);
                  }}
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-labelledby="archive-write-mode-label">
                      <Tabs.Tab id="append">
                        追加到原笔记末尾（保留批注）
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab id="replace">
                        覆盖原正文
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
              </div>
            ) : null}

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
                    预览本次草稿
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="edit">
                    编辑正文
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  {hasExistingNote ? (
                    <Tabs.Tab id="existing">
                      查看原笔记
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  ) : null}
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

              {hasExistingNote ? (
                <Tabs.Panel id="existing" className="p-0">
                  <Surface variant="secondary" className="rounded-2xl">
                    <ScrollShadow className="max-h-64 p-4">
                      <RichMarkdown
                        markdown={existingNoteMarkdown ?? ""}
                        slug={slug}
                        assetBaseUrl={assetBaseUrl}
                      />
                    </ScrollShadow>
                  </Surface>
                </Tabs.Panel>
              ) : null}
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
