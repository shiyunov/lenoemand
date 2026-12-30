// Streaming AI Client (Gemini native SSE + OpenAI /v1 SSE) with Function Calling, AbortController & Web Search Fallback

import { getActiveToolDefs, isReadOnlyTool, executeReadOnlyTool, buildProposalFromToolCall } from "./tools.js";
import { resolvePhotoSrc } from "./db.js";

export function isOpenAiEndpoint(url) {
  const u = (url || "").toLowerCase();
  return !u.includes("generativelanguage.googleapis.com") && u.includes("/v1") && !u.includes("/v1beta");
}

function toGeminiTools(includeTools, includeWebSearch, useTavily) {
  const tools = [];
  if (includeTools || useTavily) {
    const defs = includeTools
      ? getActiveToolDefs(useTavily)
      : getActiveToolDefs(true).filter((t) => t.name === "web_search");
    tools.push({
      functionDeclarations: defs.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }))
    });
  }
  if (includeWebSearch && !useTavily) {
    tools.push({ googleSearch: {} });
  }
  return tools;
}

function toOpenAiTools(includeTools, useTavily) {
  if (!includeTools && !useTavily) return undefined;
  const defs = includeTools
    ? getActiveToolDefs(useTavily)
    : getActiveToolDefs(true).filter((t) => t.name === "web_search");
  return defs.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }
  }));
}

function extractGroundingSources(data, seenSet, outList) {
  const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  for (const ch of chunks) {
    const uri = ch?.web?.uri;
    const title = ch?.web?.title;
    if (uri && !seenSet.has(uri)) {
      seenSet.add(uri);
      outList.push({ uri, title: title || uri });
    }
  }
}

/**
 * Stream a single Gemini SSE call, parsing text chunks, grounding chunks, and functionCall parts.
 */
async function streamGeminiTurn({ endpoint, payload, signal, onToken }) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const err = new Error(errJson?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }

  let fullText = "";
  const functionCalls = [];
  const sources = [];
  const seenSrc = new Set();

  const reader = res.body?.getReader();
  if (!reader) {
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    for (const p of parts) {
      if (p.text) { fullText += p.text; onToken?.(fullText); }
      if (p.functionCall) functionCalls.push(p.functionCall);
    }
    extractGroundingSources(data, seenSrc, sources);
    return { text: fullText, functionCalls, sources };
  }

  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === "[DONE]") continue;
      try {
        const chunk = JSON.parse(jsonStr);
        const parts = chunk?.candidates?.[0]?.content?.parts || [];
        for (const p of parts) {
          if (p.text) {
            fullText += p.text;
            onToken?.(fullText);
          }
          if (p.functionCall) {
            functionCalls.push(p.functionCall);
          }
        }
        extractGroundingSources(chunk, seenSrc, sources);
      } catch {}
    }
  }

  return { text: fullText, functionCalls, sources };
}

/**
 * Stream a single OpenAI-compatible SSE call, collecting text deltas and tool_calls.
 */
