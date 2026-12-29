import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Chip,
  Disclosure,
  EmptyState,
  Skeleton,
  Spinner,
  Surface,
  toast,
} from "@heroui/react";
import { ChevronDown, RefreshCw, Sparkles } from "lucide-react";
import type { SketchWidgetData } from "@open-board/core";
import type { ReviewPoolResponse, ReviewQuality } from "@vault-study/shared/types";
import { AppShell } from "@/components/AppShell";
import { RichMarkdown } from "@/components/RichMarkdown";
import { SketchWidget } from "@/components/widgets/SketchWidget";
import { renderSketchToPngDataUrl } from "@/lib/media";
import { getVaultAssetBaseUrl, vaultApi } from "../api";
import { formatShortDate, getReviewQualityLabel } from "../labels";

function createBlankSketch(): SketchWidgetData {
  return { strokes: [], revision: 0, background: "paper" };
}

function stripLeadingEmoji(text: string): string {
  return text.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, "").trim();
}

function stripDuplicateCode(title: string, code?: string): string {
  if (!code) return title;
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return title.replace(new RegExp(`^${escaped}\\s*[·\\-:\\s]+`), "").trim() || title;
}

export function VaultReviewPage() {
  const navigate = useNavigate();
  const [pool, setPool] = useState<ReviewPoolResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [completedCount, setCompletedCount] = useState(0);

  const [sketchData, setSketchData] = useState<SketchWidgetData>(createBlankSketch);
  const [aiFeedback, setAiFeedback] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [checkingAi, setCheckingAi] = useState(false);
  const [gradingQuality, setGradingQuality] = useState<ReviewQuality | null>(null);
  const [gradeError, setGradeError] = useState<string | null>(null);

  const loadPool = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await vaultApi.getReviewPool();
      setPool(res);
      setCurrentIndex(0);
      setCompletedCount(0);
      setSketchData(createBlankSketch());
      setAiFeedback(null);
      setAiError(null);
      setGradeError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载遗忘池失败，请重试。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPool();
  }, [loadPool]);

  const items = pool?.items ?? [];
  const currentItem = items[currentIndex] ?? null;
  const totalCount = items.length;
  const itemAssetBaseUrl = currentItem?.slug
    ? getVaultAssetBaseUrl(currentItem.slug)
    : undefined;

  const handleCheckScratchpad = async () => {
    if (!currentItem || checkingAi) return;
    if (sketchData.strokes.length === 0) {
      setAiError("请先在草稿纸上写出思路或推导，再让教练检查。");
      return;
    }
    setAiError(null);
    setCheckingAi(true);
    try {
      const png = renderSketchToPngDataUrl(sketchData.strokes, {
        width: 960,
        height: 640,
        background: "paper",
        theme: "light",
      });
      const res = await vaultApi.observeReviewScratchpad({
        target: currentItem.target,
        title: currentItem.title,
        prompts: currentItem.prompts,
        imageBase64: png,
        imageMimeType: "image/png",
      });
      setAiFeedback(res.feedback);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "草稿检查未完成，请稍后重试。");
    } finally {
      setCheckingAi(false);
    }
  };

  const handleGrade = async (quality: ReviewQuality) => {
    if (!currentItem || gradingQuality) return;
    setGradingQuality(quality);
    setGradeError(null);
    try {
      await vaultApi.gradeReviewItem({
        target: currentItem.target,
        quality,
      });
      const nextIdx = currentIndex + 1;
      if (nextIdx >= items.length) {
        try {
          const fresh = await vaultApi.getReviewPool();
          setPool((prev) =>
            prev
              ? {
                  ...prev,
                  nextUpcoming: fresh.nextUpcoming,
                  reviewDueTotal: fresh.reviewDueTotal,
                  deferredReviewsCount: fresh.deferredReviewsCount,
                  totalActiveItems: fresh.totalActiveItems,
                }
              : fresh,
          );
        } catch {
          // keep completed view even if follow-up refresh fails
        }
      }
      toast.success(`已记录：${getReviewQualityLabel(quality)}`);
      setCompletedCount((prev) => prev + 1);
      setCurrentIndex(nextIdx);
      setSketchData(createBlankSketch());
      setAiFeedback(null);
      setAiError(null);
    } catch (err) {
      setGradeError(
        err instanceof Error ? err.message : "保存复习评分失败，请稍后重试。",
      );
    } finally {
      setGradingQuality(null);
    }
  };

  return (
    <AppShell
      title="遗忘池"
      backTo="/vault"
      backLabel="返回 Vault 首页"
      headerMeta={
        totalCount > 0 && currentItem ? (
          <Chip size="sm" variant="soft" color="default">
            <Chip.Label className="font-mono tabular-nums">
              {currentIndex + 1} / {totalCount}
            </Chip.Label>
          </Chip>
        ) : null
      }
    >
      {loading ? (
        <div className="flex flex-col gap-6" aria-busy="true" aria-label="正在加载复习队列">
          <Skeleton className="h-36 w-full rounded-3xl" />
          <Skeleton className="h-80 w-full rounded-3xl" />
          <div className="grid grid-cols-3 gap-4">
            <Skeleton className="h-10 w-full rounded-3xl" />
            <Skeleton className="h-10 w-full rounded-3xl" />
            <Skeleton className="h-10 w-full rounded-3xl" />
          </div>
        </div>
      ) : error ? (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Title>无法加载遗忘池</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
            <div>
              <Button variant="primary" onPress={() => void loadPool()}>
                <RefreshCw className="size-4" aria-hidden="true" />
                <span>重新加载</span>
              </Button>
            </div>
          </Alert.Content>
        </Alert>
      ) : !currentItem ? (
        <Card variant="default" className="p-8">
          <Card.Content>
            <EmptyState className="flex flex-col items-center gap-4 text-center py-8">
              <h2 className="text-2xl font-semibold text-foreground m-0">
                {completedCount > 0 ? "今日复习已完成" : "今日暂无待复习项目"}
              </h2>
              {pool?.nextUpcoming ? (
                <p className="text-sm font-mono tabular-nums text-muted m-0">
                  下次复习：{formatShortDate(pool.nextUpcoming.date)} ·{" "}
                  {pool.nextUpcoming.count} 项
                </p>
              ) : null}
              <div className="pt-2">
                <Button variant="primary" onPress={() => navigate("/vault")}>
                  返回 Vault 首页
                </Button>
              </div>
            </EmptyState>
          </Card.Content>
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {/* Mobile progress counter */}
          <div className="flex xs:hidden items-center justify-between gap-2 text-xs text-muted font-mono tabular-nums">
            <span className="truncate min-w-0">{stripLeadingEmoji(currentItem.source)}</span>
            <span className="shrink-0">
              {currentIndex + 1} / {totalCount}
            </span>
          </div>

          {/* Active recall prompt card */}
          <Card variant="default" className="p-6 gap-4">
            <Card.Header className="flex-row flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {currentItem.code ? (
                  <Chip size="sm" color="accent" variant="soft" className="shrink-0">
                    <Chip.Label className="font-mono">{currentItem.code}</Chip.Label>
                  </Chip>
                ) : null}
                <Card.Title className="text-base md:text-2xl font-semibold text-foreground m-0 break-words min-w-0">
                  {stripDuplicateCode(currentItem.title, currentItem.code)}
                </Card.Title>
              </div>
              <span className="hidden xs:inline text-xs text-muted shrink-0">
                {stripLeadingEmoji(currentItem.source)}
              </span>
            </Card.Header>

            <Card.Content className="gap-4">
              {currentItem.prompts.length === 1 ? (
                <p className="text-base text-foreground m-0 break-words">
                  <RichMarkdown
                    markdown={currentItem.prompts[0]}
                    slug={currentItem.slug}
                    assetBaseUrl={itemAssetBaseUrl}
                    inline
                  />
                </p>
              ) : currentItem.prompts.length > 1 ? (
                <ul className="list-disc m-0 pl-6 flex flex-col gap-2 text-base text-foreground">
                  {currentItem.prompts.map((prompt, idx) => (
                    <li key={idx} className="break-words">
                      <RichMarkdown
                        markdown={prompt}
                        slug={currentItem.slug}
                        assetBaseUrl={itemAssetBaseUrl}
                        inline
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-base text-foreground m-0">
                  用自己的话复述核心原理，并在下方草稿纸上写出关键推导或反例。
                </p>
              )}

              {currentItem.noteExcerpt || currentItem.summary ? (
                <Disclosure>
                  <Disclosure.Heading className="m-0">
                    <Button slot="trigger" size="sm" variant="ghost">
                      <span className="text-xs">展开提示与笔记摘录</span>
                      <Disclosure.Indicator>
                        <ChevronDown className="size-4" aria-hidden="true" />
                      </Disclosure.Indicator>
                    </Button>
                  </Disclosure.Heading>
                  <Disclosure.Content>
                    <Disclosure.Body className="pt-2">
                      <Surface variant="secondary" className="rounded-2xl p-4">
                        <RichMarkdown
                          markdown={currentItem.noteExcerpt ?? currentItem.summary ?? ""}
                          slug={currentItem.slug}
                          assetBaseUrl={itemAssetBaseUrl}
                        />
                      </Surface>
                    </Disclosure.Body>
                  </Disclosure.Content>
                </Disclosure>
              ) : null}
            </Card.Content>
          </Card>

          {/* Integrated Sketch scratchpad with AI check */}
          <Surface
            variant="default"
            className="rounded-3xl shadow-surface overflow-hidden h-80 md:h-96 flex flex-col"
          >
            <SketchWidget
              widgetId={`review-${currentItem.id}`}
              data={sketchData}
              onChange={(next) => {
                setSketchData(next);
                if (aiError) setAiError(null);
              }}
              extraAction={
                <Button
                  size="sm"
                  variant="secondary"
                  isPending={checkingAi}
                  isDisabled={checkingAi}
                  onPress={() => void handleCheckScratchpad()}
                >
                  {checkingAi ? (
                    <Spinner size="sm" color="current" />
                  ) : (
                    <Sparkles className="size-4" aria-hidden="true" />
                  )}
                  <span>检查草稿</span>
                </Button>
              }
            />
          </Surface>

          {aiError ? (
            <Alert status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description className="text-xs">{aiError}</Alert.Description>
              </Alert.Content>
            </Alert>
          ) : null}

          {aiFeedback ? (
            <Alert status="accent">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>教练点评</Alert.Title>
                <Alert.Description>
                  <RichMarkdown
                    markdown={aiFeedback}
                    slug={currentItem.slug}
                    assetBaseUrl={itemAssetBaseUrl}
                  />
                </Alert.Description>
              </Alert.Content>
            </Alert>
          ) : null}

          {gradeError ? (
            <Alert status="danger">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description className="text-xs">{gradeError}</Alert.Description>
              </Alert.Content>
            </Alert>
          ) : null}

          {/* Bottom 3 semantic recall rating buttons — pure HeroUI v3 variants */}
          <div className="grid grid-cols-3 gap-2 xs:gap-4 pt-2">
            <Button
              fullWidth
              variant="danger-soft"
              size="lg"
              isPending={gradingQuality === "forgotten"}
              isDisabled={gradingQuality !== null}
              onPress={() => void handleGrade("forgotten")}
            >
              {gradingQuality === "forgotten" ? (
                <Spinner size="sm" color="current" />
              ) : null}
              <span>忘了</span>
            </Button>

            <Button
              fullWidth
              variant="secondary"
              size="lg"
              isPending={gradingQuality === "shaky"}
              isDisabled={gradingQuality !== null}
              onPress={() => void handleGrade("shaky")}
            >
              {gradingQuality === "shaky" ? (
                <Spinner size="sm" color="current" />
              ) : null}
              <span>模糊</span>
            </Button>

            <Button
              fullWidth
              variant="primary"
              size="lg"
              isPending={gradingQuality === "solid"}
              isDisabled={gradingQuality !== null}
              onPress={() => void handleGrade("solid")}
            >
              {gradingQuality === "solid" ? (
                <Spinner size="sm" color="current" />
              ) : null}
              <span>稳固</span>
            </Button>
          </div>
        </div>
      )}
    </AppShell>
  );
}
