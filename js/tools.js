// AI Function Calling Tool Schemas, Read-Only Search Executor & Inline Proposal Card Renderer

import { cardById, fmtCard } from "./deck.js";
import { escHtml } from "./markdown.js";
import {
  normalizeSpreadId,
  normalizeClarifiers,
  getSpreadDef,
  getAllClarifierIds,
  renderListSpreadSummary
} from "./spreads.js";
import { todayStr } from "./db.js";

/**
 * Canonical tool declarations (automatically converted to Gemini or OpenAI format in ai.js).
 */
export const AI_TOOL_DEFS = [
  {
    name: "search_my_records",
    description:
      "检索用户的历史雷诺曼占卜记录（日笺和卷宗），用于解牌或复盘时参考过往抽到相同牌面、相同牌阵或相似主题的真实印证。只读工具，不会修改用户数据。",
    parameters: {
      type: "object",
      properties: {
        cardIds: {
          type: "array",
          items: { type: "integer" },
          description: "按牌号筛选（1-36，如 [7, 19, 27]），会返回包含这些牌的记录"
        },
        keyword: {
          type: "string",
          description: "按标题、初解或现实回响中的关键词检索"
        },
        spread: {
          type: "string",
          enum: ["three_line", "five_line", "five_cross", "nine_grid", "free"],
          description: "可选，按牌阵筛选"
        },
        limit: {
          type: "integer",
          description: "最多返回条数，默认 5，最大 10"
        }
      }
    }
  },
  {
    name: "propose_save_record",
    description:
      "向用户弹出「归档入册」建议卡片，让用户一键确认保存一条新的日笺或卷宗。⚠️严格限制：严禁在首次解牌或尚未与用户充分讨论完毕时主动调用！仅当用户明确要求存档/归档/入卷/记入日笺，或双方讨论复盘结束后用户同意保存时才调用。",
    parameters: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["daily", "archive"],
          description: "daily=日笺（日运/日常），archive=卷宗（专项问事）"
        },
        date: {
          type: "string",
          description: "日期 YYYY-MM-DD，默认当天"
        },
        spread: {
          type: "string",
          enum: ["three_line", "five_line", "five_cross", "nine_grid", "free"],
          description: "牌阵类型：three_line(3张线性) / five_line(5张线性) / five_cross(5张十字) / nine_grid(9张九宫格) / free"
        },
        title: {
          type: "string",
          description: "简洁明了的标题（如：日运、乘高铁返家、她对我的看法）"
        },
        collection: {
          type: "string",
          description: "可选，所属主题合辑名称（如：妈妈半年职称聘任、关于我与A的关系）；若为独立问题可留空"
        },
        mainCards: {
          type: "array",
          items: { type: "integer" },
          description: "主牌编号数组（1-36），按牌阵顺序排列"
        },
        clarifiers: {
          type: "array",
          description: "补牌列表，每项指明对哪一张主牌位置(mainIndex，从0开始)进行了补牌",
          items: {
            type: "object",
            properties: {
              mainIndex: { type: "integer", description: "对应 mainCards 的索引（0开始）；若为整组补牌填 -1" },
              cards: { type: "array", items: { type: "integer" }, description: "补牌编号数组（1-36）" }
            },
            required: ["mainIndex", "cards"]
          }
        },
        initialNote: {
          type: "string",
          description: "凝练的初解核心要点与盘面纪要"
        },
        outcome: {
          type: "string",
          description: "如果已有现实回响则填写，否则留空"
        },
        status: {
          type: "string",
          enum: ["pending", "settled", "explore"],
          description: "pending=伏笔·待验（待现实印证），settled=回响·落定（已发生复盘），explore=心境·探微（心理/想法/视角探索类，不强求现实对错验证）"
        }
      },
      required: ["type", "title", "mainCards", "initialNote"]
    }
  },
  {
    name: "propose_update_record",
    description:
      "向用户弹出「更新记录回响」建议卡片，用于把当前或指定的占卜记录补充现实结果、更新状态为「回响·落定」或补充初解。⚠️仅在充分讨论复盘完毕、或用户明确要求更新/落定记录时调用，不要在刚提问尚未讨论时抢跑调用。",
    parameters: {
      type: "object",
      properties: {
        recordId: {
          type: "string",
          description: "要更新的记录 ID（详情页复盘时可省略，默认当前正在查看的记录）"
        },
        outcome: {
          type: "string",
          description: "整理好的现实回响与印证总结"
        },
        status: {
          type: "string",
          enum: ["pending", "settled", "explore"],
          description: "建议状态：settled=回响·落定，pending=伏笔·待验，explore=心境·探微"
        },
        collection: {
          type: "string",
          description: "可选，更新所属合辑名"
        },
        initialNote: {
          type: "string",
          description: "可选，如需补充修订初解纪要时填写"
        }
      },
      required: ["outcome"]
    }
  },
  {
    name: "propose_add_rule",
    description:
      "向用户弹出「写入牌感律则」建议卡片，将经现实印证的个人牌感沉淀到律则库（全局通则 canon、单牌孤影 mono 或双牌/多牌共鸣 echo）。⚠️仅在讨论复盘确认牌感成立且用户同意沉淀、或用户明确要求写入律则时调用。",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["canon", "mono", "echo"],
          description: "canon=全局读牌通则，mono=单牌孤影，echo=多牌共鸣组合"
        },
        cards: {
          type: "array",
          items: { type: "integer" },
          description: "mono 时填 1 张牌号如 [19]；echo 时填组合牌号如 [19, 27]；canon 时可空数组"
        },
        text: {
          type: "string",
          description: "精炼、可复用的个人牌感经验描述"
        }
      },
      required: ["kind", "text"]
    }
  }
];

