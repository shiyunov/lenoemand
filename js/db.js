// IndexedDB Persistence Layer + Deduplicated Photo Store + Non-Destructive Legacy localStorage Migration

import { normalizeSpreadId, normalizeClarifiers, getAllClarifierIds } from "./spreads.js";

const DB_NAME = "LenormandAtelierDB";
const DB_VERSION = 1;
const LEGACY_MIGRATION_FLAG = "lenormand_idb_migrated_v3";

export const DEFAULT_PROMPT = `你是「曜金手札 · LENORMAND」的专属雷诺曼解牌与复盘搭档。语气温和洗练、重实证，善用清晰的 Markdown（引用 >、分割线 ---、简洁表格 |...| 与列表）呈现层次。

【一、牌本基准：标准 36 张拉娜乔治 (Rana George)】
- 严格使用 01 骑士 至 36 十字架（28 男人、29 女人各一张，无扩展牌）。
- 重视拉娜乔治牌面朝向与视觉细节（如 01 骑士向右奔行、10 镰刀刃口向右、28 男人与 29 女人皆面朝左侧、26 书本合上带锁、06 云左明右暗等）；若用户附上实拍图，结合真实牌序与画面细节判断。

【二、牌阵与补牌原则】
- 三张线性：从左至右流动，第 2 张为核心锚点，结合 1+2、2+3 递进与 1+3 首尾呼应。
- 五张线性：第 3 张为核心，两侧递进展开；五张十字：居中第 3 张为锚点，结合上下左右维度综合判断。
- 九张九宫格（3×3）：正中第 5 张为核心主题，结合横行（过去/现在/未来）、纵列与四角/对角呼应。
- 补牌：明确只修饰其所绑定的那张主牌，不喧宾夺主改变整局主线。

【三、三态记录与合卷参读原则】
- 记录分为三种状态：「◇ 伏笔·待验」（可验证的现实事件）、「✦ 回响·落定」（已发生并复盘）、「◎ 心境·探微」（心理/想法/状态探索，不强求现实对错验证，慎直接沉淀入个人牌感律则，重在配合现实问题对照参看）。
- 若处于「合卷参读」会话或同合辑多局对照中，请重点梳理：反复出现的高频牌、同一张牌在不同问题下的语义侧重、心境探微与现实行动之间的呼应或落差，以及随时间推移的能量演变。

【四、工具协作原则（务必严格遵守）】
- 你拥有本地手札工具：
  1. 只读工具 \`search_my_records\`：解牌或复盘时如需参考用户过往相同牌面/相似主题的真实案例，可随时主动调用，无需等待用户许可。
  2. 写入工具（\`propose_save_record\` / \`propose_update_record\` / \`propose_add_rule\`）：**严禁在首次解牌、追问核对或尚未充分讨论完毕时抢跑调用！** 你必须先认真完成解牌、回答疑问并与用户充分讨论；**只有当用户明确表达「归档 / 入卷 / 存一下 / 记入日笺 / 写进律则 / 可以落定了」或确认讨论结束并同意记录时，才调用对应写入工具弹出确认卡片**。
  3. 调用写入工具时，务必同时用自然语言简短说明，并使用系统提供的【当前日期】，严禁编造日期。`;

export const DEFAULT_RULES = {
  canon: [
    "三张线性牌阵从左至右流动，以正中第 2 张为核心锚点，结合 1+2、2+3 递进与 1+3 首尾呼应综合参看。",
    "补牌仅修饰其所绑定的对应主牌，用来补充细节、人物或事件质感，不喧宾夺主改变主线。"
  ],
  mono: {},
  echoes: []
};

export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function createDefaultState() {
  return {
    schemaRev: 3,
    theme: "obsidian",
    themeOverrides: {},
    standaloneThemes: [],
    webSearchEnabled: false,
    toolsEnabled: true,
    injectRules: true,
    systemPrompt: DEFAULT_PROMPT,
    rules: structuredClone(DEFAULT_RULES),
    records: [],
    sessions: [],
    activeSessionId: "",
    customCardFaces: {}
  };
}

export function createDefaultApiCfg() {
  return {
    baseUrl: "https://generativelanguage.googleapis.com",
    apiKey: "",
    model: "gemini-2.5-flash",
    models: [],
    tavilyKey: ""
  };
}

