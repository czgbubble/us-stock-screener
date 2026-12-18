(() => {
  "use strict";

  const LS_LOCAL_EXCLUDED = "us_screener_excluded_v1";
  const LS_UNEXCLUDED_REPO = "us_screener_unexcluded_repo_v1";
  const LS_USE_REPO = "us_screener_use_repo_excluded_v1";

  const STATE = {
    allStocks: [],
    filtered: [],
    excludedInCurrentFilter: 0,
    meta: null,
    mode: "sry", // "sry" (share reduction) | "cfby" (cash flow net buyback) | "dy" (dividend only)
    minNetMargin: 10,
    minTotalYield: 3,
    search: "",
    sector: "",
    minMarketCap: 0,
    applyExclusions: true,
    useRepoExclusions: true,
    noDilutionOnly: false,
    capOutlier: false,
    sortKey: "mc",
    sortDir: "desc",
    page: 1,
    pageSize: 50,
    // Exclusion maps: ticker -> reason string
    repoExcluded: {},
    localExcluded: {},
    unexcludedRepo: new Set(),
    activeDrawerTicker: null,
    lastUndoAction: null,
    toastTimer: null,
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

  function normTicker(t) {
    return String(t || "")
      .trim()
      .toUpperCase()
      .replace(/[./]/g, "-");
  }

  // =========================================================================
  // Exclusion List Persistence & Flexible JSON Parser
  // =========================================================================

  function loadLocalExclusions() {
    try {
      const raw = localStorage.getItem(LS_LOCAL_EXCLUDED);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          STATE.localExcluded = parsed;
        }
      }
      const rawUnex = localStorage.getItem(LS_UNEXCLUDED_REPO);
      if (rawUnex) {
        const arr = JSON.parse(rawUnex);
        if (Array.isArray(arr)) STATE.unexcludedRepo = new Set(arr.map(normTicker));
      }
      const rawUseRepo = localStorage.getItem(LS_USE_REPO);
      if (rawUseRepo !== null) {
        STATE.useRepoExclusions = rawUseRepo === "true";
      }
    } catch {
      // Ignore storage errors (e.g., private browsing restrictions)
    }
  }

  function saveLocalExclusions() {
    try {
      localStorage.setItem(LS_LOCAL_EXCLUDED, JSON.stringify(STATE.localExcluded));
      localStorage.setItem(LS_UNEXCLUDED_REPO, JSON.stringify([...STATE.unexcludedRepo]));
      localStorage.setItem(LS_USE_REPO, String(STATE.useRepoExclusions));
    } catch {
      // Ignore storage quota errors
    }
  }

  /**
   * Parse user-supplied exclusion JSON in any of these formats:
   *  1. ["VZ", "T", "INTC"]
   *  2. {"VZ": "增长乏力", "INTC": "竞争恶化"}
   *  3. [{"ticker": "VZ", "reason": "一般"}] (also accepts symbol / code / note)
   *  4. {"excluded": <any of 1, 2, or 3>}
   */
  function parseExclusionJson(rawObj) {
    const out = {};
    let source = rawObj;
    if (source && typeof source === "object" && !Array.isArray(source)) {
      if (Array.isArray(source.excluded) || (source.excluded && typeof source.excluded === "object")) {
        source = source.excluded;
      } else if (Array.isArray(source.tickers)) {
        source = source.tickers;
      }
    }

    if (Array.isArray(source)) {
      for (const item of source) {
        if (typeof item === "string") {
          const tk = normTicker(item);
          if (tk) out[tk] = "";
        } else if (item && typeof item === "object") {
          const tk = normTicker(item.ticker || item.symbol || item.code || item.t);
          if (tk) {
            out[tk] = String(item.reason || item.note || item.comment || "").trim();
          }
        }
      }
    } else if (source && typeof source === "object") {
      for (const [k, v] of Object.entries(source)) {
        if (k === "description" || k === "updated_at" || k === "meta") continue;
        const tk = normTicker(k);
        if (!tk) continue;
        if (typeof v === "string") {
          out[tk] = v.trim();
        } else if (v && typeof v === "object") {
          out[tk] = String(v.reason || v.note || "").trim();
        } else if (v) {
          out[tk] = "";
        }
      }
    } else {
      throw new Error("无法识别的 JSON 格式，请提供数组或键值对象");
    }

    return out;
  }

  function getEffectiveExcludedMap() {
    const merged = new Map(); // ticker -> { reason, source: "repo" | "local" }
    if (STATE.useRepoExclusions) {
      for (const [tk, reason] of Object.entries(STATE.repoExcluded)) {
        if (!STATE.unexcludedRepo.has(tk)) {
          merged.set(tk, { reason: reason || "", source: "repo" });
        }
      }
    }
    for (const [tk, reason] of Object.entries(STATE.localExcluded)) {
      merged.set(tk, { reason: reason || "", source: "local" });
    }
    return merged;
  }

  function isTickerExcluded(ticker) {
    const tk = normTicker(ticker);
    if (Object.prototype.hasOwnProperty.call(STATE.localExcluded, tk)) return true;
    if (
      STATE.useRepoExclusions &&
      Object.prototype.hasOwnProperty.call(STATE.repoExcluded, tk) &&
      !STATE.unexcludedRepo.has(tk)
    ) {
      return true;
    }
    return false;
  }

  function excludeTicker(ticker, reason = "", showUndo = true) {
    const tk = normTicker(ticker);
    if (!tk) return;
    STATE.unexcludedRepo.delete(tk);
    STATE.localExcluded[tk] = String(reason || "").trim();
    saveLocalExclusions();
    updateExclusionBadges();
    applyFiltersAndSort();
    if (STATE.activeDrawerTicker === tk) openDrawer(tk);
    if (showUndo) {
      showToast(`已将 ${tk} 加入本地排除名单`, () => {
        restoreTicker(tk, false);
      });
    }
  }

  function restoreTicker(ticker, showUndo = false) {
    const tk = normTicker(ticker);
    if (!tk) return;
    const prevLocalReason = STATE.localExcluded[tk];
    const hadLocal = Object.prototype.hasOwnProperty.call(STATE.localExcluded, tk);
    delete STATE.localExcluded[tk];
    if (Object.prototype.hasOwnProperty.call(STATE.repoExcluded, tk)) {
      STATE.unexcludedRepo.add(tk);
    }
    saveLocalExclusions();
    updateExclusionBadges();
    applyFiltersAndSort();
    if (STATE.activeDrawerTicker === tk) openDrawer(tk);
    if (showUndo) {
      showToast(`已恢复显示 ${tk}`, () => {
        if (hadLocal) {
          excludeTicker(tk, prevLocalReason || "", false);
        } else {
          STATE.unexcludedRepo.delete(tk);
          saveLocalExclusions();
          updateExclusionBadges();
          applyFiltersAndSort();
        }
      });
    }
  }

  function showToast(msg, undoFn) {
    const toast = $("toast");
    $("toast-msg").textContent = msg;
    STATE.lastUndoAction = undoFn || null;
    $("btn-toast-undo").hidden = !undoFn;
    toast.hidden = false;
    clearTimeout(STATE.toastTimer);
    STATE.toastTimer = setTimeout(() => {
      toast.hidden = true;
      STATE.lastUndoAction = null;
    }, 5000);
  }

  function updateExclusionBadges() {
    const eff = getEffectiveExcludedMap();
    const badge = $("exclude-count-badge");
    badge.textContent = String(eff.size);
    badge.classList.toggle("has-items", eff.size > 0);
    $("repo-exclude-count").textContent = String(Object.keys(STATE.repoExcluded).length);
    if (!$("exclude-modal-backdrop").hidden) {
      renderExclusionModalList();
    }
  }

  function renderExclusionModalList() {
    const wrap = $("exclude-list-wrap");
    const q = ($("input-search-excluded").value || "").trim().toLowerCase();
    const eff = getEffectiveExcludedMap();
    const entries = [...eff.entries()].sort((a, b) => a[0].localeCompare(b[0]));

    const filtered = q
      ? entries.filter(([tk, info]) => `${tk} ${info.reason}`.toLowerCase().includes(q))
      : entries;

    if (!filtered.length) {
      wrap.innerHTML = `<p class="exclude-empty">${
        entries.length ? "没有匹配的已排除代码。" : "当前没有排除任何股票。可在表格中点击「排除」或导入你的 JSON 名单。"
      }</p>`;
      return;
    }

    const stockNameMap = new Map(STATE.allStocks.map((s) => [s.t, s.n]));
    wrap.innerHTML = filtered
      .map(([tk, info]) => {
        const cname = stockNameMap.get(tk) || "";
        const desc = info.reason || cname || "—";
        const srcBadge =
          info.source === "repo"
            ? `<span class="source-tag repo">仓库只读</span>`
            : `<span class="source-tag local">本地私有</span>`;
        return `
          <div class="exclude-row">
            <div class="exclude-row-left">
              <span class="exclude-ticker">${escHtml(tk)}</span>
              ${srcBadge}
              <span class="exclude-reason" title="${escHtml(desc)}">${escHtml(desc)}</span>
            </div>
            <button type="button" class="btn btn-text btn-sm" data-restore="${escHtml(tk)}">恢复</button>
          </div>`;
      })
      .join("");
  }

  function exportExclusionJson() {
    const eff = getEffectiveExcludedMap();
    const list = [...eff.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ticker, info]) => (info.reason ? { ticker, reason: info.reason } : { ticker }));

    const payload = {
      description: "我的美股排除名单（可本地导入，或由仓库拥有者提交至 docs/data/excluded.json 作为只读默认名单）",
      updated_at: new Date().toISOString(),
      excluded: list,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "excluded.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  function applyImportedJson(text, replaceMode) {
    const statusEl = $("import-status-msg");
    try {
      const raw = JSON.parse(text);
      const parsed = parseExclusionJson(raw);
      const count = Object.keys(parsed).length;
      if (replaceMode) {
        STATE.localExcluded = { ...parsed };
      } else {
        Object.assign(STATE.localExcluded, parsed);
      }
      for (const tk of Object.keys(parsed)) {
        STATE.unexcludedRepo.delete(tk);
      }
      saveLocalExclusions();
      updateExclusionBadges();
      applyFiltersAndSort();
      statusEl.className = "paste-hint ok";
      statusEl.textContent = `已成功${replaceMode ? "覆盖" : "合并"}导入 ${count} 只排除股票（仅保存在当前浏览器本地）。`;
      showToast(`已导入 ${count} 只排除股票`, null);
    } catch (err) {
      statusEl.className = "paste-hint error";
      statusEl.textContent = `导入失败：${err.message}`;
    }
  }

  // =========================================================================
  // Core Screener Logic
  // =========================================================================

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
    const effExcluded = STATE.applyExclusions ? getEffectiveExcludedMap() : null;

    const filtered = [];
    let excludedHits = 0;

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

      if (effExcluded && effExcluded.has(normTicker(stock.t))) {
        excludedHits++;
        continue;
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
    STATE.excludedInCurrentFilter = excludedHits;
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
    $("stat-excluded").textContent = String(STATE.excludedInCurrentFilter);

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
    const maxScale = 12;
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
          <td colspan="10" class="table-state">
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
      const byClass =
        by === null || by === undefined ? "val-muted" : by > 0 ? "val-pos" : by < 0 ? "val-neg" : "val-muted";
      const dyClass = s.dy > 0 ? "" : "val-muted";
      const excluded = isTickerExcluded(s.t);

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
          <td class="action-cell">
            <button
              type="button"
              class="row-exclude-btn ${excluded ? "is-excluded" : ""}"
              data-action-exclude="${escHtml(s.t)}"
              title="${excluded ? "点击从排除名单恢复" : "加入本地排除名单"}"
            >${excluded ? "恢复" : "排除"}</button>
          </td>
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
    STATE.activeDrawerTicker = stock.t;

    $("d-ticker").textContent = stock.t;
    $("d-exchange").textContent = stock.x || "US";
    $("d-name").textContent = stock.n;
    $("d-sector").textContent = [stock.s, stock.i].filter(Boolean).join(" · ");

    const excluded = isTickerExcluded(stock.t);
    const effMap = getEffectiveExcludedMap();
    const exInfo = effMap.get(normTicker(stock.t));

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
      <div class="drawer-exclude-bar ${excluded ? "is-excluded" : ""}">
        <span class="drawer-exclude-status">
          ${
            excluded
              ? `已在排除名单中${exInfo && exInfo.reason ? `（${escHtml(exInfo.reason)}）` : ""}`
              : "觉得这家公司质地一般？可加入你的本地排除名单"
          }
        </span>
        <button type="button" class="btn ${excluded ? "btn-ghost" : "btn-primary"} btn-sm" id="btn-drawer-toggle-exclude">
          ${excluded ? "恢复显示" : "排除此股"}
        </button>
      </div>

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
            <span class="kv-key">现金分红支出 (年报/TTM)</span>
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
          注：稀释股本取自经审计且已拆股复权的 GAAP 利润表，已扣除所有增发及股权激励（SBC）带来的股本稀释。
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

    $("btn-drawer-toggle-exclude").addEventListener("click", () => {
      if (isTickerExcluded(stock.t)) {
        restoreTicker(stock.t, true);
      } else {
        excludeTicker(stock.t, "", true);
      }
    });

    $("drawer-backdrop").hidden = false;
    const drawer = $("detail-drawer");
    drawer.setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => drawer.classList.add("open"));
  }

  function closeDrawer() {
    STATE.activeDrawerTicker = null;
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

    $("chk-apply-exclusions").addEventListener("change", (e) => {
      STATE.applyExclusions = e.target.checked;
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
      STATE.applyExclusions = true;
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
      $("chk-apply-exclusions").checked = true;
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

    // Table row click (detail drawer OR inline exclude button)
    $("table-body").addEventListener("click", (e) => {
      const exBtn = e.target.closest("button[data-action-exclude]");
      if (exBtn) {
        e.stopPropagation();
        const tk = exBtn.dataset.actionExclude;
        if (isTickerExcluded(tk)) {
          restoreTicker(tk, true);
        } else {
          excludeTicker(tk, "", true);
        }
        return;
      }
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

    // Exclusion Manager modal
    $("btn-exclusions").addEventListener("click", () => {
      $("chk-use-repo-exclusions").checked = STATE.useRepoExclusions;
      renderExclusionModalList();
      $("exclude-modal-backdrop").hidden = false;
    });
    $("btn-close-exclude-modal").addEventListener("click", () => {
      $("exclude-modal-backdrop").hidden = true;
    });
    $("exclude-modal-backdrop").addEventListener("click", (e) => {
      if (e.target === $("exclude-modal-backdrop")) $("exclude-modal-backdrop").hidden = true;
    });

    $("btn-add-exclude").addEventListener("click", () => {
      const tkInput = $("input-exclude-ticker");
      const reasonInput = $("input-exclude-reason");
      const tk = normTicker(tkInput.value);
      if (!tk) return;
      excludeTicker(tk, reasonInput.value, false);
      tkInput.value = "";
      reasonInput.value = "";
      tkInput.focus();
    });

    $("input-exclude-ticker").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-add-exclude").click();
    });

    $("input-exclude-reason").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-add-exclude").click();
    });

    $("input-import-json-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        $("paste-json-box").hidden = false;
        $("textarea-paste-json").value = String(reader.result || "");
        applyImportedJson(String(reader.result || ""), false);
      };
      reader.readAsText(file, "utf-8");
      e.target.value = "";
    });

    $("btn-toggle-paste-json").addEventListener("click", () => {
      const box = $("paste-json-box");
      box.hidden = !box.hidden;
      if (!box.hidden) $("textarea-paste-json").focus();
    });

    $("btn-import-merge").addEventListener("click", () => {
      applyImportedJson($("textarea-paste-json").value, false);
    });

    $("btn-import-replace").addEventListener("click", () => {
      applyImportedJson($("textarea-paste-json").value, true);
    });

    $("btn-export-exclude-json").addEventListener("click", exportExclusionJson);

    $("btn-clear-local-exclusions").addEventListener("click", () => {
      if (!Object.keys(STATE.localExcluded).length && !STATE.unexcludedRepo.size) return;
      STATE.localExcluded = {};
      STATE.unexcludedRepo.clear();
      saveLocalExclusions();
      updateExclusionBadges();
      applyFiltersAndSort();
      showToast("已清空本地排除修改", null);
    });

    $("chk-use-repo-exclusions").addEventListener("change", (e) => {
      STATE.useRepoExclusions = e.target.checked;
      saveLocalExclusions();
      updateExclusionBadges();
      applyFiltersAndSort();
    });

    $("input-search-excluded").addEventListener("input", renderExclusionModalList);

    $("exclude-list-wrap").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-restore]");
      if (!btn) return;
      restoreTicker(btn.dataset.restore, false);
    });

    // Undo Toast button
    $("btn-toast-undo").addEventListener("click", () => {
      if (typeof STATE.lastUndoAction === "function") {
        STATE.lastUndoAction();
      }
      $("toast").hidden = true;
      STATE.lastUndoAction = null;
    });

    // Escape key closes drawer & modals
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeDrawer();
        $("modal-backdrop").hidden = true;
        $("exclude-modal-backdrop").hidden = true;
      }
    });

    // CSV export
    $("btn-export-csv").addEventListener("click", exportCsv);
  }

  async function loadRepoExclusions() {
    try {
      const resp = await fetch("./data/excluded.json", { cache: "no-cache" });
      if (!resp.ok) return;
      const raw = await resp.json();
      STATE.repoExcluded = parseExclusionJson(raw);
    } catch {
      STATE.repoExcluded = {};
    }
  }

  async function init() {
    loadLocalExclusions();
    bindEvents();
    await loadRepoExclusions();
    updateExclusionBadges();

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
          <td colspan="10" class="table-state">
            无法加载 <code>docs/data/stocks.json</code>（${escHtml(err.message)}）。请确认 GitHub Actions 数据更新任务已完成。
          </td>
        </tr>`;
    }
  }

  init();
})();
