// 曜金手札 · LENORMAND — Modular Application Controller

import { DECK, cardById, fmtCard, getCardArtSvg, parseCardsString, detectCardsInText } from "./deck.js";
import {
  SPREAD_DEFS,
  normalizeSpreadId,
  getSpreadDef,
  matchesSpreadFilter,
  normalizeClarifiers,
  getAllClarifierIds,
  formatSpreadForPrompt,
  renderListSpreadSummary,
  renderMiniCardHtml,
  renderVisualSpreadHtml,
  renderSpreadFilterBarHtml
} from "./spreads.js";
import {
  DEFAULT_PROMPT,
  todayStr,
  loadAppDatabase,
  saveAppState,
  saveApiConfig,
  saveSyncConfig,
  storePhotoData,
  resolvePhotoSrc,
  removePhotoById,
  exportFullBackupPayload,
  importBackupPayload
} from "./db.js";
import { escHtml, renderMarkdown } from "./markdown.js";
import { renderProposalCardHtml } from "./tools.js";
import { isOpenAiEndpoint, streamAiCompletion } from "./ai.js";
import { pushBackupToGist, pullBackupFromGist } from "./sync.js";

const BUILTIN_THEMES = [
  {
    id: "obsidian",
    name: "曜金黑 · Obsidian Atelier",
    desc: "微噪点黑曜石 · 烫金双线画框 · 3D 鎏金光影",
    swatches: ["#0A090B", "#CCA96B", "#F7EAD0"],
    meta: "#0A090B"
  },
  {
    id: "y2k",
    name: "千禧机械 · Y2K 98",
    desc: "Win98 银灰 3D 机械按键 · 物理下沉手感 · 横线记事本",
    swatches: ["#D4D0C8", "#0A246A", "#FFFFFF"],
    meta: "#D4D0C8"
  },
  {
    id: "parchment",
    name: "羊皮手札 · Ivory Parchment",
    desc: "暖棉纸肌理 · 墨金朱砂印章 · 日间户外高对比阅读",
    swatches: ["#F5EFE4", "#9C3A2E", "#8A6427"],
    meta: "#F5EFE4"
  },
  {
    id: "cyber",
    name: "霓虹复仇 · Split Cyber",
    desc: "双影奇境赛博雨夜 · 摩天高楼剪影与霓虹细雨",
    swatches: ["#070914", "#00F0FF", "#FF2A85"],
    meta: "#070914"
  },
  {
    id: "aero",
    name: "水境琉璃 · Frutiger Aero",
    desc: "千禧天蓝晴空 · 液态玻璃质感与上浮高光气泡",
    swatches: ["#1B9BE2", "#6FE6CC", "#FFFFFF"],
    meta: "#1283D6"
  }
];

// Global Runtime State
let state = null;
let apiCfg = null;
let syncCfg = null;

let activeTab = "cast";
let dailyStatusFilter = "all";
let archiveStatusFilter = "all";
let archiveViewMode = "timeline"; // "timeline" | "collections"
let activeCollectionName = "";
let collSelectedIds = new Set();
let searchScope = "all";
const spreadFilters = {
  daily: { count: "all", layout: "all" },
  archive: { count: "all", layout: "all" },
  search: { count: "all", layout: "all" }
};

let codexFilter = "lit";
let canonOpen = true;
let pickerMode = "main"; // "main" | "sub"
let pickerAnchorSlot = 0; // -1 = general, 0..N = mainCards[slot]
let stagedDockCollapsed = false;
let pendingMainPhoto = "";
let pendingDetailPhoto = "";
let activeRecordId = "";
let activeCardId = 1;
let rmType = "daily";
let rmStatus = "pending";
let rmDraftClarifiers = {};
let ruleNoteCtx = null;
let cssModalCtx = null;

let mainAbortCtrl = null;
let detailAbortCtrl = null;
let toastTimer = null;

// =========================================================================
// HELPERS: IMAGE COMPRESSION, TOAST, CONFIRM, LIGHTBOX, IOS VIEWPORT
// =========================================================================
const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast-pill");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2500);
}

function openConfirm(title, body, onConfirm) {
  $("cfm-title").textContent = title;
  $("cfm-body").textContent = body;
  $("cfm-ok").onclick = () => {
    $("confirm-modal").classList.add("hidden");
    onConfirm?.();
  };
  $("confirm-modal").classList.remove("hidden");
}

function openLightbox(src) {
  if (!src) return;
  $("lightbox-img").src = src;
  $("lightbox-mask").classList.remove("hidden");
}

function autoGrow(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 98) + "px";
}

function compressPhotoFile(file, maxDim = 900) {
  return new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onerror = () => reject(new Error("读取图片失败"));
    rd.onload = (ev) => {
      const img = new Image();
      img.onerror = () => reject(new Error("不支持的图片格式"));
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w >= h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.8));
      };
      img.src = ev.target.result;
    };
    rd.readAsDataURL(file);
  });
}

function getResolvedCustomFaces() {
  const out = {};
  for (const [cid, ref] of Object.entries(state?.customCardFaces || {})) {
    const url = resolvePhotoSrc(ref);
    if (url) out[cid] = url;
  }
  return out;
}

function persistState() {
  saveAppState(state).catch((err) => {
    console.warn("Save failed:", err);
    showToast("本地存储写入异常，建议导出备份");
  });
}

function setupIosViewportAdapter() {
  const vv = window.visualViewport;
  const syncViewport = () => {
    if (window.innerWidth >= 540) {
      document.documentElement.style.removeProperty("--app-height");
      document.documentElement.style.removeProperty("--app-top");
      document.body.classList.remove("keyboard-open");
      return;
    }
    if (!vv) return;
    // Prevent iOS Safari from pushing the layout viewport above the visible screen
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    const vh = Math.round(vv.height);
    const top = Math.max(0, Math.round(vv.offsetTop));
    const kbOpen = window.innerHeight - vv.height > 110;
    document.documentElement.style.setProperty("--app-height", `${vh}px`);
    document.documentElement.style.setProperty("--app-top", `${top}px`);
    document.body.classList.toggle("keyboard-open", kbOpen);

    if (kbOpen) {
      const chatPane = $("chat-messages");
      if (chatPane && !$("cast-chat").classList.contains("hidden")) {
        chatPane.scrollTop = chatPane.scrollHeight;
      }
      const detailPane = $("detail-scroll-pane");
      if (detailPane && !$("detail-overlay").classList.contains("hidden")) {
        detailPane.scrollTop = detailPane.scrollHeight;
      }
    }
  };

  if (vv) {
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
  }
  window.addEventListener("resize", syncViewport);
  document.addEventListener("focusin", () => {
    requestAnimationFrame(syncViewport);
    setTimeout(syncViewport, 120);
    setTimeout(syncViewport, 320);
  });
  document.addEventListener("focusout", () => {
    setTimeout(() => {
      window.scrollTo(0, 0);
      syncViewport();
    }, 80);
  });
  syncViewport();
}

function setupHeroTiltEffect() {
  const card = $("hero-cast-card");
  if (!card) return;
  const onMove = (clientX, clientY) => {
    if (document.body.getAttribute("data-theme") === "y2k") return;
    const rect = card.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const rx = ((0.5 - y) * 9).toFixed(2);
    const ry = ((x - 0.5) * 9).toFixed(2);
    card.style.setProperty("--rx", `${rx}deg`);
    card.style.setProperty("--ry", `${ry}deg`);
    card.style.setProperty("--sx", `${(x * 100).toFixed(1)}%`);
    card.style.setProperty("--sy", `${(y * 100).toFixed(1)}%`);
  };
  const reset = () => {
    card.style.setProperty("--rx", "0deg");
    card.style.setProperty("--ry", "0deg");
    card.style.setProperty("--sx", "50%");
    card.style.setProperty("--sy", "24%");
  };
  card.addEventListener("pointermove", (e) => onMove(e.clientX, e.clientY));
  card.addEventListener("pointerleave", reset);
  card.addEventListener("pointercancel", reset);
}

// =========================================================================
// THEME ENGINE
// =========================================================================
function syncViewportThemeColor(fallbackHex = "#0A090B") {
  const apply = () => {
    const cs = getComputedStyle(document.body);
    const bgVar = cs.getPropertyValue("--bg").trim() || fallbackHex;
    document.documentElement.style.backgroundColor = bgVar;
    $("meta-theme-color")?.setAttribute("content", bgVar.startsWith("#") ? bgVar : fallbackHex);
  };
  apply();
  requestAnimationFrame(apply);
}

function applyActiveTheme(themeKey) {
  state.theme = themeKey || "obsidian";
  const overrideStyleEl = $("builtin-theme-override-style");
  let fallbackMeta = "#0A090B";

  if (state.theme.startsWith("custom:")) {
    const cid = state.theme.slice(7);
    const found = state.standaloneThemes.find((t) => t.id === cid);
    document.body.setAttribute("data-theme", "obsidian");
    overrideStyleEl.textContent = found ? found.css : "";
  } else {
    const valid = BUILTIN_THEMES.some((t) => t.id === state.theme) ? state.theme : "obsidian";
    state.theme = valid;
    document.body.setAttribute("data-theme", valid);
    overrideStyleEl.textContent = state.themeOverrides?.[valid] || "";
    fallbackMeta = BUILTIN_THEMES.find((t) => t.id === valid)?.meta || "#0A090B";
  }
  syncViewportThemeColor(fallbackMeta);
  persistState();
  renderThemesPanel();
}

function renderThemesPanel() {
  const box = $("builtin-themes-box");
  if (!box) return;
  box.innerHTML = BUILTIN_THEMES.map((t) => {
    const isCurrent = state.theme === t.id;
    const hasOverride = Boolean((state.themeOverrides?.[t.id] || "").trim());
    return `
      <div class="theme-item-card ${isCurrent ? "is-current" : ""}">
        <div class="theme-item-top" data-apply-theme="${t.id}">
          <div style="min-width:0;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="panel-title">${escHtml(t.name)}</span>
              ${hasOverride ? `<span class="status-pill">已覆盖</span>` : ""}
            </div>
            <div class="helper-text">${escHtml(t.desc)}</div>
          </div>
          <div class="header-actions">
            <div class="theme-swatch-row">
              ${t.swatches.map((c) => `<span class="theme-swatch" style="background:${c};"></span>`).join("")}
            </div>
            <span class="btn compact-btn ${isCurrent ? "active" : ""}">${isCurrent ? "使用中" : "启用"}</span>
          </div>
        </div>
        <div class="theme-item-foot">
          <button type="button" class="btn compact-btn" style="flex:1;" data-edit-override="${t.id}">🎨 自定义覆盖</button>
          <button type="button" class="btn compact-btn" ${hasOverride ? "" : "disabled"} data-reset-theme="${t.id}">↺ 恢复默认</button>
        </div>
      </div>
    `;
  }).join("");

  const sBox = $("standalone-themes-box");
  if (!state.standaloneThemes.length) {
    sBox.innerHTML = `<div class="helper-text" style="text-align:center; padding:6px 0;">暂无额外独立美化皮肤</div>`;
  } else {
    sBox.innerHTML = state.standaloneThemes.map((st) => {
      const on = state.theme === `custom:${st.id}`;
      return `
        <div class="theme-item-card ${on ? "is-current" : ""}">
          <div class="theme-item-top">
            <div style="flex:1;" data-apply-theme="custom:${escHtml(st.id)}">
              <div class="panel-title">${escHtml(st.name)} ${on ? `<span class="accent-glyph">✦</span>` : ""}</div>
              <div class="helper-text">${st.css.length} 字符 · 点击启用</div>
            </div>
            <div class="header-actions">
              <button type="button" class="btn icon-btn" data-edit-standalone="${escHtml(st.id)}">✎</button>
              <button type="button" class="btn icon-btn" data-del-standalone="${escHtml(st.id)}">×</button>
            </div>
          </div>
        </div>
      `;
    }).join("");
  }
}

// =========================================================================
// NAVIGATION & HOME STAGE
// =========================================================================
function switchTab(tab) {
  activeTab = tab;
  ["cast", "daily", "archives"].forEach((k) => {
    $("view-" + k).classList.toggle("hidden", k !== tab);
    $("nav-" + k).classList.toggle("active", k === tab);
  });
  if (tab === "cast") renderHomeHeaderAndStatus();
  if (tab === "daily") renderDailyTab();
  if (tab === "archives") renderArchivesTab();
}

function renderHomeHeaderAndStatus() {
  const now = new Date();
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const days = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  $("home-date-label").textContent = `${months[now.getMonth()]} ${String(now.getDate()).padStart(2, "0")} · ${days[now.getDay()]}`;

  const dPend = state.records.filter((r) => r.type === "daily" && r.status === "pending").length;
  const aPend = state.records.filter((r) => r.type === "archive" && r.status === "pending").length;
  $("home-sess-cnt").textContent = state.sessions.length ? `(${state.sessions.length})` : "";

  $("home-pending-line").innerHTML = `
    <button type="button" data-jump-pending="daily">
      日笺待印证 <span class="pending-count">${dPend}</span>
    </button>
    <span>·</span>
    <button type="button" data-jump-pending="archives">
      卷宗待验 <span class="pending-count">${aPend}</span> →
    </button>
  `;
}

function enterChatWorkspace() {
  if (!state.activeSessionId || !getActiveSession()) createNewSession(false);
  const s = getActiveSession();
  if (s && s.messages.length > 1 && s.mainCards.length > 0) stagedDockCollapsed = true;
  $("cast-home").classList.add("hidden");
  $("cast-chat").classList.remove("hidden");
  $("bottom-nav").classList.add("hidden");
  syncToolbarPills();
  renderChatWorkspace();
}

function leaveChatToHome() {
  $("cast-chat").classList.add("hidden");
  $("cast-home").classList.remove("hidden");
  $("bottom-nav").classList.remove("hidden");
  renderHomeHeaderAndStatus();
}

function syncToolbarPills() {
  const webOn = Boolean(state.webSearchEnabled);
  const toolsOn = state.toolsEnabled !== false;
  const hasTavily = Boolean((apiCfg?.tavilyKey || "").trim());
  const webText = hasTavily ? "🌐 联网 (Tavily)" : "🌐 联网已开";
  $("web-btn-main")?.classList.toggle("active", webOn);
  $("web-btn-detail")?.classList.toggle("active", webOn);
  const wpMain = $("web-pill-main");
  const wpDetail = $("web-pill-detail");
  if (wpMain) { wpMain.textContent = webText; wpMain.classList.toggle("hidden", !webOn); }
  if (wpDetail) { wpDetail.textContent = webText; wpDetail.classList.toggle("hidden", !webOn); }
  $("tools-pill-main")?.classList.toggle("hidden", !toolsOn);
}

// =========================================================================
// CHAT WORKSPACE, VISUAL SPREAD DOCK & SLOT-BOUND 36-CARD PICKER
// =========================================================================
function getActiveSession() {
  return state.sessions.find((s) => s.id === state.activeSessionId) || null;
}

function createNewSession(closeDrawer = true) {
  const id = "sess_" + Date.now();
  state.sessions.unshift({
    id,
    title: "新起一局",
    spread: "three_line",
    mainCards: [],
    clarifiers: {},
    archivedRecordId: "",
    messages: [
      {
        role: "assistant",
        text: "牌桌已备好。点下方 **「🃏 选牌器」** 排布 **3张线性 / 5张线性 / 5张十字 / 9张九宫格**，选中主牌后可切换到 **「+ 补牌」** 指定为哪张主牌补牌；选完牌直接点发送即可开始流式解牌。\n\n聊完或复盘时，我可以自动弹出 **写入建议卡片** 帮你一键归档入册或沉淀牌感律则。",
        proposals: []
      }
    ]
  });
  state.activeSessionId = id;
  pickerMode = "main";
  pickerAnchorSlot = 0;
  persistState();
  if (closeDrawer) $("sessions-modal").classList.add("hidden");
  if (!$("cast-chat").classList.contains("hidden")) renderChatWorkspace();
  renderHomeHeaderAndStatus();
}

