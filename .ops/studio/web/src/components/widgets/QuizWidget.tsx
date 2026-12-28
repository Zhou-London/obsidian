import { useState } from "react";
import {
  Alert,
  Button,
  Chip,
  Disclosure,
  Label,
  Radio,
  RadioGroup,
  Spinner,
  TextArea,
  TextField,
} from "@heroui/react";
import { ChevronDown, PenLine, Send } from "lucide-react";
import type { QuizWidget as QuizWidgetType } from "@shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";
import { getLevelLabel } from "@/lib/labels";

interface QuizWidgetProps {
  widget: QuizWidgetType;
  slug: string;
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
      <div className="shrink-0 px-4 py-2 border-b border-[var(--separator)] bg-[var(--surface-secondary)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Chip size="sm" variant="soft" color="accent">
            <Chip.Label className="text-xs font-normal">
              {getLevelLabel(widget.data.targetLevel)}测试
            </Chip.Label>
          </Chip>
          <Chip
            size="sm"
            variant="soft"
            color={widget.data.status === "graded" ? "success" : "default"}
          >
            <Chip.Label className="text-xs font-normal">{statusLabel}</Chip.Label>
          </Chip>
        </div>

        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label="在白板手绘推导"
          onPress={() => onStartDrawing(widget.data.linkedSketchWidgetId)}
          className="h-8 w-8 min-w-8"
        >
          <PenLine className="size-4" aria-hidden="true" />
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-6 select-text">
        {widget.data.instructions ? (
          <RichMarkdown markdown={widget.data.instructions} slug={slug} />
        ) : null}

        {widget.data.questions.map((q, index) => (
          <div
            key={q.id}
            className="flex flex-col gap-2 pb-4 border-b border-[var(--separator)] last:border-b-0 last:pb-0"
          >
            <div className="text-sm font-medium text-[var(--foreground)] flex items-start gap-2">
              <span className="font-mono text-xs text-[var(--muted)] shrink-0 mt-0">
                {index + 1}.
              </span>
              <div className="min-w-0 flex-1">
                <RichMarkdown markdown={q.prompt} slug={slug} />
              </div>
            </div>

            {q.type === "choice" && q.options && q.options.length > 0 ? (
              <RadioGroup
                value={answers[q.id] ?? ""}
                onChange={(val) => handleAnswerChange(q.id, val)}
                className="flex flex-col gap-2 mt-2"
              >
                <Label className="sr-only">选择第 {index + 1} 题答案</Label>
                {q.options.map((opt) => (
                  <Radio key={opt} value={opt}>
                    <Radio.Content className="flex items-center gap-2 py-2">
                      <Radio.Control>
                        <Radio.Indicator />
                      </Radio.Control>
                      <Label className="text-sm font-normal text-[var(--foreground)]">
                        <RichMarkdown markdown={opt} slug={slug} inline />
                      </Label>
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
                <Label className="text-xs font-medium text-[var(--muted)] mb-2 block">
                  第 {index + 1} 题作答
                </Label>
                <TextArea
                  rows={q.type === "derivation" ? 4 : 3}
                  placeholder={
                    q.type === "derivation"
                      ? "写下关键推导结论，也可直接在白板手绘"
                      : "输入你的答案"
                  }
                  className="text-sm"
                />
              </TextField>
            )}

            {q.hint ? (
              <Disclosure className="mt-2">
                <Disclosure.Heading className="m-0">
                  <Disclosure.Trigger className="inline-flex items-center gap-2 text-xs text-[var(--muted)] hover:text-[var(--foreground)] py-2">
                    <span>查看提示</span>
                    <Disclosure.Indicator>
                      <ChevronDown className="size-4" aria-hidden="true" />
                    </Disclosure.Indicator>
                  </Disclosure.Trigger>
                </Disclosure.Heading>
                <Disclosure.Content>
                  <Disclosure.Body className="rounded-lg bg-[var(--surface-secondary)] p-4 text-xs text-[var(--muted)]">
                    <RichMarkdown markdown={q.hint} slug={slug} />
                  </Disclosure.Body>
                </Disclosure.Content>
              </Disclosure>
            ) : null}
          </div>
        ))}

        {widget.data.feedback ? (
          <Alert status="accent" className="p-4">
            <Alert.Content>
              <Alert.Title className="text-sm font-medium mb-2">评阅反馈</Alert.Title>
              <Alert.Description>
                <RichMarkdown markdown={widget.data.feedback} slug={slug} />
              </Alert.Description>
            </Alert.Content>
          </Alert>
        ) : null}

        {validationError ? (
          <Alert status="danger" className="p-4">
            <Alert.Content>
              <Alert.Description className="text-xs">{validationError}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : null}
      </div>

      <div className="shrink-0 p-4 border-t border-[var(--separator)] bg-[var(--surface)] flex items-center justify-end gap-2">
        <Button
          variant="primary"
          size="md"
          isPending={isSubmitting}
          isDisabled={isSubmitting}
          onPress={() => void handleSubmit()}
          className="h-12 px-6 text-sm font-medium w-full xs:w-auto"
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
