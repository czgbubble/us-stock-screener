(() => {
  "use strict";

  const LS_LOCAL_EXCLUDED = "us_screener_excluded_v1";
  const LS_FAVORITES = "us_screener_favorites_v1";
  const LS_UNEXCLUDED_REPO = "us_screener_unexcluded_repo_v1";
  const LS_USE_REPO = "us_screener_use_repo_excluded_v1";
  const LS_GIST_TOKEN = "us_screener_gist_token_v1";
  const LS_GIST_ID = "us_screener_gist_id_v1";
  const LS_GIST_FILENAME = "us_screener_gist_filename_v1";
  const DEFAULT_GIST_FILENAME = "us_stock_screener_lists.json";

  const HEART_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>`;

  const MARKET_CONFIG = {
    us: {
      code: "US",
      label: "美股",
      dataUrl: "./data/stocks.json",
      currency: "USD",
      title: "美股股东回报筛选器",
      sub: "全美股 · 净利润率 & 现金分红 + 净回购注销（扣除增发稀释）",
      searchPlaceholder: "全局搜索任意美股代码或公司名 (如 AAPL, NVDA, Visa)...",
      mcapOptions: [
        { val: "0", label: "全部市值" },
        { val: "1000000000", label: "市值 > $1B" },
        { val: "10000000000", label: "市值 > $10B" },
        { val: "50000000000", label: "市值 > $50B" },
        { val: "100000000000", label: "市值 > $100B" },
      ],
    },
    jp: {
      code: "JP",
      label: "日股",
      dataUrl: "./data/stocks_jp.json",
      currency: "JPY",
      title: "日股股东回报筛选器",
      sub: "全日股 (TSE) · 净利润率 & 现金分红 + 净回购注销（扣除增发稀释）",
      searchPlaceholder: "全局搜索任意日股代码或公司名 (如 7203, 8058, Toyota)...",
      mcapOptions: [
        { val: "0", label: "全部市值" },
        { val: "100000000000", label: "市值 > ¥100B (千亿日元)" },
        { val: "500000000000", label: "市值 > ¥500B" },
        { val: "1000000000000", label: "市值 > ¥1T (万亿日元)" },
        { val: "5000000000000", label: "市值 > ¥5T" },
      ],
    },
    hk: {
      code: "HK",
      label: "港股",
      dataUrl: "./data/stocks_hk.json",
      currency: "HKD",
      title: "港股股东回报筛选器",
      sub: "全港股 (HKEX) · 净利润率 & 现金分红 + 净回购注销（扣除增发稀释）",
      searchPlaceholder: "全局搜索任意港股代码或公司名 (如 700, 0700, 9988, Tencent)...",
      mcapOptions: [
        { val: "0", label: "全部市值" },
        { val: "10000000000", label: "市值 > HK$10B (百亿港元)" },
        { val: "50000000000", label: "市值 > HK$50B" },
        { val: "100000000000", label: "市值 > HK$100B (千亿港元)" },
        { val: "500000000000", label: "市值 > HK$500B" },
      ],
    },
    cn: {
      code: "CN",
      label: "A股",
      dataUrl: "./data/stocks_cn.json",
      currency: "CNY",
      title: "A股股东回报筛选器",
      sub: "全A股 (沪深 SSE/SZSE) · 净利润率 & 现金分红 + 净回购注销（扣除增发稀释）",
      searchPlaceholder: "全局搜索任意A股代码或中文名 (如 600519, 茅台, 美的)...",
      mcapOptions: [
        { val: "0", label: "全部市值" },
        { val: "10000000000", label: "市值 > ¥10B (百亿人民币)" },
        { val: "50000000000", label: "市值 > ¥50B (500亿)" },
        { val: "100000000000", label: "市值 > ¥100B (千亿)" },
        { val: "500000000000", label: "市值 > ¥500B (5000亿)" },
      ],
    },
  };

  const STATE = {
    market: "us", // "us" | "jp" | "hk" | "cn"
    marketCache: {},
    allStocks: [],
    filtered: [],
    excludedInCurrentFilter: 0,
    meta: null,
    mode: "sry", // "sry" | "dy"
    consecutiveYears: 3, // 1 | 3 | 5 (default: 3)
    minNetMargin: 10,
    minTotalYield: 3,
    search: "",
    sector: "",
    minMarketCap: 0,
    favoritesOnly: false,
    applyExclusions: true,
    useRepoExclusions: true,
    sortKey: "mc",
    sortDir: "desc",
    page: 1,
    pageSize: 50,
    // Lists: ticker -> note/reason string
    favorites: {},
    repoExcluded: {},
    localExcluded: {},
    unexcludedRepo: new Set(),
    // Cloud Sync (GitHub Gist)
    gistToken: "",
    gistId: "",
    gistFilename: DEFAULT_GIST_FILENAME,
    syncState: "idle", // "idle" | "syncing" | "synced" | "error"
    lastSyncedAt: null,
    syncDebounceTimer: null,
    // UI state
    activeDrawerTicker: null,
    pendingExcludeTicker: null,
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

  function getMarketCfg() {
    return MARKET_CONFIG[STATE.market] || MARKET_CONFIG.us;
  }

  // =========================================================================
  // Format Helpers
  // =========================================================================

  function fmtMoney(val, currency) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const cur = currency || getMarketCfg().currency;
    const sign = val < 0 ? "-" : "";
    const abs = Math.abs(val);
    const prefix = cur === "USD" ? "$" : cur === "JPY" || cur === "CNY" ? "¥" : cur === "HKD" ? "HK$" : `${cur} `;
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

  function fmtPrice(val, currency) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const cur = currency || getMarketCfg().currency;
    if (cur === "JPY") {
      return `¥${Math.round(val).toLocaleString()}`;
    }
    if (cur === "CNY") {
      return `¥${val.toFixed(2)}`;
    }
    if (cur === "HKD") {
      return `HK$${val.toFixed(2)}`;
    }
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
    return String(t || "").trim().toUpperCase();
  }

  // =========================================================================
  // Local Persistence & Flexible JSON Parsing
  // =========================================================================

  function loadLocalStorage() {
    try {
      const rawFav = localStorage.getItem(LS_FAVORITES);
      if (rawFav) {
        const parsed = JSON.parse(rawFav);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          STATE.favorites = parsed;
        }
      }
      const rawExc = localStorage.getItem(LS_LOCAL_EXCLUDED);
      if (rawExc) {
        const parsed = JSON.parse(rawExc);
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
      STATE.gistToken = localStorage.getItem(LS_GIST_TOKEN) || "";
      STATE.gistId = localStorage.getItem(LS_GIST_ID) || "";
      STATE.gistFilename = localStorage.getItem(LS_GIST_FILENAME) || DEFAULT_GIST_FILENAME;
    } catch {
      // Ignore storage errors
    }
  }

  function saveLocalStorage() {
    try {
      localStorage.setItem(LS_FAVORITES, JSON.stringify(STATE.favorites));
      localStorage.setItem(LS_LOCAL_EXCLUDED, JSON.stringify(STATE.localExcluded));
      localStorage.setItem(LS_UNEXCLUDED_REPO, JSON.stringify([...STATE.unexcludedRepo]));
      localStorage.setItem(LS_USE_REPO, String(STATE.useRepoExclusions));
    } catch {
      // Ignore storage quota errors
    }
  }

  function saveGistConfig() {
    try {
      localStorage.setItem(LS_GIST_TOKEN, STATE.gistToken);
      localStorage.setItem(LS_GIST_ID, STATE.gistId);
      localStorage.setItem(LS_GIST_FILENAME, STATE.gistFilename || DEFAULT_GIST_FILENAME);
    } catch {
      // Ignore
    }
  }

  function normalizeImportedTicker(raw) {
    const tk = normTicker(raw);
    if (!tk || tk.includes(".")) return tk;

    // 6-digit China A-share (e.g. 603893 -> 603893.SS, 000333 / 300750 -> .SZ)
    if (/^\d{6}$/.test(tk)) {
      if (tk.startsWith("6")) return `${tk}.SS`;
      if (tk.startsWith("0") || tk.startsWith("3")) return `${tk}.SZ`;
      return tk;
    }

    // 5-digit HK code (e.g. 01883 -> 1883.HK, 00700 -> 0700.HK)
    if (/^0\d{4}$/.test(tk)) {
      const n = parseInt(tk, 10);
      return n > 0 ? `${String(n).padStart(4, "0")}.HK` : tk;
    }

    // 1-3 digit HK code (e.g. 700 -> 0700.HK, 5 -> 0005.HK) or 4-digit leading-zero HK code (0700 -> 0700.HK)
    if (/^\d{1,3}$/.test(tk) || /^0\d{3}$/.test(tk)) {
      const n = parseInt(tk, 10);
      return n > 0 ? `${String(n).padStart(4, "0")}.HK` : tk;
    }

    // 4-char alphanumeric TSE code containing a letter (e.g. 296A -> 296A.T)
    if (/^[0-9][0-9A-Z]{3}$/.test(tk) && /[A-Z]/.test(tk)) {
      return `${tk}.T`;
    }

    // 4-digit non-zero-prefixed code (e.g. 8747 vs 1883): use HK if on HK tab, otherwise JP TSE
    if (/^[1-9]\d{3}$/.test(tk)) {
      return STATE.market === "hk" ? `${tk}.HK` : `${tk}.T`;
    }

    // US / pure-letter tickers (e.g. SOR, AAPL, BRK-B) stay as-is
    return tk;
  }

  function parseTickerMap(source) {
    const out = {};
    if (Array.isArray(source)) {
      for (const item of source) {
        if (typeof item === "string") {
          const tk = normalizeImportedTicker(item);
          if (tk) out[tk] = "";
        } else if (item && typeof item === "object") {
          const tk = normalizeImportedTicker(item.ticker || item.symbol || item.code || item.t);
          if (tk) {
            out[tk] = String(item.reason || item.analysis || item.note || item.comment || "").trim();
          }
        }
      }
    } else if (source && typeof source === "object") {
      for (const [k, v] of Object.entries(source)) {
        if (k === "description" || k === "updated_at" || k === "meta") continue;
        const tk = normalizeImportedTicker(k);
        if (!tk) continue;
        if (typeof v === "string") {
          out[tk] = v.trim();
        } else if (v && typeof v === "object") {
          out[tk] = String(v.reason || v.analysis || v.note || v.comment || "").trim();
        } else if (v) {
          out[tk] = "";
        }
      }
    }
    return out;
  }

  /**
   * Parse either:
   *  - Combined format: { favorites: [...|{}], excluded: [...|{}] }
   *  - Simple exclusion format: ["VZ", "T"] or {"VZ": "reason"} or [{"ticker": "VZ"}]
   */
  function parseListsJson(rawObj) {
    if (
      rawObj &&
      typeof rawObj === "object" &&
      !Array.isArray(rawObj) &&
      ("favorites" in rawObj || "excluded" in rawObj)
    ) {
      return {
        hasFavorites: "favorites" in rawObj,
        favorites: "favorites" in rawObj ? parseTickerMap(rawObj.favorites) : {},
        hasExcluded: "excluded" in rawObj,
        excluded: "excluded" in rawObj ? parseTickerMap(rawObj.excluded) : {},
      };
    }
    if (Array.isArray(rawObj) || (rawObj && typeof rawObj === "object")) {
      return {
        hasFavorites: false,
        favorites: {},
        hasExcluded: true,
        excluded: parseTickerMap(rawObj),
      };
    }
    throw new Error("无法识别的 JSON 格式，请提供数组或键值对象");
  }

  function buildCombinedPayload() {
    const favList = Object.entries(STATE.favorites)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ticker, note]) => (note ? { ticker, note } : { ticker }));

    const effExc = getEffectiveExcludedMap();
    const excList = [...effExc.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ticker, info]) => (info.reason ? { ticker, reason: info.reason } : { ticker }));

    return {
      description: "US Stock Screener — My Private Favorites & Excluded Lists",
      updated_at: new Date().toISOString(),
      favorites: favList,
      excluded: excList,
    };
  }

  // =========================================================================
  // GitHub Gist Real-Time Cloud Sync
  // =========================================================================

  function extractGistId(input) {
    const s = String(input || "").trim();
    if (!s) return "";
    // Match raw hex gist ID or GitHub Gist URL
    const m = s.match(/([a-f0-9]{20,})/i);
    return m ? m[1] : s;
  }

  function setSyncStatus(state, message = "") {
    STATE.syncState = state;
    const dots = [$("topbar-sync-dot"), $("tab-sync-dot"), $("panel-sync-dot")];
    for (const d of dots) {
      if (!d) continue;
      d.className = "sync-dot" + (state !== "idle" ? ` ${state}` : "");
    }

    const card = $("cloud-status-card");
    const title = $("cloud-status-title");
    const desc = $("cloud-status-desc");
    const link = $("cloud-gist-link");

    if (STATE.gistId && STATE.gistToken) {
      card.classList.add("connected");
      link.hidden = false;
      link.href = `https://gist.github.com/${encodeURIComponent(STATE.gistId)}`;
      if (state === "syncing") {
        title.textContent = "正在实时同步到 GitHub Gist...";
        desc.textContent = `Gist ID: ${STATE.gistId}`;
      } else if (state === "synced") {
        const timeStr = STATE.lastSyncedAt
          ? STATE.lastSyncedAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
          : "";
        title.textContent = "已连接私密 GitHub Gist（实时自动同步）";
        desc.textContent = `最近同步：${timeStr || "刚刚"} · 文件：${STATE.gistFilename}`;
      } else if (state === "error") {
        title.textContent = "云端同步出错";
        desc.textContent = message || "请检查 Token 权限或网络连接";
      } else {
        title.textContent = "已配置 GitHub Gist";
        desc.textContent = `Gist ID: ${STATE.gistId}`;
      }
    } else {
      card.classList.remove("connected");
      link.hidden = true;
      title.textContent = "未连接云端 Gist";
      desc.textContent = "连接后，每次点击「喜欢 ♥」或「排除」都会自动实时保存到你的免费私密 GitHub Gist。";
    }
  }

  function setCloudFeedback(msg, type = "") {
    const el = $("cloud-feedback");
    if (!el) return;
    el.textContent = msg;
    el.className = "cloud-feedback" + (type ? ` ${type}` : "");
  }

  function scheduleCloudSync() {
    if (!STATE.gistToken || !STATE.gistId) return;
    setSyncStatus("syncing");
    clearTimeout(STATE.syncDebounceTimer);
    STATE.syncDebounceTimer = setTimeout(() => {
      pushToGist(true);
    }, 400);
  }

  async function createSecretGist() {
    const token = $("input-gist-token").value.trim();
    if (!token) {
      setCloudFeedback("请先粘贴你的 GitHub Token（仅需勾选 gist 权限）。", "error");
      return;
    }
    setSyncStatus("syncing");
    setCloudFeedback("正在创建免费私密 Gist...", "");

    try {
      const content = JSON.stringify(buildCombinedPayload(), null, 2);
      const resp = await fetch("https://api.github.com/gists", {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          description: "US Stock Screener — Private Favorites & Excluded Lists",
          public: false,
          files: {
            [DEFAULT_GIST_FILENAME]: { content },
          },
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        throw new Error(errBody.message || `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      STATE.gistToken = token;
      STATE.gistId = data.id;
      STATE.gistFilename = DEFAULT_GIST_FILENAME;
      STATE.lastSyncedAt = new Date();
      saveGistConfig();
      $("input-gist-id").value = data.id;
      setSyncStatus("synced");
      setCloudFeedback(`创建成功！私密 Gist ID: ${data.id}（已保存，后续操作将自动实时同步）`, "ok");
      showToast("已创建私密 Gist 并同步到云端", null);
    } catch (err) {
      setSyncStatus("error", err.message);
      setCloudFeedback(`创建失败：${err.message}（请确认 Token 已勾选 gist 权限）`, "error");
    }
  }

  async function pullFromGist(silent = false) {
    const token = silent ? STATE.gistToken : $("input-gist-token").value.trim() || STATE.gistToken;
    const rawId = silent ? STATE.gistId : $("input-gist-id").value.trim() || STATE.gistId;
    const gistId = extractGistId(rawId);

    if (!gistId) {
      if (!silent) setCloudFeedback("请填入 Gist ID 或完整 Gist 链接（首次使用请点「一键新建私密 Gist」）。", "error");
      return;
    }

    setSyncStatus("syncing");
    if (!silent) setCloudFeedback("正在从云端 Gist 拉取数据...", "");

    try {
      const headers = { Accept: "application/vnd.github+json" };
      if (token) headers.Authorization = `Bearer ${token}`;

      const resp = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
        headers,
        cache: "no-cache",
      });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        throw new Error(errBody.message || `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      const files = data.files || {};
      const fileKeys = Object.keys(files);
      const targetFileKey =
        files[STATE.gistFilename]
          ? STATE.gistFilename
          : fileKeys.find((k) => k.toLowerCase().endsWith(".json")) || fileKeys[0];

      if (!targetFileKey || !files[targetFileKey]) {
        throw new Error("该 Gist 中没有找到 JSON 文件");
      }

      const rawContent = files[targetFileKey].content;
      const parsedObj = JSON.parse(rawContent);
      const result = parseListsJson(parsedObj);

      if (result.hasFavorites) {
        STATE.favorites = { ...result.favorites };
      }
      if (result.hasExcluded) {
        STATE.localExcluded = { ...result.excluded };
        STATE.unexcludedRepo.clear();
      }

      STATE.gistToken = token;
      STATE.gistId = gistId;
      STATE.gistFilename = targetFileKey;
      STATE.lastSyncedAt = new Date();
      saveGistConfig();
      saveLocalStorage();
      updateListBadges();
      applyFiltersAndSort();
      if (STATE.activeDrawerTicker) openDrawer(STATE.activeDrawerTicker);

      setSyncStatus("synced");
      if (!silent) {
        const favN = Object.keys(STATE.favorites).length;
        const excN = Object.keys(STATE.localExcluded).length;
        setCloudFeedback(`拉取成功！已同步 ${favN} 只喜欢、${excN} 只排除。`, "ok");
        showToast(`云端同步成功：${favN} 喜欢 / ${excN} 排除`, null);
      }
    } catch (err) {
      setSyncStatus("error", err.message);
      if (!silent) setCloudFeedback(`拉取失败：${err.message}`, "error");
    }
  }

  async function pushToGist(silent = false) {
    const token = silent ? STATE.gistToken : $("input-gist-token").value.trim() || STATE.gistToken;
    const rawId = silent ? STATE.gistId : $("input-gist-id").value.trim() || STATE.gistId;
    const gistId = extractGistId(rawId);

    if (!token || !gistId) {
      if (!silent) setCloudFeedback("请先填写 GitHub Token 和 Gist ID，或点击「一键新建私密 Gist」。", "error");
      return;
    }

    setSyncStatus("syncing");
    if (!silent) setCloudFeedback("正在推送到云端 Gist...", "");

    try {
      const filename = STATE.gistFilename || DEFAULT_GIST_FILENAME;
      const content = JSON.stringify(buildCombinedPayload(), null, 2);
      const resp = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
        method: "PATCH",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          files: {
            [filename]: { content },
          },
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        throw new Error(errBody.message || `HTTP ${resp.status}`);
      }

      STATE.gistToken = token;
      STATE.gistId = gistId;
      STATE.lastSyncedAt = new Date();
      saveGistConfig();
      setSyncStatus("synced");
      if (!silent) {
        setCloudFeedback("推送成功！云端 Gist 已更新为最新名单。", "ok");
        showToast("已同步到云端 GitHub Gist", null);
      }
    } catch (err) {
      setSyncStatus("error", err.message);
      if (!silent) setCloudFeedback(`推送失败：${err.message}`, "error");
    }
  }

  function disconnectGist() {
    STATE.gistToken = "";
    STATE.gistId = "";
    STATE.gistFilename = DEFAULT_GIST_FILENAME;
    STATE.lastSyncedAt = null;
    saveGistConfig();
    $("input-gist-token").value = "";
    $("input-gist-id").value = "";
    setSyncStatus("idle");
    setCloudFeedback("已断开本机云同步连接（云端 Gist 文件本身不会被删除）。", "");
  }

  // =========================================================================
  // Favorites & Exclusions Operations
  // =========================================================================

  function getEffectiveExcludedMap() {
    const merged = new Map();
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

  function isTickerFavorite(ticker) {
    return Object.prototype.hasOwnProperty.call(STATE.favorites, normTicker(ticker));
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

  function addFavorite(ticker, note = "", showUndo = true) {
    const tk = normTicker(ticker);
    if (!tk) return;
    // Mutually exclusive: liking a stock removes it from exclusions
    delete STATE.localExcluded[tk];
    if (Object.prototype.hasOwnProperty.call(STATE.repoExcluded, tk)) {
      STATE.unexcludedRepo.add(tk);
    }
    STATE.favorites[tk] = String(note || "").trim();
    saveLocalStorage();
    scheduleCloudSync();
    updateListBadges();
    applyFiltersAndSort();
    if (STATE.activeDrawerTicker === tk) openDrawer(tk);
    if (showUndo) {
      showToast(`已喜欢 ♥ ${tk}`, () => removeFavorite(tk, false));
    }
  }

  function removeFavorite(ticker, showUndo = true) {
    const tk = normTicker(ticker);
    if (!tk || !isTickerFavorite(tk)) return;
    const prevNote = STATE.favorites[tk];
    delete STATE.favorites[tk];
    saveLocalStorage();
    scheduleCloudSync();
    updateListBadges();
    applyFiltersAndSort();
    if (STATE.activeDrawerTicker === tk) openDrawer(tk);
    if (showUndo) {
      showToast(`已取消喜欢 ${tk}`, () => addFavorite(tk, prevNote || "", false));
    }
  }

  function toggleFavorite(ticker) {
    if (isTickerFavorite(ticker)) {
      removeFavorite(ticker, true);
    } else {
      addFavorite(ticker, "", true);
    }
  }

  function excludeTicker(ticker, reason = "", showUndo = true) {
    const tk = normTicker(ticker);
    if (!tk) return;
    const wasFav = isTickerFavorite(tk);
    const prevFavNote = STATE.favorites[tk];
    delete STATE.favorites[tk];
    STATE.unexcludedRepo.delete(tk);
    STATE.localExcluded[tk] = String(reason || "").trim();
    saveLocalStorage();
    scheduleCloudSync();
    updateListBadges();
    applyFiltersAndSort();
    if (STATE.activeDrawerTicker === tk) openDrawer(tk);
    if (showUndo) {
      showToast(`已排除 ${tk}`, () => {
        restoreTicker(tk, false);
        if (wasFav) addFavorite(tk, prevFavNote || "", false);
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
    saveLocalStorage();
    scheduleCloudSync();
    updateListBadges();
    applyFiltersAndSort();
    if (STATE.activeDrawerTicker === tk) openDrawer(tk);
    if (showUndo) {
      showToast(`已恢复显示 ${tk}`, () => {
        if (hadLocal) {
          excludeTicker(tk, prevLocalReason || "", false);
        } else {
          STATE.unexcludedRepo.delete(tk);
          saveLocalStorage();
          scheduleCloudSync();
          updateListBadges();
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

  function updateListBadges() {
    const favCount = Object.keys(STATE.favorites).length;
    const effExc = getEffectiveExcludedMap();
    const excCount = effExc.size;

    $("tab-fav-count").textContent = String(favCount);
    $("stat-favorites").textContent = String(favCount);

    const excBadge = $("exclude-count-badge");
    excBadge.textContent = String(excCount);
    excBadge.classList.toggle("has-items", excCount > 0);
    $("tab-exc-count").textContent = String(excCount);
    $("repo-exclude-count").textContent = String(Object.keys(STATE.repoExcluded).length);

    if (!$("exclude-modal-backdrop").hidden) {
      renderFavoritesModalList();
      renderExclusionModalList();
    }
  }

  function renderFavoritesModalList() {
    const wrap = $("favorites-list-wrap");
    const q = ($("input-search-favorites").value || "").trim().toLowerCase();
    const entries = Object.entries(STATE.favorites).sort((a, b) => a[0].localeCompare(b[0]));
    const stockMap = new Map(STATE.allStocks.map((s) => [s.t, s]));

    const filtered = q
      ? entries.filter(([tk, note]) => {
          const st = stockMap.get(tk);
          return `${tk} ${note} ${st ? st.n : ""}`.toLowerCase().includes(q);
        })
      : entries;

    if (!filtered.length) {
      wrap.innerHTML = `<p class="exclude-empty">${
        entries.length ? "没有匹配的喜欢代码。" : "还没有喜欢的股票。点击表格或详情抽屉里的 ♡ 即可收藏。"
      }</p>`;
      return;
    }

    wrap.innerHTML = filtered
      .map(([tk, note]) => {
        const st = stockMap.get(tk);
        const metrics = st ? `净利率 ${fmtPct(st.nm)} · 综合股息 ${fmtPct(getActiveTotalYield(st))}` : "";
        const desc = note ? `${note}${metrics ? ` · ${metrics}` : ""}` : (st ? `${st.n} · ${metrics}` : "—");
        return `
          <div class="exclude-row">
            <div class="exclude-row-left">
              <button type="button" class="fav-ticker-link" data-open-ticker="${escHtml(tk)}">${escHtml(tk)}</button>
              <span class="exclude-reason" title="${escHtml(desc)}">${escHtml(desc)}</span>
            </div>
            <button type="button" class="btn btn-text btn-sm" data-remove-fav="${escHtml(tk)}">取消喜欢</button>
          </div>`;
      })
      .join("");
  }

  function getExcludedReason(ticker) {
    const tk = normTicker(ticker);
    if (Object.prototype.hasOwnProperty.call(STATE.localExcluded, tk)) {
      return STATE.localExcluded[tk] || "";
    }
    if (
      STATE.useRepoExclusions &&
      Object.prototype.hasOwnProperty.call(STATE.repoExcluded, tk) &&
      !STATE.unexcludedRepo.has(tk)
    ) {
      return STATE.repoExcluded[tk] || "";
    }
    return "";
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
            : `<span class="source-tag local">本地/云端</span>`;
        return `
          <div class="exclude-row">
            <div class="exclude-row-left">
              <span class="exclude-ticker">${escHtml(tk)}</span>
              ${srcBadge}
              <span class="exclude-reason" title="${escHtml(desc)}">${escHtml(desc)}</span>
            </div>
            <div class="exclude-row-actions">
              <button type="button" class="btn btn-text btn-sm" data-edit-reason="${escHtml(tk)}">改原因</button>
              <button type="button" class="btn btn-text btn-sm" data-restore="${escHtml(tk)}">恢复</button>
            </div>
          </div>`;
      })
      .join("");
  }

  function exportAllListsJson() {
    const payload = buildCombinedPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = DEFAULT_GIST_FILENAME;
    a.click();
    URL.revokeObjectURL(url);
  }

  function applyImportedJson(text, replaceMode) {
    const statusEl = $("import-status-msg");
    try {
      const raw = JSON.parse(text);
      const res = parseListsJson(raw);

      if (res.hasFavorites) {
        if (replaceMode) {
          STATE.favorites = { ...res.favorites };
        } else {
          Object.assign(STATE.favorites, res.favorites);
        }
      }
      if (res.hasExcluded) {
        if (replaceMode) {
          STATE.localExcluded = { ...res.excluded };
        } else {
          Object.assign(STATE.localExcluded, res.excluded);
        }
        for (const tk of Object.keys(res.excluded)) {
          STATE.unexcludedRepo.delete(tk);
        }
      }

      saveLocalStorage();
      scheduleCloudSync();
      updateListBadges();
      applyFiltersAndSort();

      const favN = Object.keys(res.favorites).length;
      const excN = Object.keys(res.excluded).length;
      const parts = [];
      if (res.hasFavorites) parts.push(`${favN} 只喜欢`);
      if (res.hasExcluded) parts.push(`${excN} 只排除`);
      statusEl.className = "paste-hint ok";
      statusEl.textContent = `已成功${replaceMode ? "覆盖" : "合并"}导入：${parts.join("，")}。`;
      showToast(`导入成功：${parts.join("，")}`, null);
    } catch (err) {
      statusEl.className = "paste-hint error";
      statusEl.textContent = `导入失败：${err.message}`;
    }
  }

  // =========================================================================
  // Core Screener Filtering, Sorting & Rendering
  // =========================================================================

  function getActiveBuyback(stock) {
    if (STATE.mode === "sry") return stock.sry;
    return 0;
  }

  function getActiveTotalYield(stock) {
    if (STATE.mode === "sry") return stock.ty;
    return stock.dy;
  }

  function getPeriodTotalYield(period) {
    if (STATE.mode === "sry") return period.ty;
    return period.dy;
  }

  function getPeriodsForWindow(stock, years) {
    const currentSnap = {
      y: "TTM",
      nm: stock.nm,
      dy: stock.dy,
      sry: stock.sry,
      ty: stock.ty,
    };
    if (years <= 1) return [currentSnap];
    const hist = Array.isArray(stock.hist) ? stock.hist : [];
    if (hist.length >= years) {
      return hist.slice(0, years);
    }
    // For 5Y when annual statement feed provides 4 fiscal years, combine current TTM + 4 annual FYs
    if (years === 5 && hist.length === 4) {
      return [currentSnap, ...hist];
    }
    return hist;
  }

  function periodPasses(p, minNM, minTY) {
    const ty = getPeriodTotalYield(p);
    if (minNM !== null && (p.nm === null || p.nm === undefined || p.nm <= minNM)) {
      return false;
    }
    if (minTY !== null && (ty === null || ty === undefined || ty <= minTY)) {
      return false;
    }
    return true;
  }

  function passesConsecutiveYears(stock, years, minNM, minTY) {
    if (years <= 1) {
      return periodPasses(
        { nm: stock.nm, dy: stock.dy, ty: stock.ty },
        minNM,
        minTY
      );
    }
    const periods = getPeriodsForWindow(stock, years);
    if (periods.length < years) return false;
    return periods.every((p) => periodPasses(p, minNM, minTY));
  }

  function buildStreakCell(stock) {
    const years = STATE.consecutiveYears;
    const minNM = STATE.minNetMargin;
    const minTY = STATE.minTotalYield;
    const periods = getPeriodsForWindow(stock, Math.max(years, 3));
    if (!periods.length) return `<span class="val-muted">—</span>`;
    const display = periods.slice(0, years === 5 ? 5 : Math.min(periods.length, years === 1 ? 3 : years));
    const passCount = display.filter((p) => periodPasses(p, minNM, minTY)).length;
    const tip = display
      .map((p) => `${p.y}: 净利率 ${fmtPct(p.nm)}, 综合股息 ${fmtPct(getPeriodTotalYield(p))}`)
      .join(" | ");
    const dots = display
      .slice()
      .reverse()
      .map((p) => `<i class="streak-dot ${periodPasses(p, minNM, minTY) ? "pass" : "fail"}"></i>`)
      .join("");
    return `
      <div class="streak-cell" title="${escHtml(tip)}">
        <span class="streak-dots">${dots}</span>
        <span class="streak-label">${passCount}/${display.length}年</span>
      </div>`;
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
    const years = STATE.consecutiveYears;
    const effExcluded = STATE.applyExclusions ? getEffectiveExcludedMap() : null;

    const filtered = [];
    let excludedHits = 0;

    if (q) {
      // Global search across ALL US stocks regardless of filters or exclusions
      for (const stock of STATE.allStocks) {
        const hay = `${stock.t} ${stock.n} ${stock.i || ""}`.toLowerCase();
        if (hay.includes(q)) {
          filtered.push(stock);
        }
      }
      // Prioritize exact ticker match (7203 -> 7203.T, 700 -> 0700.HK, 600519 -> 600519.SS) -> prefix -> Market Cap
      const qDigits = /^\d{1,5}$/.test(q) ? q.padStart(4, "0") : "";
      filtered.sort((a, b) => {
        const at = a.t.toLowerCase();
        const bt = b.t.toLowerCase();
        const isExact = (t) =>
          t === q ||
          t === `${q}.t` ||
          t === `${q}.hk` ||
          t === `${q}.ss` ||
          t === `${q}.sz` ||
          (qDigits && t === `${qDigits}.hk`);
        const aExact = isExact(at) ? 2 : at.startsWith(q) || (qDigits && at.startsWith(qDigits)) ? 1 : 0;
        const bExact = isExact(bt) ? 2 : bt.startsWith(q) || (qDigits && bt.startsWith(qDigits)) ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
        return (b.mc || 0) - (a.mc || 0);
      });
    } else {
      for (const stock of STATE.allStocks) {
        if (STATE.favoritesOnly && !isTickerFavorite(stock.t)) {
          continue;
        }

        if (!passesConsecutiveYears(stock, years, minNM, minTY)) {
          continue;
        }
        if (STATE.sector && (stock.s || "Other") !== STATE.sector) {
          continue;
        }
        if (STATE.minMarketCap > 0 && (stock.mc || 0) < STATE.minMarketCap) {
          continue;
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
    }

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
      const emptyMsg = STATE.favoritesOnly
        ? "当前筛选条件下没有已喜欢的股票。你可以点击「不限」放宽阈值，或先给感兴趣的股票点亮 ♥。"
        : "没有符合当前筛选条件的美股，请尝试放宽净利润率或综合股息率阈值。";
      tbody.innerHTML = `<tr><td colspan="10" class="table-state">${emptyMsg}</td></tr>`;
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
      const fav = isTickerFavorite(s.t);
      const excluded = isTickerExcluded(s.t);
      const exReason = excluded ? getExcludedReason(s.t) : "";

      return `
        <tr data-ticker="${escHtml(s.t)}">
          <td>
            <div class="stock-cell">
              <div class="stock-top">
                <span class="ticker-code">${escHtml(s.t)}</span>
                <span class="exchange-badge">${escHtml(s.x || "US")}</span>
              </div>
              <span class="company-name" title="${escHtml(s.n)}">${escHtml(s.n)}</span>
              ${
                excluded
                  ? `<span class="row-excluded-reason" title="${escHtml(exReason || "未填写")}">已排除原因：${escHtml(exReason || "未填写")}</span>`
                  : ""
              }
            </div>
          </td>
          <td class="cell-sector" data-label="行业"><span class="sector-tag">${escHtml(s.s || "Other")}</span></td>
          <td class="num" data-label="市值">${fmtMoney(s.mc)}</td>
          <td class="num" data-label="股价">${fmtPrice(s.p)}</td>
          <td class="num" data-label="净利润率">
            <span class="margin-pill ${nmHigh ? "high" : ""}">${fmtPct(s.nm)}</span>
          </td>
          <td class="num cell-yield" data-label="综合股息率">
            <div class="yield-cell">
              <span class="yield-total ${tyClass}">${fmtPct(ty)}</span>
              ${buildYieldBar(s.dy, STATE.mode === "dy" ? 0 : by)}
            </div>
          </td>
          <td class="num ${dyClass}" data-label="现金股息率">${fmtPct(s.dy)}</td>
          <td class="num ${byClass}" data-label="净回购注销率">${STATE.mode === "dy" ? "—" : fmtPct(by, true)}</td>
          <td class="period-cell" data-label="历年达标">${buildStreakCell(s)}</td>
          <td class="action-cell">
            <div class="row-actions">
              <button
                type="button"
                class="row-heart-btn ${fav ? "is-fav" : ""}"
                data-action-fav="${escHtml(s.t)}"
                aria-label="${fav ? "取消喜欢" : "加入喜欢"}"
                title="${fav ? "取消喜欢" : "加入喜欢 ♥"}"
              >${HEART_SVG}</button>
              <button
                type="button"
                class="row-exclude-btn ${excluded ? "is-excluded" : ""}"
                data-action-exclude="${escHtml(s.t)}"
                title="${excluded ? "点击从排除名单恢复" : "加入排除名单"}"
              >${excluded ? "恢复" : "排除"}</button>
            </div>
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
    const q = STATE.search.trim();

    $("pagination-info").textContent = q
      ? `全局搜索 "${q}"：显示第 ${start}–${end} 条，共 ${total.toLocaleString()} 只美股（已忽略上方筛选与排除限制）`
      : `显示第 ${start}–${end} 条，共 ${total.toLocaleString()} 条结果`;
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

    const fav = isTickerFavorite(stock.t);
    const excluded = isTickerExcluded(stock.t);
    const exReason = excluded ? getExcludedReason(stock.t) : "";

    const shDiff =
      stock.sh_curr !== null && stock.sh_prev !== null ? stock.sh_prev - stock.sh_curr : null;
    const shDiffLabel =
      shDiff === null
        ? "—"
        : shDiff >= 0
          ? `净缩减 ${fmtShares(shDiff)}`
          : `净增发 ${fmtShares(Math.abs(shDiff))}`;

    const isJP = STATE.market === "jp" || stock.t.endsWith(".T");
    const isHK = STATE.market === "hk" || stock.t.endsWith(".HK");
    const isCN = STATE.market === "cn" || stock.t.endsWith(".SS") || stock.t.endsWith(".SZ");
    const jpCode = stock.t.replace(/\.T$/i, "");
    const hkCodeRaw = stock.t.replace(/\.HK$/i, "");
    const hkCodeInt = String(parseInt(hkCodeRaw, 10) || hkCodeRaw);
    const hkCode5 = hkCodeRaw.padStart(5, "0");
    const cnCode = stock.t.replace(/\.(SS|SZ)$/i, "");
    const cnPrefix = stock.t.endsWith(".SS") ? "sh" : "sz";
    const cnTvEx = stock.t.endsWith(".SS") ? "SSE" : "SZSE";
    const yfUrl = `https://finance.yahoo.com/quote/${encodeURIComponent(stock.t)}`;
    const tvUrl = isJP
      ? `https://www.tradingview.com/symbols/TSE-${encodeURIComponent(jpCode)}/`
      : isHK
        ? `https://www.tradingview.com/symbols/HKEX-${encodeURIComponent(hkCodeInt)}/`
        : isCN
          ? `https://www.tradingview.com/symbols/${cnTvEx}-${encodeURIComponent(cnCode)}/`
          : `https://www.tradingview.com/symbols/${encodeURIComponent(stock.t)}/`;
    const primaryFilingLink = isJP
      ? `<a class="ext-link" href="https://kabutan.jp/stock/?code=${encodeURIComponent(jpCode)}" target="_blank" rel="noopener noreferrer">株探 Kabutan ↗</a>`
      : isHK
        ? `<a class="ext-link" href="http://www.aastocks.com/tc/stocks/quote/detail-quote.aspx?symbol=${encodeURIComponent(hkCode5)}" target="_blank" rel="noopener noreferrer">阿思達克 AASTOCKS ↗</a>`
        : isCN
          ? `<a class="ext-link" href="https://quote.eastmoney.com/${cnPrefix}${encodeURIComponent(cnCode)}.html" target="_blank" rel="noopener noreferrer">东方财富 ↗</a><a class="ext-link" href="https://xueqiu.com/S/${cnPrefix.toUpperCase()}${encodeURIComponent(cnCode)}" target="_blank" rel="noopener noreferrer">雪球 ↗</a>`
          : `<a class="ext-link" href="${
              stock.cik
                ? `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(stock.cik)}`
                : `https://www.sec.gov/edgar/searchedgar/companysearch`
            }" target="_blank" rel="noopener noreferrer">SEC EDGAR 财报 ↗</a>`;

    const fiveYearPeriods = (() => {
      const p5 = getPeriodsForWindow(stock, 5);
      if (p5.length >= 5) return p5;
      const cur = { y: "TTM", nm: stock.nm, dy: stock.dy, sry: stock.sry, ty: stock.ty };
      const hist = Array.isArray(stock.hist) ? stock.hist : [];
      if (!hist.length) return [cur];
      return [cur, ...hist].slice(0, 5);
    })();

    const histRowsHtml = fiveYearPeriods
      .map((h) => {
        const tyVal = getPeriodTotalYield(h);
        const ok = periodPasses(h, STATE.minNetMargin, STATE.minTotalYield);
        const tyCls = tyVal !== null && tyVal >= (STATE.minTotalYield ?? 3) ? "val-pos" : tyVal !== null && tyVal < 0 ? "val-neg" : "";
        return `
          <tr>
            <td><strong>${escHtml(h.y)}</strong></td>
            <td class="${tyCls}"><strong>${fmtPct(tyVal)}</strong></td>
            <td>${fmtPct(h.dy)}</td>
            <td class="${h.sry > 0 ? "val-pos" : h.sry < 0 ? "val-neg" : ""}">${fmtPct(h.sry, true)}</td>
            <td>${fmtPct(h.nm)}</td>
            <td class="${ok ? "hist-pass" : "hist-fail"}">${ok ? "✓" : "✕"}</td>
          </tr>`;
      })
      .join("");

    $("drawer-body").innerHTML = `
      <div class="drawer-action-bar">
        <button type="button" class="btn btn-ghost drawer-fav-btn ${fav ? "is-fav" : ""}" id="btn-drawer-toggle-fav">
          ${fav ? "♥ 已喜欢（点击取消）" : "♡ 喜欢此股"}
        </button>
        <button type="button" class="btn btn-ghost drawer-exc-btn ${excluded ? "is-excluded" : ""}" id="btn-drawer-toggle-exclude">
          ${excluded ? "✕ 已排除（点击恢复）" : "排除此股"}
        </button>
      </div>
      ${
        excluded
          ? `
      <div class="drawer-reason-banner">
        <span class="drawer-reason-text"><strong>已排除原因：</strong>${escHtml(exReason || "未填写")}</span>
        <button type="button" class="btn btn-text btn-sm" id="btn-drawer-edit-reason">修改原因</button>
      </div>`
          : ""
      }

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
        <h3>历年近 5 年综合股息明细</h3>
        <div class="table-scroll">
          <table class="hist-table">
            <thead>
              <tr>
                <th>年份</th>
                <th>综合股息</th>
                <th>现金股息</th>
                <th>净注销率</th>
                <th>净利润率</th>
                <th>达标</th>
              </tr>
            </thead>
            <tbody>
              ${histRowsHtml}
            </tbody>
          </table>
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
        <h3>总股本净注销明细 — 严格注销口径 (${escHtml(stock.sh_per || "YoY")})</h3>
        <div class="kv-list">
          <div class="kv-row">
            <span class="kv-key">上年已发行总股本</span>
            <span class="kv-val">${fmtShares(stock.sh_prev)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">最新已发行总股本</span>
            <span class="kv-val">${fmtShares(stock.sh_curr)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">同比总股本净变化</span>
            <span class="kv-val ${shDiff > 0 ? "val-pos" : shDiff < 0 ? "val-neg" : ""}">${shDiffLabel}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">净回购注销率 (Share Issued)</span>
            <span class="kv-val ${stock.sry > 0 ? "val-pos" : stock.sry < 0 ? "val-neg" : ""}">${fmtPct(stock.sry, true)}</span>
          </div>
        </div>
        <p class="drawer-note">
          注：取自资产负债表「已发行总股本（Share Issued）」，光回购不注销不计入，只有真正办理注销才会减少总股本，增发/转股将直接扣减。
        </p>
      </div>

      <div class="drawer-section">
        <h3>原始财报与行情核验</h3>
        <div class="external-links">
          ${primaryFilingLink}
          <a class="ext-link" href="${yfUrl}" target="_blank" rel="noopener noreferrer">Yahoo Finance ↗</a>
          <a class="ext-link" href="${tvUrl}" target="_blank" rel="noopener noreferrer">TradingView ↗</a>
        </div>
      </div>
    `;

    $("btn-drawer-toggle-fav").addEventListener("click", () => toggleFavorite(stock.t));
    $("btn-drawer-toggle-exclude").addEventListener("click", () => {
      if (isTickerExcluded(stock.t)) {
        restoreTicker(stock.t, true);
      } else {
        openExcludeReasonModal(stock.t);
      }
    });
    const editReasonBtn = $("btn-drawer-edit-reason");
    if (editReasonBtn) {
      editReasonBtn.addEventListener("click", () => openExcludeReasonModal(stock.t));
    }

    $("drawer-backdrop").hidden = false;
    const drawer = $("detail-drawer");
    drawer.setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => drawer.classList.add("open"));
  }

  function openExcludeReasonModal(ticker) {
    const tk = normTicker(ticker);
    const stock = STATE.allStocks.find((s) => s.t === tk);
    const existing = isTickerExcluded(tk) ? getExcludedReason(tk) : "";
    STATE.pendingExcludeTicker = tk;
    $("exclude-reason-title").textContent = existing ? `修改 ${tk} 排除原因` : `排除 ${tk}`;
    $("exclude-reason-subtitle").textContent = stock
      ? `${stock.n} · 净利率 ${fmtPct(stock.nm)} · 综合股息 ${fmtPct(getActiveTotalYield(stock))}`
      : tk;
    const input = $("input-quick-exclude-reason");
    input.value = existing;
    $("exclude-reason-modal-backdrop").hidden = false;
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }

  function closeExcludeReasonModal() {
    STATE.pendingExcludeTicker = null;
    $("exclude-reason-modal-backdrop").hidden = true;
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
      "Favorite",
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
        isTickerFavorite(s.t) ? "YES" : "",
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

  function syncFavoritesOnlyUI() {
    $("chk-favorites-only").checked = STATE.favoritesOnly;
  }

  function switchModalTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      const active = b.dataset.tab === tabId;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.hidden = p.id !== tabId;
    });
    if (tabId === "tab-favorites") renderFavoritesModalList();
    if (tabId === "tab-exclusions") renderExclusionModalList();
    if (tabId === "tab-cloud") {
      $("input-gist-token").value = STATE.gistToken;
      $("input-gist-id").value = STATE.gistId;
      setSyncStatus(STATE.syncState);
    }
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

    // Consecutive years segmented buttons (1Y / 3Y / 5Y)
    document.querySelectorAll(".year-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".year-btn").forEach((b) => {
          b.classList.remove("active");
          b.setAttribute("aria-pressed", "false");
        });
        btn.classList.add("active");
        btn.setAttribute("aria-pressed", "true");
        STATE.consecutiveYears = Number(btn.dataset.years) || 3;
        STATE.page = 1;
        applyFiltersAndSort();
      });
    });

    // Buyback mode segmented buttons
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".mode-btn").forEach((b) => {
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

    $("chk-favorites-only").addEventListener("change", (e) => {
      STATE.favoritesOnly = e.target.checked;
      syncFavoritesOnlyUI();
      STATE.page = 1;
      applyFiltersAndSort();
    });

    $("chk-apply-exclusions").addEventListener("change", (e) => {
      STATE.applyExclusions = e.target.checked;
      STATE.page = 1;
      applyFiltersAndSort();
    });

    $("btn-reset").addEventListener("click", () => {
      STATE.minNetMargin = 10;
      STATE.minTotalYield = 3;
      STATE.consecutiveYears = 3;
      STATE.search = "";
      STATE.sector = "";
      STATE.minMarketCap = 0;
      STATE.favoritesOnly = false;
      STATE.applyExclusions = true;
      STATE.page = 1;

      $("input-net-margin").value = "10";
      $("input-total-yield").value = "3";
      syncPresetChips("input-net-margin", 10);
      syncPresetChips("input-total-yield", 3);
      $("input-search").value = "";
      $("select-sector").value = "";
      $("select-mcap").value = "0";
      syncFavoritesOnlyUI();
      $("chk-apply-exclusions").checked = true;

      document.querySelector('.year-btn[data-years="3"]').click();
      document.querySelector('.mode-btn[data-mode="sry"]').click();
    });

    // Sync sort UI (desktop headers + mobile sort bar)
    const syncSortUI = () => {
      document.querySelectorAll("th.sortable").forEach((el) => {
        el.classList.remove("active-sort", "sort-asc", "sort-desc");
        if (el.dataset.sort === STATE.sortKey) {
          el.classList.add("active-sort", STATE.sortDir === "asc" ? "sort-asc" : "sort-desc");
        }
      });
      const mobSel = $("mobile-sort-select");
      const mobDir = $("mobile-sort-dir");
      if (mobSel) mobSel.value = STATE.sortKey;
      if (mobDir) mobDir.textContent = STATE.sortDir === "asc" ? "升序 ▲" : "降序 ▼";
    };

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
        syncSortUI();
        STATE.page = 1;
        applyFiltersAndSort();
      });
    });

    // Mobile sort bar
    const mobSortSel = $("mobile-sort-select");
    const mobSortDir = $("mobile-sort-dir");
    if (mobSortSel) {
      mobSortSel.addEventListener("change", (e) => {
        STATE.sortKey = e.target.value;
        STATE.sortDir = STATE.sortKey === "t" || STATE.sortKey === "s" ? "asc" : "desc";
        syncSortUI();
        STATE.page = 1;
        applyFiltersAndSort();
      });
    }
    if (mobSortDir) {
      mobSortDir.addEventListener("click", () => {
        STATE.sortDir = STATE.sortDir === "desc" ? "asc" : "desc";
        syncSortUI();
        STATE.page = 1;
        applyFiltersAndSort();
      });
    }

    // Table row clicks: Heart, Exclude, or Detail Drawer
    $("table-body").addEventListener("click", (e) => {
      const favBtn = e.target.closest("button[data-action-fav]");
      if (favBtn) {
        e.stopPropagation();
        toggleFavorite(favBtn.dataset.actionFav);
        return;
      }
      const exBtn = e.target.closest("button[data-action-exclude]");
      if (exBtn) {
        e.stopPropagation();
        const tk = exBtn.dataset.actionExclude;
        if (isTickerExcluded(tk)) {
          restoreTicker(tk, true);
        } else {
          openExcludeReasonModal(tk);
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

    // My Lists & Cloud Sync Modal
    $("btn-exclusions").addEventListener("click", () => {
      $("chk-use-repo-exclusions").checked = STATE.useRepoExclusions;
      renderFavoritesModalList();
      renderExclusionModalList();
      $("input-gist-token").value = STATE.gistToken;
      $("input-gist-id").value = STATE.gistId;
      setSyncStatus(STATE.syncState);
      $("exclude-modal-backdrop").hidden = false;
    });
    $("btn-close-exclude-modal").addEventListener("click", () => {
      $("exclude-modal-backdrop").hidden = true;
    });
    $("exclude-modal-backdrop").addEventListener("click", (e) => {
      if (e.target === $("exclude-modal-backdrop")) $("exclude-modal-backdrop").hidden = true;
    });

    // Modal tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchModalTab(btn.dataset.tab));
    });

    // Favorites tab actions
    $("btn-add-fav").addEventListener("click", () => {
      const tkInput = $("input-fav-ticker");
      const noteInput = $("input-fav-note");
      const tk = normTicker(tkInput.value);
      if (!tk) return;
      addFavorite(tk, noteInput.value, false);
      tkInput.value = "";
      noteInput.value = "";
      tkInput.focus();
    });
    $("input-fav-ticker").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-add-fav").click();
    });
    $("input-fav-note").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-add-fav").click();
    });
    $("input-search-favorites").addEventListener("input", renderFavoritesModalList);
    $("btn-export-all-json-1").addEventListener("click", exportAllListsJson);
    $("btn-clear-favorites").addEventListener("click", () => {
      if (!Object.keys(STATE.favorites).length) return;
      STATE.favorites = {};
      saveLocalStorage();
      scheduleCloudSync();
      updateListBadges();
      applyFiltersAndSort();
      showToast("已清空喜欢列表", null);
    });
    $("favorites-list-wrap").addEventListener("click", (e) => {
      const rem = e.target.closest("button[data-remove-fav]");
      if (rem) {
        removeFavorite(rem.dataset.removeFav, false);
        return;
      }
      const openBtn = e.target.closest("button[data-open-ticker]");
      if (openBtn) {
        $("exclude-modal-backdrop").hidden = true;
        openDrawer(openBtn.dataset.openTicker);
      }
    });

    // Exclusions tab actions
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
    $("btn-export-exclude-json").addEventListener("click", exportAllListsJson);

    $("btn-clear-local-exclusions").addEventListener("click", () => {
      if (!Object.keys(STATE.localExcluded).length && !STATE.unexcludedRepo.size) return;
      STATE.localExcluded = {};
      STATE.unexcludedRepo.clear();
      saveLocalStorage();
      scheduleCloudSync();
      updateListBadges();
      applyFiltersAndSort();
      showToast("已清空本地排除名单", null);
    });

    $("chk-use-repo-exclusions").addEventListener("change", (e) => {
      STATE.useRepoExclusions = e.target.checked;
      saveLocalStorage();
      updateListBadges();
      applyFiltersAndSort();
    });

    $("input-search-excluded").addEventListener("input", renderExclusionModalList);

    $("exclude-list-wrap").addEventListener("click", (e) => {
      const editBtn = e.target.closest("button[data-edit-reason]");
      if (editBtn) {
        openExcludeReasonModal(editBtn.dataset.editReason);
        return;
      }
      const btn = e.target.closest("button[data-restore]");
      if (!btn) return;
      restoreTicker(btn.dataset.restore, false);
    });

    // Cloud Sync (GitHub Gist) actions
    $("btn-gist-create").addEventListener("click", createSecretGist);
    $("btn-gist-connect-pull").addEventListener("click", () => pullFromGist(false));
    $("btn-gist-push").addEventListener("click", () => pushToGist(false));
    $("btn-gist-disconnect").addEventListener("click", disconnectGist);

    // Undo Toast button
    $("btn-toast-undo").addEventListener("click", () => {
      if (typeof STATE.lastUndoAction === "function") {
        STATE.lastUndoAction();
      }
      $("toast").hidden = true;
      STATE.lastUndoAction = null;
    });

    // Quick Exclude Reason Modal
    const confirmQuickExclude = () => {
      const tk = STATE.pendingExcludeTicker;
      if (!tk) return;
      const reason = $("input-quick-exclude-reason").value.trim();
      closeExcludeReasonModal();
      excludeTicker(tk, reason, true);
    };
    $("btn-confirm-quick-exclude").addEventListener("click", confirmQuickExclude);
    $("btn-cancel-quick-exclude").addEventListener("click", closeExcludeReasonModal);
    $("btn-close-reason-modal").addEventListener("click", closeExcludeReasonModal);
    $("exclude-reason-modal-backdrop").addEventListener("click", (e) => {
      if (e.target === $("exclude-reason-modal-backdrop")) closeExcludeReasonModal();
    });
    $("input-quick-exclude-reason").addEventListener("keydown", (e) => {
      if (e.key === "Enter") confirmQuickExclude();
    });
    $("reason-chips").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip[data-reason]");
      if (!chip) return;
      const input = $("input-quick-exclude-reason");
      const val = chip.dataset.reason;
      if (!input.value.trim()) {
        input.value = val;
      } else if (!input.value.includes(val)) {
        input.value = `${input.value.trim()}；${val}`;
      }
      input.focus();
    });

    // Escape key closes drawer & modals
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("exclude-reason-modal-backdrop").hidden) {
          closeExcludeReasonModal();
          return;
        }
        closeDrawer();
        $("modal-backdrop").hidden = true;
        $("exclude-modal-backdrop").hidden = true;
      }
    });

    // Market switcher buttons (US / JP)
    document.querySelectorAll(".market-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = btn.dataset.market;
        if (m && m !== STATE.market) {
          switchMarket(m);
        }
      });
    });

    // CSV export
    $("btn-export-csv").addEventListener("click", exportCsv);
  }

  function updateMarketChrome() {
    const cfg = getMarketCfg();
    const mark = $("brand-mark");
    mark.textContent = cfg.code;
    mark.classList.toggle("jp", STATE.market === "jp");
    mark.classList.toggle("hk", STATE.market === "hk");
    mark.classList.toggle("cn", STATE.market === "cn");
    $("brand-title").textContent = cfg.title;
    $("brand-sub").textContent = cfg.sub;
    $("input-search").placeholder = cfg.searchPlaceholder;

    document.querySelectorAll(".market-btn").forEach((btn) => {
      const active = btn.dataset.market === STATE.market;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    const mcapSel = $("select-mcap");
    mcapSel.innerHTML = cfg.mcapOptions
      .map((o) => `<option value="${o.val}">${escHtml(o.label)}</option>`)
      .join("");
    mcapSel.value = "0";
    STATE.minMarketCap = 0;
  }

  async function loadMarket(market) {
    STATE.market = MARKET_CONFIG[market] ? market : "us";
    const cfg = getMarketCfg();
    updateMarketChrome();
    closeDrawer();

    STATE.sector = "";
    STATE.page = 1;

    if (STATE.marketCache[STATE.market]) {
      const cached = STATE.marketCache[STATE.market];
      STATE.meta = cached.meta;
      STATE.allStocks = cached.stocks;
      renderFreshness();
      populateSectors();
      applyFiltersAndSort();
      return;
    }

    $("freshness-text").textContent = `正在加载全${cfg.label}数据...`;
    $("table-body").innerHTML = `<tr><td colspan="10" class="table-state">正在加载全${cfg.label}财报数据...</td></tr>`;

    try {
      const resp = await fetch(cfg.dataUrl, { cache: "no-cache" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = await resp.json();
      const meta = payload.meta || {};
      const stocks = Array.isArray(payload.stocks) ? payload.stocks : [];
      STATE.marketCache[STATE.market] = { meta, stocks };
      STATE.meta = meta;
      STATE.allStocks = stocks;

      renderFreshness();
      populateSectors();
      applyFiltersAndSort();
    } catch (err) {
      $("freshness-text").textContent = `${cfg.label}数据加载失败`;
      $("table-body").innerHTML = `
        <tr>
          <td colspan="10" class="table-state">
            无法加载 <code>${escHtml(cfg.dataUrl)}</code>（${escHtml(err.message)}）。请确认 GitHub Actions 数据更新任务已完成。
          </td>
        </tr>`;
    }
  }

  function renderFreshness() {
    const cfg = getMarketCfg();
    const updatedStr = STATE.meta && STATE.meta.updated_at
      ? new Date(STATE.meta.updated_at).toLocaleString("zh-CN", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "未知";
    $("freshness-text").textContent = `已扫描 ${STATE.allStocks.length.toLocaleString()} 只${cfg.label} · 更新于 ${updatedStr}`;
  }

  function switchMarket(market) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("market", market);
      window.history.replaceState({}, "", url.toString());
    } catch {
      // Ignore history API errors
    }
    loadMarket(market);
  }

  async function loadRepoExclusions() {
    try {
      const resp = await fetch("./data/excluded.json", { cache: "no-cache" });
      if (!resp.ok) return;
      const raw = await resp.json();
      const parsed = parseListsJson(raw);
      STATE.repoExcluded = parsed.excluded || {};
    } catch {
      STATE.repoExcluded = {};
    }
  }

  async function init() {
    loadLocalStorage();
    bindEvents();
    await loadRepoExclusions();
    updateListBadges();

    // Auto-pull latest lists from private GitHub Gist if configured
    if (STATE.gistId && STATE.gistToken) {
      pullFromGist(true);
    } else {
      setSyncStatus("idle");
    }

    const params = new URLSearchParams(window.location.search);
    const reqMarket = (params.get("market") || "").toLowerCase();
    const initialMarket = MARKET_CONFIG[reqMarket] ? reqMarket : "us";
    await loadMarket(initialMarket);
  }

  init();
})();
