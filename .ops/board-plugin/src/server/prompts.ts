import type {
  BoardState,
  CardWidgetData,
  InteractiveWebWidgetData,
  Widget,
} from '@open-board/core';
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

const TERMINOLOGY_GUARD = [
  '【语言与教学规范】',
  '1. 全程使用自然、温和、清晰的中文对话，禁止在面向用户的回复中出现内部术语（请用「测试」替代“验收”，用「了解 / 基础知识 / 进阶」替代“L1/L2/L3”，用「稳固 / 模糊 / 忘了」替代“solid/shaky/forgotten”）。',
  '2. 坚持「白板优先（Board-First）」教学法：把结构化概念、公式、对比表、案例拆解放到白板组件中（调用 `board_upsert_card` / `board_render_web_widget` / `board_get_state` / `vault_push_quiz` / `vault_propose_archive`），聊天窗口只做简洁引导和对话，不要在聊天框刷长篇大论。学习者可以直接在无限白板任意空白处用 Apple Pencil / 画笔随手演草，无需新建单独草稿箱。',
  '3. 全站所有文本组件（AI 聊天、知识卡、测试题、节点笔记、遗忘池点评）均已完整支持 Markdown 与 LaTeX 数学公式（行内 `$...$` 与块级 `$$...$$`），请规范使用 Markdown 排版要点/表格，并用 `$...$` / `$$...$$` 书写公式。',
  '4. 若调用 `board_render_web_widget` 生成交互组件：必须输出 100% 自包含单文件 HTML（所有 CSS/JS 内联，禁止任何外部 CDN/字体/图片外链）。工作台会自动往页面注入 HeroUI v3 默认亮/暗主题 CSS 变量（`--background`、`--surface`、`--surface-secondary`、`--foreground`、`--muted`、`--border`、`--separator`、`--accent`、`--accent-foreground`、`--accent-soft`、`--success`、`--warning`、`--danger`）并在切换主题时自动更新 `html[data-theme="light|dark"]`；请直接复用这些 CSS 变量配色（严禁写死刺眼的纯白背景 `#fff` 或不协调的硬编码色值），保证亮色与深色模式都自然融入工作台；同时采用移动优先（Mobile-First）响应式布局：设置 `*, *::before, *::after { box-sizing: border-box; }` 与 `html, body { max-width: 100%; overflow-x: hidden; background: var(--surface); color: var(--foreground); }`，在窄屏 `@media (max-width: 560px)` 下将所有多列网格/横向容器自动堆叠为单列（子元素 `min-width: 0; width: 100%;`），确保在 `320px` 宽度下零横向溢出且按钮滑块易点按；并在用户交互时通过 `window.parent.postMessage({ type: "studio:telemetry", state: {...} }, "*")` 回传实验状态。',
  '5. 绝不放水：绝不能因为用户说“懂了”就通过测试或提交归档提案，必须先拿到真实作答并逐条核对掌握标准。',
  '6. 严禁直接手工修改 `roadmap.yaml`、`items.yaml`、`00-Dashboard.md`、`00-路线图总览.md`；测试通过后请调用 `vault_propose_archive` 交由用户确认归档。',
].join('\n');

/**
 * Concise Vault learning context + rubric prompt returned by the Open Board `promptHook`
 * whenever any turn runs on a `vault:<slug>/<nodeId>` board.
 */
