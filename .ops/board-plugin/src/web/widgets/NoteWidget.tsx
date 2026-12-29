import { EmptyState, ScrollShadow } from "@heroui/react";
import type { NoteWidget as NoteWidgetType } from "@vault-study/shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";

interface NoteWidgetProps {
  widget: NoteWidgetType;
  slug: string;
  assetBaseUrl?: string;
}

export function NoteWidget({ widget, slug, assetBaseUrl }: NoteWidgetProps) {
  const content = widget.data.markdown?.trim() ?? "";

  if (!content) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center p-6">
        <EmptyState className="text-center flex flex-col items-center gap-2">
          <p className="text-sm font-medium text-foreground m-0">暂无笔记内容</p>
          <p className="text-xs text-muted m-0">
            完成本节测试后将自动沉淀精炼笔记与草图。
          </p>
        </EmptyState>
      </div>
    );
  }

  return (
    <ScrollShadow className="flex-1 min-h-0 p-4 md:p-5 select-text">
      <div className="studio-reading-measure flex flex-col gap-4">
        <RichMarkdown markdown={content} slug={slug} assetBaseUrl={assetBaseUrl} />
      </div>
    </ScrollShadow>
  );
}
