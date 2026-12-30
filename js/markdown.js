// Zero-dependency Markdown Renderer (GFM Tables, Links, Strikethrough, Quotes, Code, Lists, HR)

export function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHref(url) {
  const trimmed = String(url || "").trim();
  if (/^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) return trimmed;
  return "#";
}

export function parseInlineMd(line) {
  // Protect inline code spans first
  const codeSlots = [];
  let raw = String(line ?? "").replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${escHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  let s = escHtml(raw);
  // Links [label](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const safe = sanitizeHref(href.replace(/&amp;/g, "&"));
    return `<a href="${escHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  // Bold **...**
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Strikethrough ~~...~~
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // Italic *...*
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

  // Restore code spans
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSlots[Number(i)] || "");
  return s;
}

function splitTableCells(rowStr) {
  let t = rowStr.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|")) t = t.slice(0, -1);
  return t.split("|").map((c) => c.trim());
}

function isTableDivider(line) {
  const t = line.trim();
  if (!t.includes("|") || !t.includes("-")) return false;
  const cells = splitTableCells(t);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function renderMarkdown(rawText) {
  const src = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!src) return "";

  const lines = src.split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(escHtml(lines[i]));
        i++;
      }
      i++;
      out.push(`<pre class="md-pre"><code>${codeLines.join("\n")}</code></pre>`);
      continue;
    }

    // Horizontal Rule
    if (/^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/.test(trimmed)) {
      out.push("<hr/>");
      i++;
      continue;
    }

    // Headings # .. ####
    const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      const lvl = hm[1].length;
      out.push(`<h${lvl}>${parseInlineMd(hm[2])}</h${lvl}>`);
      i++;
      continue;
    }

    // GFM Table
    let nextIdx = i + 1;
    while (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx++;
    if (trimmed.includes("|") && nextIdx < lines.length && isTableDivider(lines[nextIdx])) {
      const headers = splitTableCells(trimmed);
      i = nextIdx + 1;
      const bodyRows = [];
      while (i < lines.length) {
        const rl = lines[i].trim();
        if (!rl) {
          if (i + 1 < lines.length && lines[i + 1].trim().startsWith("|")) { i++; continue; }
          break;
        }
        if (!rl.includes("|")) break;
        if (isTableDivider(rl)) { i++; continue; }
        bodyRows.push(splitTableCells(rl));
        i++;
      }
      const thHtml = headers.map((h) => `<th>${parseInlineMd(h)}</th>`).join("");
      const trHtml = bodyRows
        .map((r) => `<tr>${headers.map((_, idx) => `<td>${parseInlineMd(r[idx] ?? "")}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<div class="md-table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`);
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length) {
        const ql = lines[i].trim();
        if (/^>\s?/.test(ql)) {
          qLines.push(parseInlineMd(ql.replace(/^>\s?/, "")));
          i++;
        } else if (!ql && i + 1 < lines.length && /^>\s?/.test(lines[i + 1].trim())) {
          i++;
        } else {
          break;
        }
      }
      out.push(`<blockquote>${qLines.map((q) => `<p>${q}</p>`).join("")}</blockquote>`);
      continue;
    }

    // Unordered list (supports indentation as nested visual class)
    if (/^(?:[-*•✦])\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*(?:[-*•✦])\s+/.test(lines[i])) {
        const indent = lines[i].match(/^(\s*)/)[1].length;
        const text = lines[i].trim().replace(/^(?:[-*•✦])\s+/, "");
        items.push(`<li class="${indent >= 2 ? "md-li-sub" : ""}">${parseInlineMd(text)}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const indent = lines[i].match(/^(\s*)/)[1].length;
        const text = lines[i].trim().replace(/^\d+\.\s+/, "");
        items.push(`<li class="${indent >= 2 ? "md-li-sub" : ""}">${parseInlineMd(text)}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const pLines = [];
    while (i < lines.length) {
      const pl = lines[i].trim();
      if (
        !pl ||
        pl.startsWith("```") ||
        /^(?:-\s*){3,}$/.test(pl) ||
        /^#{1,4}\s+/.test(pl) ||
        /^>\s?/.test(pl) ||
        /^(?:[-*•✦])\s+/.test(pl) ||
        /^\d+\.\s+/.test(pl)
      ) break;
      let look = i + 1;
      while (look < lines.length && !lines[look].trim()) look++;
      if (pl.includes("|") && look < lines.length && isTableDivider(lines[look])) break;
      pLines.push(parseInlineMd(pl));
      i++;
    }
    if (pLines.length) out.push(`<p>${pLines.join("<br/>")}</p>`);
    else i++;
  }

  return out.join("\n");
}