function openSessionsModal() {
  const box = $("sessions-list-container");
  if (!state.sessions.length) {
    box.innerHTML = `<div class="helper-text" style="text-align:center; padding:16px 0;">暂无历史会话</div>`;
  } else {
    box.innerHTML = state.sessions.map((s) => {
      const active = s.id === state.activeSessionId;
      const preview = (s.messages[s.messages.length - 1]?.text || "").replace(/[#*`>|]/g, "").slice(0, 36);
      const sp = getSpreadDef(s.spread, s.mainCards.length);
      return `
        <div class="note-row ${active ? "is-echo" : ""}" style="cursor:pointer;" data-switch-sess="${escHtml(s.id)}">
          <div style="min-width:0; flex:1;">
            <div class="panel-title">${escHtml(s.title)} <span class="rec-spread-tag">${escHtml(sp.short)}</span></div>
            <div class="helper-text" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escHtml(preview)}</div>
          </div>
          <button type="button" class="text-btn" data-del-sess="${escHtml(s.id)}" aria-label="删除会话">×</button>
        </div>
      `;
    }).join("");
  }
  $("sessions-modal").classList.remove("hidden");
}

function renderPickerSpreadTabs(s) {
  const box = $("picker-spread-tabs");
  const defs = [SPREAD_DEFS.three_line, SPREAD_DEFS.five_line, SPREAD_DEFS.five_cross, SPREAD_DEFS.nine_grid, SPREAD_DEFS.free];
  const cur = normalizeSpreadId(s.spread, s.mainCards.length);
  box.innerHTML = defs
    .map((d) => `<button type="button" class="btn compact-btn ${cur === d.id ? "active" : ""}" data-set-spread="${d.id}">${escHtml(d.short)}</button>`)
    .join("");
}

function renderPickerAnchorBar(s) {
  const bar = $("picker-anchor-bar");
  if (pickerMode !== "sub") {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  if (!s.mainCards.length) {
    pickerAnchorSlot = -1;
    bar.innerHTML = `<span class="muted-text">先在「主牌」里选出主牌，即可点选要补牌的目标主牌（当前默认：整组补牌）</span>`;
    return;
  }
  if (pickerAnchorSlot >= s.mainCards.length) pickerAnchorSlot = s.mainCards.length - 1;
  const chips = s.mainCards.map((cid, idx) => {
    const active = pickerAnchorSlot === idx;
    return `<button type="button" class="btn compact-btn ${active ? "active" : ""}" data-anchor-slot="${idx}">补 [${idx + 1}] ${escHtml(cardById(cid)?.zh || cid)}</button>`;
  }).join("");
  const genActive = pickerAnchorSlot === -1;
  bar.innerHTML = `<span class="muted-text">目标：</span>${chips}<button type="button" class="btn compact-btn ${genActive ? "active" : ""}" data-anchor-slot="-1">整组补牌</button>`;
}

function renderPickerGrid(kw = "") {
  const s = getActiveSession();
  if (!s) return;
  renderPickerSpreadTabs(s);
  renderPickerAnchorBar(s);

  const q = (kw || "").trim().toLowerCase();
  const mainSet = new Set(s.mainCards || []);
  const clar = normalizeClarifiers(s.clarifiers);
  const activeClarKey = pickerAnchorSlot >= 0 ? String(pickerAnchorSlot) : "general";
  const activeClarSet = new Set(clar[activeClarKey] || []);
  const allClarSet = new Set(getAllClarifierIds(clar));

  const cards = DECK.filter(
    (c) => !q || c.zh.includes(q) || c.num.includes(q) || String(c.id) === q || c.en.toLowerCase().includes(q) || c.al.some((a) => a.includes(q))
  );

  $("picker-grid").innerHTML = cards.map((c) => {
    const idxMain = (s.mainCards || []).indexOf(c.id);
    const isSelected = pickerMode === "main" ? mainSet.has(c.id) : activeClarSet.has(c.id);
    const badge = idxMain >= 0 ? `(${idxMain + 1})` : allClarSet.has(c.id) ? "(补)" : "";
    return `<button type="button" class="btn picker-card-btn ${isSelected ? "active" : ""}" data-pick-card="${c.id}">${c.num} ${escHtml(c.zh)}${badge}</button>`;
  }).join("");
}

function toggleCardInSession(cid) {
  const s = getActiveSession();
  if (!s) return;
  s.clarifiers = normalizeClarifiers(s.clarifiers);

  if (pickerMode === "main") {
    const existingIdx = s.mainCards.indexOf(cid);
    if (existingIdx >= 0) {
      // Remove main card & re-index clarifiers cleanly
      s.mainCards.splice(existingIdx, 1);
      const nextClar = {};
      for (const [k, arr] of Object.entries(s.clarifiers)) {
        if (k === "general") nextClar.general = arr;
        else {
          const n = Number(k);
          if (n < existingIdx) nextClar[String(n)] = arr;
          else if (n > existingIdx) nextClar[String(n - 1)] = arr;
        }
      }
      s.clarifiers = nextClar;
    } else {
      s.mainCards.push(cid);
      pickerAnchorSlot = s.mainCards.length - 1;
    }
    if (s.mainCards.length === 5 && s.spread === "three_line") s.spread = "five_line";
    if (s.mainCards.length === 9) s.spread = "nine_grid";
  } else {
    const key = pickerAnchorSlot >= 0 && pickerAnchorSlot < s.mainCards.length ? String(pickerAnchorSlot) : "general";
    const list = s.clarifiers[key] || [];
    if (list.includes(cid)) {
      s.clarifiers[key] = list.filter((x) => x !== cid);
      if (!s.clarifiers[key].length) delete s.clarifiers[key];
    } else {
      s.clarifiers[key] = [...list, cid];
    }
  }

  persistState();
  renderStagedSpreadDock(s);
  renderPickerGrid($("picker-filter-input").value);
}

function renderStagedSpreadDock(s) {
  const sp = getSpreadDef(s.spread, s.mainCards.length);
  $("picker-toggle-lbl").textContent = `选牌 (${sp.short})`;

  const dock = $("staged-spread-dock");
  const allClar = getAllClarifierIds(s.clarifiers);
  const hasAny = s.mainCards.length > 0 || allClar.length > 0;
  if (!hasAny) {
    dock.classList.add("hidden");
    dock.classList.remove("is-collapsed");
    dock.innerHTML = "";
    return;
  }

  dock.classList.remove("hidden");
  dock.classList.toggle("is-collapsed", stagedDockCollapsed);

  if (stagedDockCollapsed) {
    const names = s.mainCards.map((id) => fmtCard(id)).join(" · ");
    const clarNote = allClar.length ? `<span class="dock-collapsed-clar">+${allClar.length}补</span>` : "";
    dock.innerHTML = `
      <div class="dock-collapsed-bar" id="btn-expand-dock" role="button" tabindex="0">
        <span class="dock-collapsed-summary"><span class="accent-glyph">${sp.sym}</span> ${escHtml(names || sp.short)}${clarNote}</span>
        <span class="dock-collapsed-cta">展开牌面 ▾</span>
      </div>
    `;
    return;
  }

  dock.innerHTML = `
    <div class="staged-dock-head">
      <span><span class="accent-glyph">${sp.sym}</span> ${escHtml(sp.label)}（${s.mainCards.length} 张主牌）</span>
      <div class="staged-dock-actions">
        <button type="button" class="text-btn accent-text" id="btn-pop-card">撤回</button>
        <button type="button" class="text-btn" id="btn-clear-cards">清空</button>
        <button type="button" class="text-btn accent-text" id="btn-collapse-dock">收起 ▴</button>
      </div>
    </div>
    ${renderVisualSpreadHtml(s.spread, s.mainCards, s.clarifiers, {
      customFaces: getResolvedCustomFaces(),
      compact: true,
      interactive: false,
      selectedAnchorSlot: pickerMode === "sub" ? pickerAnchorSlot : -1
    })}
  `;
}

function renderGroundingSourcesHtml(sources) {
  if (!Array.isArray(sources) || !sources.length) return "";
  const items = sources.slice(0, 5)
    .map((src) => `<a class="grounding-chip" href="${escHtml(src.uri)}" target="_blank" rel="noopener noreferrer">🌐 ${escHtml(src.title || src.uri)}</a>`)
    .join("");
  return `<div class="grounding-sources"><span class="muted-text">检索来源：</span>${items}</div>`;
}

function renderThreadHtml(messages, scope, isStreaming) {
  const lastIdx = (messages || []).length - 1;
  return (messages || []).map((m, idx) => {
    const photoUrl = resolvePhotoSrc(m.photo);
    if (m.role === "user") {
      const imgHtml = photoUrl ? `<img src="${photoUrl}" class="bubble-photo" data-lightbox-src="${photoUrl}" alt="牌面图">` : "";
      return `<div class="chat-msg-wrap is-user"><div class="chat-bubble user">${imgHtml}<div class="user-msg-text">${escHtml(m.text)}</div></div></div>`;
    }

    const streamingThis = isStreaming && idx === lastIdx;
    const bodyHtml = m.text
      ? renderMarkdown(m.text) + (streamingThis ? `<span class="stream-cursor"></span>` : "")
      : `<span class="muted-text">正在感应牌面</span><span class="stream-cursor"></span>`;

    const proposalsHtml = (m.proposals || [])
      .map((p) => renderProposalCardHtml(p, idx, scope))
      .join("");

    const canRegen = !isStreaming && idx > 0 && idx === lastIdx;
    const toolbarHtml = !streamingThis && m.text
      ? `<div class="bubble-toolbar">
           <button type="button" class="bubble-tool-btn" data-copy-msg="${scope}:${idx}">复制</button>
           ${canRegen ? `<button type="button" class="bubble-tool-btn" data-regen-msg="${scope}">↻ 重新生成</button>` : ""}
         </div>`
      : "";

    return `<div class="chat-msg-wrap is-ai"><div class="chat-bubble ai"><div class="md-content markdown-body"${streamingThis ? ` id="stream-md-${scope}"` : ""}>${bodyHtml}</div>${renderGroundingSourcesHtml(m.sources)}${toolbarHtml}</div>${proposalsHtml}</div>`;
  }).join("");
}

function renderChatWorkspace() {
  const s = getActiveSession();
  if (!s) return;
  $("chat-room-title").textContent = s.title || "新起一局";
  $("chat-model-badge").textContent = apiCfg.apiKey ? apiCfg.model : "点击配置 API Key";
  renderStagedSpreadDock(s);
  syncToolbarPills();

  const streaming = Boolean(mainAbortCtrl);
  const sendBtn = $("btn-send-main");
  sendBtn.textContent = streaming ? "■" : "→";
  sendBtn.classList.toggle("is-stop", streaming);

  const pane = $("chat-messages");
  pane.innerHTML = renderThreadHtml(s.messages, "main", streaming);
  requestAnimationFrame(() => { pane.scrollTop = pane.scrollHeight; });
}

function statusMeta(st) {
  if (st === "settled") return { short: "✦ 落定", full: "✦ 回响·落定", cls: "is-settled", cardCls: "settled" };
  if (st === "explore") return { short: "◎ 探微", full: "◎ 心境·探微", cls: "is-explore", cardCls: "explore" };
  return { short: "◇ 待验", full: "◇ 伏笔·待验", cls: "", cardCls: "" };
}

function getAllCollectionNames() {
  const map = new Map();
  for (const r of state.records || []) {
    const name = String(r.collection || "").trim();
    if (!name) continue;
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(r);
  }
  return Array.from(map.entries())
    .map(([name, recs]) => ({
      name,
      recs: recs.sort((a, b) => (b.date || "").localeCompare(a.date || "")),
      latestDate: recs.reduce((acc, r) => ((r.date || "") > acc ? r.date : acc), "")
    }))
    .sort((a, b) => b.latestDate.localeCompare(a.latestDate));
}

function buildFullSystemPrompt(spread, mainCards = [], clarifiers = {}, recordCtx = null, sessionCtx = null) {
  let base = state.systemPrompt || DEFAULT_PROMPT;
  // Always inject live date & anti-premature-save guard even if user customized their prompt
  base += `\n\n【当前日期与工具纪律】\n- 今天是 ${todayStr()}（写入任何记录日期必须以此为准，严禁编造其他日期）。\n- 严禁在首次解牌或尚未与用户充分讨论完毕时抢跑调用存档/更新/写入律则工具；必须先完成解读并与用户充分交流，等用户明确说“归档/入卷/存档/记入律则/落定”后再调用写入工具。`;

  const jointRecs = sessionCtx?.jointRecordIds?.length
    ? sessionCtx.jointRecordIds
        .map((id) => state.records.find((r) => r.id === id))
        .filter(Boolean)
        .sort((a, b) => (a.date || "").localeCompare(b.date || ""))
    : [];

  const drawn = [
    ...(mainCards || []),
    ...getAllClarifierIds(clarifiers),
    ...jointRecs.flatMap((r) => [...r.mainCards, ...getAllClarifierIds(r.clarifiers)])
  ];
  const drawnSet = new Set(drawn);

  if (state.injectRules !== false) {
    const canonLines = (state.rules.canon || []).map((c) => `- ${c}`).join("\n");

    const monoLines = [];
    Object.entries(state.rules.mono || {}).forEach(([cid, list]) => {
      if (list?.length) {
        const star = drawnSet.has(Number(cid)) ? "★本局抽中 " : "";
        monoLines.push(`- ${star}${fmtCard(cid)}：${list.join("；")}`);
      }
    });

    const echoLines = (state.rules.echoes || []).map((e) => {
      const hit = (e.cards || []).some((id) => drawnSet.has(id)) ? "★相关 " : "";
      return `- ${hit}${(e.cards || []).map(fmtCard).join(" + ")}：${e.text}`;
    });

    base += `\n\n【用户全局读牌通则】\n${canonLines || "无"}\n\n【个人孤影牌感 · MONO】\n${monoLines.join("\n") || "无"}\n\n【个人共鸣组合 · ECHO】\n${echoLines.join("\n") || "无"}`;
  }

  // If this is a Joint Reading session (✦ 合卷参读), inject the complete selected collection dossier!
  if (jointRecs.length) {
    const dossier = jointRecs.map((r, i) => {
      const sm = statusMeta(r.status);
      return `### 第 ${i + 1} 卷：${r.date} · ${r.title}（${sm.full}）\n- ${formatSpreadForPrompt(r.spread, r.mainCards, r.clarifiers)}\n- 初解纪要：${r.initialNote || "无"}\n- 现实回响：${r.outcome || (r.status === "explore" ? "心境·探微类（非现实事件验证）" : "尚在伏笔待验")}`;
    }).join("\n\n");
    base += `\n\n【✦ 合卷参读专题：${sessionCtx.jointCollection || "关联卷宗"}（共 ${jointRecs.length} 卷，按时间正序）】\n${dossier}`;
  }

  // If inside single Record Detail belonging to a collection, auto-attach sibling records from the same collection
  if (recordCtx?.collection) {
    const siblings = state.records
      .filter((r) => r.id !== recordCtx.id && r.collection === recordCtx.collection)
      .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    if (siblings.length) {
      const sibLines = siblings.map((r) => {
        const sm = statusMeta(r.status);
        const note = r.outcome || r.initialNote || "";
        return `- [${r.date}｜${r.title}｜${sm.short}] ${formatSpreadForPrompt(r.spread, r.mainCards, r.clarifiers)} → ${note.slice(0, 110)}`;
      });
      base += `\n\n【同合辑「${recordCtx.collection}」关联卷宗（共 ${siblings.length} 卷，可联合对照）】\n${sibLines.join("\n")}`;
    }
  }

  // Automatically attach up to 4 most relevant historical readings sharing drawn cards (excluding already-attached joint/same-record)
  const excludeIds = new Set([...(sessionCtx?.jointRecordIds || []), ...(recordCtx ? [recordCtx.id] : [])]);
  if (drawn.length && state.records?.length && !jointRecs.length) {
    const scored = state.records
      .filter((r) => !excludeIds.has(r.id))
      .map((r) => {
        const rCards = [...(r.mainCards || []), ...getAllClarifierIds(r.clarifiers)];
        const overlap = rCards.filter((id) => drawnSet.has(id));
        const uniqueOverlap = Array.from(new Set(overlap));
        return { r, score: uniqueOverlap.length * 10 + (r.status === "settled" ? 3 : 0), overlap: uniqueOverlap };
      })
      .filter((x) => x.overlap.length > 0)
      .sort((a, b) => b.score - a.score || (b.r.date || "").localeCompare(a.r.date || ""))
      .slice(0, 4);

    if (scored.length) {
      const histLines = scored.map(({ r, overlap }) => {
        const st = statusMeta(r.status).short;
        const note = r.outcome || r.initialNote || "";
        return `- [${r.date}｜${r.title}｜${st}] 牌面：${r.mainCards.map(fmtCard).join("·")}（重合牌：${overlap.map(fmtCard).join("、")}）→ ${note.slice(0, 100)}`;
      });
      base += `\n\n【过往同牌实战印迹（自动关联，解牌时可参考对比）】\n${histLines.join("\n")}`;
    }
  }

  if (recordCtx) {
    const sm = statusMeta(recordCtx.status);
    base += `\n\n【当前跟进案卷（recordId: ${recordCtx.id}）】\n标题：${recordCtx.date} · ${recordCtx.title}（${recordCtx.type === "daily" ? "日笺" : "卷宗"}｜${sm.full}${recordCtx.collection ? `｜合辑：${recordCtx.collection}` : ""}）\n${formatSpreadForPrompt(recordCtx.spread, recordCtx.mainCards, recordCtx.clarifiers)}\n初解纪要：${recordCtx.initialNote || "无"}\n现实回响：${recordCtx.outcome || (recordCtx.status === "explore" ? "心境·探微类" : "尚在伏笔待印证")}`;
  } else if (mainCards.length || getAllClarifierIds(clarifiers).length) {
    base += `\n\n【当前桌面展牌】\n${formatSpreadForPrompt(spread, mainCards, clarifiers)}`;
  }

  return base;
}

function updateStreamingBubbleDom(scope, paneId, text) {
  const mdEl = $(`stream-md-${scope}`);
  const pane = $(paneId);
  if (!mdEl || !pane) return;
  const nearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 90;
  mdEl.innerHTML = renderMarkdown(text) + `<span class="stream-cursor"></span>`;
  if (nearBottom) pane.scrollTop = pane.scrollHeight;
}

async function runStreamingAiForMain(s) {
  const aiMsg = { role: "assistant", text: "", sources: [], proposals: [] };
  s.messages.push(aiMsg);
  mainAbortCtrl = new AbortController();
  renderChatWorkspace();

  let rafPending = false;
  const scheduleStreamPatch = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      updateStreamingBubbleDom("main", "chat-messages", aiMsg.text);
    });
  };

  try {
    const sys = buildFullSystemPrompt(s.spread, s.mainCards, s.clarifiers, null, s);
    const historyForApi = s.messages.slice(0, -1);
    const result = await streamAiCompletion({
      apiCfg,
      state,
      systemPrompt: sys,
      messages: historyForApi,
      context: { spread: s.spread, mainCards: s.mainCards, clarifiers: s.clarifiers },
      signal: mainAbortCtrl.signal,
      onToken: (partial) => {
        aiMsg.text = partial;
        scheduleStreamPatch();
      },
      onNotice: (note) => showToast(note)
    });
    aiMsg.text = result.text;
    aiMsg.sources = result.sources || [];
    aiMsg.proposals = result.proposals || [];
  } catch (err) {
    if (err.name === "AbortError") {
      aiMsg.text = aiMsg.text ? `${aiMsg.text}\n\n*（已手动停止生成）*` : "*（已取消生成）*";
    } else {
      aiMsg.text = `**请求提示**：${err.message}`;
    }
  } finally {
    mainAbortCtrl = null;
    persistState();
    renderChatWorkspace();
  }
}

