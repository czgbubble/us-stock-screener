# 美股股东回报筛选器 (US Stock Screener)

基于 **GitHub Pages + GitHub Actions** 构建的纯静态全美股筛选器，默认筛选：

- **净利润率（Net Profit Margin）> 10%**
- **综合股息率（现金股息率 + 净回购注销率）> 3%**

在线访问：**https://czgbubble.github.io/us-stock-screener/**

## 核心指标与计算口径

1. **净利润率 (Net Profit Margin)**
   - 公式：`TTM 净利润 ÷ TTM 营业收入 × 100%`（无最新季报时回退至最近一期 10-K/20-F 年报）。
2. **现金股息率 (Cash Dividend Yield)**
   - 公式：`TTM 现金分红支出 ÷ 当前总市值 × 100%`。
3. **净回购注销率 — 股本净缩减口径（默认，严格扣除增发）**
   - 公式：`(上年同期稀释股本 − 最新稀释股本) ÷ 上年同期稀释股本 × 100%`
   - 为什么采用稀释股本同比变化？单纯看回购金额会包含“回购但不注销 / 重新用于股权激励（SBC）”以及被增发抵消的部分；只有当公司真正减少流通/稀释股本（回购注销超过所有增发与 SBC 稀释）时，该项才为正值。若发生净稀释，该项为负值并直接抵减现金股息率。
   - **天然拆股复权**：系统强制从**同一份 SEC 财报（相同 Accession Number）**中提取当期与上年同期稀释股本，天然避免拆股/合股导致的数据失真。
4. **现金流净回购口径（页面支持一键切换对照）**
   - 公式：`(股票回购现金支出 − 增发及期权行权融资流入) ÷ 当前总市值 × 100%`。
5. **综合股息率 (Total Shareholder Yield)**
   - 公式：`现金股息率 + 净回购注销率`。

## 数据来源与自动更新

- **财报数据**：SEC EDGAR 官方 XBRL `companyfacts.zip`（覆盖全美股 10-K / 10-Q / 20-F）。
- **行情与行业分类**：NASDAQ Screener API + Yahoo Finance。
- **自动更新**：通过 [`.github/workflows/update-data.yml`](.github/workflows/update-data.yml) 每个交易日收盘后自动运行，并将最新的 `docs/data/stocks.json` 提交发布到 GitHub Pages。

## 本地运行

```bash
# 1. 拉取全美股数据
pip install -r scripts/requirements.txt
python scripts/fetch_us_stocks.py --output docs/data/stocks.json

# 2. 启动本地静态预览
python3 -m http.server 8000 --directory docs
```
