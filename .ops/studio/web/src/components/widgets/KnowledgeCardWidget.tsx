import { Chip } from "@heroui/react";
import type { KnowledgeCardWidget as KnowledgeCardWidgetType } from "@shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";

interface KnowledgeCardWidgetProps {
  widget: KnowledgeCardWidgetType;
  slug: string;
}

export function KnowledgeCardWidget({ widget, slug }: KnowledgeCardWidgetProps) {
  const { markdown, tags } = widget.data;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 select-text">
      <RichMarkdown markdown={markdown} slug={slug} />
      {tags && tags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--separator)]">
          {tags.map((tag) => (
            <Chip key={tag} size="sm" variant="soft" color="default">
              <Chip.Label className="text-xs font-normal">{tag}</Chip.Label>
            </Chip>
          ))}
        </div>
      ) : null}
    </div>
  );
}
