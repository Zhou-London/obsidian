import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Chip,
  EmptyState,
  ProgressBar,
  Skeleton,
} from "@heroui/react";
import { ArrowRight, RefreshCw } from "lucide-react";
import type { HomeSummaryResponse } from "@shared/types";
import { AppShell } from "@/components/AppShell";
import { api } from "@/lib/api";
import { formatShortDate } from "@/lib/labels";

export function HomePage() {
  const [data, setData] = useState<HomeSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadHome = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getHome();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载首页数据失败，请重试。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHome();
  }, [loadHome]);

  return (
    <AppShell title="学习工作台">
      {loading ? (
        <div className="flex flex-col gap-6" aria-busy="true" aria-label="正在加载学习进度">
          <Skeleton className="h-32 w-full rounded-xl" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Skeleton className="h-44 w-full rounded-xl" />
            <Skeleton className="h-44 w-full rounded-xl" />
          </div>
        </div>
      ) : error ? (
        <Alert status="danger" className="p-6 rounded-xl">
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Title className="text-base font-medium">无法加载学习概览</Alert.Title>
            <Alert.Description className="text-sm">{error}</Alert.Description>
            <div>
              <Button
                variant="primary"
                size="md"
                onPress={() => void loadHome()}
                className="h-12 px-6 text-sm font-medium"
              >
                <RefreshCw className="size-4" aria-hidden="true" />
                <span>重新加载</span>
              </Button>
            </div>
          </Alert.Content>
        </Alert>
      ) : data ? (
        <div className="flex flex-col gap-6 md:gap-8">
          {/* Prominent Review Pool card */}
          <section aria-label="遗忘池">
            <Link
              to="/review"
              className="block rounded-xl studio-motion hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
            >
              <Card
                variant="default"
                className={`border rounded-xl p-6 ${
                  data.reviewPool.reviewDueTotal > 0
                    ? "border-[var(--accent)] bg-[var(--surface)]"
                    : "border-[var(--border)] bg-[var(--surface)]"
                }`}
              >
                <Card.Content className="p-0 flex flex-col xs:flex-row xs:items-center justify-between gap-4">
                  <div className="flex flex-col gap-2 min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-base md:text-2xl font-medium m-0 text-[var(--foreground)]">
                        遗忘池
                      </h2>
                      {data.reviewPool.reviewDueTotal > 0 ? (
                        <Chip size="sm" color="accent" variant="soft">
                          <Chip.Label className="text-xs font-normal">今日待复习</Chip.Label>
                        </Chip>
                      ) : null}
                    </div>

                    {data.reviewPool.reviewDueTotal > 0 ? (
                      <div className="flex items-baseline gap-2">
                        <span className="text-[32px] font-medium font-mono tabular-nums leading-none text-[var(--accent)]">
                          {data.reviewPool.todayReviews.length}
                        </span>
                        <span className="text-sm text-[var(--muted)]">
                          项待复习
                          {data.reviewPool.deferredReviewsCount > 0
                            ? ` · 顺延 ${data.reviewPool.deferredReviewsCount} 项`
                            : ""}
                        </span>
                      </div>
                    ) : data.reviewPool.nextUpcoming ? (
                      <p className="text-base font-mono tabular-nums text-[var(--muted)] m-0">
                        {formatShortDate(data.reviewPool.nextUpcoming.date)} ·{" "}
                        {data.reviewPool.nextUpcoming.count} 项
                      </p>
                    ) : (
                      <p className="text-sm text-[var(--muted)] m-0">暂无待复习项目</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-sm font-medium text-[var(--accent)] shrink-0">
                    <span>
                      {data.reviewPool.reviewDueTotal > 0 ? "开始复习" : "查看详情"}
                    </span>
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </div>
                </Card.Content>
              </Card>
            </Link>
          </section>

          {/* Active learning roadmaps */}
          <section aria-label="学习主题" className="flex flex-col gap-4">
            {data.roadmaps.length === 0 ? (
              <Card variant="default" className="border border-[var(--border)] rounded-xl p-8">
                <Card.Content className="p-0">
                  <EmptyState className="flex flex-col items-center gap-4 text-center">
                    <p className="text-base font-medium text-[var(--foreground)] m-0">
                      当前没有进行中的学习主题
                    </p>
                    <Button
                      variant="secondary"
                      size="md"
                      onPress={() => void loadHome()}
                      className="h-12 px-6 text-sm font-medium"
                    >
                      刷新列表
                    </Button>
                  </EmptyState>
                </Card.Content>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {data.roadmaps.map((topic) => {
                  const pct =
                    topic.totalActive > 0
                      ? Math.round((topic.targetMet / topic.totalActive) * 100)
                      : 0;
                  const nextNode = topic.recommendedNext[0] ?? null;

                  return (
                    <Link
                      key={topic.slug}
                      to={`/roadmap/${encodeURIComponent(topic.slug)}`}
                      className="block rounded-xl studio-motion hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
                    >
                      <Card
                        variant="default"
                        className="h-full border border-[var(--border)] bg-[var(--surface)] rounded-xl p-6 flex flex-col justify-between gap-6"
                      >
                        <Card.Header className="p-0 flex flex-row items-start justify-between gap-4">
                          <Card.Title className="text-base md:text-2xl font-medium text-[var(--foreground)] m-0">
                            {topic.title}
                          </Card.Title>
                          <span className="font-mono text-sm tabular-nums text-[var(--muted)] shrink-0">
                            {topic.targetMet}/{topic.totalActive}
                          </span>
                        </Card.Header>

                        <Card.Content className="p-0 flex flex-col gap-4">
                          <ProgressBar
                            value={pct}
                            aria-label={`${topic.title}进度 ${topic.targetMet}/${topic.totalActive}`}
                            color="accent"
                            size="sm"
                          >
                            <ProgressBar.Track className="h-2 rounded-full bg-[var(--surface-tertiary)] overflow-hidden">
                              <ProgressBar.Fill className="h-full bg-[var(--accent)]" />
                            </ProgressBar.Track>
                          </ProgressBar>

                          <div className="flex items-center justify-between gap-2 pt-2">
                            {nextNode ? (
                              <div className="flex items-center gap-2 min-w-0">
                                <Chip size="sm" color="accent" variant="soft">
                                  <Chip.Label className="font-mono text-xs font-normal">
                                    {nextNode.code}
                                  </Chip.Label>
                                </Chip>
                                <span className="text-sm text-[var(--foreground)] truncate">
                                  {nextNode.title}
                                </span>
                              </div>
                            ) : (
                              <span className="text-sm text-[var(--muted)]">
                                全部主线节点已完成
                              </span>
                            )}
                            <ArrowRight
                              className="size-4 shrink-0 text-[var(--muted)]"
                              aria-hidden="true"
                            />
                          </div>
                        </Card.Content>
                      </Card>
                    </Link>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : null}
    </AppShell>
  );
}