async function sendMainChat() {
  if (mainAbortCtrl) {
    mainAbortCtrl.abort();
    return;
  }
  const ta = $("chat-textarea");
  const rawText = ta.value.trim();
  const s = getActiveSession();
  if (!s) return;

  // FIX: Allow sending when cards are staged even if textarea and photo are empty!
  const hasStagedCards = s.mainCards.length > 0;
  if (!rawText && !pendingMainPhoto && !hasStagedCards) return;

  const detected = detectCardsInText(rawText);
  if (detected.length && !s.mainCards.length) {
    s.mainCards = detected.slice(0, 9);
    s.spread = normalizeSpreadId(s.spread, s.mainCards.length);
  }

  let outgoingText = rawText;
  if (!outgoingText && hasStagedCards) {
    outgoingText = `已展牌（${formatSpreadForPrompt(s.spread, s.mainCards, s.clarifiers)}），请结合牌阵与补牌归属为我解读。`;
  } else if (!outgoingText && pendingMainPhoto) {
    outgoingText = "（已附牌面实拍图，请结合拉娜乔治画面与牌序解读）";
  }

  const photoRef = pendingMainPhoto ? await storePhotoData(pendingMainPhoto) : "";
  s.messages.push({ role: "user", text: outgoingText, photo: photoRef });

  if (s.title === "新起一局") {
    s.title = s.mainCards.length >= 2
      ? s.mainCards.slice(0, 4).map((id) => cardById(id)?.zh).join("·")
      : outgoingText.slice(0, 14);
  }

  ta.value = "";
  ta.style.height = "auto";
  pendingMainPhoto = "";
  $("chat-photo-bar").classList.add("hidden");
  $("quick-picker").classList.add("hidden");
  if (s.mainCards.length > 0) stagedDockCollapsed = true;

  persistState();
  await runStreamingAiForMain(s);
}

// =========================================================================
// PROPOSAL ACCEPT / DISMISS EXECUTION (AI FUNCTION CALLING WRITE)
// =========================================================================
function handleProposalAction(action, scope, msgIdx, propId) {
  let msgList = null;
  let activeRec = null;
  let activeSess = null;

  if (scope === "main") {
    activeSess = getActiveSession();
    msgList = activeSess?.messages;
  } else {
    activeRec = state.records.find((r) => r.id === activeRecordId);
    msgList = activeRec?.messages;
  }

  const msg = msgList?.[Number(msgIdx)];
  const prop = msg?.proposals?.find((p) => p.id === propId);
  if (!prop || prop.status !== "pending") return;

  if (action === "dismiss") {
    prop.status = "dismissed";
    persistState();
    scope === "main" ? renderChatWorkspace() : renderDetailOverlay(activeRec);
    return;
  }

  if (prop.tool === "propose_save_record") {
    const p = prop.payload;
    const chatPhotos = activeSess ? (activeSess.messages || []).filter((m) => m.photo).map((m) => m.photo) : [];
    const chatMsgs = activeSess ? activeSess.messages.slice(1).map((m) => ({ ...m, proposals: [] })) : [];
    const newId = "rec_" + Date.now();
    state.records.unshift({
      id: newId,
      type: p.type,
      status: p.status,
      date: p.date || todayStr(),
      spread: normalizeSpreadId(p.spread, p.mainCards.length),
      title: p.title,
      collection: p.collection || "",
      mainCards: p.mainCards,
      clarifiers: normalizeClarifiers(p.clarifiers),
      subCards: getAllClarifierIds(p.clarifiers),
      photos: Array.from(new Set(chatPhotos)),
      initialNote: p.initialNote,
      outcome: p.outcome,
      messages: chatMsgs,
      sourceSessionId: activeSess?.id || "",
      updatedAt: Date.now()
    });
    prop.createdRecordId = newId;
    if (activeSess) activeSess.archivedRecordId = newId;
    prop.status = "accepted";
    showToast(`✦ 已归档入${p.type === "daily" ? "日笺" : "卷宗"}`);
  } else if (prop.tool === "propose_update_record") {
    const p = prop.payload;
    const target = state.records.find((r) => r.id === (p.recordId || activeRecordId));
    if (!target) {
      showToast("未找到对应的记录");
      return;
    }
    if (p.outcome) target.outcome = p.outcome;
    if (p.initialNote) target.initialNote = p.initialNote;
    if (p.status) target.status = p.status;
    if (p.collection !== undefined) target.collection = p.collection;
    target.updatedAt = Date.now();
    prop.status = "accepted";
    showToast("✦ 已更新现实回响与状态");
  } else if (prop.tool === "propose_add_rule") {
    const p = prop.payload;
    if (p.kind === "canon") {
      state.rules.canon = state.rules.canon || [];
      if (!state.rules.canon.includes(p.text)) state.rules.canon.push(p.text);
    } else if (p.kind === "mono" && p.cards.length) {
      const k = String(p.cards[0]);
      state.rules.mono = state.rules.mono || {};
      state.rules.mono[k] = state.rules.mono[k] || [];
      if (!state.rules.mono[k].includes(p.text)) state.rules.mono[k].push(p.text);
    } else if (p.kind === "echo" && p.cards.length) {
      state.rules.echoes = state.rules.echoes || [];
      state.rules.echoes.unshift({ id: "ec_" + Date.now(), cards: p.cards, text: p.text });
    }
    prop.status = "accepted";
    showToast("❖ 已写入牌感律则");
  }

  persistState();
  renderDailyTab();
  renderArchivesTab();
  renderHomeHeaderAndStatus();
  if (scope === "main") renderChatWorkspace();
  else if (activeRec) renderDetailOverlay(activeRec);
}

// =========================================================================
// LISTS: 日笺 (DAILY) & 卷宗 (ARCHIVES) WITH TWO-TIER SPREAD FILTER
// =========================================================================
function renderRecordCardHtml(r, showTypePrefix = false, hideCollectionPill = false) {
  const sm = statusMeta(r.status);
  const sp = getSpreadDef(r.spread, r.mainCards.length);
  const summary = r.status === "settled"
    ? (r.outcome || r.initialNote)
    : (r.initialNote || (r.status === "explore" ? "心境·探微记录..." : "伏笔待后续印证..."));
  const titleText = r.type === "daily"
    ? `${r.date}${r.title && r.title !== "日运" ? ` · ${r.title}` : ""}`
    : `${showTypePrefix ? `卷宗 · ` : ""}${r.title}`;

  const collPill = !hideCollectionPill && r.collection
    ? `<button type="button" class="rec-collection-pill" data-open-collection="${escHtml(r.collection)}">📁 ${escHtml(r.collection)}</button>`
    : "";

  return `
    <article class="record-item ${sm.cardCls}" data-open-record="${escHtml(r.id)}">
      <div class="rec-top-row">
        <span class="rec-date-title">${escHtml(titleText)}</span>
        <div class="rec-meta-right">
          <span class="rec-spread-tag">${escHtml(sp.short)}</span>
          <span class="rec-status-tag ${sm.cls}">${sm.short}</span>
        </div>
      </div>
      ${r.type === "archive" ? `<div class="helper-text" style="margin-bottom:5px; font-family:var(--font-display);">${escHtml(r.date)}</div>` : ""}
      ${collPill}
      ${renderListSpreadSummary(r.mainCards, r.clarifiers, r.spread)}
      <div class="rec-summary">${escHtml(summary)}</div>
    </article>
  `;
}

function renderDailyTab() {
  $("daily-spread-filters").innerHTML = renderSpreadFilterBarHtml(spreadFilters.daily, "daily");
  const pane = $("daily-list-pane");
  const list = state.records
    .filter((r) => r.type === "daily")
    .filter((r) => dailyStatusFilter === "all" || r.status === dailyStatusFilter)
    .filter((r) => matchesSpreadFilter(r, spreadFilters.daily))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  if (!list.length) {
    pane.innerHTML = `
      <div class="panel-card empty-card">
        <div class="empty-glyph">◇</div>
        <div class="empty-title">暂无匹配的日笺</div>
        <div class="empty-sub">点右上角「+ 记日笺」记录今日牌面，或在「展牌」与 AI 聊完后通过建议卡片一键归档。</div>
      </div>
    `;
    return;
  }
  pane.innerHTML = list.map((r) => renderRecordCardHtml(r)).join("");
}

function renderArchivesTab() {
  const colls = getAllCollectionNames();
  $("arch-coll-cnt").textContent = colls.length ? `(${colls.length})` : "";
  $("arch-mode-timeline").classList.toggle("active", archiveViewMode === "timeline");
  $("arch-mode-collections").classList.toggle("active", archiveViewMode === "collections");

  const statusBar = $("archive-status-filters");
  const spreadBar = $("archive-spread-filters");
  const pane = $("archives-list-pane");

  if (archiveViewMode === "collections") {
    statusBar.classList.add("hidden");
    spreadBar.classList.add("hidden");
    if (!colls.length) {
      pane.innerHTML = `
        <div class="panel-card empty-card">
          <div class="empty-glyph">📁</div>
          <div class="empty-title">还没有卷宗合辑</div>
          <div class="empty-sub">把围绕同一主题的多局占卜（例如现实问题 + 心境·探微）在编辑或归档时填入相同的「所属合辑」，即可汇总在这里并一键发起「✦ 合卷参读」。</div>
        </div>
      `;
      return;
    }

    const looseCnt = state.records.filter((r) => r.type === "archive" && !r.collection).length;
    const cardsHtml = colls.map((c) => {
      const nSettled = c.recs.filter((r) => r.status === "settled").length;
      const nPending = c.recs.filter((r) => r.status === "pending").length;
      const nExplore = c.recs.filter((r) => r.status === "explore").length;
      const previewTitles = c.recs.slice(0, 3).map((r) => r.title).join(" · ");
      return `
        <article class="record-item settled coll-cover-card" data-open-collection="${escHtml(c.name)}">
          <div class="rec-top-row">
            <span class="rec-date-title">📁 ${escHtml(c.name)}</span>
            <span class="badge-mono">${escHtml(c.latestDate)}</span>
          </div>
          <div class="coll-stats-chips">
            <span class="coll-stat-chip">共 ${c.recs.length} 卷</span>
            ${nSettled ? `<span class="coll-stat-chip is-settled">✦ 落定 ${nSettled}</span>` : ""}
            ${nPending ? `<span class="coll-stat-chip">◇ 待验 ${nPending}</span>` : ""}
            ${nExplore ? `<span class="coll-stat-chip is-explore">◎ 探微 ${nExplore}</span>` : ""}
          </div>
          <div class="rec-summary">${escHtml(previewTitles)}</div>
        </article>
      `;
    }).join("");

    const looseNote = looseCnt
      ? `<div class="helper-text" style="text-align:center; padding:8px 0;">另有 ${looseCnt} 篇未归入合辑的散卷，可切回「时间线」查看</div>`
      : "";
    pane.innerHTML = cardsHtml + looseNote;
    return;
  }

  statusBar.classList.remove("hidden");
  spreadBar.classList.remove("hidden");
  spreadBar.innerHTML = renderSpreadFilterBarHtml(spreadFilters.archive, "archive");
  const list = state.records
    .filter((r) => r.type === "archive")
    .filter((r) => archiveStatusFilter === "all" || r.status === archiveStatusFilter)
    .filter((r) => matchesSpreadFilter(r, spreadFilters.archive))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  if (!list.length) {
    pane.innerHTML = `
      <div class="panel-card empty-card">
        <div class="empty-glyph">❖</div>
        <div class="empty-title">暂无匹配的卷宗</div>
        <div class="empty-sub">专项问事、五张十字、九宫格或心境·探微都可立卷跟踪，同主题还可归入合辑做合卷参读。</div>
      </div>
    `;
    return;
  }
  pane.innerHTML = list.map((r) => renderRecordCardHtml(r)).join("");
}

function openCollectionOverlay(name) {
  activeCollectionName = String(name || "").trim();
  if (!activeCollectionName) return;
  const recs = state.records.filter((r) => r.collection === activeCollectionName);
  collSelectedIds = new Set(recs.map((r) => r.id));
  renderCollectionOverlay();
  $("collection-overlay").classList.remove("hidden");
}

