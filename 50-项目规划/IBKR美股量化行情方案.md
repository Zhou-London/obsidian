---
tags:
  - 量化
  - 美股
  - IBKR
  - 项目规划
created: 2026-12-22
status: backlog
source: "IBKR Market Data 调研对话"
---

# IBKR 美股量化行情方案（100 只热门股）

> 状态：**待启动（以后再做）**

## 项目目标
为美股量化策略接入稳定、低成本的全市场实时行情（NBBO），同时覆盖约 **100 只热门美股**，支持实时 L1 报价及本地聚合 K 线（Bar）。

---

## 推荐订阅方案（Non-Professional 非专业个人）

### 方案 A：标准起步（$4.50 / 月）
在 IBKR Client Portal → Settings → Market Data Subscriptions 勾选以下三个 **Level 1**：
- `NYSE (Network A/CTA)` — **$1.50 / 月**（纽交所股票）
- `NASDAQ (Network C/UTP)` — **$1.50 / 月**（纳斯达克股票）
- `NYSE American, BATS, ARCA, IEX & Regional (Network B)` — **$1.50 / 月**（美交所及 SPY/VXX 等主流 ETF；纯正股不含 ETF 时可省略）

### 方案 B：月佣金 ≥ $30 后的进阶替换（净费仍 $4.50 / 月）
- `US Securities Snapshot and Futures Value Bundle` — $10.00 / 月（**月佣金 ≥ $30 免除**）
- `US Equity and Options Add-On Streaming Bundle` — **$4.50 / 月**
- 效果：同样花 $4.50/月，额外白嫖 **OPRA 美股期权 L1 + 美国四大期货（CME/CBOT/COMEX/NYMEX）L1**。

*(注：若后续顺带交易英股/伦交所 ETF，可额外加购 `LSE UK (L1)`，仅 £1.00 / 月。)*

---

## 为什么不能直接用 IBKR 免费 K 线？
- 免费美股实时流来自 **Cboe One + IEX**（非合并 Non-consolidated），成交量通常只有全市场真实成交量的 **10%–20%**，且高低点/上下影线与全市场 NBBO 有偏差，会导致 VWAP、量价因子和突破信号失真。
- 免费数据多为平台内授权（On-platform），通过 API 拉取实时或历史数据时通常会直接触发 **`Error 10089` / `162`**。

---

## 架构设计与关键避坑

1. **订阅 `reqMktData`（L1）本地合成 Bar，避免 `reqRealTimeBars`**
   - `reqRealTimeBars`（5 秒实时 Bar）受历史数据流控限制：**每 10 分钟最多新建 60 个请求**，无法一次性订阅 100 只股票。
   - `reqMktData` 支持每秒最多 50 个订阅请求，**2–3 秒即可订完 100 只**；在本地内存里按 5 秒 / 1 分钟聚合 Bar，同时还能拿到实时 Bid/Ask 盘口价。

2. **100 条并发额度卡在临界点，必须用 IB Gateway**
   - 默认每个账户只有 **100 条 Market Data Lines**，且 TWS 界面中的自选股、图表、持仓与 API **共享额度**。
   - 量化程序对接无界面的 **IB Gateway**（避免 TWS 占线），股票池建议控制在 **95 只左右**，给持仓与基准指数（如 SPY/QQQ）留出余量。

3. **后续扩容拐点**
   - 股票池 **≤ 100 只**：IBKR 这套 $4.50/月 性价比最高。
   - 股票池 **> 100 只**：IBKR 每买 1 个 Quote Booster（+100 条线）要 **$30 / 月**，超过 100 只时建议行情源改接专业 API（如 Polygon / Databento / Alpaca），IBKR 只负责下单执行。

---

## 启动前检查清单
- [ ] 确认账户为 **IBKR Pro**，且账户净资产保持 **≥ $500 USD**（或等值英镑，不含订阅费）
- [ ] 在 Client Portal 确认市场数据订户身份为 **Non-Professional**（避免被按专业订户收取 $95+/月）
- [ ] 选择**月初**开通订阅（IBKR 按自然月整月计费，不按天折算）
- [ ] 后台开启 API 市场数据访问权限，在 VPS 部署无头 **IB Gateway**
- [ ] 实现 `reqMktData` 订阅与本地 Bar 聚合模块，先在 Paper Account 联调（注意：Paper Account 共享月费订阅，但不要在模拟盘频繁调用 Snapshot，否则扣实盘额度）

---

## 关联笔记
- [[README]]