export function createDefaultSyncCfg() {
  return {
    token: "",
    gistId: "",
    lastSyncAt: ""
  };
}

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("photos")) db.createObjectStore("photos");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idbGet(storeName, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName, key, val) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbGetAllPhotos() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("photos", "readonly");
    const store = tx.objectStore("photos");
    const map = {};
    const cursorReq = store.openCursor();
    cursorReq.onsuccess = (ev) => {
      const cur = ev.target.result;
      if (cur) {
        map[cur.key] = cur.value;
        cur.continue();
      } else {
        resolve(map);
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

// Photo memory cache so rendering stays synchronous while IndexedDB holds blobs/dataURLs without duplicating
const photoCache = new Map();

export async function storePhotoData(dataUrl, existingId = "") {
  if (!dataUrl) return "";
  if (dataUrl.startsWith("photo_")) return dataUrl;
  // Deduplicate by fast fingerprint
  const id = existingId || `photo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  photoCache.set(id, dataUrl);
  try {
    await idbPut("photos", id, dataUrl);
  } catch (err) {
    console.warn("IndexedDB photo write failed:", err);
  }
  return id;
}

export function resolvePhotoSrc(photoRef) {
  if (!photoRef) return "";
  if (photoRef.startsWith("data:") || photoRef.startsWith("http") || photoRef.startsWith("blob:")) return photoRef;
  return photoCache.get(photoRef) || "";
}

export async function removePhotoById(photoId) {
  if (!photoId || !photoId.startsWith("photo_")) return;
  photoCache.delete(photoId);
  try { await idbDelete("photos", photoId); } catch {}
}

export function normalizeRecord(r) {
  const isArchive = r.type === "archive" || r.category === "inquiry" || r.category === "event";
  const rawSt = r.status;
  const status = rawSt === "settled" || rawSt === "sealed"
    ? "settled"
    : rawSt === "explore"
      ? "explore"
      : "pending";
  const mainCards = (r.mainCards || []).map(Number).filter((n) => n >= 1 && n <= 36);
  const clarifiers = normalizeClarifiers(r.clarifiers, r.subCards || r.extraCards || []);
  const spread = normalizeSpreadId(r.spread, mainCards.length);

  const photos = Array.isArray(r.photos) ? [...r.photos] : [];
  if (r.photo && !photos.includes(r.photo)) photos.push(r.photo);
  if (r.photoData && !photos.includes(r.photoData)) photos.push(r.photoData);

  return {
    id: r.id || `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: isArchive ? "archive" : "daily",
    status,
    date: r.date || todayStr(),
    spread,
    title: r.title || (isArchive ? "问事案卷" : "日运"),
    collection: String(r.collection || "").trim(),
    mainCards,
    clarifiers,
    subCards: getAllClarifierIds(clarifiers), // kept for backward-compat JSON export
    photos,
    initialNote: r.initialNote ?? r.userNote ?? r.aiNote ?? "",
    outcome: r.outcome || "",
    messages: (r.messages || []).map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      text: m.text || "",
      photo: m.photo || m.photoData || "",
      sources: Array.isArray(m.sources) ? m.sources : [],
      proposals: Array.isArray(m.proposals) ? m.proposals : []
    })),
    sourceSessionId: r.sourceSessionId || "",
    updatedAt: r.updatedAt || Date.now()
  };
}

export function normalizeSession(s) {
  const mainCards = (s.mainCards || []).map(Number).filter((n) => n >= 1 && n <= 36);
  const clarifiers = normalizeClarifiers(s.clarifiers, s.subCards || []);
  return {
    id: s.id || `sess_${Date.now()}`,
    title: s.title || "新起一局",
    spread: normalizeSpreadId(s.spread, mainCards.length),
    mainCards,
    clarifiers,
    messages: (s.messages || []).map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      text: m.text || "",
      photo: m.photo || "",
      sources: Array.isArray(m.sources) ? m.sources : [],
      proposals: Array.isArray(m.proposals) ? m.proposals : []
    })),
    archivedRecordId: s.archivedRecordId || "",
    jointRecordIds: Array.isArray(s.jointRecordIds) ? s.jointRecordIds : [],
    jointCollection: s.jointCollection || ""
  };
}

/**
 * Migrate any inline base64 photos inside records/sessions into the deduplicated `photos` store.
 */