function renderCollectionOverlay() {
  const recs = state.records
    .filter((r) => r.collection === activeCollectionName)
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));

  $("coll-header-title").textContent = activeCollectionName;
  const nSettled = recs.filter((r) => r.status === "settled").length;
  const nPending = recs.filter((r) => r.status === "pending").length;
  const nExplore = recs.filter((r) => r.status === "explore").length;
  $("coll-stats-line").textContent = `共 ${recs.length} 卷（按时间顺序）· ✦ 落定 ${nSettled} · ◇ 待验 ${nPending} · ◎ 探微 ${nExplore}`;

  const selCount = recs.filter((r) => collSelectedIds.has(r.id)).length;
  const btn = $("btn-launch-joint-read");
  btn.textContent = `✦ 合卷参读 (${selCount})`;
  btn.disabled = selCount === 0;

  const pane = $("collection-records-pane");
  if (!recs.length) {
    pane.innerHTML = `<div class="panel-card empty-card"><div class="helper-text">该合辑下暂无记录，点右上角「+ 立卷」新增。</div></div>`;
    return;
  }

  pane.innerHTML = recs.map((r) => {
    const checked = collSelectedIds.has(r.id);
    return `
      <div class="coll-rec-row">
        <label class="coll-check-wrap">
          <input type="checkbox" class="coll-rec-check" data-coll-check="${escHtml(r.id)}" ${checked ? "checked" : ""}>
        </label>
        ${renderRecordCardHtml(r, false, true)}
      </div>
    `;
  }).join("");
}

async function launchJointReading() {
  const recs = state.records
    .filter((r) => r.collection === activeCollectionName && collSelectedIds.has(r.id))
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  if (!recs.length) {
    showToast("请至少勾选 1 卷记录进行合卷参读");
    return;
  }

  const id = "sess_" + Date.now();
  const summaryLines = recs.map((r, i) => {
    const sm = statusMeta(r.status);
    return `${i + 1}. 【${r.date}｜${r.title}｜${sm.short}】${r.mainCards.map(fmtCard).join(" · ")}`;
  }).join("\n");

  const userOpening = `请对合辑「${activeCollectionName}」下我勾选的 ${recs.length} 卷进行【合卷参读】联合分析：\n${summaryLines}\n\n请重点结合：重复出现的高频牌、同一张牌在不同问题里的语义变化、心境·探微与现实事件牌之间的呼应或落差，以及整体随时间的演变脉络。`;

  const newSess = {
    id,
    title: `合卷 · ${activeCollectionName}`,
    spread: "free",
    mainCards: [],
    clarifiers: {},
    archivedRecordId: "",
    jointRecordIds: recs.map((r) => r.id),
    jointCollection: activeCollectionName,
    messages: [
      {
        role: "assistant",
        text: `已载入合辑 **「${activeCollectionName}」** 共 **${recs.length} 卷** 完整牌面、补牌与复盘回响，准备开始跨局合参。`,
        proposals: []
      },
      {
        role: "user",
        text: userOpening,
        photo: ""
      }
    ]
  };

  state.sessions.unshift(newSess);
  state.activeSessionId = id;
  stagedDockCollapsed = true;
  persistState();

  $("collection-overlay").classList.add("hidden");
  if (activeTab !== "cast") switchTab("cast");
  enterChatWorkspace();
  await runStreamingAiForMain(newSess);
}

// =========================================================================
// RECORD DETAIL OVERLAY + VISUAL SPREAD + STREAMING FOLLOW-UP CHAT
// =========================================================================
function openDetailOverlay(id) {
  const r = state.records.find((x) => x.id === id);
  if (!r) return;
  activeRecordId = id;
  syncToolbarPills();
  renderDetailOverlay(r);
  $("detail-overlay").classList.remove("hidden");
}

function closeDetailOverlay() {
  if (detailAbortCtrl) detailAbortCtrl.abort();
  $("detail-overlay").classList.add("hidden");
  activeRecordId = "";
  renderDailyTab();
  renderArchivesTab();
  renderHomeHeaderAndStatus();
}

function renderDetailOverlay(r) {
  const sm = statusMeta(r.status);
  const sp = getSpreadDef(r.spread, r.mainCards.length);
  $("detail-header-title").textContent = r.type === "daily" ? `日笺 · ${r.date}` : r.title;

  const stBtn = $("detail-status-btn");
  stBtn.textContent = sm.full;
  stBtn.classList.toggle("active", r.status === "settled");

  const photos = (r.photos || []).map((ref) => ({ ref, src: resolvePhotoSrc(ref) })).filter((x) => x.src);
  const galleryHtml = photos.length
    ? `<div class="gallery-box">
         <div class="header-row-between">
           <span class="field-label">牌面实拍图 (${photos.length})</span>
           <button type="button" class="text-btn accent-text" id="btn-add-gallery-photo">+ 增补实拍</button>
         </div>
         <div class="gallery-strip">
           ${photos.map((p, idx) => `
             <div class="gallery-item">
               <img src="${p.src}" class="gallery-thumb" data-lightbox-src="${p.src}" alt="实拍牌面">
               <button type="button" class="gallery-del-btn" data-del-photo-idx="${idx}" aria-label="删除照片">×</button>
             </div>
           `).join("")}
         </div>
       </div>`
    : `<button type="button" class="gallery-empty-btn" id="btn-add-gallery-photo">+ 按需补入牌面实拍图（存 IndexedDB，不占 localStorage）</button>`;

  const collBadge = r.collection
    ? `<div><button type="button" class="rec-collection-pill" data-open-collection="${escHtml(r.collection)}">📁 合辑：${escHtml(r.collection)} →</button></div>`
    : "";

  const outcomePlaceholder = r.status === "explore"
    ? "此卷为「心境·探微」类探索记录，不强求现实对错印证；若日后侧面印证，可随时点右上角切为「回响·落定」。"
    : "尚未落笔现实回响，可直接告诉下方 AI 现实发展，让它帮你总结并弹出更新卡片。";

  $("detail-summary-box").innerHTML = `
    <div class="panel-card ${sm.cardCls} stack-sm">
      <div class="header-row-between">
        <span class="badge-mono">${r.type === "daily" ? "日笺" : "卷宗"} · ${escHtml(sp.label)}</span>
        <span class="badge-mono">${escHtml(r.date)}</span>
      </div>
      <div class="section-title-zh" style="font-size:17px;">${escHtml(r.title)}</div>
      ${collBadge}

      ${renderVisualSpreadHtml(r.spread, r.mainCards, r.clarifiers, {
        customFaces: getResolvedCustomFaces(),
        compact: false,
        interactive: true
      })}

      <div class="detail-note-box">
        <div>
          <div class="field-label">初解与盘面纪要</div>
          <div>${escHtml(r.initialNote || "暂无初解纪要")}</div>
        </div>
        <div class="detail-outcome-card ${r.status === "settled" ? "is-settled" : ""}">
          <div class="header-row-between" style="margin-bottom:4px;">
            <span class="rec-status-tag ${sm.cls}">${sm.full}</span>
            <button type="button" class="text-btn accent-text" data-action="edit-active-rec">✎ 填写/修订</button>
          </div>
          <div>${escHtml(r.outcome || outcomePlaceholder)}</div>
        </div>
      </div>

      ${galleryHtml}

      <div class="detail-action-row">
        ${r.messages?.length ? `<button type="button" class="btn compact-btn" id="btn-jump-detail-chat">↓ 当时分析 (${r.messages.length})</button>` : ""}
        ${r.sourceSessionId && state.sessions.some((s) => s.id === r.sourceSessionId) ? `<button type="button" class="btn compact-btn" data-jump-session="${escHtml(r.sourceSessionId)}">💬 跳回原会话</button>` : ""}
        <button type="button" class="btn compact-btn" id="btn-extract-rule">✦ 提炼入律则</button>
      </div>
    </div>
  `;

  const streaming = Boolean(detailAbortCtrl);
  const sendBtn = $("btn-send-detail");
  sendBtn.textContent = streaming ? "■" : "→";
  sendBtn.classList.toggle("is-stop", streaming);

  $("detail-chat-stream").innerHTML = renderThreadHtml(r.messages, "detail", streaming);
}

async function runStreamingAiForDetail(r) {
  const aiMsg = { role: "assistant", text: "", sources: [], proposals: [] };
  r.messages.push(aiMsg);
  detailAbortCtrl = new AbortController();
  renderDetailOverlay(r);

  const pane = $("detail-scroll-pane");
  let rafPending = false;
  const scheduleStreamPatch = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      updateStreamingBubbleDom("detail", "detail-scroll-pane", aiMsg.text);
    });
  };

  try {
    const sys = buildFullSystemPrompt(r.spread, r.mainCards, r.clarifiers, r);
    const result = await streamAiCompletion({
      apiCfg,
      state,
      systemPrompt: sys,
      messages: r.messages.slice(0, -1),
      context: { recordId: r.id, spread: r.spread, mainCards: r.mainCards, clarifiers: r.clarifiers },
      signal: detailAbortCtrl.signal,
      onToken: (partial) => {
        aiMsg.text = partial;
        scheduleStreamPatch();
      },
      onNotice: (note) => showToast(note)
    });
    aiMsg.text = result.text;
    aiMsg.sources = result.sources || [];
    aiMsg.proposals = result.proposals || [];
  } catch (err) {
    if (err.name === "AbortError") {
      aiMsg.text = aiMsg.text ? `${aiMsg.text}\n\n*（已手动停止生成）*` : "*（已取消生成）*";
    } else {
      aiMsg.text = `**请求提示**：${err.message}`;
    }
  } finally {
    detailAbortCtrl = null;
    persistState();
    renderDetailOverlay(r);
    requestAnimationFrame(() => { pane.scrollTop = pane.scrollHeight; });
  }
}

async function sendDetailFollowup() {
  if (detailAbortCtrl) {
    detailAbortCtrl.abort();
    return;
  }
  const r = state.records.find((x) => x.id === activeRecordId);
  if (!r) return;

  const ta = $("detail-chat-textarea");
  const text = ta.value.trim();
  if (!text && !pendingDetailPhoto) return;

  const photoRef = pendingDetailPhoto ? await storePhotoData(pendingDetailPhoto) : "";
  r.messages = r.messages || [];
  r.messages.push({ role: "user", text: text || "（补入牌面实拍图）", photo: photoRef });
  if (photoRef) {
    // Store ONLY the photo ID reference in both arrays (zero base64 duplication!)
    r.photos = r.photos || [];
    if (!r.photos.includes(photoRef)) r.photos.push(photoRef);
  }

  ta.value = "";
  ta.style.height = "auto";
  pendingDetailPhoto = "";
  $("detail-pending-photo-bar").classList.add("hidden");
  persistState();

  const pane = $("detail-scroll-pane");
  renderDetailOverlay(r);
  requestAnimationFrame(() => { pane.scrollTop = pane.scrollHeight; });

  await runStreamingAiForDetail(r);
}

// =========================================================================
// RECORD CREATE / EDIT / ARCHIVE MODAL (WITH SLOT-BOUND CLARIFIER EDITOR)
// =========================================================================
function renderRecordClarifierEditor() {
  const box = $("rm-clarifier-editor");
  const mainCards = parseCardsString($("rm-main-cards").value);
  if (!mainCards.length) {
    box.innerHTML = `<div class="helper-text">先在上方输入主牌，此处会按主牌逐张列出补牌输入框</div>`;
    return;
  }

  const rows = mainCards.map((cid, idx) => {
    const cur = (rmDraftClarifiers[String(idx)] || []).map(fmtCard).join(" · ");
    return `
      <div class="clar-edit-row">
        <span class="clar-edit-badge">[${idx + 1}] ${escHtml(fmtCard(cid))}</span>
        <input type="text" class="field-input compact-input" data-clar-slot="${idx}" value="${escHtml(cur)}" placeholder="补牌如 14 3（选填）">
      </div>
    `;
  });
  const genCur = (rmDraftClarifiers.general || []).map(fmtCard).join(" · ");
  rows.push(`
    <div class="clar-edit-row">
      <span class="clar-edit-badge muted-text">整组补牌</span>
      <input type="text" class="field-input compact-input" data-clar-slot="general" value="${escHtml(genCur)}" placeholder="选填（不绑定单张）">
    </div>
  `);
  box.innerHTML = rows.join("");
}

function collectClarifiersFromEditor() {
  const out = {};
  document.querySelectorAll("#rm-clarifier-editor [data-clar-slot]").forEach((inp) => {
    const key = inp.dataset.clarSlot;
    const ids = parseCardsString(inp.value);
    if (ids.length) out[key] = ids;
  });
  return out;
}

function setRmType(t) {
  rmType = t;
  $("rm-type-daily").classList.toggle("active", t === "daily");
  $("rm-type-archive").classList.toggle("active", t === "archive");
}

function setRmStatus(st) {
  rmStatus = st;
  $("rm-st-pending").classList.toggle("active", st === "pending");
  $("rm-st-settled").classList.toggle("active", st === "settled");
  $("rm-st-explore").classList.toggle("active", st === "explore");
}

function renderRmCollectionSuggestions() {
  const box = $("rm-collection-suggestions");
  if (!box) return;
  const colls = getAllCollectionNames().slice(0, 8);
  box.innerHTML = colls.length
    ? colls.map((c) => `<button type="button" class="btn compact-btn" data-pick-coll="${escHtml(c.name)}">📁 ${escHtml(c.name)}</button>`).join("")
    : "";
}

function openRecordModal({ mode = "new", type = "daily", record = null, fromSession = null, defaultCollection = "" } = {}) {
  if (mode === "edit" && record) {
    $("rm-title-lbl").textContent = "修订手札";
    $("rm-id").value = record.id;
    setRmType(record.type);
    $("rm-date").value = record.date;
    $("rm-spread").value = normalizeSpreadId(record.spread, record.mainCards.length);
    $("rm-heading").value = record.title;
    $("rm-collection").value = record.collection || "";
    $("rm-main-cards").value = record.mainCards.map(fmtCard).join(" · ");
    rmDraftClarifiers = normalizeClarifiers(record.clarifiers);
    $("rm-initial").value = record.initialNote || "";
    setRmStatus(record.status);
    $("rm-outcome").value = record.outcome || "";
  } else if (mode === "archive" && fromSession) {
    let mains = [...fromSession.mainCards];
    if (!mains.length) {
      mains = detectCardsInText(fromSession.messages.filter((m) => m.role === "user").map((m) => m.text).join(" ")).slice(0, 9);
    }
    const uFirst = fromSession.messages.find((m) => m.role === "user")?.text || "";
    const isDaily = /日运|日笺|今日/.test(uFirst);
    $("rm-title-lbl").textContent = "归档入册";
    $("rm-id").value = "";
    setRmType(isDaily ? "daily" : "archive");
    $("rm-date").value = todayStr();
    $("rm-spread").value = normalizeSpreadId(fromSession.spread, mains.length);
    $("rm-heading").value = isDaily ? "日运" : (fromSession.title !== "新起一局" ? fromSession.title : uFirst.slice(0, 22));
    $("rm-collection").value = fromSession.jointCollection || defaultCollection || "";
    $("rm-main-cards").value = mains.map(fmtCard).join(" · ");
    rmDraftClarifiers = normalizeClarifiers(fromSession.clarifiers);
    $("rm-initial").value = uFirst;
    setRmStatus("pending");
    $("rm-outcome").value = "";
  } else {
    $("rm-title-lbl").textContent = type === "daily" ? "+ 记日笺" : "+ 立新卷";
    $("rm-id").value = "";
    setRmType(type);
    $("rm-date").value = todayStr();
    $("rm-spread").value = "three_line";
    $("rm-heading").value = type === "daily" ? "日运" : "";
    $("rm-collection").value = defaultCollection || "";
    $("rm-main-cards").value = "";
    rmDraftClarifiers = {};
    $("rm-initial").value = "";
    setRmStatus("pending");
    $("rm-outcome").value = "";
  }
  renderRmCollectionSuggestions();
  renderRecordClarifierEditor();
  $("record-modal").classList.remove("hidden");
}

