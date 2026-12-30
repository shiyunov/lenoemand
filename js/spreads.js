// Spread definitions (3-line, 5-line, 5-cross, 9-grid, free), Slot-Bound Clarifiers & Visual Spread Renderer

import { cardById, fmtCard, getCardArtSvg } from "./deck.js";
import { escHtml } from "./markdown.js";

export const SPREAD_DEFS = {
  three_line: { id: "three_line", count: 3, layout: "line",  sym: "···", label: "三张 · 线性", short: "3张线性" },
  five_line:  { id: "five_line",  count: 5, layout: "line",  sym: "─────", label: "五张 · 线性", short: "5张线性" },
  five_cross: { id: "five_cross", count: 5, layout: "cross", sym: "✢",    label: "五张 · 十字", short: "5张十字" },
  nine_grid:  { id: "nine_grid",  count: 9, layout: "grid",  sym: "⊞",    label: "九张 · 九宫格", short: "9张九宫格" },
  free:       { id: "free",       count: 0, layout: "free",  sym: "◇",    label: "自由牌阵", short: "自由" }
};

export function normalizeSpreadId(raw, mainCount = 0) {
  if (raw === "three" || raw === "three_line") return "three_line";
  if (raw === "five_line") return "five_line";
  if (raw === "five_cross") return "five_cross";
  if (raw === "nine" || raw === "nine_grid") return "nine_grid";
  if (raw === "free") return "free";
  if (mainCount === 3) return "three_line";
  if (mainCount === 5) return "five_line";
  if (mainCount === 9) return "nine_grid";
  return mainCount > 0 ? "free" : "three_line";
}

export function getSpreadDef(spreadId, mainCount = 0) {
  const norm = normalizeSpreadId(spreadId, mainCount);
  return SPREAD_DEFS[norm] || SPREAD_DEFS.three_line;
}

/**
 * Filter matching for two-tier spread filter:
 * filter = { count: "all" | "3" | "5" | "9", layout: "all" | "line" | "cross" | "grid" }
 */
export function matchesSpreadFilter(record, filter) {
  if (!filter || filter.count === "all") return true;
  const mainLen = (record.mainCards || []).length;
  const sp = normalizeSpreadId(record.spread, mainLen);
  const def = SPREAD_DEFS[sp];

  if (filter.count === "3") {
    return sp === "three_line" || mainLen === 3;
  }
  if (filter.count === "5") {
    const isFive = sp === "five_line" || sp === "five_cross" || mainLen === 5;
    if (!isFive) return false;
    if (filter.layout === "line") return sp === "five_line";
    if (filter.layout === "cross") return sp === "five_cross";
    return true;
  }
  if (filter.count === "9") {
    return sp === "nine_grid" || mainLen === 9;
  }
  return def ? true : false;
}

/**
 * Normalize slot-bound clarifiers map:
 * clarifiers: { "0": [14], "1": [3], "general": [22] }
 * where numeric string keys ("0".."8") bind to mainCards[index], and "general" holds unbound legacy/overall clarifiers.
 */
export function normalizeClarifiers(clarifiers, legacySubCards = []) {
  const out = {};
  if (clarifiers && typeof clarifiers === "object" && !Array.isArray(clarifiers)) {
    for (const [k, arr] of Object.entries(clarifiers)) {
      const clean = (Array.isArray(arr) ? arr : [arr])
        .map(Number)
        .filter((n) => n >= 1 && n <= 36);
      if (clean.length) out[String(k)] = clean;
    }
  }
  if (Array.isArray(legacySubCards) && legacySubCards.length && Object.keys(out).length === 0) {
    const clean = legacySubCards.map(Number).filter((n) => n >= 1 && n <= 36);
    if (clean.length) out.general = clean;
  }
  return out;
}

export function getAllClarifierIds(clarifiers) {
  const set = [];
  if (!clarifiers) return set;
  for (const arr of Object.values(clarifiers)) {
    for (const id of arr || []) {
      const n = Number(id);
      if (n >= 1 && n <= 36 && !set.includes(n)) set.push(n);
    }
  }
  return set;
}

/**
 * Human-readable text for AI prompt describing exact main cards + anchored clarifiers.
 */
export function formatSpreadForPrompt(spreadId, mainCards = [], clarifiers = {}) {
  const def = getSpreadDef(spreadId, mainCards.length);
  const clar = normalizeClarifiers(clarifiers);
  const mainDesc = mainCards.map((cid, idx) => {
    const bound = clar[String(idx)] || [];
    const base = `[${idx + 1}] ${fmtCard(cid)}`;
    return bound.length ? `${base}（对其补牌：${bound.map(fmtCard).join("、")}）` : base;
  });
  let line = `牌阵：${def.label}｜主牌：${mainDesc.join(" · ") || "暂无"}`;
  if (clar.general?.length) {
    line += `｜整组补牌/指示：${clar.general.map(fmtCard).join(" · ")}`;
  }
  return line;
}

export function getCenterCardIndex(mainLen) {
  if (mainLen < 3 || mainLen % 2 === 0) return -1;
  return Math.floor(mainLen / 2);
}

