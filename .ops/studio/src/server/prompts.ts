import path from 'node:path';
import type {
  BoardState,
  CardWidgetData,
  InteractiveWebWidgetData,
  Widget,
} from 'open-board/core';
import { PromptLoader, resolvePackagePromptsDir } from 'open-board/server';
import type {
  MasteryLevel,
  NodeNeighborSummary,
  QuizWidgetData,
  ReviewPoolObserveRequest,
  RoadmapNode,
  VaultIntentRequest,
} from '../shared/types.js';

export function masteryLevelLabel(level: MasteryLevel | 1 | 2 | 3): string {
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

export interface NodePromptContext {
  slug: string;
  topicTitle: string;
  node: RoadmapNode;
  parents: NodeNeighborSummary[];
  children: NodeNeighborSummary[];
  board: BoardState;
  noteMarkdown: string | null;
}

const DEFAULT_VAULT_PROMPTS_DIR = resolvePackagePromptsDir(import.meta.url, 'teaching-rules.md');
const defaultVaultPromptLoader = new PromptLoader({ defaultDir: DEFAULT_VAULT_PROMPTS_DIR });

export function createVaultPromptLoader(options?: {
  dataDir?: string;
  promptsDir?: string;
}): PromptLoader {
  const envDir = process.env.VAULT_STUDIO_PROMPTS_DIR?.trim() || null;
  const overrideDirs = [
    options?.promptsDir ?? envDir,
    options?.dataDir ? path.join(options.dataDir, 'prompts', 'vault') : null,
  ];
  return new PromptLoader({
    defaultDir: DEFAULT_VAULT_PROMPTS_DIR,
    overrideDirs,
  });
}

function isCardWidget(w: Widget): w is Widget & { data: CardWidgetData } {
  return w.type === 'card' || w.type === 'knowledge-card';
}

function formatBoardBrief(board: BoardState): string {
  const activeWidgets = board.widgets.filter((w) => !w.collapsed);
  if (activeWidgets.length === 0) return '当前白板为空。';
  return activeWidgets
    .map((w) => {
      let extra = '';
      if (w.type === 'sketch' || w.type === 'ink-group') {
        const data = w.data as { strokes?: unknown[]; revision?: number };
        extra = `（手绘笔迹数=${data.strokes?.length ?? 0}, revision=${data.revision ?? 0}）`;
      } else if (isCardWidget(w)) {
        const statusText = w.data.masteryStatus ? `, 理解状态=${w.data.masteryStatus}` : '';
        extra = `（类型=${w.data.variant}${statusText}）`;
      } else if (w.type === 'interactive-web') {
        const data = w.data as InteractiveWebWidgetData;
        const statusText = data.masteryStatus ? `理解状态=${data.masteryStatus}, ` : '';
        extra = data.telemetry
          ? `（${statusText}最新实验状态=${JSON.stringify(data.telemetry).slice(0, 200)}）`
          : `（${statusText}尚未交互）`;
      } else if (w.type === 'quiz') {
        const data = w.data as unknown as QuizWidgetData;
        extra = `（目标=${masteryLevelLabel(data.targetLevel)}, 状态=${data.status}, 题数=${data.questions?.length ?? 0}）`;
      }
      return `- [${w.id}] ${w.type}「${w.title}」位置(${w.layout.x},${w.layout.y}) ${extra}`;
    })
    .join('\n');
}

function formatNodeHeader(ctx: NodePromptContext): string {
  const { topicTitle, node, parents, children } = ctx;
  const learnedParents = parents
    .filter((p) => p.level >= 1 || p.derivedState === 'waived')
    .map((p) => `${p.code} ${p.title}（${masteryLevelLabel(p.level)}）`);
  const criteriaLines = [1, 2, 3]
    .map((lv) => {
      const text = node.exitCriteria[String(lv)];
      return text ? `- ${masteryLevelLabel(lv as 1 | 2 | 3)}：${text}` : null;
    })
    .filter(Boolean)
    .join('\n');

  return [
    `【当前学习节点】${topicTitle} / ${node.code} · ${node.title}`,
    `【当前白板 boardId】${ctx.board.boardId}`,
    `【核心摘要】${node.summary}`,
    `【当前掌握度】${masteryLevelLabel(node.level)}`,
    learnedParents.length > 0
      ? `【已掌握前置节点（可用于类比讲解）】${learnedParents.join('、')}`
      : '【前置节点】无或尚未学习',
    children.length > 0
      ? `【后续将解锁节点】${children.map((c) => `${c.code} ${c.title}`).join('、')}`
      : '',
    criteriaLines ? `【掌握标准】\n${criteriaLines}` : '',
    `【当前白板组件】\n${formatBoardBrief(ctx.board)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Concise Vault learning context + rubric prompt rendered from `prompts/system.md`
 * whenever any turn runs on a `vault:<slug>/<nodeId>` board.
 */
export function buildVaultSystemContextPrompt(
  ctx: NodePromptContext,
  loader: PromptLoader = defaultVaultPromptLoader,
): string {
  const { topicTitle, node, parents, children } = ctx;
  const learnedParents = parents
    .filter((p) => p.level >= 1 || p.derivedState === 'waived')
    .map((p) => `${p.code} ${p.title}（${masteryLevelLabel(p.level)}）`);
  const criteriaLines = [1, 2, 3]
    .map((lv) => {
      const text = node.exitCriteria[String(lv)];
      return text ? `- ${masteryLevelLabel(lv as 1 | 2 | 3)}：${text}` : null;
    })
    .filter(Boolean)
    .join('\n');

  return loader.render('system.md', {
    topicTitle,
    nodeCode: node.code,
    nodeTitle: node.title,
    currentLevelLabel: masteryLevelLabel(node.level),
    summaryLine: node.summary ? `- 节点摘要：${node.summary}` : '',
    learnedParentsLine:
      learnedParents.length > 0 ? `- 已掌握前置：${learnedParents.join('、')}` : '',
    childrenLine:
      children.length > 0
        ? `- 后续节点：${children.map((c) => `${c.code} ${c.title}`).join('、')}`
        : '',
    criteriaBlock: criteriaLines ? `- 掌握标准：\n${criteriaLines}` : '',
  });
}

export function buildVaultIntentPrompt(
  ctx: NodePromptContext,
  req: VaultIntentRequest,
  loader: PromptLoader = defaultVaultPromptLoader,
): string {
  const nodeHeader = formatNodeHeader(ctx);
  const teachingRules = loader.load('teaching-rules.md').trim();

  switch (req.intent) {
    case 'enter_node': {
      return loader.render('enter-node.md', {
        nodeHeader,
        teachingRules,
      });
    }

    case 'start_test': {
      const targetLevel = req.targetLevel ?? (ctx.node.level >= 2 ? 3 : 2);
      const targetLabel = masteryLevelLabel(targetLevel);
      const criteria = ctx.node.exitCriteria[String(targetLevel)] ?? ctx.node.summary;
      return loader.render('start-test.md', {
        nodeHeader,
        teachingRules,
        targetLabel,
        criteria,
      });
    }

    case 'challenge_advanced': {
      const criteria = ctx.node.exitCriteria['3'] ?? ctx.node.summary;
      return loader.render('challenge-advanced.md', {
        nodeHeader,
        teachingRules,
        criteria,
      });
    }

    case 'generate_widget': {
      const focusInstruction = req.widgetPrompt
        ? `用户希望交互组件聚焦：${req.widgetPrompt}`
        : '请为本节点最容易混淆或最适合动手体验的核心机制，设计一个直观、干净、响应式的交互实验组件。';
      return loader.render('generate-widget.md', {
        nodeHeader,
        teachingRules,
        focusInstruction,
      });
    }

    case 'clarify_widget': {
      const targetId = req.widgetId ?? '';
      const target = ctx.board.widgets.find((w) => w.id === targetId);
      const existingClarifyCount =
        target && (isCardWidget(target) || target.type === 'interactive-web')
          ? ((target.data as { clarifyCount?: number }).clarifyCount ?? 0)
          : 0;
      const attempt = Math.max(1, req.clarifyAttempt ?? existingClarifyCount + 1);
      const targetTitle = target?.title ?? targetId;
      const targetDetail = !target
        ? '（原组件未找到，请结合当前节点核心概念重新讲解）'
        : isCardWidget(target)
          ? `类型：知识卡（${target.data.variant}）\n原内容：\n${target.data.markdown}`
          : target.type === 'interactive-web'
            ? `类型：交互实验组件\n说明：${(target.data as InteractiveWebWidgetData).description ?? '无'}\n最新实验状态：${JSON.stringify((target.data as InteractiveWebWidgetData).telemetry ?? null)}`
            : `类型：${target.type}`;

      const templateName = attempt === 1 ? 'clarify-widget-first.md' : 'clarify-widget-split.md';
      return loader.render(templateName, {
        nodeHeader,
        teachingRules,
        targetId,
        targetTitle,
        targetDetail,
        attempt,
      });
    }

    case 'pen_idle_observe': {
      const sketchId = req.sketchWidgetId ?? 'w-sketch-main';
      return loader.render('pen-observe.md', {
        nodeHeader,
        sketchId,
      });
    }

    case 'review_item': {
      return loader.render('review-item.md', {
        nodeHeader,
        teachingRules,
        targetInfo: req.reviewTarget ? `复习目标：${req.reviewTarget}\n` : '',
        userExtraBlock: req.text?.trim() ? `【学习者补充】\n${req.text.trim()}` : '',
      });
    }

    case 'chat':
    default: {
      const quizSubmissionBlock =
        req.quizWidgetId && req.quizAnswers && Object.keys(req.quizAnswers).length > 0
          ? [
              `【学习者提交了测试卡片（${req.quizWidgetId}）的作答】`,
              ...Object.entries(req.quizAnswers).map(([qid, ans]) => `- 题 ${qid}：${ans}`),
              '',
              '请严格对照掌握标准逐题点评：',
              '- 若有概念漏洞或计算偏差，先指出具体问题并引导纠偏补测（可结合 `board_upsert_card` 贴纠偏要点）。',
              '- 只有当学习者真正达到对应级别掌握标准时，才调用 `vault_propose_archive` 提交归档提案（含精炼复习笔记 Markdown、推荐级别、值得保留的演草白板 widgetId），等待用户点击确认。',
            ].join('\n')
          : '';

      const userMessageBlock = req.text?.trim()
        ? `【学习者消息】\n${req.text.trim()}`
        : req.audioBase64
          ? '【学习者发送了一段语音消息（见音频附件），请先理解语音内容再作回应。】'
          : req.imageBase64
            ? '【学习者附上了当前演草/截图，请结合图片回应。】'
            : '';

      return loader.render('chat.md', {
        nodeHeader,
        teachingRules,
        quizSubmissionBlock,
        userMessageBlock,
      });
    }
  }
}

export function buildReviewObservePrompt(
  req: ReviewPoolObserveRequest,
  noteExcerpt?: string,
  loader: PromptLoader = defaultVaultPromptLoader,
): string {
  const promptsBlock =
    req.prompts && req.prompts.length > 0
      ? `【自测提示】\n${req.prompts.map((p, i) => `${i + 1}. ${p}`).join('\n')}`
      : '';
  return loader.render('review-observe.md', {
    title: req.title,
    target: req.target,
    promptsBlock,
    noteExcerptBlock: noteExcerpt
      ? `【参考笔记摘录（仅用于你核对，勿直接照抄给用户）】\n${noteExcerpt}`
      : '',
    userTextBlock: req.text?.trim() ? `【用户回忆作答】\n${req.text.trim()}` : '',
    imageNotice: req.imageBase64
      ? '【用户附上了演草白板手写回忆截图，请认真辨认图中的推导与文字。】'
      : '',
  });
}

export { buildVaultIntentPrompt as buildIntentPrompt };