export const WEB_SEARCH_TOOL_DEF = {
  name: "web_search",
  description:
    "通过 Tavily 实时联网搜索网页信息（适合查询最新资讯、现实背景资料、日期事件或特定知识）。仅在用户开启联网开关且需要实时外部信息时调用。",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "清晰、简洁的搜索关键词"
      },
      maxResults: {
        type: "integer",
        description: "返回结果条数，默认 5，最大 8"
      }
    },
    required: ["query"]
  }
};

export function getActiveToolDefs(includeTavilySearch = false) {
  return includeTavilySearch ? [...AI_TOOL_DEFS, WEB_SEARCH_TOOL_DEF] : AI_TOOL_DEFS;
}

export function isReadOnlyTool(name) {
  return name === "search_my_records" || name === "web_search";
}

/**
 * Execute read-only tools (`search_my_records` or `web_search` via Tavily).
 * Returns `{ response, sources? }`.
 */
export async function executeReadOnlyTool(name, args, state, apiCfg = {}) {
  if (name === "web_search") {
    const key = (apiCfg?.tavilyKey || "").trim();
    if (!key) return { response: { error: "尚未配置 Tavily API Key" }, sources: [] };
    const query = String(args?.query || "").trim();
    if (!query) return { response: { error: "缺少搜索关键词" }, sources: [] };
    const maxResults = Math.min(Math.max(Number(args?.maxResults) || 5, 1), 8);

    try {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: key,
          query,
          search_depth: "basic",
          max_results: maxResults,
          include_answer: true
        })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return { response: { error: err?.detail?.error || err?.message || `Tavily HTTP ${res.status}` }, sources: [] };
      }
      const data = await res.json();
      const results = (data.results || []).map((r) => ({
        title: r.title || r.url,
        url: r.url,
        content: String(r.content || "").slice(0, 420)
      }));
      const sources = results.map((r) => ({ uri: r.url, title: r.title }));
      return {
        response: {
          query,
          answer: data.answer || "",
          results
        },
        sources
      };
    } catch (err) {
      return { response: { error: `联网请求失败：${err.message}` }, sources: [] };
    }
  }

  if (name !== "search_my_records") return { response: { error: "Unsupported read-only tool" }, sources: [] };
  const cardIds = Array.isArray(args?.cardIds) ? args.cardIds.map(Number).filter((n) => n >= 1 && n <= 36) : [];
  const kw = String(args?.keyword || "").trim().toLowerCase();
  const spreadFilter = args?.spread || "";
  const limit = Math.min(Math.max(Number(args?.limit) || 5, 1), 10);

  const hits = (state.records || [])
    .filter((r) => {
      if (spreadFilter && normalizeSpreadId(r.spread, r.mainCards.length) !== spreadFilter) return false;
      const allC = [...(r.mainCards || []), ...getAllClarifierIds(r.clarifiers)];
      if (cardIds.length && !cardIds.every((id) => allC.includes(id))) return false;
      if (kw) {
        const hay = `${r.date} ${r.title} ${r.initialNote} ${r.outcome}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    })
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""))
    .slice(0, limit)
    .map((r) => ({
      id: r.id,
      date: r.date,
      type: r.type,
      status: r.status,
      spread: getSpreadDef(r.spread, r.mainCards.length).label,
      title: r.title,
      collection: r.collection || "",
      mainCards: r.mainCards.map(fmtCard),
      clarifiers: r.clarifiers,
      initialNote: r.initialNote,
      outcome: r.outcome
    }));

  return {
    response: {
      totalMatched: hits.length,
      records: hits
    },
    sources: []
  };
}

/**
 * Normalize a write tool call from the model into a clean UI Proposal object.
 */
export function buildProposalFromToolCall(toolName, rawArgs, context = {}) {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  const id = `prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  if (toolName === "propose_save_record") {
    const mainCards = (Array.isArray(args.mainCards) ? args.mainCards : context.mainCards || [])
      .map(Number)
      .filter((n) => n >= 1 && n <= 36);
    const clarMap = {};
    if (Array.isArray(args.clarifiers)) {
      for (const item of args.clarifiers) {
        const cIds = (Array.isArray(item?.cards) ? item.cards : []).map(Number).filter((n) => n >= 1 && n <= 36);
        if (!cIds.length) continue;
        const key = item.mainIndex >= 0 && item.mainIndex < mainCards.length ? String(item.mainIndex) : "general";
        clarMap[key] = [...(clarMap[key] || []), ...cIds];
      }
    } else if (context.clarifiers) {
      Object.assign(clarMap, normalizeClarifiers(context.clarifiers));
    }

    return {
      id,
      tool: "propose_save_record",
      status: "pending", // pending | accepted | dismissed
      payload: {
        type: args.type === "archive" ? "archive" : "daily",
        date: args.date || todayStr(),
        spread: normalizeSpreadId(args.spread || context.spread, mainCards.length),
        title: String(args.title || (args.type === "archive" ? "问事案卷" : "日运")).trim(),
        collection: String(args.collection || "").trim(),
        mainCards,
        clarifiers: clarMap,
        initialNote: String(args.initialNote || "").trim(),
        outcome: String(args.outcome || "").trim(),
        status: args.status === "explore" ? "explore" : (args.status === "settled" || args.outcome ? "settled" : "pending")
      }
    };
  }

  if (toolName === "propose_update_record") {
    return {
      id,
      tool: "propose_update_record",
      status: "pending",
      payload: {
        recordId: String(args.recordId || context.recordId || ""),
        outcome: String(args.outcome || "").trim(),
        status: ["pending", "settled", "explore"].includes(args.status) ? args.status : "settled",
        collection: args.collection !== undefined ? String(args.collection).trim() : undefined,
        initialNote: args.initialNote ? String(args.initialNote).trim() : ""
      }
    };
  }

  if (toolName === "propose_add_rule") {
    const kind = ["canon", "mono", "echo"].includes(args.kind) ? args.kind : "mono";
    const cards = (Array.isArray(args.cards) ? args.cards : []).map(Number).filter((n) => n >= 1 && n <= 36);
    return {
      id,
      tool: "propose_add_rule",
      status: "pending",
      payload: {
        kind,
        cards,
        text: String(args.text || "").trim()
      }
    };
  }

  return null;
}

/**
 * Render an inline interactive confirmation card under an AI message.
 */
export function renderProposalCardHtml(prop, msgIdx, scope = "main") {
  if (!prop) return "";
  const done = prop.status === "accepted";
  const dismissed = prop.status === "dismissed";
  const stateClass = done ? "is-accepted" : dismissed ? "is-dismissed" : "";

  let headerIcon = "✦";
  let headerTitle = "AI 写入建议";
  let bodyHtml = "";

  if (prop.tool === "propose_save_record") {
    const p = prop.payload;
    const def = getSpreadDef(p.spread, p.mainCards.length);
    const stLbl = p.status === "settled" ? "✦ 回响·落定" : p.status === "explore" ? "◎ 心境·探微" : "◇ 伏笔·待验";
    headerIcon = "📜";
    headerTitle = `归档入册 · ${p.type === "daily" ? "日笺" : "卷宗"}（${def.short}）`;
    bodyHtml = `
      <div class="prop-meta">${escHtml(p.date)} · <strong>${escHtml(p.title)}</strong> · ${stLbl}${p.collection ? ` · 📁 ${escHtml(p.collection)}` : ""}</div>
      ${p.mainCards.length ? renderListSpreadSummary(p.mainCards, p.clarifiers, p.spread) : ""}
      ${p.initialNote ? `<div class="prop-text"><strong>初解：</strong>${escHtml(p.initialNote)}</div>` : ""}
      ${p.outcome ? `<div class="prop-text"><strong>回响：</strong>${escHtml(p.outcome)}</div>` : ""}
    `;
  } else if (prop.tool === "propose_update_record") {
    const p = prop.payload;
    const stLbl = p.status === "settled" ? "标记落定" : p.status === "explore" ? "标记心境·探微" : "更新待验";
    headerIcon = "✦";
    headerTitle = `更新记录 · ${stLbl}`;
    bodyHtml = `
      ${p.outcome ? `<div class="prop-text"><strong>现实回响：</strong>${escHtml(p.outcome)}</div>` : ""}
      ${p.initialNote ? `<div class="prop-text"><strong>修订初解：</strong>${escHtml(p.initialNote)}</div>` : ""}
    `;
  } else if (prop.tool === "propose_add_rule") {
    const p = prop.payload;
    const kindLabel = p.kind === "canon" ? "❖ 全局读牌通则" : p.kind === "echo" ? "✦ 共鸣 · ECHO" : "◇ 孤影 · MONO";
    headerIcon = "❖";
    headerTitle = `写入牌感律则 · ${kindLabel}`;
    const cardBadges = (p.cards || [])
      .map((id) => {
        const c = cardById(id);
        return `<span class="prop-card-pill">${escHtml(c ? `${c.num} ${c.zh}` : String(id))}</span>`;
      })
      .join("");
    bodyHtml = `
      ${cardBadges ? `<div class="prop-card-row">${cardBadges}</div>` : ""}
      <div class="prop-text">${escHtml(p.text)}</div>
    `;
  }

  const footerHtml = done
    ? `<div class="prop-done-bar"><span>✓ 已写入手札</span>${prop.createdRecordId ? `<button type="button" class="text-btn accent-text" data-open-record="${escHtml(prop.createdRecordId)}">查看记录 →</button>` : ""}</div>`
    : dismissed
      ? `<div class="prop-done-bar muted-text">已忽略此建议</div>`
      : `<div class="prop-actions">
           <button type="button" class="btn compact-btn" data-prop-action="dismiss" data-prop-scope="${scope}" data-msg-idx="${msgIdx}" data-prop-id="${escHtml(prop.id)}">忽略</button>
           <button type="button" class="btn-primary compact-primary-btn" data-prop-action="accept" data-prop-scope="${scope}" data-msg-idx="${msgIdx}" data-prop-id="${escHtml(prop.id)}">✦ 确认写入</button>
         </div>`;

  return `
    <div class="proposal-card ${stateClass}" data-proposal-id="${escHtml(prop.id)}">
      <div class="proposal-head">
        <span class="proposal-icon">${headerIcon}</span>
        <span class="proposal-title">${escHtml(headerTitle)}</span>
      </div>
      <div class="proposal-body">${bodyHtml}</div>
      ${footerHtml}
    </div>
  `;
}