/**
 * Render compact list-card summary showing main cards + small-font bound clarifiers.
 */
export function renderListSpreadSummary(mainCards = [], clarifiers = {}, spreadId = "three_line") {
  const clar = normalizeClarifiers(clarifiers);
  const centerIdx = getCenterCardIndex(mainCards.length);
  const mainHtml = mainCards
    .map((cid, idx) => {
      const c = cardById(cid);
      const isCenter = idx === centerIdx;
      const bound = clar[String(idx)] || [];
      const hasClar = bound.length > 0;
      return `<span class="list-card-chip ${isCenter ? "is-center" : ""} ${hasClar ? "has-clarifier" : ""}">${escHtml(c ? `${c.num} ${c.zh}` : String(cid))}${hasClar ? `<span class="chip-clar-mark" title="含补牌">↳</span>` : ""}</span>`;
    })
    .join("");

  const clarRows = [];
  mainCards.forEach((cid, idx) => {
    const bound = clar[String(idx)] || [];
    if (bound.length) {
      clarRows.push(
        `<div class="clarifier-line"><span class="clarifier-arrow">↳</span><span class="clarifier-target">补 ${escHtml(fmtCard(cid))}：</span><span class="clarifier-cards">${escHtml(bound.map(fmtCard).join(" · "))}</span></div>`
      );
    }
  });
  if (clar.general?.length) {
    clarRows.push(
      `<div class="clarifier-line"><span class="clarifier-arrow">↳</span><span class="clarifier-target">整组补牌：</span><span class="clarifier-cards">${escHtml(clar.general.map(fmtCard).join(" · "))}</span></div>`
    );
  }

  return `
    <div class="list-spread-block">
      <div class="list-spread-row">${mainHtml}</div>
      ${clarRows.length ? `<div class="list-clarifier-notes">${clarRows.join("")}</div>` : ""}
    </div>
  `;
}

/**
 * Render an illustrated physical-style mini Lenormand card.
 */
export function renderMiniCardHtml(cid, {
  isCenter = false,
  slotIndex = -1,
  clarifiers = [],
  customFaces = {},
  interactive = true,
  compact = false,
  selectedAnchor = false
} = {}) {
  const c = cardById(cid);
  if (!c) return "";
  const faceUrl = customFaces?.[String(c.id)] || "";
  const artBlock = faceUrl
    ? `<img src="${faceUrl}" alt="${escHtml(c.zh)}" class="mini-card-photo">`
    : `<div class="mini-card-art">${getCardArtSvg(c.id)}</div>`;

  const boundHtml = clarifiers.length
    ? `<div class="mini-card-clarifiers" title="对 ${escHtml(c.zh)} 的补牌">
         <span class="mini-clar-prefix">↳ 补</span>
         ${clarifiers.map((subId) => {
           const sc = cardById(subId);
           return `<span class="mini-clar-tag" data-card-id="${subId}">${escHtml(sc ? `${sc.num}${sc.zh}` : String(subId))}</span>`;
         }).join("")}
       </div>`
    : "";

  return `
    <div class="spread-slot ${isCenter ? "is-center" : ""} ${clarifiers.length ? "has-clarifier" : ""} ${selectedAnchor ? "is-anchor-selected" : ""}" data-slot-index="${slotIndex}">
      <button type="button" class="mini-card ${isCenter ? "is-center" : ""} ${clarifiers.length ? "has-clarifier" : ""} ${compact ? "is-compact" : ""} ${faceUrl ? "has-photo" : ""}" ${interactive ? `data-open-card="${c.id}"` : ""} data-slot-click="${slotIndex}">
        <div class="mini-card-head">
          <span class="mini-card-num">${c.num}</span>
          <span class="mini-card-suit ${c.red ? "is-red" : ""}">${c.suit}</span>
        </div>
        ${artBlock}
        <div class="mini-card-foot">
          <span class="mini-card-zh">${escHtml(c.zh)}</span>
        </div>
      </button>
      ${boundHtml}
    </div>
  `;
}

/**
 * Render full visual spread matrix (3-linear, 5-linear, 5-cross, 9-grid 3x3, or free).
 */
