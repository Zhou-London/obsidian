import type {
  MasteryLevel,
  NodeDerivedState,
  ObserveState,
  ReviewQuality,
  WidgetType,
} from "@shared/types";

export function getLevelLabel(level: MasteryLevel | 1 | 2 | 3): string {
  switch (level) {
    case 1:
      return "了解";
    case 2:
      return "基础知识";
    case 3:
      return "进阶";
    default:
      return "未开始";
  }
}

export function getNodeStateLabel(state: NodeDerivedState): string {
  switch (state) {
    case "locked":
      return "未解锁";
    case "ready":
      return "可学习";
    case "familiar":
      return "了解";
    case "proficient":
      return "基础知识";
    case "mastered":
      return "进阶";
    case "waived":
      return "已跳过基础";
    case "pruned":
      return "已跳过";
  }
}

export function getNodeStateChipColor(
  state: NodeDerivedState,
): "default" | "accent" | "success" | "warning" | "danger" {
  switch (state) {
    case "mastered":
    case "proficient":
    case "waived":
      return "success";
    case "ready":
      return "accent";
    case "familiar":
      return "warning";
    case "locked":
    case "pruned":
    default:
      return "default";
  }
}

export function getReviewQualityLabel(quality: ReviewQuality): string {
  switch (quality) {
    case "solid":
      return "稳固";
    case "shaky":
      return "模糊";
    case "forgotten":
      return "忘了";
  }
}

export function getWidgetTypeLabel(type: WidgetType): string {
  switch (type) {
    case "ai-chat":
      return "教练对话";
    case "sketch":
      return "草稿纸";
    case "ink-group":
      return "手绘笔记";
    case "knowledge-card":
      return "知识卡";
    case "interactive-web":
      return "交互实验";
    case "quiz":
      return "测试";
    case "note":
      return "笔记";
  }
}

export function getObserveStateLabel(state: ObserveState): string {
  switch (state) {
    case "watching":
      return "观察中";
    case "seen":
      return "已看";
    case "annotated":
      return "已批注";
    case "idle":
    default:
      return "";
  }
}

export function formatShortDate(isoDate: string | null | undefined): string {
  if (!isoDate) return "";
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return `${match[2]}-${match[3]}`;
  }
  return isoDate.slice(0, 10);
}