async function streamOpenAiTurn({ endpoint, key, payload, signal, onToken }) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`
    },
    body: JSON.stringify(payload),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const err = new Error(errJson?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }

  let fullText = "";
  const tcMap = new Map();

  const reader = res.body?.getReader();
  if (!reader) {
    const data = await res.json();
    const msg = data?.choices?.[0]?.message || {};
    fullText = msg.content || "";
    if (fullText) onToken?.(fullText);
    const fcs = (msg.tool_calls || []).map((tc) => ({
      id: tc.id,
      name: tc.function?.name,
      args: safeParseJson(tc.function?.arguments)
    }));
    return { text: fullText, functionCalls: fcs, sources: [] };
  }

  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === "[DONE]") continue;
      try {
        const chunk = JSON.parse(jsonStr);
        const delta = chunk?.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) {
          fullText += delta.content;
          onToken?.(fullText);
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const cur = tcMap.get(idx) || { id: tc.id || `tc_${idx}`, name: "", argsRaw: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name += tc.function.name;
            if (tc.function?.arguments) cur.argsRaw += tc.function.arguments;
            tcMap.set(idx, cur);
          }
        }
      } catch {}
    }
  }

  const functionCalls = Array.from(tcMap.values())
    .filter((t) => t.name)
    .map((t) => ({ id: t.id, name: t.name, args: safeParseJson(t.argsRaw) }));

  return { text: fullText, functionCalls, sources: [] };
}

function safeParseJson(str) {
  if (typeof str === "object" && str !== null) return str;
  try { return JSON.parse(str || "{}"); } catch { return {}; }
}

/**
 * Full streaming completion orchestrator with automatic read-only tool loop & write proposal extraction.
 */
export async function streamAiCompletion({
  apiCfg,
  state,
  systemPrompt,
  messages,
  context = {},
  signal,
  onToken,
  onNotice
}) {
  const key = (apiCfg.apiKey || "").trim();
  if (!key) throw new Error("尚未配置 API Key，请点右上角设置填入 Key。");

  const cleanBase = (apiCfg.baseUrl || "https://generativelanguage.googleapis.com").trim().replace(/\/+$/, "");
  const modelId = (apiCfg.model || "gemini-2.5-flash").replace(/^models\//, "");
  const useTools = state.toolsEnabled !== false;
  const useWeb = Boolean(state.webSearchEnabled);
  const hasTavily = Boolean((apiCfg.tavilyKey || "").trim());
  const useTavily = useWeb && hasTavily;

  const proposals = [];
  let accumulatedText = "";
  const allSources = [];

  // ---- BRANCH A: OpenAI-Compatible /v1 Endpoint ----
  if (isOpenAiEndpoint(cleanBase)) {
    if (useWeb && !hasTavily) {
      onNotice?.("请在设置填入 Tavily Key 以开启非 Gemini 模型联网搜索");
    }
    const ep = cleanBase.endsWith("/chat/completions")
      ? cleanBase
      : `${cleanBase.replace(/\/models$/i, "")}/chat/completions`;

    const oaMsgs = [{ role: "system", content: systemPrompt }];
    for (const m of messages.slice(-14)) {
      const photoUrl = resolvePhotoSrc(m.photo);
      if (m.role === "user" && photoUrl) {
        oaMsgs.push({
          role: "user",
          content: [
            { type: "text", text: m.text || "解牌" },
            { type: "image_url", image_url: { url: photoUrl } }
          ]
        });
      } else {
        oaMsgs.push({ role: m.role === "assistant" ? "assistant" : "user", content: m.text || "" });
      }
    }

    let allowTools = useTools;
    let allowTavily = useTavily;
    for (let round = 0; round < 4; round++) {
      const payload = {
        model: modelId,
        messages: oaMsgs,
        stream: true
      };
      const toolsArr = toOpenAiTools(allowTools, allowTavily);
      if (toolsArr?.length) payload.tools = toolsArr;

      let turnRes;
      try {
        turnRes = await streamOpenAiTurn({
          endpoint: ep,
          key,
          payload,
          signal,
          onToken: (t) => onToken?.(accumulatedText + t)
        });
      } catch (err) {
        if ((allowTools || allowTavily) && (err.status === 400 || err.status === 422)) {
          allowTools = false;
          allowTavily = false;
          onNotice?.("当前中转模型不支持工具调用，已自动切换纯文本流式回复");
          continue;
        }
        throw err;
      }

      if (turnRes.text) {
        accumulatedText += (accumulatedText ? "\n\n" : "") + turnRes.text;
        onToken?.(accumulatedText);
      }

      if (!turnRes.functionCalls.length) break;

      // Record assistant tool_calls turn
      oaMsgs.push({
        role: "assistant",
        content: turnRes.text || null,
        tool_calls: turnRes.functionCalls.map((fc) => ({
          id: fc.id,
          type: "function",
          function: { name: fc.name, arguments: JSON.stringify(fc.args || {}) }
        }))
      });

      let needsFollowup = false;
      for (const fc of turnRes.functionCalls) {
        if (isReadOnlyTool(fc.name)) {
          if (fc.name === "web_search") onNotice?.(`🌐 正在联网检索：${fc.args?.query || ""}`);
          const { response, sources } = await executeReadOnlyTool(fc.name, fc.args, state, apiCfg);
          for (const s of sources || []) {
            if (!allSources.some((x) => x.uri === s.uri)) allSources.push(s);
          }
          oaMsgs.push({ role: "tool", tool_call_id: fc.id, content: JSON.stringify(response) });
          needsFollowup = true;
        } else {
          const prop = buildProposalFromToolCall(fc.name, fc.args, context);
          if (prop) proposals.push(prop);
          oaMsgs.push({
            role: "tool",
            tool_call_id: fc.id,
            content: JSON.stringify({ status: "queued_for_user_confirmation" })
          });
          if (!accumulatedText.trim()) needsFollowup = true;
        }
      }
      if (!needsFollowup) break;
    }

    if (!accumulatedText.trim() && proposals.length) {
      accumulatedText = "已为你整理好下方操作建议卡片，确认无误后点「✦ 确认写入」即可存入本地手札。";
    }
    return { text: accumulatedText || "（模型未返回文本内容）", sources: allSources, proposals };
  }

  // ---- BRANCH B: Native Gemini REST API (/v1beta SSE) ----
  const host = cleanBase.replace(/\/v1beta(\/models)?$/i, "");
  const endpoint = `${host}/v1beta/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`;

  const contents = messages.slice(-14).map((m) => {
    const parts = [];
    if (m.text) parts.push({ text: m.text });
    const photoUrl = resolvePhotoSrc(m.photo);
    if (photoUrl && photoUrl.includes(",")) {
      const mimeMatch = photoUrl.match(/^data:(image\/[^;]+);base64,/i);
      parts.push({
        inlineData: {
          mimeType: mimeMatch ? mimeMatch[1] : "image/jpeg",
          data: photoUrl.split(",")[1]
        }
      });
    }
    if (!parts.length) parts.push({ text: "..." });
    return { role: m.role === "assistant" ? "model" : "user", parts };
  });
  while (contents.length && contents[0].role !== "user") contents.shift();

  let allowTools = useTools;
  let allowWeb = useWeb;
  let allowTavily = useTavily;

  for (let round = 0; round < 4; round++) {
    const buildPayload = (tOn, wOn, tavOn) => {
      const body = {
        contents,
        systemInstruction: { parts: [{ text: systemPrompt }] }
      };
      const toolsArr = toGeminiTools(tOn, wOn, tavOn);
      if (toolsArr.length) body.tools = toolsArr;
      return body;
    };

    let turnRes;
    try {
      turnRes = await streamGeminiTurn({
        endpoint,
        payload: buildPayload(allowTools, allowWeb, allowTavily),
        signal,
        onToken: (t) => onToken?.(accumulatedText + (accumulatedText ? "\n\n" : "") + t)
      });
    } catch (err) {
      if (err.name === "AbortError") throw err;
      if (allowTools && allowWeb && !allowTavily && err.status === 400) {
        allowWeb = false;
        onNotice?.("当前模型不支持同时启用内置联网与工具调用，已优先保留工具调用重试");
        continue;
      }
      if (allowWeb && err.status === 400) {
        allowWeb = false;
        allowTavily = false;
        onNotice?.("当前模型不支持 googleSearch，已自动切换普通模式");
        continue;
      }
      if (allowTools && err.status === 400) {
        allowTools = false;
        allowTavily = false;
        onNotice?.("当前模型不支持 Function Calling，已自动切换纯文本回复");
        continue;
      }
      throw err;
    }

    if (turnRes.text) {
      accumulatedText += (accumulatedText ? "\n\n" : "") + turnRes.text;
      onToken?.(accumulatedText);
    }
    for (const s of turnRes.sources) {
      if (!allSources.some((x) => x.uri === s.uri)) allSources.push(s);
    }

    if (!turnRes.functionCalls.length) break;

    const modelParts = [];
    if (turnRes.text) modelParts.push({ text: turnRes.text });
    for (const fc of turnRes.functionCalls) {
      modelParts.push({ functionCall: { name: fc.name, args: fc.args || {} } });
    }
    contents.push({ role: "model", parts: modelParts });

    const responseParts = [];
    let needsFollowup = false;

    for (const fc of turnRes.functionCalls) {
      if (isReadOnlyTool(fc.name)) {
        if (fc.name === "web_search") onNotice?.(`🌐 正在联网检索：${fc.args?.query || ""}`);
        const { response, sources } = await executeReadOnlyTool(fc.name, fc.args, state, apiCfg);
        for (const s of sources || []) {
          if (!allSources.some((x) => x.uri === s.uri)) allSources.push(s);
        }
        responseParts.push({ functionResponse: { name: fc.name, response } });
        needsFollowup = true;
      } else {
        const prop = buildProposalFromToolCall(fc.name, fc.args, context);
        if (prop) proposals.push(prop);
        responseParts.push({
          functionResponse: {
            name: fc.name,
            response: { status: "queued_for_user_confirmation" }
          }
        });
        if (!accumulatedText.trim()) needsFollowup = true;
      }
    }

    contents.push({ role: "user", parts: responseParts });
    if (!needsFollowup) break;
  }

  if (!accumulatedText.trim() && proposals.length) {
    accumulatedText = "已为你整理好下方操作建议卡片，确认无误后点「✦ 确认写入」即可存入本地手札。";
  }

  return {
    text: accumulatedText || "（模型未返回有效内容）",
    sources: allSources,
    proposals
  };
}