export function renderVisualSpreadHtml(spreadId, mainCards = [], clarifiers = {}, {
  customFaces = {},
  compact = false,
  interactive = true,
  selectedAnchorSlot = -1
} = {}) {
  const def = getSpreadDef(spreadId, mainCards.length);
  const clar = normalizeClarifiers(clarifiers);
  if (!mainCards.length && !clar.general?.length) return "";

  let gridHtml = "";

  if (def.id === "five_cross" && mainCards.length >= 5) {
    // Classic 5-card cross in a 3x3 CSS grid:
    //      [0: top]
    // [1:L] [2:C] [3:R]
    //      [4: bot]
    const cells = [
      `<div class="cross-spacer"></div>`,
      renderMiniCardHtml(mainCards[0], { slotIndex: 0, clarifiers: clar["0"] || [], customFaces, compact, interactive, selectedAnchor: selectedAnchorSlot === 0 }),
      `<div class="cross-spacer"></div>`,
      renderMiniCardHtml(mainCards[1], { slotIndex: 1, clarifiers: clar["1"] || [], customFaces, compact, interactive, selectedAnchor: selectedAnchorSlot === 1 }),
      renderMiniCardHtml(mainCards[2], { slotIndex: 2, isCenter: true, clarifiers: clar["2"] || [], customFaces, compact, interactive, selectedAnchor: selectedAnchorSlot === 2 }),
      renderMiniCardHtml(mainCards[3], { slotIndex: 3, clarifiers: clar["3"] || [], customFaces, compact, interactive, selectedAnchor: selectedAnchorSlot === 3 }),
      `<div class="cross-spacer"></div>`,
      renderMiniCardHtml(mainCards[4], { slotIndex: 4, clarifiers: clar["4"] || [], customFaces, compact, interactive, selectedAnchor: selectedAnchorSlot === 4 }),
      `<div class="cross-spacer"></div>`
    ];
    gridHtml = `<div class="spread-matrix layout-cross ${compact ? "is-compact" : ""}">${cells.join("")}</div>`;
  } else if (def.id === "nine_grid") {
    const cIdx = getCenterCardIndex(mainCards.length);
    const cells = mainCards.map((cid, idx) =>
      renderMiniCardHtml(cid, {
        slotIndex: idx,
        isCenter: idx === cIdx,
        clarifiers: clar[String(idx)] || [],
        customFaces,
        compact: true,
        interactive,
        selectedAnchor: selectedAnchorSlot === idx
      })
    );
    gridHtml = `<div class="spread-matrix layout-grid-9">${cells.join("")}</div>`;
  } else if (def.id === "five_line") {
    const cIdx = getCenterCardIndex(mainCards.length);
    const cells = mainCards.map((cid, idx) =>
      renderMiniCardHtml(cid, {
        slotIndex: idx,
        isCenter: idx === cIdx,
        clarifiers: clar[String(idx)] || [],
        customFaces,
        compact: mainCards.length > 3,
        interactive,
        selectedAnchor: selectedAnchorSlot === idx
      })
    );
    gridHtml = `<div class="spread-matrix layout-line-${Math.min(mainCards.length || 5, 5)}">${cells.join("")}</div>`;
  } else {
    const centerIdx = getCenterCardIndex(mainCards.length);
    const cells = mainCards.map((cid, idx) =>
      renderMiniCardHtml(cid, {
        slotIndex: idx,
        isCenter: idx === centerIdx,
        clarifiers: clar[String(idx)] || [],
        customFaces,
        compact: compact || mainCards.length > 3,
        interactive,
        selectedAnchor: selectedAnchorSlot === idx
      })
    );
    gridHtml = `<div class="spread-matrix layout-line-${Math.min(mainCards.length || 3, 5)}">${cells.join("")}</div>`;
  }

  const generalHtml = clar.general?.length
    ? `<div class="spread-general-clar">
         <span class="clarifier-target">整组补牌 / 指示：</span>
         ${clar.general.map((id) => `<span class="mini-clar-tag" data-open-card="${id}">${escHtml(fmtCard(id))}</span>`).join("")}
       </div>`
    : "";

  return `<div class="visual-spread-wrap">${gridHtml}${generalHtml}</div>`;
}

/**
 * Render the two-tier spread filter bar (All | 3张 | 5张 [线性·十字] | 9张九宫格)
 */
export function renderSpreadFilterBarHtml(filter, scopeKey) {
  const cnt = filter?.count || "all";
  const lay = filter?.layout || "all";
  const subRow =
    cnt === "5"
      ? `<div class="spread-sub-filter">
           <span class="sub-filter-label">5张形态：</span>
           <button type="button" class="btn compact-btn ${lay === "all" ? "active" : ""}" data-sf-scope="${scopeKey}" data-sf-layout="all">全部5张</button>
           <button type="button" class="btn compact-btn ${lay === "line" ? "active" : ""}" data-sf-scope="${scopeKey}" data-sf-layout="line">线性</button>
           <button type="button" class="btn compact-btn ${lay === "cross" ? "active" : ""}" data-sf-scope="${scopeKey}" data-sf-layout="cross">十字</button>
         </div>`
      : "";

  return `
    <div class="spread-primary-filter">
      <button type="button" class="btn compact-btn ${cnt === "all" ? "active" : ""}" data-sf-scope="${scopeKey}" data-sf-count="all">全部牌阵</button>
      <button type="button" class="btn compact-btn ${cnt === "3" ? "active" : ""}" data-sf-scope="${scopeKey}" data-sf-count="3">3张 · 线性</button>
      <button type="button" class="btn compact-btn ${cnt === "5" ? "active" : ""}" data-sf-scope="${scopeKey}" data-sf-count="5">5张</button>
      <button type="button" class="btn compact-btn ${cnt === "9" ? "active" : ""}" data-sf-scope="${scopeKey}" data-sf-count="9">9张 · 九宫格</button>
    </div>
    ${subRow}
  `;
}