function saveRecordModal() {
  const mainCards = parseCardsString($("rm-main-cards").value);
  if (!mainCards.length) {
    showToast("请至少填写一张主牌（01-36）");
    return;
  }
  const clarifiers = collectClarifiersFromEditor();
  const editId = $("rm-id").value;
  const spreadVal = normalizeSpreadId($("rm-spread").value, mainCards.length);

  const payload = {
    type: rmType,
    status: rmStatus,
    date: $("rm-date").value || todayStr(),
    spread: spreadVal,
    title: $("rm-heading").value.trim() || (rmType === "daily" ? "日运" : "问事案卷"),
    collection: $("rm-collection").value.trim(),
    mainCards,
    clarifiers,
    subCards: getAllClarifierIds(clarifiers),
    initialNote: $("rm-initial").value.trim(),
    outcome: $("rm-outcome").value.trim(),
    updatedAt: Date.now()
  };

  if (editId) {
    const r = state.records.find((x) => x.id === editId);
    if (r) {
      Object.assign(r, payload);
      persistState();
      renderDetailOverlay(r);
    }
  } else {
    const s = getActiveSession();
    const fromChat = !$("cast-chat").classList.contains("hidden");
    const chatPhotos = fromChat ? Array.from(new Set((s?.messages || []).filter((m) => m.photo).map((m) => m.photo))) : [];
    const chatMsgs = fromChat && s ? s.messages.slice(1).map((m) => ({ ...m, proposals: [] })) : [];
    const newId = "rec_" + Date.now();
    state.records.unshift({
      id: newId,
      ...payload,
      photos: chatPhotos,
      messages: chatMsgs,
      sourceSessionId: fromChat && s ? s.id : ""
    });
    if (fromChat && s) s.archivedRecordId = newId;
    persistState();
  }

  $("record-modal").classList.add("hidden");
  renderDailyTab();
  renderArchivesTab();
  renderHomeHeaderAndStatus();
  if (!$("collection-overlay").classList.contains("hidden")) renderCollectionOverlay();
  showToast("✦ 已保存入册");
}

// =========================================================================
// CODEX (❖ 牌感律则) + CUSTOM CARD FACE PHOTO UPLOAD
// =========================================================================
function getCardRuleCounts(cid) {
  const monoCnt = (state.rules.mono?.[String(cid)] || []).length;
  const echoCnt = (state.rules.echoes || []).filter((e) => (e.cards || []).includes(Number(cid))).length;
  return { monoCnt, echoCnt, total: monoCnt + echoCnt };
}

function renderCanonList() {
  const arr = state.rules.canon || [];
  $("canon-list-box").innerHTML = arr.length
    ? arr.map((txt, idx) => `
        <div class="note-row">
          <span><span class="accent-glyph" style="margin-right:5px;">✦</span>${escHtml(txt)}</span>
          <span class="note-row-actions">
            <button type="button" data-edit-canon="${idx}">✎</button>
            <button type="button" data-del-canon="${idx}">×</button>
          </span>
        </div>
      `).join("")
    : `<div class="helper-text">暂无全局读牌通则</div>`;
}

function renderCodexGrid() {
  const litTotal = DECK.filter((c) => getCardRuleCounts(c.id).total > 0).length;
  $("codex-lit-badge").textContent = `${litTotal} / 36`;
  $("codex-flt-lit").textContent = `✦ 已点亮 (${litTotal})`;

  const kw = ($("codex-search-input")?.value || "").trim().toLowerCase();
  const filtered = DECK.filter((c) => {
    const cnt = getCardRuleCounts(c.id).total;
    if (codexFilter === "lit" && cnt === 0 && !kw) return false;
    if (!kw) return true;
    return c.zh.includes(kw) || c.num.includes(kw) || c.en.toLowerCase().includes(kw) || c.al.some((a) => a.includes(kw));
  });

  const grid = $("codex-grid");
  if (!filtered.length) {
    grid.innerHTML = `<div class="panel-card empty-card" style="grid-column:span 3;"><div class="helper-text">暂未点亮该牌，可切换「全部 36 张」查阅全部拉娜乔治图腾并记一笔。</div></div>`;
    return;
  }

  const faces = getResolvedCustomFaces();
  grid.innerHTML = filtered.map((c) => {
    const st = getCardRuleCounts(c.id);
    const lit = st.total > 0;
    const faceUrl = faces[String(c.id)] || "";
    const snippet = state.rules.mono?.[String(c.id)]?.[0] ||
      (state.rules.echoes || []).find((e) => e.cards.includes(c.id))?.text ||
      c.facing;
    return `
      <div class="codex-card ${lit ? "is-lit" : ""}" data-open-card="${c.id}">
        <div class="codex-card-top">
          <span class="mini-card-num">${c.num}</span>
          <span class="mini-card-suit ${c.red ? "is-red" : ""}">${c.suit}</span>
        </div>
        <div class="codex-card-art">
          ${faceUrl ? `<img src="${faceUrl}" alt="${escHtml(c.zh)}">` : getCardArtSvg(c.id)}
        </div>
        <div>
          <div class="codex-card-name">${escHtml(c.zh)} ${lit ? `<span class="accent-glyph" style="font-size:10px;">✦${st.total}</span>` : ""}</div>
          <div class="codex-card-snippet">${escHtml(snippet)}</div>
        </div>
      </div>
    `;
  }).join("");
}

function openCardSheet(cid) {
  activeCardId = Number(cid);
  const c = cardById(activeCardId);
  if (!c) return;
  $("cs-title").textContent = `${c.num} · ${c.zh}`;
  $("cs-en").textContent = `${c.en} · ${c.suit}`;

  const faces = getResolvedCustomFaces();
  const hasFace = Boolean(faces[String(c.id)]);
  $("cs-hero-box").innerHTML = `
    <div class="cs-hero-preview">
      ${renderMiniCardHtml(c.id, { isCenter: true, customFaces: faces, interactive: false })}
    </div>
    <div class="cs-hero-info">
      <div class="panel-title">${c.num} ${escHtml(c.zh)} · ${escHtml(c.en)}</div>
      <div class="cs-facing-badge">拉娜乔治朝向/意向：${escHtml(c.facing)}</div>
      <div class="helper-text">默认使用原创线稿图腾；如果你拍了手头的拉娜乔治实体牌面，可随时上传替换这张牌的卡面。</div>
      <div class="header-actions">
        <button type="button" class="btn compact-btn" id="btn-upload-card-face">${hasFace ? "更换实拍卡面" : "📷 上传实体卡面"}</button>
        ${hasFace ? `<button type="button" class="btn compact-btn" id="btn-reset-card-face">恢复线稿</button>` : ""}
      </div>
    </div>
  `;

  const monos = state.rules.mono?.[String(c.id)] || [];
  $("cs-mono-box").innerHTML = monos.length
    ? monos.map((txt, idx) => `
        <div class="note-row">
          <span><span class="accent-glyph" style="margin-right:6px;">◇</span>${escHtml(txt)}</span>
          <span class="note-row-actions">
            <button type="button" data-edit-mono="${idx}">✎</button>
            <button type="button" data-del-mono="${idx}">×</button>
          </span>
        </div>
      `).join("")
    : `<div class="helper-text">尚无孤影记录</div>`;

  const echoes = (state.rules.echoes || []).filter((e) => (e.cards || []).includes(c.id));
  $("cs-echo-box").innerHTML = echoes.length
    ? echoes.map((e) => `
        <div class="note-row is-echo">
          <div>
            <div class="badge-mono accent-text" style="margin-bottom:3px;">✦ ${(e.cards || []).map(fmtCard).join(" + ")}</div>
            <div>${escHtml(e.text)}</div>
          </div>
          <span class="note-row-actions">
            <button type="button" data-edit-echo="${escHtml(e.id)}">✎</button>
            <button type="button" data-del-echo="${escHtml(e.id)}">×</button>
          </span>
        </div>
      `).join("")
    : `<div class="helper-text">尚无共鸣记录</div>`;

  const traces = state.records.filter(
    (r) => r.mainCards.includes(c.id) || getAllClarifierIds(r.clarifiers).includes(c.id)
  );
  const sessTraces = (state.sessions || []).filter(
    (s) => (s.mainCards || []).includes(c.id) || getAllClarifierIds(s.clarifiers).includes(c.id)
  );
  $("cs-traces-cnt").textContent = `${traces.length + sessTraces.length}`;
  const traceItems = [
    ...traces.map((r) => `
      <div class="note-row" style="cursor:pointer;" data-trace-rec="${escHtml(r.id)}">
        <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escHtml(r.date)} · ${escHtml(r.title)}</span>
        <span class="rec-status-tag ${r.status === "settled" ? "is-settled" : ""}">${r.status === "settled" ? "✦ 落定 →" : "◇ 待验 →"}</span>
      </div>
    `),
    ...sessTraces.map((s) => `
      <div class="note-row" style="cursor:pointer;" data-jump-session="${escHtml(s.id)}">
        <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">💬 会话 · ${escHtml(s.title)}</span>
        <span class="rec-status-tag">跳回对话 →</span>
      </div>
    `)
  ];
  $("cs-traces-box").innerHTML = traceItems.length
    ? traceItems.join("")
    : `<div class="helper-text">暂无包含此牌的过往记录或会话</div>`;

  $("card-sheet-overlay").classList.remove("hidden");
}

function openRuleNoteModal(mode, idx = -1, echoId = "") {
  ruleNoteCtx = { mode, idx, echoId };
  $("rn-target-card-wrap").classList.add("hidden");
  const partnerWrap = $("rn-partner-wrap");
  const partnerSel = $("rn-partner-card");

  if (mode === "canon") {
    $("rn-heading").textContent = "❖ 全局读牌通则";
    partnerWrap.classList.add("hidden");
    $("rn-text").value = idx >= 0 ? (state.rules.canon[idx] || "") : "";
  } else if (mode === "mono") {
    $("rn-heading").textContent = `◇ 孤影 · ${fmtCard(activeCardId)}`;
    partnerWrap.classList.add("hidden");
    $("rn-text").value = idx >= 0 ? (state.rules.mono[String(activeCardId)]?.[idx] || "") : "";
  } else if (mode === "echo") {
    $("rn-heading").textContent = `✦ 共鸣 · ${fmtCard(activeCardId)}`;
    partnerWrap.classList.remove("hidden");
    partnerSel.innerHTML = `<option value="">（不指定单张搭配牌）</option>` +
      DECK.filter((c) => c.id !== activeCardId).map((c) => `<option value="${c.id}">${c.num} ${c.zh}</option>`).join("");
    if (echoId) {
      const ex = state.rules.echoes.find((e) => e.id === echoId);
      const p = ex?.cards.find((id) => id !== activeCardId) || "";
      partnerSel.value = p ? String(p) : "";
      $("rn-text").value = ex ? ex.text : "";
    } else {
      partnerSel.value = "";
      $("rn-text").value = "";
    }
  }
  $("rule-note-modal").classList.remove("hidden");
}

function openExtractToRulebook() {
  const r = state.records.find((x) => x.id === activeRecordId);
  const drawn = r ? [...r.mainCards, ...getAllClarifierIds(r.clarifiers)] : [];
  ruleNoteCtx = { mode: "extract", kind: "mono" };
  $("rn-heading").textContent = "✦ 提炼入牌感律则";
  $("rn-target-card-wrap").classList.remove("hidden");
  const list = drawn.length
    ? DECK.filter((c) => drawn.includes(c.id)).concat(DECK.filter((c) => !drawn.includes(c.id)))
    : DECK;
  $("rn-primary-card").innerHTML = list.map((c) => `<option value="${c.id}">${c.num} ${c.zh}</option>`).join("");
  $("rn-partner-card").innerHTML = `<option value="">（选填搭配牌号）</option>` +
    list.map((c) => `<option value="${c.id}">${c.num} ${c.zh}</option>`).join("");
  if (drawn.length >= 2) $("rn-partner-card").value = String(drawn[1]);
  setRnExtractKind("mono");
  $("rn-text").value = "";
  $("rule-note-modal").classList.remove("hidden");
}

function setRnExtractKind(kind) {
  if (ruleNoteCtx) ruleNoteCtx.kind = kind;
  $("rn-kind-mono").classList.toggle("active", kind === "mono");
  $("rn-kind-echo").classList.toggle("active", kind === "echo");
  $("rn-partner-wrap").classList.toggle("hidden", kind !== "echo");
}

function saveRuleNoteModal() {
  if (!ruleNoteCtx) return;
  const txt = $("rn-text").value.trim();
  if (!txt) { showToast("请填写牌感内容"); return; }

  if (ruleNoteCtx.mode === "canon") {
    if (ruleNoteCtx.idx >= 0) state.rules.canon[ruleNoteCtx.idx] = txt;
    else state.rules.canon.push(txt);
    persistState();
    renderCanonList();
  } else if (ruleNoteCtx.mode === "mono") {
    const k = String(activeCardId);
    state.rules.mono[k] = state.rules.mono[k] || [];
    if (ruleNoteCtx.idx >= 0) state.rules.mono[k][ruleNoteCtx.idx] = txt;
    else state.rules.mono[k].push(txt);
    persistState();
    openCardSheet(activeCardId);
  } else if (ruleNoteCtx.mode === "echo") {
    const pid = Number($("rn-partner-card").value);
    const cards = pid ? [activeCardId, pid] : [activeCardId];
    if (ruleNoteCtx.echoId) {
      const ex = state.rules.echoes.find((e) => e.id === ruleNoteCtx.echoId);
      if (ex) { ex.cards = cards; ex.text = txt; }
    } else {
      state.rules.echoes.unshift({ id: "ec_" + Date.now(), cards, text: txt });
    }
    persistState();
    openCardSheet(activeCardId);
  } else if (ruleNoteCtx.mode === "extract") {
    const pri = Number($("rn-primary-card").value);
    if (ruleNoteCtx.kind === "mono") {
      state.rules.mono[String(pri)] = state.rules.mono[String(pri)] || [];
      state.rules.mono[String(pri)].push(txt);
    } else {
      const pid = Number($("rn-partner-card").value);
      const cards = pid && pid !== pri ? [pri, pid] : [pri];
      state.rules.echoes.unshift({ id: "ec_" + Date.now(), cards, text: txt });
    }
    persistState();
  }

  $("rule-note-modal").classList.add("hidden");
  showToast("✦ 已存入牌感律则");
}