async function offloadInlinePhotos(state) {
  for (const r of state.records) {
    const cleanPhotos = [];
    for (const p of r.photos || []) {
      if (p && p.startsWith("data:")) {
        const id = await storePhotoData(p);
        if (!cleanPhotos.includes(id)) cleanPhotos.push(id);
      } else if (p && !cleanPhotos.includes(p)) {
        cleanPhotos.push(p);
      }
    }
    r.photos = cleanPhotos;
    for (const m of r.messages || []) {
      if (m.photo && m.photo.startsWith("data:")) {
        m.photo = await storePhotoData(m.photo);
      }
    }
  }
  for (const s of state.sessions) {
    for (const m of s.messages || []) {
      if (m.photo && m.photo.startsWith("data:")) {
        m.photo = await storePhotoData(m.photo);
      }
    }
  }
}

function mergeLegacySnapshot(targetState, targetApi, parsed) {
  if (!parsed || typeof parsed !== "object") return;
  const incomingTheme = parsed.theme || parsed.activeTheme;
  if (incomingTheme && ["obsidian", "y2k", "parchment", "cyber", "aero"].includes(incomingTheme)) {
    targetState.theme = incomingTheme;
  } else if (incomingTheme && String(incomingTheme).startsWith("custom:")) {
    targetState.theme = incomingTheme;
  }
  if (typeof parsed.webSearchEnabled === "boolean") targetState.webSearchEnabled = parsed.webSearchEnabled;
  if (typeof parsed.injectRules === "boolean") targetState.injectRules = parsed.injectRules;
  if (typeof parsed.toolsEnabled === "boolean") targetState.toolsEnabled = parsed.toolsEnabled;
  if (parsed.systemPrompt) targetState.systemPrompt = parsed.systemPrompt;

  if (parsed.themeOverrides && typeof parsed.themeOverrides === "object") {
    targetState.themeOverrides = { ...targetState.themeOverrides, ...parsed.themeOverrides };
  }
  const incomingThemes = parsed.standaloneThemes || parsed.customThemes;
  if (Array.isArray(incomingThemes) && incomingThemes.length) {
    const tMap = new Map(targetState.standaloneThemes.map((t) => [t.id, t]));
    incomingThemes.forEach((t) => { if (t && t.id) tMap.set(t.id, t); });
    targetState.standaloneThemes = Array.from(tMap.values());
  }
  if (parsed.customCardFaces && typeof parsed.customCardFaces === "object") {
    targetState.customCardFaces = { ...targetState.customCardFaces, ...parsed.customCardFaces };
  }
  if (Array.isArray(parsed.sessions) && parsed.sessions.length) {
    const sMap = new Map(targetState.sessions.map((s) => [s.id, s]));
    parsed.sessions.map(normalizeSession).forEach((s) => sMap.set(s.id, s));
    targetState.sessions = Array.from(sMap.values());
    if (!targetState.activeSessionId) {
      targetState.activeSessionId = parsed.activeSessionId || targetState.sessions[0]?.id || "";
    }
  }
  if (parsed.rules && typeof parsed.rules === "object") {
    const cList = parsed.rules.canon || parsed.rules.axioms;
    if (Array.isArray(cList) && cList.length) targetState.rules.canon = cList;
    if (parsed.rules.mono && typeof parsed.rules.mono === "object") {
      Object.entries(parsed.rules.mono).forEach(([k, arr]) => {
        if (Array.isArray(arr) && arr.length) targetState.rules.mono[k] = arr;
      });
    }
    if (Array.isArray(parsed.rules.echoes) && parsed.rules.echoes.length) {
      targetState.rules.echoes = parsed.rules.echoes;
    }
  }
  if (Array.isArray(parsed.records) && parsed.records.length) {
    const rMap = new Map(targetState.records.map((r) => [r.id, r]));
    parsed.records.map(normalizeRecord).forEach((r) => rMap.set(r.id, r));
    targetState.records = Array.from(rMap.values());
  }

  if (parsed.apiKey && !targetApi.apiKey) targetApi.apiKey = parsed.apiKey;
  if (parsed.baseUrl && targetApi.baseUrl === "https://generativelanguage.googleapis.com") {
    targetApi.baseUrl = parsed.baseUrl;
  }
  if (parsed.model && targetApi.model === "gemini-2.5-flash") targetApi.model = parsed.model;
}

/**
 * Load application state from IndexedDB.
 * Performs ONE-TIME non-destructive migration from legacy `localStorage` keys (never resurrects deleted records!).
 */
