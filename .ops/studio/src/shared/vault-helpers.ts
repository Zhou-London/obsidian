import type {
  CardWidget,
  InkGroupWidget,
  InteractiveWebWidget,
  MasteryLevel,
  NoteWidget,
  QuizWidget,
  SketchWidget,
  Widget,
} from './types.js';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
export const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function getMasteryLevelLabel(level: MasteryLevel | 1 | 2 | 3): string {
  switch (level) {
    case 1:
      return '了解';
    case 2:
      return '基础知识';
    case 3:
      return '进阶';
    default:
      return '未开始';
  }
}

export function isBlankNoteScaffold(markdown?: string | null): boolean {
  const trimmed = markdown?.trim() ?? '';
  if (!trimmed) return true;
  return (
    trimmed.includes('## 核心概念卡片') &&
    trimmed.includes('## 验收记录') &&
    trimmed.includes('- 待验收。') &&
    trimmed.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#')).length <= 3
  );
}

export function isCardWidget(widget: Widget): widget is CardWidget {
  return widget.type === 'card' || widget.type === 'knowledge-card';
}

export function isInteractiveWebWidget(widget: Widget): widget is InteractiveWebWidget {
  return widget.type === 'interactive-web';
}

export function isDrawingWidget(widget: Widget): widget is InkGroupWidget | SketchWidget {
  return (
    (widget.type === 'ink-group' || widget.type === 'sketch') &&
    typeof widget.data === 'object' &&
    widget.data !== null &&
    Array.isArray((widget.data as { strokes?: unknown }).strokes)
  );
}

export function isQuizWidget(widget: Widget): widget is QuizWidget {
  return widget.type === 'quiz';
}

export function isNoteWidget(widget: Widget): widget is NoteWidget {
  return widget.type === 'note';
}

export function nextZIndex(widgets: Widget[]): number {
  return widgets.reduce((max, widget) => Math.max(max, widget.layout.z ?? 0), 0) + 1;
}
