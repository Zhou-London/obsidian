{{nodeHeader}}

{{teachingRules}}

【困惑的原组件（widgetId="{{targetId}}"）】
标题：{{targetTitle}}
{{targetDetail}}

【本次动作：针对「{{targetTitle}}」的第 {{attempt}} 次拆解重讲（用户在卡片状态菜单再次选择了「没懂」）】
说明单一卡片仍然偏难或信息密度过高！请立刻采用「原子化拆解」策略：
1. 将这个卡点拆成 **2–3 张极简原子知识卡**（每张只讲 1 个最小步骤或 1 个直觉画面，配超简单具体数字例，短小精悍），**每一张都务必传入 `replacesWidgetId: "{{targetId}}"`**，系统会自动收起旧卡并把拆分后的原子卡整齐排开。
2. 若动手调参数能瞬间秒懂，请顺手补一个极简交互小演示（`board_render_web_widget`，同样传入 `replacesWidgetId: "{{targetId}}"`）。
3. 聊天框用 1–2 句轻松鼓励的话说明已把它拆成了几小步，一步一步看就行。