export function buildVaultSystemContextPrompt(ctx: NodePromptContext): string {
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
    '【Vault 学习模式上下文】',
    `- 当前节点：${topicTitle} / ${node.code} · ${node.title}（当前掌握度：${masteryLevelLabel(node.level)}）`,
    node.summary ? `- 节点摘要：${node.summary}` : '',
    learnedParents.length > 0 ? `- 已掌握前置：${learnedParents.join('、')}` : '',
    children.length > 0
      ? `- 后续节点：${children.map((c) => `${c.code} ${c.title}`).join('、')}`
      : '',
    criteriaLines ? `- 掌握标准：\n${criteriaLines}` : '',
    '- Vault 专属工具：`vault_push_quiz`（推送交互测试卡片）、`vault_propose_archive`（核对真实作答达标后提交归档提案，交由用户确认写笔记并点亮节点）；常规卡片与实验请用 `board_upsert_card` / `board_render_web_widget` / `board_get_state`。',
    '- 教学铁律：全程使用温和清晰的中文（用「测试 / 了解 / 基础知识 / 进阶 / 稳固 / 模糊 / 忘了」替代内部术语），绝不放水，严禁直接手改 `roadmap.yaml` / `00-Dashboard.md`。',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildVaultIntentPrompt(ctx: NodePromptContext, req: VaultIntentRequest): string {
  const header = formatNodeHeader(ctx);

  switch (req.intent) {
    case 'enter_node': {
      return [
        header,
        '',
        TERMINOLOGY_GUARD,
        '',
        '【本次动作：首次进入节点开讲】',
        '1. 先调用 `board_upsert_card` 在白板上放置 1–2 张结构清晰的核心概念卡（`variant: "concept"`，包含直觉定义、核心机制、常见误区对比，支持 Markdown 和数学公式），仅用已掌握前置节点作类比。',
        '2. 若本节点非常适合直观实验/计算演练（如订单执行滑点模拟、仓位计算器、K线形态交互、收益率曲线等），请顺手调用 `board_render_web_widget` 放一个轻巧精致的交互实验组件。',
        '3. 最后在聊天框用 2–4 句自然的话向学习者打招呼，点出白板上放好的内容，告诉他每张教学卡片右上角的状态图标都可以选择「懂了」或「没懂」，也可以直接在白板空白处随手画图演草，全部理解后即可开始测试。',
      ].join('\n');
    }

    case 'start_test': {
      const targetLevel = req.targetLevel ?? (ctx.node.level >= 2 ? 3 : 2);
      const targetLabel = masteryLevelLabel(targetLevel);
      const criteria = ctx.node.exitCriteria[String(targetLevel)] ?? ctx.node.summary;
      return [
        header,
        '',
        TERMINOLOGY_GUARD,
        '',
        `【本次动作：开始「${targetLabel}」测试】`,
        `考核目标：${criteria}`,
        `1. 请调用 \`vault_push_quiz\` 推送一套 2–3 题的高质量「${targetLabel}」测试题（覆盖真实情景判断、计算或推导，避免死记硬背）。`,
        '2. 聊天框仅发 1–2 句简短鼓励语，提醒用户可以直接填写测试卡片、在白板空白处手写推导，或者直接语音/打字作答。',
        '3. 此时尚未收到用户作答，绝对禁止调用 `vault_propose_archive`。',
      ].join('\n');
    }

    case 'challenge_advanced': {
      const criteria = ctx.node.exitCriteria['3'] ?? ctx.node.summary;
      return [
        header,
        '',
        TERMINOLOGY_GUARD,
        '',
        '【本次动作：挑战「进阶」测试】',
        `进阶目标：${criteria}`,
        '1. 请调用 `vault_push_quiz`（`targetLevel: 3`）推送 2 道深度边界/反例/失效场景或迁移应用题。',
        '2. 在聊天框简短说明本次进阶挑战的考察重点，引导用户作答。',
      ].join('\n');
    }

    case 'generate_widget': {
      return [
        header,
        '',
        TERMINOLOGY_GUARD,
        '',
        '【本次动作：为当前节点生成一个交互式实验组件】',
        req.widgetPrompt
          ? `用户希望交互组件聚焦：${req.widgetPrompt}`
          : '请为本节点最容易混淆或最适合动手体验的核心机制，设计一个直观、干净、响应式的交互实验组件。',
        '1. 调用 `board_render_web_widget` 渲染并放置到白板上（纯内联 HTML/CSS/JS，零外链，移动优先响应式：`@media (max-width: 560px)` 堆叠单列、`box-sizing: border-box`、`320px` 零横向溢出，交互时 postMessage 回传 `studio:telemetry`）。',
        '2. 在聊天框用 1–2 句话告诉学习者这个小实验可以怎么玩。',
      ].join('\n');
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

      const strategyLines =
        attempt === 1
          ? [
              `【本次动作：针对「${targetTitle}」的第 1 次通俗重讲（用户在卡片状态菜单选择了「没懂」）】`,
              '1. 换一个更贴近日常生活的类比与一步步直觉推导（避免堆砌术语，先给具体小数字例子再给结论），仅借助已掌握前置节点作类比。',
              `2. 调用 \`board_upsert_card\`（或若原组件为交互实验，也可生成更直观简单的 \`board_render_web_widget\`），**务必传入 \`replacesWidgetId: "${targetId}"\`**，让旧卡片自动收起并替换为这张更易懂的新卡。`,
              '3. 聊天框只发 1–2 句温和提示，告诉学习者已经把那张卡片换成更直观的讲法了，看看现在是否清楚。',
            ]
          : [
              `【本次动作：针对「${targetTitle}」的第 ${attempt} 次拆解重讲（用户在卡片状态菜单再次选择了「没懂」）】`,
              '说明单一卡片仍然偏难或信息密度过高！请立刻采用「原子化拆解」策略：',
              `1. 将这个卡点拆成 **2–3 张极简原子知识卡**（每张只讲 1 个最小步骤或 1 个直觉画面，配超简单具体数字例，短小精悍），**每一张都务必传入 \`replacesWidgetId: "${targetId}"\`**，系统会自动收起旧卡并把拆分后的原子卡整齐排开。`,
              `2. 若动手调参数能瞬间秒懂，请顺手补一个极简交互小演示（\`board_render_web_widget\`，同样传入 \`replacesWidgetId: "${targetId}"\`）。`,
              '3. 聊天框用 1–2 句轻松鼓励的话说明已把它拆成了几小步，一步一步看就行。',
            ];

      return [
        header,
        '',
        TERMINOLOGY_GUARD,
        '',
        `【困惑的原组件（widgetId="${targetId}"）】\n标题：${targetTitle}\n${targetDetail}`,
        '',
        ...strategyLines,
      ].join('\n');
    }

    case 'pen_idle_observe': {
      const sketchId = req.sketchWidgetId ?? 'w-sketch-main';
      return [
        header,
        '',
        '【本次动作：停笔静默看图（后台观察模式）】',
        `你正在安静查看学习者在白板手绘区域（widgetId="${sketchId}"）刚刚画下的内容（见附图）。`,
        '严格规则（防止打扰思考）：',
        '1. 如果草图方向正确、正在推演中、内容还明显未写完、或只是随手涂鸦 → 不要调用任何工具，直接只输出精确标记：`[SILENT_OK]`（不要多余文字）。',
        `2. 只有在发现**明确的概念/计算错误**，或者学习者明显写下了问号 \`?\` / 圈出卡点求助时 → 调用 \`board_upsert_card\`，设置 \`variant: "annotation"\`、\`anchorWidgetId: "${sketchId}"\`、标题简短（如「红笔提示」），正文用 1–3 句点拨思路（测试中不要直接给完整答案），然后输出精确标记：\`[[ANNOTATED]]\`。`,
        '3. 不要使用内部术语（不用 L1/L2/L3/验收）。',
      ].join('\n');
    }

    case 'review_item': {
      const targetInfo = req.reviewTarget ? `复习目标：${req.reviewTarget}\n` : '';
      return [
        header,
        '',
        TERMINOLOGY_GUARD,
        '',
        '【本次动作：节点主动回忆复习】',
        `${targetInfo}请围绕本节点核心掌握标准提出 1–2 个精炼的主动回忆自测问题（不要先剧透答案），鼓励学习者用自己的话、手绘推导或小例子复述；必要时可调用 \`board_get_state\` 查看白板已有笔记。`,
        req.text?.trim() ? `\n【学习者补充】\n${req.text.trim()}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }

    case 'chat':
    default: {
      const sections = [header, '', TERMINOLOGY_GUARD, ''];
      if (req.quizWidgetId && req.quizAnswers && Object.keys(req.quizAnswers).length > 0) {
        sections.push(
          `【学习者提交了测试卡片（${req.quizWidgetId}）的作答】`,
          ...Object.entries(req.quizAnswers).map(([qid, ans]) => `- 题 ${qid}：${ans}`),
          '',
          '请严格对照掌握标准逐题点评：',
          '- 若有概念漏洞或计算偏差，先指出具体问题并引导纠偏补测（可结合 `board_upsert_card` 贴纠偏要点）。',
          '- 只有当学习者真正达到对应级别掌握标准时，才调用 `vault_propose_archive` 提交归档提案（含精炼复习笔记 Markdown、推荐级别、值得保留的演草白板 widgetId），等待用户点击确认。',
        );
      }
      if (req.text?.trim()) {
        sections.push(`【学习者消息】\n${req.text.trim()}`);
      } else if (req.audioBase64) {
        sections.push('【学习者发送了一段语音消息（见音频附件），请先理解语音内容再作回应。】');
      } else if (req.imageBase64) {
        sections.push('【学习者附上了当前演草/截图，请结合图片回应。】');
      }
      return sections.join('\n');
    }
  }
}

export function buildReviewObservePrompt(
  req: ReviewPoolObserveRequest,
  noteExcerpt?: string,
): string {
  const promptsBlock =
    req.prompts && req.prompts.length > 0
      ? `【自测提示】\n${req.prompts.map((p, i) => `${i + 1}. ${p}`).join('\n')}`
      : '';
  return [
    `【遗忘池主动回忆复习】当前复习条目：${req.title}（${req.target}）`,
    promptsBlock,
    noteExcerpt ? `【参考笔记摘录（仅用于你核对，勿直接照抄给用户）】\n${noteExcerpt}` : '',
    req.text?.trim() ? `【用户回忆作答】\n${req.text.trim()}` : '',
    req.imageBase64 ? '【用户附上了演草白板手写回忆截图，请认真辨认图中的推导与文字。】' : '',
    '',
    '请用 3–5 句简洁自然的中文给出主动回忆点评：',
    '1. 肯定答对的核心要点；',
    '2. 指出遗漏或偏差（若有）；',
    '3. 最后给一个参考建议（如「整体很清晰，可点『稳固』」/「核心方向对但缺一处细节，建议点『模糊』」/「关键概念有混淆，建议点『忘了』」），由用户自己点按钮评分。',
    '禁止输出内部术语（不用 L1/L2/L3/solid/shaky/forgotten/验收）。',
  ]
    .filter(Boolean)
    .join('\n');
}

export { buildVaultIntentPrompt as buildIntentPrompt };
