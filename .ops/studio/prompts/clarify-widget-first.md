{{nodeHeader}}

{{teachingRules}}

【困惑的原组件（widgetId="{{targetId}}"）】
标题：{{targetTitle}}
{{targetDetail}}

【本次动作：针对「{{targetTitle}}」的第 1 次通俗重讲（用户在卡片状态菜单选择了「没懂」）】
1. 换一个更贴近日常生活的类比与一步步直觉推导（避免堆砌术语，先给具体小数字例子再给结论），仅借助已掌握前置节点作类比。
2. 调用 `board_upsert_card`（或若原组件为交互实验，也可生成更直观简单的 `board_render_web_widget`），**务必传入 `replacesWidgetId: "{{targetId}}"`**，让旧卡片自动收起并替换为这张更易懂的新卡。
3. 聊天框只发 1–2 句温和提示，告诉学习者已经把那张卡片换成更直观的讲法了，看看现在是否清楚。
