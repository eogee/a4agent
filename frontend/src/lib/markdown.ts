function esc(s: string | null | undefined): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inline(text: string): string {
  let s = esc(text);
  const codeSpans: string[] = [];
  s = s.replace(/`([^`]+)`/g, (_m, code: string) => {
    codeSpans.push(`<code>${esc(code)}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\s][^*]*?)\*(?=[^*]|$)/g, (_m, prefix: string, body: string) => {
    return `${prefix}<em>${body}</em>`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)]*)\)/g, (_m, label: string, hrefRaw: string) => {
    const href = hrefRaw.trim();
    if (/^https?:\/\/[^\s]+$/i.test(href)) {
      return `<a href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
    }
    return label;
  });
  s = s.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => codeSpans[Number(index)]);
  return s;
}

export function renderMarkdown(md: string | null | undefined): string {
  const lines = String(md ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let i = 0;
  const n = lines.length;

  function closeList() {
    if (listType === "ul") out.push("</ul>");
    else if (listType === "ol") out.push("</ol>");
    listType = null;
  }

  function isSepLine(text: string): boolean {
    if (!/-{2,}/.test(text)) return false;
    const normalized = text.trim().replace(/^\s*\|/, "").replace(/\|\s*$/, "").trim();
    return normalized.split("|").every((cell) => /^:?-+:?$/.test(cell.replace(/\s/g, "")));
  }

  function isTableStart(index: number): boolean {
    if (index + 1 >= n) return false;
    return lines[index].includes("|") && isSepLine(lines[index + 1]);
  }

  function splitRow(line: string): string[] {
    let text = line.trim();
    if (text.startsWith("|")) text = text.slice(1);
    if (text.endsWith("|") && text.charAt(text.length - 2) !== "\\") text = text.slice(0, -1);
    const protect = "\u0001";
    text = text.replace(/\\\|/g, protect);
    return text.split("|").map((cell) => cell.trim().replace(new RegExp(protect, "g"), "|"));
  }

  function alignOf(sepCell: string | undefined): string {
    const cell = String(sepCell ?? "").replace(/\s/g, "").toLowerCase();
    const left = cell.startsWith(":");
    const right = cell.length > 1 && cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  }

  function alignAttr(align: string): string {
    return align ? ` style="text-align:${align}"` : "";
  }

  while (i < n) {
    const line = lines[i];
    const text = line.trim();
    if (text === "") {
      closeList();
      i++;
      continue;
    }

    if (/^```/.test(text)) {
      closeList();
      const code: string[] = [];
      i++;
      while (i < n && !/^```/.test(lines[i].trim())) {
        code.push(lines[i]);
        i++;
      }
      i++;
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(text);
    if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^>\s?/.test(text)) {
      closeList();
      const quote: string[] = [];
      while (i < n && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${inline(quote.join("\n"))}</blockquote>`);
      continue;
    }

    if (isTableStart(i)) {
      closeList();
      const header = splitRow(lines[i]);
      const seps = splitRow(lines[i + 1]);
      const cols = header.length;
      const aligns: string[] = [];
      for (let k = 0; k < cols; k++) aligns.push(alignOf(seps[k]));
      let table = "<table><thead><tr>";
      for (let k = 0; k < cols; k++) {
        table += `<th${alignAttr(aligns[k])}>${inline(header[k])}</th>`;
      }
      table += "</tr></thead><tbody>";
      i += 2;
      while (i < n && lines[i].trim() !== "" && lines[i].includes("|")) {
        let row = splitRow(lines[i]);
        while (row.length < cols) row.push("");
        if (row.length > cols) row = row.slice(0, cols);
        table += "<tr>";
        for (let k = 0; k < cols; k++) {
          table += `<td${alignAttr(aligns[k])}>${inline(row[k])}</td>`;
        }
        table += "</tr>";
        i++;
      }
      table += "</tbody></table>";
      out.push(table);
      continue;
    }

    const unordered = /^[-*+]\s+(.*)$/.exec(text);
    if (unordered) {
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push(`<li>${inline(unordered[1])}</li>`);
      i++;
      continue;
    }

    const ordered = /^\d+\.\s+(.*)$/.exec(text);
    if (ordered) {
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push(`<li>${inline(ordered[1])}</li>`);
      i++;
      continue;
    }

    closeList();
    const paragraph = [line];
    i++;
    while (
      i < n &&
      lines[i].trim() !== "" &&
      !isTableStart(i) &&
      !/^(#{1,6}\s|```|>\s?|[-*+]\s|\d+\.\s)/.test(lines[i].trim())
    ) {
      paragraph.push(lines[i]);
      i++;
    }
    out.push(`<p>${inline(paragraph.join("<br>"))}</p>`);
  }

  closeList();
  return out.join("\n");
}
