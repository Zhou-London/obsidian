import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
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
import type { HomeSummaryResponse } from "@vault-study/shared/types";
import { AppShell } from "@/components/AppShell";
import { vaultApi } from "../api";
import { formatShortDate } from "../labels";

export function VaultHomePage() {
  const navigate = useNavigate();
  const [data, setData] = useState<HomeSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadHome = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await vaultApi.getHome();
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
    <AppShell title="Vault 学习" showNavSwitcher>
      {loading ? (
        <div className="flex flex-col gap-6" aria-busy="true" aria-label="正在加载学习进度">
          <Skeleton className="h-32 w-full rounded-3xl" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Skeleton className="h-44 w-full rounded-3xl" />
            <Skeleton className="h-44 w-full rounded-3xl" />
          </div>
        </div>
      ) : error ? (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Title>无法加载学习概览</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
            <div>
              <Button variant="primary" onPress={() => void loadHome()}>
                <RefreshCw className="size-4" aria-hidden="true" />
                <span>重新加载</span>
              </Button>
            </div>
          </Alert.Content>
        </Alert>
      ) : data ? (
        <div className="flex flex-col gap-6 md:gap-8">
          {/* Review Pool card */}
          <section aria-label="遗忘池">
            <Card
              variant="default"
              className={`p-6 ${data.reviewPool.reviewDueTotal > 0 ? "ring-1 ring-accent/30" : ""}`}
            >
              <Card.Content className="flex flex-col xs:flex-row xs:items-center justify-between gap-4">
                <div className="flex flex-col gap-2 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base md:text-2xl font-semibold m-0 text-foreground">
                      遗忘池
                    </h2>
                    {data.reviewPool.reviewDueTotal > 0 ? (
                      <Chip size="sm" color="accent" variant="soft">
                        <Chip.Label>今日待复习</Chip.Label>
                      </Chip>
                    ) : null}
                  </div>

                  {data.reviewPool.reviewDueTotal > 0 ? (
                    <div className="flex items-baseline gap-2">
                      <span className="text-3xl font-semibold font-mono tabular-nums leading-none text-accent">
                        {data.reviewPool.todayReviews.length}
                      </span>
                      <span className="text-sm text-muted">
                        项待复习
                        {data.reviewPool.deferredReviewsCount > 0
                          ? ` · 顺延 ${data.reviewPool.deferredReviewsCount} 项`
                          : ""}
                      </span>
                    </div>
                  ) : data.reviewPool.nextUpcoming ? (
                    <p className="text-base font-mono tabular-nums text-muted m-0">
                      {formatShortDate(data.reviewPool.nextUpcoming.date)} ·{" "}
                      {data.reviewPool.nextUpcoming.count} 项
                    </p>
                  ) : (
                    <p className="text-sm text-muted m-0">暂无待复习项目</p>
                  )}
                </div>

                <Button
                  variant={data.reviewPool.reviewDueTotal > 0 ? "primary" : "secondary"}
                  onPress={() => navigate("/vault/review")}
                  className="shrink-0 w-full xs:w-auto"
                >
                  <span>
                    {data.reviewPool.reviewDueTotal > 0 ? "开始复习" : "查看详情"}
                  </span>
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Button>
              </Card.Content>
            </Card>
          </section>

          {/* Active learning roadmaps */}
          <section aria-label="学习主题" className="flex flex-col gap-4">
            {data.roadmaps.length === 0 ? (
              <Card variant="default" className="p-8">
                <Card.Content>
                  <EmptyState className="flex flex-col items-center gap-4 text-center">
                    <p className="text-base font-medium text-foreground m-0">
                      当前没有进行中的学习主题
                    </p>
                    <Button variant="secondary" onPress={() => void loadHome()}>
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
                      to={`/vault/roadmap/${encodeURIComponent(topic.slug)}`}
                      className="block rounded-3xl studio-motion hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                    >
                      <Card
                        variant="default"
                        className="h-full p-6 justify-between gap-6"
                      >
                        <Card.Header className="flex-row items-start justify-between gap-4">
                          <Card.Title className="text-base md:text-2xl font-semibold text-foreground m-0 break-words min-w-0">
                            {topic.title}
                          </Card.Title>
                          <Chip size="sm" variant="soft" color="default" className="shrink-0">
                            <Chip.Label className="font-mono tabular-nums">
                              {topic.targetMet}/{topic.totalActive}
                            </Chip.Label>
                          </Chip>
                        </Card.Header>

                        <Card.Content className="gap-4">
                          <ProgressBar
                            value={pct}
                            aria-label={`${topic.title}进度 ${topic.targetMet}/${topic.totalActive}`}
                            color="accent"
                            size="sm"
                          >
                            <ProgressBar.Track>
                              <ProgressBar.Fill />
                            </ProgressBar.Track>
                          </ProgressBar>

                          <div className="flex items-center justify-between gap-2 pt-2">
                            {nextNode ? (
                              <div className="flex items-center gap-2 min-w-0">
                                <Chip size="sm" color="accent" variant="soft" className="shrink-0">
                                  <Chip.Label className="font-mono">
                                    {nextNode.code}
                                  </Chip.Label>
                                </Chip>
                                <span className="text-sm text-foreground truncate">
                                  {nextNode.title}
                                </span>
                              </div>
                            ) : (
                              <span className="text-sm text-muted">
                                全部主线节点已完成
                              </span>
                            )}
                            <ArrowRight
                              className="size-4 shrink-0 text-muted"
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