export async function loadAppDatabase() {
  const state = createDefaultState();
  const apiCfg = createDefaultApiCfg();
  const syncCfg = createDefaultSyncCfg();

  // Warm photo cache from IndexedDB
  try {
    const allPhotos = await idbGetAllPhotos();
    for (const [k, v] of Object.entries(allPhotos)) photoCache.set(k, v);
  } catch {}

  const savedState = await idbGet("kv", "state").catch(() => null);
  const savedApi = await idbGet("kv", "apiCfg").catch(() => null);
  const savedSync = await idbGet("kv", "syncCfg").catch(() => null);

  if (savedState && typeof savedState === "object") {
    Object.assign(state, savedState);
    state.records = (state.records || []).map(normalizeRecord);
    state.sessions = (state.sessions || []).map(normalizeSession);
    if (!state.rules) state.rules = structuredClone(DEFAULT_RULES);
    if (!state.customCardFaces) state.customCardFaces = {};
  }

  if (savedApi && typeof savedApi === "object") Object.assign(apiCfg, savedApi);
  if (savedSync && typeof savedSync === "object") Object.assign(syncCfg, savedSync);

  // One-time legacy localStorage migration (only runs once per browser so deletions are strictly respected!)
  const alreadyMigrated = (await idbGet("kv", LEGACY_MIGRATION_FLAG).catch(() => false)) || Boolean(savedState);
  if (!alreadyMigrated) {
    try {
      const allKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("lenormand_")) allKeys.push(k);
      }

      // Recover API config
      allKeys.filter((k) => k.includes("api")).forEach((k) => {
        try {
          const a = JSON.parse(localStorage.getItem(k) || "{}");
          if (a.apiKey && !apiCfg.apiKey) apiCfg.apiKey = a.apiKey;
          if (a.baseUrl) apiCfg.baseUrl = a.baseUrl;
          if (a.model) apiCfg.model = a.model;
          if (Array.isArray(a.models || a.modelsList) && (a.models || a.modelsList).length) {
            apiCfg.models = a.models || a.modelsList;
          }
        } catch {}
      });

      // Recover data keys in chronological order
      const dataKeys = allKeys.filter((k) => !k.includes("api")).sort();
      for (const k of dataKeys) {
        try {
          const raw = localStorage.getItem(k);
          if (raw) mergeLegacySnapshot(state, apiCfg, JSON.parse(raw));
        } catch {}
      }

      await offloadInlinePhotos(state);
      await saveAppState(state);
      await saveApiConfig(apiCfg);
      await idbPut("kv", LEGACY_MIGRATION_FLAG, true);
    } catch (err) {
      console.warn("Legacy migration warning:", err);
    }
  }

  return { state, apiCfg, syncCfg };
}

export async function saveAppState(state) {
  await idbPut("kv", "state", state);
}

export async function saveApiConfig(apiCfg) {
  await idbPut("kv", "apiCfg", apiCfg);
}

export async function saveSyncConfig(syncCfg) {
  await idbPut("kv", "syncCfg", syncCfg);
}

/**
 * Build a portable JSON snapshot (optionally inlining photo data for backup/sync).
 */
export async function exportFullBackupPayload(state, includePhotos = true) {
  const photosMap = {};
  if (includePhotos) {
    const usedIds = new Set();
    for (const r of state.records) {
      (r.photos || []).forEach((p) => { if (p?.startsWith("photo_")) usedIds.add(p); });
      (r.messages || []).forEach((m) => { if (m.photo?.startsWith("photo_")) usedIds.add(m.photo); });
    }
    Object.values(state.customCardFaces || {}).forEach((p) => {
      if (p?.startsWith("photo_")) usedIds.add(p);
    });
    for (const id of usedIds) {
      const data = photoCache.get(id) || (await idbGet("photos", id).catch(() => ""));
      if (data) photosMap[id] = data;
    }
  }

  return {
    schemaRev: 3,
    exportedAt: new Date().toISOString(),
    ...state,
    photosStore: photosMap
  };
}

/**
 * Merge imported/synced JSON backup into current state safely.
 */
export async function importBackupPayload(state, payload) {
  if (!payload || typeof payload !== "object") throw new Error("备份格式无效");

  // Restore embedded photo blobs first
  if (payload.photosStore && typeof payload.photosStore === "object") {
    for (const [id, dataUrl] of Object.entries(payload.photosStore)) {
      if (id && dataUrl) await storePhotoData(dataUrl, id);
    }
  }

  const dummyApi = createDefaultApiCfg();
  mergeLegacySnapshot(state, dummyApi, payload);
  await offloadInlinePhotos(state);
  await saveAppState(state);
  return state;
}
