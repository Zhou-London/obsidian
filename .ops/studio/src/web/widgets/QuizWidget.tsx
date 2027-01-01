import { useState } from "react";
import {
  Alert,
  Button,
  Chip,
  Disclosure,
  Label,
  Radio,
  RadioGroup,
  ScrollShadow,
  Separator,
  Spinner,
  Surface,
  TextArea,
  TextField,
  Tooltip,
} from "@heroui/react";
import { ChevronDown, PenLine, Send } from "lucide-react";
import type { QuizWidget as QuizWidgetType } from "../../shared/types";
import { getMasteryLevelLabel } from "../../shared/vault-helpers";
import { RichMarkdown } from "open-board/web";

interface QuizWidgetProps {
  widget: QuizWidgetType;
  slug: string;
  assetBaseUrl?: string;
  onSubmitQuiz: (
    quizWidgetId: string,
    answers: Record<string, string>,
    linkedSketchId?: string,
  ) => Promise<void>;
  onStartDrawing: (sketchWidgetId?: string) => void;
}

export function QuizWidget({
  widget,
  slug,
  assetBaseUrl,
  onSubmitQuiz,
  onStartDrawing,
}: QuizWidgetProps) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const q of widget.data.questions) {
      if (q.userAnswer) initial[q.id] = q.userAnswer;
    }
    return initial;
  });
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleAnswerChange = (questionId: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [questionId]: value }));
    if (validationError) setValidationError(null);
  };

  const handleSubmit = async () => {
    const hasAnyAnswer = Object.values(answers).some((v) => v.trim().length > 0);
    if (!hasAnyAnswer && !widget.data.linkedSketchWidgetId) {
      setValidationError("请至少作答一题后再提交测试。");
      return;
    }
    setValidationError(null);
    setIsSubmitting(true);
    try {
      await onSubmitQuiz(widget.id, answers, widget.data.linkedSketchWidgetId);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : "提交未成功，请重试。");
    } finally {
      setIsSubmitting(false);
    }
  };

  const statusLabel =
    widget.data.status === "graded"
      ? "已评阅"
      : widget.data.status === "submitted"
        ? "已提交"
        : "待作答";

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="shrink-0 px-4 py-2 border-b border-separator bg-surface-secondary flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Chip size="sm" variant="soft" color="accent">
            <Chip.Label>{getMasteryLevelLabel(widget.data.targetLevel)}测试</Chip.Label>
          </Chip>
          <Chip
            size="sm"
            variant="soft"
            color={widget.data.status === "graded" ? "success" : "default"}
          >
            <Chip.Label>{statusLabel}</Chip.Label>
          </Chip>
        </div>

        <Tooltip delay={400}>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="在白板手绘推导"
            onPress={() => onStartDrawing(widget.data.linkedSketchWidgetId)}
          >
            <PenLine className="size-4" aria-hidden="true" />
          </Button>
          <Tooltip.Content>
            <p>在白板手绘推导</p>
          </Tooltip.Content>
        </Tooltip>
      </div>

      <ScrollShadow className="flex-1 min-h-0 p-4 md:p-5 select-text">
        <div className="studio-reading-measure flex flex-col gap-6">
          {widget.data.instructions ? (
            <RichMarkdown
              markdown={widget.data.instructions}
              slug={slug}
              assetBaseUrl={assetBaseUrl}
            />
          ) : null}

          {widget.data.questions.map((q, index) => (
            <div key={q.id} className="flex flex-col gap-2">
              {index > 0 ? <Separator className="mb-2" /> : null}
              <div className="font-medium text-foreground flex items-start gap-2">
                <span className="font-mono text-xs text-muted shrink-0 tabular-nums pt-1">
                  {index + 1}.
                </span>
                <div className="min-w-0 flex-1 break-words">
                  <RichMarkdown
                    markdown={q.prompt}
                    slug={slug}
                    assetBaseUrl={assetBaseUrl}
                  />
                </div>
              </div>

              {q.type === "choice" && q.options && q.options.length > 0 ? (
                <RadioGroup
                  value={answers[q.id] ?? ""}
                  onChange={(val) => handleAnswerChange(q.id, val)}
                  className="mt-2"
                >
                  <Label className="sr-only">选择第 {index + 1} 题答案</Label>
                  {q.options.map((opt) => (
                    <Radio key={opt} value={opt}>
                      <Radio.Content>
                        <Radio.Control>
                          <Radio.Indicator />
                        </Radio.Control>
                        <span className="text-sm font-normal text-foreground break-words">
                          <RichMarkdown
                            markdown={opt}
                            slug={slug}
                            assetBaseUrl={assetBaseUrl}
                            inline
                          />
                        </span>
                      </Radio.Content>
                    </Radio>
                  ))}
                </RadioGroup>
              ) : (
                <TextField
                  fullWidth
                  value={answers[q.id] ?? ""}
                  onChange={(val) => handleAnswerChange(q.id, val)}
                  className="mt-2"
                >
                  <Label className="text-xs font-medium text-muted">
                    第 {index + 1} 题作答
                  </Label>
                  <TextArea
                    variant="secondary"
                    rows={q.type === "derivation" ? 4 : 3}
                    placeholder={
                      q.type === "derivation"
                        ? "写下关键推导结论，也可直接在白板手绘"
                        : "输入你的答案"
                    }
                    className="text-base md:text-sm"
                  />
                </TextField>
              )}

              {q.hint ? (
                <Disclosure className="mt-2">
                  <Disclosure.Heading className="m-0">
                    <Button slot="trigger" size="sm" variant="ghost">
                      <span className="text-xs">查看提示</span>
                      <Disclosure.Indicator>
                        <ChevronDown className="size-4" aria-hidden="true" />
                      </Disclosure.Indicator>
                    </Button>
                  </Disclosure.Heading>
                  <Disclosure.Content>
                    <Disclosure.Body className="pt-2">
                      <Surface variant="secondary" className="rounded-2xl p-4 text-xs text-muted">
                        <RichMarkdown
                          markdown={q.hint}
                          slug={slug}
                          assetBaseUrl={assetBaseUrl}
                        />
                      </Surface>
                    </Disclosure.Body>
                  </Disclosure.Content>
                </Disclosure>
              ) : null}
            </div>
          ))}

          {widget.data.feedback ? (
            <Alert status="accent">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>评阅反馈</Alert.Title>
                <Alert.Description>
                  <RichMarkdown
                    markdown={widget.data.feedback}
                    slug={slug}
                    assetBaseUrl={assetBaseUrl}
                  />
                </Alert.Description>
              </Alert.Content>
            </Alert>
          ) : null}

          {validationError ? (
            <Alert status="danger">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description className="text-xs">{validationError}</Alert.Description>
              </Alert.Content>
            </Alert>
          ) : null}
        </div>
      </ScrollShadow>

      <div className="shrink-0 p-4 border-t border-separator bg-surface flex items-center justify-end gap-2">
        <Button
          variant="primary"
          isPending={isSubmitting}
          isDisabled={isSubmitting}
          onPress={() => void handleSubmit()}
          className="w-full xs:w-auto"
        >
          {isSubmitting ? (
            <Spinner size="sm" color="current" />
          ) : (
            <Send className="size-4" aria-hidden="true" />
          )}
          <span>提交测试答案</span>
        </Button>
      </div>
    </div>
  );
}