// =========================================================================
// GLOBAL SEARCH WITH TWO-TIER SPREAD FILTER
// =========================================================================
function renderSearchResults() {
  $("search-spread-filters").innerHTML = renderSpreadFilterBarHtml(spreadFilters.search, "search");
  const q = ($("global-search-input")?.value || "").trim();
  const tokens = q.split(/[\s、，,+]+/).filter(Boolean);
  const cardFilters = [];
  const wordFilters = [];

  for (const t of tokens) {
    if (/^\d{1,2}$/.test(t) && Number(t) >= 1 && Number(t) <= 36) {
      cardFilters.push(Number(t));
      continue;
    }
    const hit = DECK.find((c) => c.zh === t || c.en.toLowerCase() === t.toLowerCase() || c.al.includes(t));
    if (hit) cardFilters.push(hit.id);
    else wordFilters.push(t.toLowerCase());
  }

  const results = state.records
    .filter((r) => {
      if (searchScope === "daily" && r.type !== "daily") return false;
      if (searchScope === "archive" && r.type !== "archive") return false;
      if (searchScope === "pending" && r.status !== "pending") return false;
      if (searchScope === "settled" && r.status !== "settled") return false;
      if (searchScope === "explore" && r.status !== "explore") return false;
      if (!matchesSpreadFilter(r, spreadFilters.search)) return false;

      const allC = [...r.mainCards, ...getAllClarifierIds(r.clarifiers)];
      if (!cardFilters.every((cid) => allC.includes(cid))) return false;
      if (wordFilters.length) {
        const chatText = (r.messages || []).map((m) => m.text).join(" ");
        const hay = `${r.date} ${r.title} ${r.collection || ""} ${r.initialNote} ${r.outcome} ${chatText} ${allC.map(fmtCard).join(" ")}`.toLowerCase();
        if (!wordFilters.every((w) => hay.includes(w))) return false;
      }
      return true;
    })
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  const matchingSessions = searchScope === "all"
    ? (state.sessions || []).filter((s) => {
        if (!matchesSpreadFilter({ spread: s.spread, mainCards: s.mainCards || [] }, spreadFilters.search)) return false;
        const allC = [...(s.mainCards || []), ...getAllClarifierIds(s.clarifiers)];
        if (!cardFilters.every((cid) => allC.includes(cid))) return false;
        if (wordFilters.length) {
          const chatText = (s.messages || []).map((m) => m.text).join(" ");
          const hay = `${s.title} ${chatText} ${allC.map(fmtCard).join(" ")}`.toLowerCase();
          if (!wordFilters.every((w) => hay.includes(w))) return false;
        }
        return (s.messages || []).length > 1 || allC.length > 0;
      })
    : [];

  const pane = $("search-results-pane");
  if (!results.length && !matchingSessions.length) {
    pane.innerHTML = `<div class="panel-card empty-card"><div class="helper-text">未检索到匹配记录或会话，可调整牌阵筛选或关键词。</div></div>`;
    return;
  }
  const sessHtml = matchingSessions.map((s) => {
    const sp = getSpreadDef(s.spread, (s.mainCards || []).length);
    const preview = (s.messages[s.messages.length - 1]?.text || "").replace(/[#*`>|]/g, "").slice(0, 56);
    return `
      <article class="record-item" data-jump-session="${escHtml(s.id)}">
        <div class="rec-top-row">
          <span class="rec-date-title">💬 ${escHtml(s.title)}</span>
          <div class="rec-meta-right">
            <span class="rec-spread-tag">${escHtml(sp.short)}</span>
            <span class="rec-status-tag">会话 →</span>
          </div>
        </div>
        ${(s.mainCards || []).length ? renderListSpreadSummary(s.mainCards, s.clarifiers, s.spread) : ""}
        <div class="rec-summary">${escHtml(preview || "点击跳回原对话")}</div>
      </article>
    `;
  }).join("");
  pane.innerHTML = results.map((r) => renderRecordCardHtml(r, true)).join("") + sessHtml;
}

// =========================================================================
// SETTINGS, MODEL FETCH, CLOUD SYNC & BACKUP
// =========================================================================
function sortModelsPriority(list) {
  const rank = (m) => {
    const s = m.toLowerCase();
    if (/carbon|neon|argon|helium/.test(s)) return 0;
    if (/gemini-3|gemini-2\.5/.test(s)) return 1;
    if (/pro|flash/.test(s)) return 2;
    return 3;
  };
  return [...list].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function openSettingsOverlay(tab = "api") {
  $("cfg-url").value = apiCfg.baseUrl;
  $("cfg-key").value = apiCfg.apiKey;
  $("cfg-model").value = apiCfg.model;
  $("cfg-tavily-key").value = apiCfg.tavilyKey || "";
  $("cfg-enable-tools").checked = state.toolsEnabled !== false;
  $("cfg-prompt").value = state.systemPrompt || DEFAULT_PROMPT;
  $("cfg-inject-rules").checked = state.injectRules !== false;
  $("cfg-status-msg").classList.add("hidden");

  $("sync-token").value = syncCfg.token || "";
  $("sync-gist-id").value = syncCfg.gistId || "";
  if (syncCfg.lastSyncAt) {
    $("sync-status-msg").textContent = `上次云同步：${new Date(syncCfg.lastSyncAt).toLocaleString()}`;
    $("sync-status-msg").classList.remove("hidden");
  } else {
    $("sync-status-msg").classList.add("hidden");
  }

  if (apiCfg.models?.length) populateModelDropdown(apiCfg.models, apiCfg.model);
  renderThemesPanel();
  switchSettingsTab(tab);
  $("settings-overlay").classList.remove("hidden");
}

function switchSettingsTab(tab) {
  ["api", "theme", "prompt"].forEach((k) => {
    $("spane-" + k).classList.toggle("hidden", k !== tab);
    $("stab-" + k).classList.toggle("active", k === tab);
  });
}

function populateModelDropdown(models, current) {
  const sel = $("cfg-model-select");
  sel.innerHTML = models.map((m) => {
    const star = /carbon|neon|argon|helium/i.test(m) ? "★ " : "";
    return `<option value="${escHtml(m)}" ${m === current ? "selected" : ""}>${star}${escHtml(m)}</option>`;
  }).join("");
  sel.classList.remove("hidden");
}

async function saveSettingsAll(closeAfter = false) {
  apiCfg.baseUrl = $("cfg-url").value.trim() || "https://generativelanguage.googleapis.com";
  apiCfg.apiKey = $("cfg-key").value.trim();
  apiCfg.model = $("cfg-model").value.trim() || "gemini-2.5-flash";
  apiCfg.tavilyKey = $("cfg-tavily-key").value.trim();
  await saveApiConfig(apiCfg);

  syncCfg.token = $("sync-token").value.trim();
  syncCfg.gistId = $("sync-gist-id").value.trim();
  await saveSyncConfig(syncCfg);

  state.toolsEnabled = $("cfg-enable-tools").checked;
  state.systemPrompt = $("cfg-prompt").value.trim() || DEFAULT_PROMPT;
  state.injectRules = $("cfg-inject-rules").checked;
  persistState();
  syncToolbarPills();

  showToast("✦ 设置已保存");
  if (closeAfter) $("settings-overlay").classList.add("hidden");
}

async function fetchModelList() {
  const rawUrl = $("cfg-url").value.trim().replace(/\/+$/, "");
  const key = $("cfg-key").value.trim();
  const msg = $("cfg-status-msg");
  if (!rawUrl || !key) {
    msg.textContent = "请先填入 API Base URL 与 API Key";
    msg.classList.remove("hidden");
    return;
  }
  const btn = $("btn-fetch-models");
  btn.textContent = "拉取中...";
  try {
    let list = [];
    if (isOpenAiEndpoint(rawUrl)) {
      const ep = rawUrl.endsWith("/models") ? rawUrl : `${rawUrl.replace(/\/chat\/completions$/i, "")}/models`;
      const res = await fetch(ep, { headers: { Authorization: `Bearer ${key}` } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      list = (d.data || d.models || []).map((m) => String(m.id || m.name || "")).filter(Boolean);
    } else {
      const host = rawUrl.replace(/\/v1beta(\/models)?$/i, "");
      const res = await fetch(`${host}/v1beta/models?key=${encodeURIComponent(key)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      list = (d.models || [])
        .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => String(m.name || "").replace(/^models\//, ""))
        .filter(Boolean);
    }
    if (!list.length) throw new Error("未获取到可用模型");
    const sorted = sortModelsPriority(list);
    apiCfg.models = sorted;
    const chosen = sorted.find((m) => m === apiCfg.model) || sorted[0];
    $("cfg-model").value = chosen;
    populateModelDropdown(sorted, chosen);
    msg.textContent = `✦ 已拉取 ${sorted.length} 个模型`;
    msg.classList.remove("hidden");
  } catch (err) {
    msg.textContent = `拉取失败：${err.message}（可手动填写模型 ID）`;
    msg.classList.remove("hidden");
  } finally {
    btn.textContent = "↻ 拉取列表";
  }
}

async function testApiConnection() {
  await saveSettingsAll(false);
  const msg = $("cfg-status-msg");
  msg.textContent = "正在流式连接测试...";
  msg.classList.remove("hidden");
  try {
    const res = await streamAiCompletion({
      apiCfg,
      state: { ...state, toolsEnabled: false, webSearchEnabled: false },
      systemPrompt: "请用一句简短中文回复：曜金手札流式连接正常。",
      messages: [{ role: "user", text: "连接测试" }]
    });
    msg.textContent = `✦ 连接成功：${res.text.slice(0, 40)}`;
  } catch (err) {
    msg.textContent = `连接异常：${err.message}`;
  }
}

function openCssEditorModal(mode, targetId) {
  cssModalCtx = { mode, targetId };
  const nameWrap = $("ce-name-wrap");
  const codeArea = $("ce-code-textarea");
  if (mode === "override") {
    const preset = BUILTIN_THEMES.find((t) => t.id === targetId);
    $("ce-heading").textContent = `🎨 覆盖「${preset?.name || targetId}」`;
    $("ce-sub-tip").textContent = `使用 body[data-theme="${targetId}"] { ... } 覆盖变量与牌卡样式`;
    nameWrap.classList.add("hidden");
    codeArea.value = state.themeOverrides?.[targetId] || `body[data-theme="${targetId}"] {\n  \n}`;
  } else {
    $("ce-heading").textContent = targetId ? "编辑独立美化" : "新增独立美化";
    $("ce-sub-tip").textContent = "粘贴 :root 变量与组件美化 CSS，或导入 .css 文件";
    nameWrap.classList.remove("hidden");
    const found = state.standaloneThemes.find((x) => x.id === targetId);
    $("ce-name-input").value = found ? found.name : "";
    codeArea.value = found ? found.css : "";
  }
  $("css-editor-modal").classList.remove("hidden");
}

function copyThemeAiPromptSpec() {
  const tid = state.theme && !state.theme.startsWith("custom:") ? state.theme : "obsidian";
  const spec = `请为单页 PWA「曜金手札 · LENORMAND」编写自定义主题 CSS（仅输出纯 CSS 代码）。
内置主题作用域：body[data-theme="${tid}"]（内置 ID：obsidian / y2k / parchment / cyber / aero；独立皮肤用 :root）。
所有 HTML 均无内联 style，你可以自由定制：
- 容器与导航：.app-shell, .app-header, .bottom-nav, .nav-tab.active
- 首页展牌：.hero-cast-card, .hero-cast-inner, .hero-seal, .hero-title-zh
- 实体迷你牌卡与补牌：.mini-card, .mini-card.is-center, .mini-card-art, .mini-card-clarifiers
- 对话与提案卡片：.chat-bubble.user, .chat-bubble.ai, .proposal-card, .markdown-body
请保证高对比度可读且不遮挡按钮交互。我的风格灵感是：【在这里描述你的风格】`;
  navigator.clipboard?.writeText(spec).then(
    () => showToast("📋 已复制 CSS 规范"),
    () => showToast("复制受限，请重试")
  );
}

// =========================================================================
// EVENT WIRING (DELEGATED & CLEAN — ZERO INLINE ONCLICK)
// =========================================================================
function bindEvents() {
  // Bottom Nav
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Hero Cast Card
  const hero = $("hero-cast-card");
  hero.addEventListener("click", enterChatWorkspace);
  hero.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); enterChatWorkspace(); }
  });

  // Header & Common Triggers
  $("btn-open-rules").addEventListener("click", () => {
    renderCanonList();
    renderCodexGrid();
    $("rules-overlay").classList.remove("hidden");
  });
  $("btn-chat-rules").addEventListener("click", () => {
    renderCanonList();
    renderCodexGrid();
    $("rules-overlay").classList.remove("hidden");
  });
  document.querySelectorAll("[data-action='open-rules']").forEach((b) =>
    b.addEventListener("click", () => {
      renderCanonList();
      renderCodexGrid();
      $("rules-overlay").classList.remove("hidden");
    })
  );
  $("btn-open-sessions").addEventListener("click", openSessionsModal);
  $("btn-chat-sessions").addEventListener("click", openSessionsModal);
  $("btn-open-settings").addEventListener("click", () => openSettingsOverlay("api"));
  $("btn-chat-model-cfg").addEventListener("click", () => openSettingsOverlay("api"));
  document.querySelectorAll("[data-action='open-search']").forEach((b) =>
    b.addEventListener("click", () => {
      $("search-overlay").classList.remove("hidden");
      renderSearchResults();
      setTimeout(() => $("global-search-input").focus(), 80);
    })
  );

  // Home Pending Shortcuts
  $("home-pending-line").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-jump-pending]");
    if (!btn) return;
    if (btn.dataset.jumpPending === "daily") {
      dailyStatusFilter = "pending";
      document.querySelectorAll(".daily-flt").forEach((x) => x.classList.toggle("active", x.dataset.flt === "pending"));
      switchTab("daily");
    } else {
      archiveStatusFilter = "pending";
      document.querySelectorAll(".arch-flt").forEach((x) => x.classList.toggle("active", x.dataset.flt === "pending"));
      switchTab("archives");
    }
  });

  // Chat Workspace Controls
  $("btn-leave-chat").addEventListener("click", leaveChatToHome);
  $("btn-archive-chat").addEventListener("click", () => openRecordModal({ mode: "archive", fromSession: getActiveSession() }));
  $("btn-new-session").addEventListener("click", () => createNewSession(true));
  $("btn-modal-new-session").addEventListener("click", () => {
    createNewSession(true);
    enterChatWorkspace();
  });

  $("btn-toggle-picker").addEventListener("click", () => {
    const el = $("quick-picker");
    el.classList.toggle("hidden");
    if (!el.classList.contains("hidden")) {
      stagedDockCollapsed = false;
      renderStagedSpreadDock(getActiveSession());
      renderPickerGrid($("picker-filter-input").value);
    }
  });
  $("btn-close-picker").addEventListener("click", () => $("quick-picker").classList.add("hidden"));

  $("pick-mode-main").addEventListener("click", () => {
    pickerMode = "main";
    $("pick-mode-main").classList.add("active");
    $("pick-mode-sub").classList.remove("active");
    renderPickerGrid($("picker-filter-input").value);
    renderStagedSpreadDock(getActiveSession());
  });
  $("pick-mode-sub").addEventListener("click", () => {
    pickerMode = "sub";
    $("pick-mode-sub").classList.add("active");
    $("pick-mode-main").classList.remove("active");
    const s = getActiveSession();
    if (s && s.mainCards.length && (pickerAnchorSlot < 0 || pickerAnchorSlot >= s.mainCards.length)) {
      pickerAnchorSlot = s.mainCards.length - 1;
    }
    renderPickerGrid($("picker-filter-input").value);
    renderStagedSpreadDock(s);
  });

  $("picker-filter-input").addEventListener("input", (e) => renderPickerGrid(e.target.value));
  $("picker-filter-input").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const ids = parseCardsString(e.target.value);
    if (!ids.length) return;
    ids.forEach((id) => toggleCardInSession(id));
    e.target.value = "";
    renderPickerGrid("");
  });

  $("quick-picker").addEventListener("click", (e) => {
    const spBtn = e.target.closest("[data-set-spread]");
    if (spBtn) {
      const s = getActiveSession();
      if (s) {
        s.spread = spBtn.dataset.setSpread;
        persistState();
        renderStagedSpreadDock(s);
        renderPickerGrid($("picker-filter-input").value);
      }
      return;
    }
    const anchorBtn = e.target.closest("[data-anchor-slot]");
    if (anchorBtn) {
      pickerAnchorSlot = Number(anchorBtn.dataset.anchorSlot);
      renderPickerGrid($("picker-filter-input").value);
      renderStagedSpreadDock(getActiveSession());
      return;
    }
    const cardBtn = e.target.closest("[data-pick-card]");
    if (cardBtn) toggleCardInSession(Number(cardBtn.dataset.pickCard));
  });

  $("staged-spread-dock").addEventListener("click", (e) => {
    const s = getActiveSession();
    if (!s) return;
    if (e.target.closest("#btn-expand-dock")) {
      stagedDockCollapsed = false;
      renderStagedSpreadDock(s);
      return;
    }
    if (e.target.closest("#btn-collapse-dock")) {
      stagedDockCollapsed = true;
      renderStagedSpreadDock(s);
      return;
    }
    if (e.target.closest("#btn-pop-card")) {
      const clarKeys = Object.keys(s.clarifiers || {});
      if (pickerMode === "sub" && clarKeys.length) {
        const key = pickerAnchorSlot >= 0 ? String(pickerAnchorSlot) : "general";
        if (s.clarifiers[key]?.length) {
          s.clarifiers[key].pop();
          if (!s.clarifiers[key].length) delete s.clarifiers[key];
        }
      } else if (s.mainCards.length) {
        const lastIdx = s.mainCards.length - 1;
        s.mainCards.pop();
        delete s.clarifiers?.[String(lastIdx)];
      }
      persistState();
      renderStagedSpreadDock(s);
      renderPickerGrid($("picker-filter-input").value);
      return;
    }
    if (e.target.closest("#btn-clear-cards")) {
      s.mainCards = [];
      s.clarifiers = {};
      persistState();
      renderStagedSpreadDock(s);
      renderPickerGrid("");
      return;
    }
    // Tap a mini card in the dock to select it as clarifier target!
    const slotEl = e.target.closest("[data-slot-click]");
    if (slotEl) {
      pickerAnchorSlot = Number(slotEl.dataset.slotClick);
      pickerMode = "sub";
      $("pick-mode-sub").classList.add("active");
      $("pick-mode-main").classList.remove("active");
      $("quick-picker").classList.remove("hidden");
      renderPickerGrid($("picker-filter-input").value);
      renderStagedSpreadDock(s);
      showToast(`已选中为 [${pickerAnchorSlot + 1}] ${fmtCard(s.mainCards[pickerAnchorSlot])} 补牌`);
    }
  });

  // Photos & Web Toggle & Send
  $("btn-chat-photo").addEventListener("click", () => $("chat-photo-input").click());
  $("chat-photo-input").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      pendingMainPhoto = await compressPhotoFile(f);
      $("chat-photo-thumb").src = pendingMainPhoto;
      $("chat-photo-bar").classList.remove("hidden");
    } catch (err) { showToast(err.message); }
    e.target.value = "";
  });
  $("btn-clear-chat-photo").addEventListener("click", () => {
    pendingMainPhoto = "";
    $("chat-photo-bar").classList.add("hidden");
  });

  const toggleWeb = () => {
    state.webSearchEnabled = !state.webSearchEnabled;
    persistState();
    syncToolbarPills();
    const hasTavily = Boolean((apiCfg?.tavilyKey || "").trim());
    if (state.webSearchEnabled) {
      showToast(hasTavily ? "🌐 联网检索已开启（Tavily 通用搜索）" : "🌐 联网检索已开启（非 Gemini 请在设置填 Tavily Key）");
    } else {
      showToast("已关闭联网检索");
    }
  };
  $("web-btn-main").addEventListener("click", toggleWeb);
  $("web-btn-detail").addEventListener("click", toggleWeb);

  $("chat-textarea").addEventListener("input", (e) => autoGrow(e.target));
  $("chat-textarea").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.innerWidth > 640) {
      e.preventDefault();
      sendMainChat();
    }
  });
  $("btn-send-main").addEventListener("click", sendMainChat);

  // Daily & Archives Filters + Add buttons
  $("btn-add-daily").addEventListener("click", () => openRecordModal({ mode: "new", type: "daily" }));
  $("btn-add-archive").addEventListener("click", () => openRecordModal({ mode: "new", type: "archive" }));

  $("daily-status-filters").addEventListener("click", (e) => {
    const b = e.target.closest(".daily-flt");
    if (!b) return;
    dailyStatusFilter = b.dataset.flt;
    document.querySelectorAll(".daily-flt").forEach((x) => x.classList.toggle("active", x === b));
    renderDailyTab();
  });
  $("archive-view-switch").addEventListener("click", (e) => {
    const b = e.target.closest("[data-arch-mode]");
    if (!b) return;
    archiveViewMode = b.dataset.archMode;
    renderArchivesTab();
  });

  $("btn-close-collection").addEventListener("click", () => {
    $("collection-overlay").classList.add("hidden");
    renderArchivesTab();
  });
  $("btn-add-in-collection").addEventListener("click", () =>
    openRecordModal({ mode: "new", type: "archive", defaultCollection: activeCollectionName })
  );
  $("btn-coll-select-all").addEventListener("click", () => {
    state.records.filter((r) => r.collection === activeCollectionName).forEach((r) => collSelectedIds.add(r.id));
    renderCollectionOverlay();
  });
  $("btn-coll-select-none").addEventListener("click", () => {
    collSelectedIds.clear();
    renderCollectionOverlay();
  });
  $("btn-launch-joint-read").addEventListener("click", launchJointReading);
  $("btn-rename-collection").addEventListener("click", () => {
    const oldName = activeCollectionName;
    if (!oldName) return;
    $("cfm-title").textContent = "重命名合辑";
    $("cfm-body").innerHTML = `<input type="text" id="rename-coll-input" class="field-input" value="${escHtml(oldName)}" placeholder="输入新合辑名称">`;
    $("cfm-ok").onclick = () => {
      const next = ($("rename-coll-input")?.value || "").trim();
      $("confirm-modal").classList.add("hidden");
      if (!next || next === oldName) return;
      state.records.forEach((r) => { if (r.collection === oldName) r.collection = next; });
      activeCollectionName = next;
      persistState();
      renderCollectionOverlay();
      renderArchivesTab();
      showToast(`✦ 已重命名为「${next}」`);
    };
    $("confirm-modal").classList.remove("hidden");
    setTimeout(() => $("rename-coll-input")?.focus(), 80);
  });

  $("collection-records-pane").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-coll-check]");
    if (!cb) return;
    const rid = cb.dataset.collCheck;
    if (cb.checked) collSelectedIds.add(rid);
    else collSelectedIds.delete(rid);
    const recs = state.records.filter((r) => r.collection === activeCollectionName);
    const selCount = recs.filter((r) => collSelectedIds.has(r.id)).length;
    const btn = $("btn-launch-joint-read");
    btn.textContent = `✦ 合卷参读 (${selCount})`;
    btn.disabled = selCount === 0;
  });

  $("archive-status-filters").addEventListener("click", (e) => {
    const b = e.target.closest(".arch-flt");
    if (!b) return;
    archiveStatusFilter = b.dataset.flt;
    document.querySelectorAll(".arch-flt").forEach((x) => x.classList.toggle("active", x === b));
    renderArchivesTab();
  });

  // Search Overlay Controls
  $("btn-close-search").addEventListener("click", () => $("search-overlay").classList.add("hidden"));
  $("global-search-input").addEventListener("input", renderSearchResults);
  $("search-scope-filters").addEventListener("click", (e) => {
    const b = e.target.closest(".s-scope");
    if (!b) return;
    searchScope = b.dataset.sc;
    document.querySelectorAll(".s-scope").forEach((x) => x.classList.toggle("active", x === b));
    renderSearchResults();
  });

  // Detail Overlay Controls
  $("btn-close-detail").addEventListener("click", closeDetailOverlay);
  $("detail-status-btn").addEventListener("click", () => {
    const r = state.records.find((x) => x.id === activeRecordId);
    if (!r) return;
    const order = ["pending", "settled", "explore"];
    const next = order[(order.indexOf(r.status) + 1) % order.length];
    r.status = next;
    persistState();
    renderDetailOverlay(r);
    if (!$("collection-overlay").classList.contains("hidden")) renderCollectionOverlay();
    showToast(`已切换为「${statusMeta(next).full}」`);
  });
  $("btn-edit-record").addEventListener("click", () => {
    const r = state.records.find((x) => x.id === activeRecordId);
    if (r) openRecordModal({ mode: "edit", record: r });
  });
  $("btn-delete-record").addEventListener("click", () => {
    if (!activeRecordId) return;
    openConfirm("删除此篇记录？", "删除后永久移除（不会再自动复活），建议定期云同步或导出备份。", () => {
      state.records = state.records.filter((x) => x.id !== activeRecordId);
      persistState();
      closeDetailOverlay();
      showToast("已删除记录");
    });
  });

  $("detail-gallery-input").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    const r = state.records.find((x) => x.id === activeRecordId);
    if (!f || !r) return;
    try {
      const compressed = await compressPhotoFile(f);
      const id = await storePhotoData(compressed);
      r.photos = r.photos || [];
      r.photos.push(id);
      persistState();
      renderDetailOverlay(r);
      showToast("已补入实拍图");
    } catch (err) { showToast(err.message); }
    e.target.value = "";
  });

  $("btn-detail-photo").addEventListener("click", () => $("detail-chat-photo-input").click());
  $("detail-chat-photo-input").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      pendingDetailPhoto = await compressPhotoFile(f);
      $("detail-pending-thumb").src = pendingDetailPhoto;
      $("detail-pending-photo-bar").classList.remove("hidden");
    } catch (err) { showToast(err.message); }
    e.target.value = "";
  });
  $("btn-clear-detail-photo").addEventListener("click", () => {
    pendingDetailPhoto = "";
    $("detail-pending-photo-bar").classList.add("hidden");
  });

  $("detail-chat-textarea").addEventListener("input", (e) => autoGrow(e.target));
  $("detail-chat-textarea").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.innerWidth > 640) {
      e.preventDefault();
      sendDetailFollowup();
    }
  });
  $("btn-send-detail").addEventListener("click", sendDetailFollowup);

  // Record Modal Events
  $("rm-type-daily").addEventListener("click", () => setRmType("daily"));
  $("rm-type-archive").addEventListener("click", () => setRmType("archive"));
  $("rm-st-pending").addEventListener("click", () => setRmStatus("pending"));
  $("rm-st-settled").addEventListener("click", () => setRmStatus("settled"));
  $("rm-st-explore").addEventListener("click", () => setRmStatus("explore"));
  $("rm-collection-suggestions").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pick-coll]");
    if (b) $("rm-collection").value = b.dataset.pickColl;
  });
  $("rm-main-cards").addEventListener("input", () => {
    rmDraftClarifiers = collectClarifiersFromEditor();
    const mains = parseCardsString($("rm-main-cards").value);
    if (mains.length === 3) $("rm-spread").value = "three_line";
    else if (mains.length === 5 && $("rm-spread").value === "three_line") $("rm-spread").value = "five_line";
    else if (mains.length === 9) $("rm-spread").value = "nine_grid";
    renderRecordClarifierEditor();
  });
  $("btn-save-record").addEventListener("click", saveRecordModal);

  // Codex & Card Sheet Controls
  $("btn-close-rules").addEventListener("click", () => $("rules-overlay").classList.add("hidden"));
  $("btn-toggle-canon").addEventListener("click", () => {
    canonOpen = !canonOpen;
    $("canon-list-box").classList.toggle("hidden", !canonOpen);
    $("canon-fold-icon").textContent = canonOpen ? "▾" : "▸";
  });
  $("btn-add-canon").addEventListener("click", () => openRuleNoteModal("canon"));
  $("codex-flt-lit").addEventListener("click", () => {
    codexFilter = "lit";
    $("codex-flt-lit").classList.add("active");
    $("codex-flt-all").classList.remove("active");
    renderCodexGrid();
  });
  $("codex-flt-all").addEventListener("click", () => {
    codexFilter = "all";
    $("codex-flt-all").classList.add("active");
    $("codex-flt-lit").classList.remove("active");
    renderCodexGrid();
  });
  $("codex-search-input").addEventListener("input", renderCodexGrid);

  $("btn-close-card-sheet").addEventListener("click", () => {
    $("card-sheet-overlay").classList.add("hidden");
    renderCodexGrid();
  });
  $("btn-card-prev").addEventListener("click", () => openCardSheet(activeCardId <= 1 ? 36 : activeCardId - 1));
  $("btn-card-next").addEventListener("click", () => openCardSheet(activeCardId >= 36 ? 1 : activeCardId + 1));
  $("btn-add-mono").addEventListener("click", () => openRuleNoteModal("mono"));
  $("btn-add-echo").addEventListener("click", () => openRuleNoteModal("echo"));
  $("rn-kind-mono").addEventListener("click", () => setRnExtractKind("mono"));
  $("rn-kind-echo").addEventListener("click", () => setRnExtractKind("echo"));
  $("btn-save-rule-note").addEventListener("click", saveRuleNoteModal);

  // Custom Card Face Photo Upload (for Rana George real deck photos!)
  $("cs-face-upload").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const dataUrl = await compressPhotoFile(f, 520);
      const id = await storePhotoData(dataUrl, `cardface_${activeCardId}`);
      state.customCardFaces = state.customCardFaces || {};
      state.customCardFaces[String(activeCardId)] = id;
      persistState();
      openCardSheet(activeCardId);
      renderCodexGrid();
      showToast(`✦ 已更换 ${fmtCard(activeCardId)} 实体卡面`);
    } catch (err) { showToast(err.message); }
    e.target.value = "";
  });

  // Settings Overlay Controls
  $("btn-close-settings").addEventListener("click", () => $("settings-overlay").classList.add("hidden"));
  $("btn-save-settings-top").addEventListener("click", () => saveSettingsAll(true));
  $("btn-save-api").addEventListener("click", () => saveSettingsAll(false));
  document.querySelectorAll(".settings-tab").forEach((t) =>
    t.addEventListener("click", () => switchSettingsTab(t.dataset.stab))
  );
  $("btn-toggle-key").addEventListener("click", () => {
    const inp = $("cfg-key");
    inp.type = inp.type === "password" ? "text" : "password";
  });
  $("btn-toggle-tavily").addEventListener("click", () => {
    const inp = $("cfg-tavily-key");
    inp.type = inp.type === "password" ? "text" : "password";
  });
  $("btn-fetch-models").addEventListener("click", fetchModelList);
  $("cfg-model-select").addEventListener("change", (e) => { $("cfg-model").value = e.target.value; });
  $("btn-test-api").addEventListener("click", testApiConnection);
  $("btn-reset-prompt").addEventListener("click", () => {
    $("cfg-prompt").value = DEFAULT_PROMPT;
    showToast("已恢复默认提示词");
  });

  // GitHub Secret Gist Cloud Sync
  $("btn-sync-push").addEventListener("click", async () => {
    await saveSettingsAll(false);
    const msg = $("sync-status-msg");
    msg.textContent = "正在加密通道上传至 GitHub 私密 Gist...";
    msg.classList.remove("hidden");
    try {
      const res = await pushBackupToGist(state, syncCfg);
      $("sync-gist-id").value = res.gistId;
      msg.textContent = `✦ 云端同步成功！共 ${res.recordCount} 条记录（Gist ID: ${res.gistId}）`;
      showToast("✦ 已同步至私密 Gist");
    } catch (err) {
      msg.textContent = `同步失败：${err.message}`;
    }
  });
  $("btn-sync-pull").addEventListener("click", async () => {
    await saveSettingsAll(false);
    const msg = $("sync-status-msg");
    msg.textContent = "正在从 GitHub 私密 Gist 拉取并合并...";
    msg.classList.remove("hidden");
    try {
      const res = await pullBackupFromGist(state, syncCfg);
      applyActiveTheme(state.theme);
      renderDailyTab();
      renderArchivesTab();
      renderHomeHeaderAndStatus();
      msg.textContent = `✦ 已合并云端数据（当前共 ${res.recordCount} 条记录）`;
      showToast("✦ 云端合并完成");
    } catch (err) {
      msg.textContent = `拉取失败：${err.message}`;
    }
  });

  // JSON Backup / Restore
  $("btn-export-json").addEventListener("click", async () => {
    const payload = await exportFullBackupPayload(state, true);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `曜金手札备份_${todayStr()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("✦ JSON 备份已导出");
  });
  $("btn-import-json").addEventListener("click", () => $("json-restore-input").click());
  $("json-restore-input").addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = async (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        await importBackupPayload(state, parsed);
        applyActiveTheme(state.theme);
        renderDailyTab();
        renderArchivesTab();
        renderHomeHeaderAndStatus();
        showToast(`✦ 已恢复备份（共 ${state.records.length} 条记录）`);
      } catch (err) {
        showToast("恢复失败：" + err.message);
      }
      e.target.value = "";
    };
    rd.readAsText(f);
  });

  // Theme Panel & CSS Editor
  $("btn-copy-theme-spec").addEventListener("click", copyThemeAiPromptSpec);
  $("btn-add-standalone-theme").addEventListener("click", () => openCssEditorModal("standalone", ""));
  $("btn-import-css").addEventListener("click", () => $("ce-file-input").click());
  $("ce-file-input").addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = (ev) => {
      $("ce-code-textarea").value = ev.target.result || "";
      if (!$("ce-name-input").value.trim()) $("ce-name-input").value = f.name.replace(/\.css$/i, "");
      showToast("已导入 CSS 文件");
    };
    rd.readAsText(f);
    e.target.value = "";
  });
  $("btn-save-css").addEventListener("click", () => {
    if (!cssModalCtx) return;
    const css = $("ce-code-textarea").value.trim();
    if (!css) { showToast("请先输入或粘贴 CSS 代码"); return; }
    if (cssModalCtx.mode === "override") {
      state.themeOverrides[cssModalCtx.targetId] = css;
      $("css-editor-modal").classList.add("hidden");
      applyActiveTheme(cssModalCtx.targetId);
      showToast("✦ 已保存自定义覆盖");
    } else {
      const name = $("ce-name-input").value.trim() || "自定义皮肤";
      let sid = cssModalCtx.targetId;
      if (sid) {
        const item = state.standaloneThemes.find((x) => x.id === sid);
        if (item) { item.name = name; item.css = css; }
      } else {
        sid = "st_" + Date.now();
        state.standaloneThemes.unshift({ id: sid, name, css });
      }
      $("css-editor-modal").classList.add("hidden");
      applyActiveTheme("custom:" + sid);
      showToast(`✦ 已启用「${name}」`);
    }
  });

  // Modals close & Lightbox
  document.querySelectorAll(".modal-close-x").forEach((el) => {
    el.addEventListener("click", () => $(el.dataset.close)?.classList.add("hidden"));
  });
  document.querySelectorAll(".modal-mask").forEach((mask) => {
    mask.addEventListener("click", (e) => {
      if (e.target === mask && mask.id !== "confirm-modal") mask.classList.add("hidden");
    });
  });

  // ---- GLOBAL EVENT DELEGATION FOR DYNAMIC CONTENT ----
  $("app-shell").addEventListener("click", async (e) => {
    // 1. Two-tier Spread Filter Buttons
    const sfCount = e.target.closest("[data-sf-count]");
    if (sfCount) {
      const sc = sfCount.dataset.sfScope;
      spreadFilters[sc].count = sfCount.dataset.sfCount;
      spreadFilters[sc].layout = "all";
      if (sc === "daily") renderDailyTab();
      else if (sc === "archive") renderArchivesTab();
      else renderSearchResults();
      return;
    }
    const sfLayout = e.target.closest("[data-sf-layout]");
    if (sfLayout) {
      const sc = sfLayout.dataset.sfScope;
      spreadFilters[sc].layout = sfLayout.dataset.sfLayout;
      if (sc === "daily") renderDailyTab();
      else if (sc === "archive") renderArchivesTab();
      else renderSearchResults();
      return;
    }

    // 2. AI Proposal Actions
    const propBtn = e.target.closest("[data-prop-action]");
    if (propBtn) {
      handleProposalAction(propBtn.dataset.propAction, propBtn.dataset.propScope, propBtn.dataset.msgIdx, propBtn.dataset.propId);
      return;
    }

    // 3. Copy / Regenerate Chat Messages
    const copyBtn = e.target.closest("[data-copy-msg]");
    if (copyBtn) {
      const [scope, idxStr] = copyBtn.dataset.copyMsg.split(":");
      const list = scope === "main" ? getActiveSession()?.messages : state.records.find((r) => r.id === activeRecordId)?.messages;
      const txt = list?.[Number(idxStr)]?.text || "";
      navigator.clipboard?.writeText(txt).then(() => showToast("已复制解牌文本"), () => showToast("复制受限"));
      return;
    }
    const regenBtn = e.target.closest("[data-regen-msg]");
    if (regenBtn) {
      const scope = regenBtn.dataset.regenMsg;
      if (scope === "main") {
        const s = getActiveSession();
        if (s && s.messages.length > 1 && s.messages[s.messages.length - 1].role === "assistant") {
          s.messages.pop();
          await runStreamingAiForMain(s);
        }
      } else {
        const r = state.records.find((x) => x.id === activeRecordId);
        if (r && r.messages.length > 0 && r.messages[r.messages.length - 1].role === "assistant") {
          r.messages.pop();
          await runStreamingAiForDetail(r);
        }
      }
      return;
    }

    // 4. Lightbox
    const lb = e.target.closest("[data-lightbox-src]");
    if (lb) { openLightbox(lb.dataset.lightboxSrc); return; }

    // 5. Sessions list
    const delSess = e.target.closest("[data-del-sess]");
    if (delSess) {
      e.stopPropagation();
      const id = delSess.dataset.delSess;
      state.sessions = state.sessions.filter((s) => s.id !== id);
      if (state.activeSessionId === id) state.activeSessionId = state.sessions[0]?.id || "";
      persistState();
      openSessionsModal();
      renderHomeHeaderAndStatus();
      if (!$("cast-chat").classList.contains("hidden")) {
        if (!state.activeSessionId) createNewSession(false);
        renderChatWorkspace();
      }
      return;
    }
    const swSess = e.target.closest("[data-switch-sess]");
    if (swSess) {
      state.activeSessionId = swSess.dataset.switchSess;
      persistState();
      $("sessions-modal").classList.add("hidden");
      if (activeTab !== "cast") switchTab("cast");
      enterChatWorkspace();
      return;
    }

    // 5b. Direct Jump to Session (from Record Detail, Card Sheet TRACES, or Search)
    const jumpSess = e.target.closest("[data-jump-session]");
    if (jumpSess) {
      const sid = jumpSess.dataset.jumpSession;
      if (state.sessions.some((x) => x.id === sid)) {
        state.activeSessionId = sid;
        stagedDockCollapsed = true;
        persistState();
        $("detail-overlay").classList.add("hidden");
        $("card-sheet-overlay").classList.add("hidden");
        $("rules-overlay").classList.add("hidden");
        $("search-overlay").classList.add("hidden");
        if (activeTab !== "cast") switchTab("cast");
        enterChatWorkspace();
      } else {
        showToast("原会话已被删除，可直接在详情页下方查看保存的解牌记录");
      }
      return;
    }

    // 6. Open Card Sheet (from Codex, Detail spread, Clarifier tag)
    const clarTag = e.target.closest(".mini-clar-tag[data-card-id]");
    if (clarTag) {
      openCardSheet(Number(clarTag.dataset.cardId));
      return;
    }
    const openCard = e.target.closest("[data-open-card]");
    if (openCard) {
      openCardSheet(Number(openCard.dataset.openCard));
      return;
    }

    // 7. Open Collection or Record Detail (from lists, search, proposal, trace)
    const openColl = e.target.closest("[data-open-collection]");
    if (openColl) {
      e.stopPropagation();
      $("detail-overlay").classList.add("hidden");
      openCollectionOverlay(openColl.dataset.openCollection);
      return;
    }
    const traceRec = e.target.closest("[data-trace-rec]");
    if (traceRec) {
      $("card-sheet-overlay").classList.add("hidden");
      $("rules-overlay").classList.add("hidden");
      openDetailOverlay(traceRec.dataset.traceRec);
      return;
    }
    const openRec = e.target.closest("[data-open-record]");
    if (openRec) {
      $("search-overlay").classList.add("hidden");
      openDetailOverlay(openRec.dataset.openRecord);
      return;
    }

    // 8. Detail Dynamic Buttons
    if (e.target.closest("#btn-jump-detail-chat")) {
      $("detail-chat-stream")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (e.target.closest("#btn-add-gallery-photo")) { $("detail-gallery-input").click(); return; }
    if (e.target.closest("#btn-extract-rule")) { openExtractToRulebook(); return; }
    if (e.target.closest("[data-action='edit-active-rec']")) {
      const r = state.records.find((x) => x.id === activeRecordId);
      if (r) openRecordModal({ mode: "edit", record: r });
      return;
    }
    const delPhotoBtn = e.target.closest("[data-del-photo-idx]");
    if (delPhotoBtn) {
      const r = state.records.find((x) => x.id === activeRecordId);
      if (r?.photos) {
        const [removed] = r.photos.splice(Number(delPhotoBtn.dataset.delPhotoIdx), 1);
        if (removed && !r.messages.some((m) => m.photo === removed)) await removePhotoById(removed);
        persistState();
        renderDetailOverlay(r);
      }
      return;
    }

    // 9. Card Sheet Face Upload & Codex Rule Edit/Delete
    if (e.target.closest("#btn-upload-card-face")) { $("cs-face-upload").click(); return; }
    if (e.target.closest("#btn-reset-card-face")) {
      const oldRef = state.customCardFaces?.[String(activeCardId)];
      delete state.customCardFaces[String(activeCardId)];
      if (oldRef) await removePhotoById(oldRef);
      persistState();
      openCardSheet(activeCardId);
      renderCodexGrid();
      showToast("已恢复原创线稿图腾");
      return;
    }
    const editCanon = e.target.closest("[data-edit-canon]");
    if (editCanon) { openRuleNoteModal("canon", Number(editCanon.dataset.editCanon)); return; }
    const delCanon = e.target.closest("[data-del-canon]");
    if (delCanon) {
      state.rules.canon.splice(Number(delCanon.dataset.delCanon), 1);
      persistState();
      renderCanonList();
      return;
    }
    const editMono = e.target.closest("[data-edit-mono]");
    if (editMono) { openRuleNoteModal("mono", Number(editMono.dataset.editMono)); return; }
    const delMono = e.target.closest("[data-del-mono]");
    if (delMono) {
      state.rules.mono[String(activeCardId)]?.splice(Number(delMono.dataset.delMono), 1);
      persistState();
      openCardSheet(activeCardId);
      return;
    }
    const editEcho = e.target.closest("[data-edit-echo]");
    if (editEcho) { openRuleNoteModal("echo", -1, editEcho.dataset.editEcho); return; }
    const delEcho = e.target.closest("[data-del-echo]");
    if (delEcho) {
      state.rules.echoes = state.rules.echoes.filter((x) => x.id !== delEcho.dataset.delEcho);
      persistState();
      openCardSheet(activeCardId);
      return;
    }

    // 10. Theme Panel Delegation
    const applyT = e.target.closest("[data-apply-theme]");
    if (applyT) { applyActiveTheme(applyT.dataset.applyTheme); return; }
    const editOv = e.target.closest("[data-edit-override]");
    if (editOv) { openCssEditorModal("override", editOv.dataset.editOverride); return; }
    const resetT = e.target.closest("[data-reset-theme]");
    if (resetT) {
      const tid = resetT.dataset.resetTheme;
      openConfirm("恢复出厂默认外观？", "将清除该主题的自定义 CSS 覆盖。", () => {
        delete state.themeOverrides[tid];
        applyActiveTheme(tid);
        showToast("↺ 已恢复默认外观");
      });
      return;
    }
    const editSt = e.target.closest("[data-edit-standalone]");
    if (editSt) { openCssEditorModal("standalone", editSt.dataset.editStandalone); return; }
    const delSt = e.target.closest("[data-del-standalone]");
    if (delSt) {
      const sid = delSt.dataset.delStandalone;
      openConfirm("删除此独立美化？", "删除后不可恢复。", () => {
        state.standaloneThemes = state.standaloneThemes.filter((x) => x.id !== sid);
        if (state.theme === "custom:" + sid) applyActiveTheme("obsidian");
        else { persistState(); renderThemesPanel(); }
      });
    }
  });
}

function initCyberRainStage() {
  const stage = $("cyber-rain-stage");
  if (!stage || stage.childElementCount > 0) return;
  const frag = document.createDocumentFragment();
  const count = 30;
  for (let i = 0; i < count; i++) {
    const drop = document.createElement("i");
    const isFar = i % 3 === 0;
    const isPink = i % 4 === 1;
    drop.className = `cy-drop${isPink ? " is-pink" : ""}${isFar ? " is-far" : ""}`;
    const leftPct = ((i * 3.45 + (i % 5) * 1.7) % 100).toFixed(2);
    const heightPx = isFar ? 26 + (i % 4) * 7 : 44 + (i % 5) * 11;
    const dur = (isFar ? 1.45 + (i % 5) * 0.18 : 0.72 + (i % 6) * 0.13).toFixed(2);
    const delay = (-(i * 0.23) % 2.4).toFixed(2);
    const op = isFar ? "0.38" : isPink ? "0.62" : "0.72";
    drop.style.left = `${leftPct}%`;
    drop.style.height = `${heightPx}px`;
    drop.style.setProperty("--dur", `${dur}s`);
    drop.style.setProperty("--del", `${delay}s`);
    drop.style.setProperty("--op", op);
    frag.appendChild(drop);
  }
  stage.appendChild(frag);
}

function setupTouchSwipeGestures() {
  const shell = $("app-shell");
  if (!shell) return;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let ignored = false;

  shell.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) { ignored = true; return; }
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    startTime = Date.now();
    // Ignore gestures starting inside horizontally scrollable regions or open modals
    const el = e.target;
    const modalOpen = Array.from(document.querySelectorAll(".modal-mask")).some((m) => !m.classList.contains("hidden"));
    ignored = modalOpen || Boolean(el.closest(".md-table-wrap, .gallery-strip, .scrollable-strip, .spread-primary-filter, .picker-spread-tabs, input, textarea, select"));
  }, { passive: true });

  shell.addEventListener("touchend", (e) => {
    if (ignored || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    const dt = Date.now() - startTime;
    if (dt > 520 || Math.abs(dx) < 62 || Math.abs(dx) < Math.abs(dy) * 1.45) return;

    // 1. Right-swipe from left edge (or anywhere on overlay) -> iOS back navigation
    if (dx > 0) {
      if (!$("card-sheet-overlay").classList.contains("hidden")) {
        $("card-sheet-overlay").classList.add("hidden");
        renderCodexGrid();
        return;
      }
      if (!$("detail-overlay").classList.contains("hidden")) {
        closeDetailOverlay();
        return;
      }
      if (!$("collection-overlay").classList.contains("hidden")) {
        $("collection-overlay").classList.add("hidden");
        renderArchivesTab();
        return;
      }
      if (!$("rules-overlay").classList.contains("hidden")) {
        $("rules-overlay").classList.add("hidden");
        return;
      }
      if (!$("search-overlay").classList.contains("hidden")) {
        $("search-overlay").classList.add("hidden");
        return;
      }
      if (!$("settings-overlay").classList.contains("hidden")) {
        $("settings-overlay").classList.add("hidden");
        return;
      }
      if (activeTab === "cast" && !$("cast-chat").classList.contains("hidden")) {
        if (startX <= 54) leaveChatToHome();
        return;
      }
    }

    // 2. Main 3-tab horizontal swipe (cast <-> daily <-> archives) when no overlay/chat is open
    const anyOverlay = ["card-sheet-overlay", "detail-overlay", "collection-overlay", "rules-overlay", "search-overlay", "settings-overlay"]
      .some((id) => !$(id).classList.contains("hidden"));
    const inChat = activeTab === "cast" && !$("cast-chat").classList.contains("hidden");
    if (anyOverlay || inChat) return;

    const tabs = ["cast", "daily", "archives"];
    const curIdx = tabs.indexOf(activeTab);
    if (dx < 0 && curIdx < tabs.length - 1) switchTab(tabs[curIdx + 1]);
    else if (dx > 0 && curIdx > 0) switchTab(tabs[curIdx - 1]);
  }, { passive: true });
}

// =========================================================================
// BOOTSTRAP
// =========================================================================
async function boot() {
  setupIosViewportAdapter();
  setupHeroTiltEffect();
  setupTouchSwipeGestures();
  initCyberRainStage();
  bindEvents();

  const db = await loadAppDatabase();
  state = db.state;
  apiCfg = db.apiCfg;
  syncCfg = db.syncCfg;

  applyActiveTheme(state.theme || "obsidian");
  syncToolbarPills();
  switchTab("cast");

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

boot();
