import { EmptyState } from "@heroui/react";
import type { NoteWidget as NoteWidgetType } from "@shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";

interface NoteWidgetProps {
  widget: NoteWidgetType;
  slug: string;
}

export function NoteWidget({ widget, slug }: NoteWidgetProps) {
  const content = widget.data.markdown?.trim() ?? "";

  if (!content) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center p-6">
        <EmptyState className="text-center flex flex-col items-center gap-2">
          <p className="text-sm font-medium text-[var(--foreground)] m-0">暂无笔记内容</p>
          <p className="text-xs text-[var(--muted)] m-0">
            完成本节测试后将自动沉淀精炼笔记与草图。
          </p>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-6 select-text">
      <RichMarkdown markdown={content} slug={slug} />
    </div>
  );
}
