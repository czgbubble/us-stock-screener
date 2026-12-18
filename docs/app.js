(() => {
  "use strict";

  const STATE = {
    allStocks: [],
    filtered: [],
    meta: null,
    mode: "sry", // "sry" (share reduction) | "cfby" (cash flow net buyback) | "dy" (dividend only)
    minNetMargin: 10,
    minTotalYield: 3,
    search: "",
    sector: "",
    minMarketCap: 0,
    noDilutionOnly: false,
    capOutlier: false,
    sortKey: "mc",
    sortDir: "desc",
    page: 1,
    pageSize: 50,
  };

  const SECTOR_ZH = {
    Technology: "科技 (Technology)",
    Financials: "金融 (Financials)",
    Healthcare: "医疗健康 (Healthcare)",
    "Consumer Discretionary": "可选消费 (Consumer Disc.)",
    "Consumer Staples": "必需消费 (Consumer Staples)",
    Energy: "能源 (Energy)",
    Industrials: "工业 (Industrials)",
    Utilities: "公用事业 (Utilities)",
    "Real Estate": "房地产 (Real Estate)",
    Materials: "基础材料 (Materials)",
    "Communication Services": "通信服务 (Comm. Services)",
    Other: "其他 (Other)",
  };

  const $ = (id) => document.getElementById(id);

  // Format helpers
  function fmtMoney(val, currency = "USD") {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const sign = val < 0 ? "-" : "";
    const abs = Math.abs(val);
    const prefix = currency === "USD" ? "$" : `${currency} `;
    if (abs >= 1e12) return `${sign}${prefix}${(abs / 1e12).toFixed(2)}T`;
    if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `${sign}${prefix}${(abs / 1e3).toFixed(0)}K`;
    return `${sign}${prefix}${abs.toFixed(0)}`;
  }

  function fmtShares(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const abs = Math.abs(val);
    const sign = val < 0 ? "-" : "";
    if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(3)}B 股`;
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M 股`;
    if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K 股`;
    return `${sign}${Math.round(abs).toLocaleString()} 股`;
  }

  function fmtPrice(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    return `$${val.toFixed(2)}`;
  }

  function fmtPct(val, withPlus = false) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const sign = withPlus && val > 0 ? "+" : "";
    return `${sign}${val.toFixed(2)}%`;
  }

  function median(arr) {
    const nums = arr.filter((v) => v !== null && v !== undefined && !Number.isNaN(v)).sort((a, b) => a - b);
    if (!nums.length) return null;
    const mid = Math.floor(nums.length / 2);
    return nums.length % 2 !== 0 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  }

  function escHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getActiveBuyback(stock) {
    if (STATE.mode === "sry") return stock.sry;
    if (STATE.mode === "cfby") return stock.cfby;
    return 0;
  }

  function getActiveTotalYield(stock) {
    if (STATE.mode === "sry") return stock.ty;
    if (STATE.mode === "cfby") return stock.ty_cf;
    return stock.dy;
  }

  function populateSectors() {
    const counts = new Map();
    for (const s of STATE.allStocks) {
      const sec = s.s || "Other";
      counts.set(sec, (counts.get(sec) || 0) + 1);
    }
    const select = $("select-sector");
    const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    select.innerHTML = `<option value="">全部行业 (${STATE.allStocks.length})</option>`;
    for (const [sec, cnt] of entries) {
      const opt = document.createElement("option");
      opt.value = sec;
      opt.textContent = `${SECTOR_ZH[sec] || sec} (${cnt})`;
      select.appendChild(opt);
    }
  }

  function applyFiltersAndSort() {
    const q = STATE.search.trim().toLowerCase();
    const minNM = STATE.minNetMargin;
    const minTY = STATE.minTotalYield;

    const filtered = [];
    for (const stock of STATE.allStocks) {
      const activeTY = getActiveTotalYield(stock);
      const activeBY = getActiveBuyback(stock);

      if (minNM !== null && (stock.nm === null || stock.nm === undefined || stock.nm <= minNM)) {
        continue;
      }
      if (minTY !== null && (activeTY === null || activeTY === undefined || activeTY <= minTY)) {
        continue;
      }
      if (STATE.sector && (stock.s || "Other") !== STATE.sector) {
        continue;
      }
      if (STATE.minMarketCap > 0 && (stock.mc || 0) < STATE.minMarketCap) {
        continue;
      }
      if (STATE.noDilutionOnly && STATE.mode !== "dy") {
        if (activeBY === null || activeBY === undefined || activeBY < 0) continue;
      }
      if (STATE.capOutlier && activeTY !== null && activeTY > 25) {
        continue;
      }
      if (q) {
        const hay = `${stock.t} ${stock.n} ${stock.i || ""}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      filtered.push(stock);
    }

    // Sort
    const key = STATE.sortKey;
    const dir = STATE.sortDir === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      let va, vb;
      if (key === "active_ty") {
        va = getActiveTotalYield(a);
        vb = getActiveTotalYield(b);
      } else if (key === "active_by") {
        va = getActiveBuyback(a);
        vb = getActiveBuyback(b);
      } else {
        va = a[key];
        vb = b[key];
      }

      if (typeof va === "string" || typeof vb === "string") {
        return String(va || "").localeCompare(String(vb || "")) * dir;
      }
      const na = va === null || va === undefined ? -Infinity : va;
      const nb = vb === null || vb === undefined ? -Infinity : vb;
      if (na === nb) return (b.mc || 0) - (a.mc || 0);
      return (na - nb) * dir;
    });

    STATE.filtered = filtered;
    const totalPages = Math.max(1, Math.ceil(filtered.length / STATE.pageSize));
    if (STATE.page > totalPages) STATE.page = 1;

    renderSummary();
    renderTable();
    renderPagination();
  }

  function renderSummary() {
    const total = STATE.allStocks.length;
    const matched = STATE.filtered.length;
    $("stat-matched").textContent = `${matched.toLocaleString()} / ${total.toLocaleString()}`;

    const medNM = median(STATE.filtered.map((s) => s.nm));
    const medTY = median(STATE.filtered.map((s) => getActiveTotalYield(s)));
    const medDY = median(STATE.filtered.map((s) => s.dy));
    const medBY = median(STATE.filtered.map((s) => getActiveBuyback(s)));

    $("stat-median-nm").textContent = fmtPct(medNM);
    $("stat-median-ty").textContent = fmtPct(medTY);
    $("stat-median-dy").textContent = fmtPct(medDY);
    const byEl = $("stat-median-by");
    byEl.textContent = fmtPct(medBY, true);
    byEl.className = "summary-value mono " + (medBY > 0 ? "positive" : medBY < 0 ? "val-neg" : "");
  }

  function buildYieldBar(dy, by) {
    const maxScale = 12; // 12% fills 100% of visual bar width
    const divW = Math.min(100, Math.max(0, ((dy || 0) / maxScale) * 100));
    const buyVal = by || 0;
    if (buyVal >= 0) {
      const buyW = Math.min(100 - divW, (buyVal / maxScale) * 100);
      return `
        <div class="yield-bar-track" title="现金股息 ${fmtPct(dy)} + 净回购注销 ${fmtPct(buyVal, true)}">
          <div class="yield-bar-div" style="width:${divW.toFixed(1)}%"></div>
          <div class="yield-bar-buy" style="width:${buyW.toFixed(1)}%"></div>
        </div>`;
    } else {
      const dilW = Math.min(100 - divW, (Math.abs(buyVal) / maxScale) * 100);
      return `
        <div class="yield-bar-track" title="现金股息 ${fmtPct(dy)}，净增发稀释 ${fmtPct(buyVal, true)}">
          <div class="yield-bar-div" style="width:${divW.toFixed(1)}%"></div>
          <div class="yield-bar-dil" style="width:${dilW.toFixed(1)}%"></div>
        </div>`;
    }
  }

  function renderTable() {
    const tbody = $("table-body");
    if (!STATE.filtered.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" class="table-state">
            没有符合当前筛选条件的美股，请尝试放宽净利润率或综合股息率阈值。
          </td>
        </tr>`;
      return;
    }

    const start = (STATE.page - 1) * STATE.pageSize;
    const slice = STATE.filtered.slice(start, start + STATE.pageSize);
    const rowsHtml = slice.map((s) => {
      const ty = getActiveTotalYield(s);
      const by = getActiveBuyback(s);
      const nmHigh = s.nm !== null && s.nm >= 10;
      const tyClass = ty !== null && ty >= 3 ? "strong" : ty !== null && ty < 0 ? "neg" : "";
      const byClass = by === null || by === undefined ? "val-muted" : by > 0 ? "val-pos" : by < 0 ? "val-neg" : "val-muted";
      const dyClass = s.dy > 0 ? "" : "val-muted";

      return `
        <tr data-ticker="${escHtml(s.t)}">
          <td>
            <div class="stock-cell">
              <div class="stock-top">
                <span class="ticker-code">${escHtml(s.t)}</span>
                <span class="exchange-badge">${escHtml(s.x || "US")}</span>
              </div>
              <span class="company-name" title="${escHtml(s.n)}">${escHtml(s.n)}</span>
            </div>
          </td>
          <td><span class="sector-tag">${escHtml(s.s || "Other")}</span></td>
          <td class="num">${fmtMoney(s.mc)}</td>
          <td class="num">${fmtPrice(s.p)}</td>
          <td class="num">
            <span class="margin-pill ${nmHigh ? "high" : ""}">${fmtPct(s.nm)}</span>
          </td>
          <td class="num">
            <div class="yield-cell">
              <span class="yield-total ${tyClass}">${fmtPct(ty)}</span>
              ${buildYieldBar(s.dy, STATE.mode === "dy" ? 0 : by)}
            </div>
          </td>
          <td class="num ${dyClass}">${fmtPct(s.dy)}</td>
          <td class="num ${byClass}">${STATE.mode === "dy" ? "—" : fmtPct(by, true)}</td>
          <td class="period-cell">${escHtml(s.per || "—")}</td>
        </tr>`;
    });

    tbody.innerHTML = rowsHtml.join("");
  }

  function renderPagination() {
    const total = STATE.filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / STATE.pageSize));
    const start = total ? (STATE.page - 1) * STATE.pageSize + 1 : 0;
    const end = Math.min(total, STATE.page * STATE.pageSize);

    $("pagination-info").textContent = `显示第 ${start}–${end} 条，共 ${total.toLocaleString()} 条结果`;
    $("page-indicator").textContent = `${STATE.page} / ${totalPages}`;
    $("btn-prev-page").disabled = STATE.page <= 1;
    $("btn-next-page").disabled = STATE.page >= totalPages;
  }

  function openDrawer(ticker) {
    const stock = STATE.allStocks.find((s) => s.t === ticker);
    if (!stock) return;

    $("d-ticker").textContent = stock.t;
    $("d-exchange").textContent = stock.x || "US";
    $("d-name").textContent = stock.n;
    $("d-sector").textContent = [stock.s, stock.i].filter(Boolean).join(" · ");

    const shDiff =
      stock.sh_curr !== null && stock.sh_prev !== null ? stock.sh_prev - stock.sh_curr : null;
    const shDiffLabel =
      shDiff === null
        ? "—"
        : shDiff >= 0
          ? `净缩减 ${fmtShares(shDiff)}`
          : `净增发 ${fmtShares(Math.abs(shDiff))}`;

    const cfNet = (stock.rep || 0) - (stock.iss || 0);
    const secUrl = stock.cik
      ? `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(stock.cik)}`
      : `https://www.sec.gov/edgar/searchedgar/companysearch`;
    const yfUrl = `https://finance.yahoo.com/quote/${encodeURIComponent(stock.t)}`;
    const tvUrl = `https://www.tradingview.com/symbols/${encodeURIComponent(stock.t)}/`;

    $("drawer-body").innerHTML = `
      <div class="drawer-kpi-grid">
        <div class="kpi-box">
          <div class="kpi-label">净利润率 (${escHtml(stock.per || "TTM")})</div>
          <div class="kpi-val mono ${stock.nm >= 10 ? "val-pos" : ""}">${fmtPct(stock.nm)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">综合股息率 (股本净缩减口径)</div>
          <div class="kpi-val mono ${stock.ty >= 3 ? "val-pos" : stock.ty < 0 ? "val-neg" : ""}">${fmtPct(stock.ty)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">最新股价</div>
          <div class="kpi-val mono">${fmtPrice(stock.p)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">总市值</div>
          <div class="kpi-val mono">${fmtMoney(stock.mc)}</div>
        </div>
      </div>

      <div class="drawer-section">
        <h3>盈利能力明细 (${escHtml(stock.per || "TTM")})</h3>
        <div class="kv-list">
          <div class="kv-row">
            <span class="kv-key">营业收入 (Revenue)</span>
            <span class="kv-val">${fmtMoney(stock.rev, stock.cur)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">净利润 (Net Income)</span>
            <span class="kv-val">${fmtMoney(stock.ni, stock.cur)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">净利润率 (Net Margin)</span>
            <span class="kv-val ${stock.nm >= 10 ? "val-pos" : ""}">${fmtPct(stock.nm)}</span>
          </div>
        </div>
      </div>

      <div class="drawer-section">
        <h3>现金分红明细</h3>
        <div class="kv-list">
          <div class="kv-row">
            <span class="kv-key">现金分红支出 (TTM/年报)</span>
            <span class="kv-val">${fmtMoney(stock.div)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">现金股息率 (Dividend Yield)</span>
            <span class="kv-val">${fmtPct(stock.dy)}</span>
          </div>
        </div>
      </div>

      <div class="drawer-section">
        <h3>净回购注销明细 — 股本净缩减口径 (${escHtml(stock.sh_per || "YoY")})</h3>
        <div class="kv-list">
          <div class="kv-row">
            <span class="kv-key">上年同期稀释股本</span>
            <span class="kv-val">${fmtShares(stock.sh_prev)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">最新一期稀释股本</span>
            <span class="kv-val">${fmtShares(stock.sh_curr)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">同比股本净变化</span>
            <span class="kv-val ${shDiff > 0 ? "val-pos" : shDiff < 0 ? "val-neg" : ""}">${shDiffLabel}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">净回购注销率 (Share Reduction)</span>
            <span class="kv-val ${stock.sry > 0 ? "val-pos" : stock.sry < 0 ? "val-neg" : ""}">${fmtPct(stock.sry, true)}</span>
          </div>
        </div>
        <p class="drawer-note">
          注：当期与上年同期稀释股本取自同一份 SEC 财报，已自动完成拆股复权，并扣除所有增发及股权激励（SBC）带来的股本稀释。
        </p>
      </div>

      <div class="drawer-section">
        <h3>现金流净回购对照</h3>
        <div class="kv-list">
          <div class="kv-row">
            <span class="kv-key">股票回购现金支出</span>
            <span class="kv-val">${fmtMoney(stock.rep)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">增发 / 期权行权融资流入</span>
            <span class="kv-val">${fmtMoney(stock.iss)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">净回购现金流</span>
            <span class="kv-val">${fmtMoney(cfNet)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">现金流净回购率</span>
            <span class="kv-val ${stock.cfby > 0 ? "val-pos" : stock.cfby < 0 ? "val-neg" : ""}">${fmtPct(stock.cfby, true)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">综合股息率 (现金流口径)</span>
            <span class="kv-val">${fmtPct(stock.ty_cf)}</span>
          </div>
        </div>
      </div>

      <div class="drawer-section">
        <h3>原始财报与行情核验</h3>
        <div class="external-links">
          <a class="ext-link" href="${secUrl}" target="_blank" rel="noopener noreferrer">SEC EDGAR 财报 ↗</a>
          <a class="ext-link" href="${yfUrl}" target="_blank" rel="noopener noreferrer">Yahoo Finance ↗</a>
          <a class="ext-link" href="${tvUrl}" target="_blank" rel="noopener noreferrer">TradingView ↗</a>
        </div>
      </div>
    `;

    $("drawer-backdrop").hidden = false;
    const drawer = $("detail-drawer");
    drawer.setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => drawer.classList.add("open"));
  }

  function closeDrawer() {
    const drawer = $("detail-drawer");
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    $("drawer-backdrop").hidden = true;
  }

  function exportCsv() {
    if (!STATE.filtered.length) return;
    const headers = [
      "Ticker",
      "Company",
      "Exchange",
      "Sector",
      "MarketCap_USD",
      "Price_USD",
      "NetMargin_Pct",
      "TotalYield_ShareReduction_Pct",
      "CashDividendYield_Pct",
      "NetShareReductionYield_Pct",
      "CashFlowNetBuybackYield_Pct",
      "TotalYield_CashFlow_Pct",
      "Period",
    ];
    const lines = [headers.join(",")];
    for (const s of STATE.filtered) {
      const row = [
        s.t,
        `"${String(s.n || "").replace(/"/g, '""')}"`,
        s.x || "",
        `"${String(s.s || "").replace(/"/g, '""')}"`,
        s.mc ?? "",
        s.p ?? "",
        s.nm ?? "",
        s.ty ?? "",
        s.dy ?? "",
        s.sry ?? "",
        s.cfby ?? "",
        s.ty_cf ?? "",
        s.per || "",
      ];
      lines.push(row.join(","));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `us-stock-screener-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function syncPresetChips(inputId, val) {
    const group = document.querySelector(`.preset-group[data-target="${inputId}"]`);
    if (!group) return;
    const strVal = val === null ? "" : String(val);
    group.querySelectorAll(".chip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.val === strVal);
    });
  }

  function bindEvents() {
    // Numeric filter inputs
    $("input-net-margin").addEventListener("input", (e) => {
      const raw = e.target.value.trim();
      STATE.minNetMargin = raw === "" ? null : Number(raw);
      syncPresetChips("input-net-margin", STATE.minNetMargin);
      STATE.page = 1;
      applyFiltersAndSort();
    });

    $("input-total-yield").addEventListener("input", (e) => {
      const raw = e.target.value.trim();
      STATE.minTotalYield = raw === "" ? null : Number(raw);
      syncPresetChips("input-total-yield", STATE.minTotalYield);
      STATE.page = 1;
      applyFiltersAndSort();
    });

    // Preset chips
    document.querySelectorAll(".preset-group").forEach((group) => {
      const targetId = group.dataset.target;
      group.addEventListener("click", (e) => {
        const btn = e.target.closest(".chip");
        if (!btn) return;
        const input = $(targetId);
        input.value = btn.dataset.val;
        input.dispatchEvent(new Event("input"));
      });
    });

    // Buyback mode segmented buttons
    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".seg-btn").forEach((b) => {
          b.classList.remove("active");
          b.setAttribute("aria-pressed", "false");
        });
        btn.classList.add("active");
        btn.setAttribute("aria-pressed", "true");
        STATE.mode = btn.dataset.mode;

        const formulaHint = $("yield-formula-hint");
        const thLabel = $("th-buyback-label");
        if (STATE.mode === "sry") {
          formulaHint.textContent = "现金股息 + 股本净缩减";
          thLabel.textContent = "净回购注销率";
        } else if (STATE.mode === "cfby") {
          formulaHint.textContent = "现金股息 + 现金流净回购";
          thLabel.textContent = "现金流净回购率";
        } else {
          formulaHint.textContent = "仅统计现金股息";
          thLabel.textContent = "回购率 (已隐藏)";
        }

        STATE.page = 1;
        applyFiltersAndSort();
      });
    });

    // Search, sector, market cap, checkboxes
    let searchTimer = null;
    $("input-search").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        STATE.search = e.target.value;
        STATE.page = 1;
        applyFiltersAndSort();
      }, 120);
    });

    $("select-sector").addEventListener("change", (e) => {
      STATE.sector = e.target.value;
      STATE.page = 1;
      applyFiltersAndSort();
    });

    $("select-mcap").addEventListener("change", (e) => {
      STATE.minMarketCap = Number(e.target.value) || 0;
      STATE.page = 1;
      applyFiltersAndSort();
    });

    $("chk-no-dilution").addEventListener("change", (e) => {
      STATE.noDilutionOnly = e.target.checked;
      STATE.page = 1;
      applyFiltersAndSort();
    });

    $("chk-cap-outlier").addEventListener("change", (e) => {
      STATE.capOutlier = e.target.checked;
      STATE.page = 1;
      applyFiltersAndSort();
    });

    $("btn-reset").addEventListener("click", () => {
      STATE.minNetMargin = 10;
      STATE.minTotalYield = 3;
      STATE.search = "";
      STATE.sector = "";
      STATE.minMarketCap = 0;
      STATE.noDilutionOnly = false;
      STATE.capOutlier = false;
      STATE.page = 1;

      $("input-net-margin").value = "10";
      $("input-total-yield").value = "3";
      syncPresetChips("input-net-margin", 10);
      syncPresetChips("input-total-yield", 3);
      $("input-search").value = "";
      $("select-sector").value = "";
      $("select-mcap").value = "0";
      $("chk-no-dilution").checked = false;
      $("chk-cap-outlier").checked = false;

      document.querySelector('.seg-btn[data-mode="sry"]').click();
    });

    // Table sorting
    document.querySelectorAll("th.sortable").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (STATE.sortKey === key) {
          STATE.sortDir = STATE.sortDir === "desc" ? "asc" : "desc";
        } else {
          STATE.sortKey = key;
          STATE.sortDir = key === "t" || key === "s" ? "asc" : "desc";
        }
        document.querySelectorAll("th.sortable").forEach((el) => {
          el.classList.remove("active-sort", "sort-asc", "sort-desc");
        });
        th.classList.add("active-sort", STATE.sortDir === "asc" ? "sort-asc" : "sort-desc");
        STATE.page = 1;
        applyFiltersAndSort();
      });
    });

    // Row click -> detail drawer
    $("table-body").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-ticker]");
      if (!tr) return;
      openDrawer(tr.dataset.ticker);
    });

    $("btn-close-drawer").addEventListener("click", closeDrawer);
    $("drawer-backdrop").addEventListener("click", closeDrawer);

    // Pagination
    $("select-page-size").addEventListener("change", (e) => {
      STATE.pageSize = Number(e.target.value) || 50;
      STATE.page = 1;
      renderTable();
      renderPagination();
    });

    $("btn-prev-page").addEventListener("click", () => {
      if (STATE.page > 1) {
        STATE.page--;
        renderTable();
        renderPagination();
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });

    $("btn-next-page").addEventListener("click", () => {
      const totalPages = Math.ceil(STATE.filtered.length / STATE.pageSize);
      if (STATE.page < totalPages) {
        STATE.page++;
        renderTable();
        renderPagination();
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });

    // Methodology modal
    $("btn-methodology").addEventListener("click", () => {
      $("modal-backdrop").hidden = false;
    });
    $("btn-close-modal").addEventListener("click", () => {
      $("modal-backdrop").hidden = true;
    });
    $("modal-backdrop").addEventListener("click", (e) => {
      if (e.target === $("modal-backdrop")) $("modal-backdrop").hidden = true;
    });

    // Escape key closes drawer & modal
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeDrawer();
        $("modal-backdrop").hidden = true;
      }
    });

    // CSV export
    $("btn-export-csv").addEventListener("click", exportCsv);
  }

  async function init() {
    bindEvents();
    try {
      const resp = await fetch("./data/stocks.json", { cache: "no-cache" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = await resp.json();
      STATE.meta = payload.meta || {};
      STATE.allStocks = Array.isArray(payload.stocks) ? payload.stocks : [];

      const updatedStr = STATE.meta.updated_at
        ? new Date(STATE.meta.updated_at).toLocaleString("zh-CN", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "未知";
      $("freshness-text").textContent = `已扫描 ${STATE.allStocks.length.toLocaleString()} 只美股 · 更新于 ${updatedStr}`;

      populateSectors();
      applyFiltersAndSort();
    } catch (err) {
      $("freshness-text").textContent = "数据加载失败";
      $("table-body").innerHTML = `
        <tr>
          <td colspan="9" class="table-state">
            无法加载 <code>docs/data/stocks.json</code>（${escHtml(err.message)}）。请确认 GitHub Actions 数据更新任务已完成。
          </td>
        </tr>`;
    }
  }

  init();
})();
