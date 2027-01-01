import type { NodeDerivedState, NoteSrsStatus, ReviewQuality } from "../shared/types";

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

export function getNoteSrsStatusLabel(status: NoteSrsStatus): string {
  switch (status) {
    case "due":
      return "待复习";
    case "active":
      return "记忆中";
    case "paused":
      return "已暂停";
    case "none":
      return "未纳管";
  }
}

export function getNoteSrsStatusChipColor(
  status: NoteSrsStatus,
): "default" | "accent" | "success" | "warning" | "danger" {
  switch (status) {
    case "due":
      return "accent";
    case "active":
      return "success";
    case "paused":
      return "warning";
    case "none":
      return "default";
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
