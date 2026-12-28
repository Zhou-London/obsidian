import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Chip,
  FieldError,
  Label,
  Modal,
  Radio,
  RadioGroup,
  Spinner,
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
} from "@shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";
import { getLevelLabel } from "@/lib/labels";
import { renderInkGroupToPngDataUrl, renderSketchToPngDataUrl } from "@/lib/media";

interface ArchiveModalProps {
  proposal: ArchiveProposal | null;
  widgets: Widget[];
  slug: string;
  onConfirm: (payload: ArchiveConfirmRequest) => Promise<void>;
  onDismiss: () => Promise<void>;
}

export function ArchiveModal({
  proposal,
  widgets,
  slug,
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
    const drawWidgets = widgets.filter(
      (w): w is SketchWidget | InkGroupWidget =>
        (w.type === "sketch" || w.type === "ink-group") && w.data.strokes.length > 0,
    );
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

  const toggleSketch = (id: string) => {
    setSelectedSketchIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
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
      variant="opaque"
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="bg-[var(--overlay)] border border-[var(--border)] rounded-xl">
          <Modal.Header className="px-6 py-4 border-b border-[var(--separator)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Modal.Heading className="text-base md:text-2xl font-medium m-0 truncate">
                归档笔记并点亮节点
              </Modal.Heading>
              {proposal ? (
                <Chip size="sm" color="success" variant="soft">
                  <Chip.Label className="text-xs font-normal">
                    建议：{getLevelLabel(proposal.recommendedLevel)}
                  </Chip.Label>
                </Chip>
              ) : null}
            </div>
            <Modal.CloseTrigger />
          </Modal.Header>

          <Modal.Body className="p-4 md:p-6 flex flex-col gap-4">
            {submitError ? (
              <Alert status="danger" className="p-4">
                <Alert.Content>
                  <Alert.Title className="text-sm font-medium">保存未完成</Alert.Title>
                  <Alert.Description className="text-xs mt-2">
                    {submitError}
                  </Alert.Description>
                </Alert.Content>
              </Alert>
            ) : null}

            {proposal?.summary ? (
              <div className="rounded-lg bg-[var(--surface-secondary)] px-4 py-2 text-sm text-[var(--foreground)]">
                <RichMarkdown markdown={proposal.summary} slug={slug} />
              </div>
            ) : null}

            <RadioGroup
              value={String(level)}
              onChange={(val) => {
                const n = Number(val);
                if (n === 1 || n === 2 || n === 3) setLevel(n);
              }}
              className="flex flex-col gap-2"
            >
              <Label className="text-sm font-medium text-[var(--foreground)]">
                掌握等级
              </Label>
              <div className="flex flex-wrap items-center gap-4">
                {([1, 2, 3] as const).map((lvl) => (
                  <Radio key={lvl} value={String(lvl)}>
                    <Radio.Content className="flex items-center gap-2">
                      <Radio.Control>
                        <Radio.Indicator />
                      </Radio.Control>
                      <Label className="text-sm font-normal">
                        {getLevelLabel(lvl)}
                      </Label>
                    </Radio.Content>
                  </Radio>
                ))}
              </div>
            </RadioGroup>

            {sketchPreviews.length > 0 ? (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium text-[var(--foreground)]">
                  随笔记保存的手绘草图
                </span>
                <div className="grid grid-cols-1 xs:grid-cols-2 gap-4">
                  {sketchPreviews.map(({ widget, pngDataUrl }) => {
                    const checked = selectedSketchIds.includes(widget.id);
                    return (
                      <button
                        key={widget.id}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => toggleSketch(widget.id)}
                        className={`text-left rounded-lg border p-2 flex flex-col gap-2 studio-motion ${
                          checked
                            ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                            : "border-[var(--border)] bg-[var(--surface-secondary)] opacity-75"
                        }`}
                      >
                        <img
                          src={pngDataUrl}
                          alt={widget.title}
                          className="w-full max-h-32 object-contain rounded bg-[var(--surface)] border border-[var(--border)]"
                        />
                        <div className="flex items-center justify-between gap-2 px-2">
                          <span className="text-xs font-medium truncate">
                            {widget.title}
                          </span>
                          <span className="text-xs text-[var(--muted)] shrink-0">
                            {checked ? "已选中" : "未选中"}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <Tabs defaultSelectedKey="preview" className="flex flex-col gap-2">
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

              <Tabs.Panel id="preview" className="pt-2">
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 max-h-64 overflow-y-auto">
                  <RichMarkdown markdown={noteMarkdown} slug={slug} />
                </div>
              </Tabs.Panel>

              <Tabs.Panel id="edit" className="pt-2">
                <TextField
                  fullWidth
                  isInvalid={Boolean(noteError)}
                  value={noteMarkdown}
                  onChange={(val) => {
                    setNoteMarkdown(val);
                    if (noteError && val.trim()) setNoteError(null);
                  }}
                >
                  <Label className="text-xs font-medium text-[var(--muted)] mb-2 block">
                    笔记正文
                  </Label>
                  <TextArea rows={10} className="font-mono text-xs" />
                  {noteError ? (
                    <FieldError className="text-xs mt-2">{noteError}</FieldError>
                  ) : null}
                </TextField>
              </Tabs.Panel>
            </Tabs>
          </Modal.Body>

          <Modal.Footer className="px-6 py-4 border-t border-[var(--separator)] flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="md"
              isPending={isDismissing}
              isDisabled={isSaving || isDismissing}
              onPress={() => void handleDismiss()}
              className="h-12 px-4 text-sm font-medium"
            >
              稍后再说
            </Button>
            <Button
              variant="primary"
              size="md"
              isPending={isSaving}
              isDisabled={isSaving || isDismissing}
              onPress={() => void handleConfirm()}
              className="h-12 px-6 text-sm font-medium"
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
