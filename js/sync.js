// Optional Free GitHub Secret Gist Cloud Sync (Zero cost, private unlisted backup across iPhone & Desktop)

import { exportFullBackupPayload, importBackupPayload, saveSyncConfig } from "./db.js";

const GIST_FILENAME = "yaojin-lenormand-backup.json";

export async function pushBackupToGist(state, syncCfg) {
  const token = (syncCfg.token || "").trim();
  if (!token) throw new Error("请先填入带 gist 权限的 GitHub Token");

  // Keep Gist fast & light: sync all structured records, rules, sessions, themes (photos remain in IndexedDB or small faces)
  const payload = await exportFullBackupPayload(state, false);
  const contentStr = JSON.stringify(payload, null, 2);

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json"
  };

  let gistId = (syncCfg.gistId || "").trim();
  let res;

  if (gistId) {
    res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        description: "曜金手札 · Lenormand 私密云同步备份",
        files: { [GIST_FILENAME]: { content: contentStr } }
      })
    });
  } else {
    res = await fetch("https://api.github.com/gists", {
      method: "POST",
      headers,
      body: JSON.stringify({
        description: "曜金手札 · Lenormand 私密云同步备份",
        public: false,
        files: { [GIST_FILENAME]: { content: contentStr } }
      })
    });
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.message || `GitHub HTTP ${res.status}`);
  }

  const data = await res.json();
  syncCfg.gistId = data.id;
  syncCfg.lastSyncAt = new Date().toISOString();
  await saveSyncConfig(syncCfg);

  return {
    gistId: data.id,
    recordCount: state.records.length,
    updatedAt: syncCfg.lastSyncAt
  };
}

export async function pullBackupFromGist(state, syncCfg) {
  const token = (syncCfg.token || "").trim();
  const gistId = (syncCfg.gistId || "").trim();
  if (!token || !gistId) throw new Error("请先填入 GitHub Token 与 Gist ID");

  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json"
    }
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.message || `GitHub HTTP ${res.status}`);
  }

  const data = await res.json();
  const fileObj = data?.files?.[GIST_FILENAME] || Object.values(data?.files || {})[0];
  if (!fileObj) throw new Error("未在 Gist 中找到备份文件");

  let rawText = fileObj.content || "";
  if (fileObj.truncated && fileObj.raw_url) {
    const rawRes = await fetch(fileObj.raw_url);
    rawText = await rawRes.text();
  }

  const parsed = JSON.parse(rawText);
  await importBackupPayload(state, parsed);
  syncCfg.lastSyncAt = new Date().toISOString();
  await saveSyncConfig(syncCfg);

  return {
    recordCount: state.records.length,
    updatedAt: syncCfg.lastSyncAt
  };
}
