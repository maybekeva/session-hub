/**
 * Lightweight Obsidian-flavored Markdown + KaTeX + Collapsible Proofs Renderer
 * Protects LaTeX math tokens ($...$ and $$...$$) before Markdown parsing so underscores/asterisks
 * inside formulas are never corrupted.
 */
(function (global) {
  const CALLOUT_META = {
    theorem:   { icon: "📐", label: "Теорема", cls: "callout-theorem" },
    important: { icon: "📌", label: "Определение / Важно", cls: "callout-important" },
    note:      { icon: "📝", label: "Замечание", cls: "callout-note" },
    tip:       { icon: "💡", label: "Подсказка", cls: "callout-tip" },
    warning:   { icon: "⚠️", label: "Внимание", cls: "callout-warning" },
    example:   { icon: "🔎", label: "Пример", cls: "callout-example" }
  };

  function escapeHtml(str) {
    return str.replace(/[&<>"']/g, m => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[m]));
  }

  function renderLatex(tex, displayMode) {
    const cleaned = displayMode ? tex.replace(/^\s*>\s?/gm, "").trim() : tex.trim();
    if (global.katex && typeof global.katex.renderToString === "function") {
      try {
        return global.katex.renderToString(cleaned, {
          displayMode,
          throwOnError: false,
          strict: "ignore",
          trust: false
        });
      } catch (e) {
        // Fallback below
      }
    }
    const safe = escapeHtml(cleaned);
    return displayMode ? `<div class="mb"><code>${safe}</code></div>` : `<span class="m"><code>${safe}</code></span>`;
  }

  function extractMathAndCode(src) {
    const tokens = [];
    const put = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000TOK${idx}\u0000`;
    };

    // 1. Fenced code blocks ```lang ... ```
    let s = src.replace(/```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g, (_, lang, code) => {
      return put(`<pre><code class="lang-${escapeHtml(lang || "text")}">${escapeHtml(code.trimEnd())}</code></pre>`);
    });

    // 2. Display math $$ ... $$
    s = s.replace(/\$\$([\s\S]*?)\$\$/g, (_, tex) => {
      return put(renderLatex(tex, true));
    });

    // 3. Inline code `...`
    s = s.replace(/`([^`\n]+)`/g, (_, code) => {
      return put(`<code>${escapeHtml(code)}</code>`);
    });

    // 4. Inline math $ ... $ (non-greedy, not starting/ending with space when single line)
    s = s.replace(/\$([^\n$]+?)\$/g, (_, tex) => {
      return put(renderLatex(tex, false));
    });

    return { text: s, tokens };
  }

  function restoreTokens(html, tokens) {
    return html.replace(/\u0000TOK(\d+)\u0000/g, (_, i) => tokens[Number(i)] || "");
  }

  function renderInline(line, tokens) {
    let out = escapeHtml(line);
    // Bold + italic
    out = out.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
    // Bold
    out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    // Italic
    out = out.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
    // Links [text](url)
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return restoreTokens(out, tokens);
  }

  function isProofHeading(text) {
    return /^(доказательство|вывод формул|вывод\b|проверка\b|обоснование)/i.test(text.trim());
  }

  function renderBlocks(text, tokens, opts = {}) {
    const lines = text.split(/\r?\n/);
    let html = "";
    let i = 0;

    function flushList(ordered, startLineIdx) {
      const tag = ordered ? "ol" : "ul";
      let listHtml = `<${tag}>`;
      let idx = startLineIdx;
      const re = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;

      while (idx < lines.length) {
        const line = lines[idx];
        const m = line.match(re);
        if (!m) break;
        let itemContent = renderInline(m[1], tokens);
        idx++;
        // Gather indented continuation lines / nested sub-bullets
        const subLines = [];
        while (idx < lines.length && lines[idx].trim() !== "" && /^\s{2,}/.test(lines[idx]) && !re.test(lines[idx].trimStart() === lines[idx] ? lines[idx] : "")) {
          // Check if it's a nested list item or continuation
          const cur = lines[idx];
          if (/^\s{2,}[-*+]\s+/.test(cur) || /^\s{2,}\d+[.)]\s+/.test(cur)) {
            subLines.push(cur.replace(/^\s{2}/, ""));
          } else if (/^\s{2,}/.test(cur)) {
            if (subLines.length) subLines.push(cur.replace(/^\s{2}/, ""));
            else itemContent += "<br>" + renderInline(cur.trim(), tokens);
          } else {
            break;
          }
          idx++;
        }
        if (subLines.length) {
          itemContent += renderBlocks(subLines.join("\n"), tokens, opts);
        }
        listHtml += `<li>${itemContent}</li>`;
      }
      listHtml += `</${tag}>`;
      return { html: listHtml, nextIdx: idx };
    }

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) { i++; continue; }

      // Horizontal rule
      if (/^---+$/.test(trimmed)) {
        html += "<hr>";
        i++;
        continue;
      }

      // Headings ##, ###, ####
      const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        const level = hm[1].length;
        const headingText = hm[2].trim();

        // Collapsible proof support (when heading is "### Доказательство..." or "### Вывод...")
        if (opts.collapsibleProofs && level >= 3 && isProofHeading(headingText)) {
          const proofLines = [];
          i++;
          while (i < lines.length) {
            const nxt = lines[i].trim();
            if (/^---+$/.test(nxt)) break;
            const nhm = nxt.match(/^(#{1,4})\s+(.+)$/);
            if (nhm && nhm[1].length <= level) break;
            proofLines.push(lines[i]);
            i++;
          }
          const innerHtml = renderBlocks(proofLines.join("\n"), tokens, { ...opts, collapsibleProofs: false });
          const openAttr = opts.hideProofs ? "" : " open";
          html += `<details class="proof-spoiler"${openAttr}><summary>${renderInline(headingText, tokens)}${opts.hideProofs ? ' <span style="font-weight:500;color:var(--muted);font-size:12px;">(нажми, чтобы проверить себя)</span>' : ""}</summary><div class="proof-inner">${innerHtml}</div></details>`;
          continue;
        }

        const tag = `h${Math.min(4, Math.max(2, level))}`;
        html += `<${tag}>${renderInline(headingText, tokens)}</${tag}>`;
        i++;
        continue;
      }

      // Obsidian Callout: > [!type] Title
      const cm = trimmed.match(/^>\s*\[!(\w+)\]\s*(.*)$/i);
      if (cm) {
        const kind = cm[1].toLowerCase();
        const meta = CALLOUT_META[kind] || { icon: "📌", label: cm[1], cls: "callout-note" };
        const customTitle = cm[2].trim() || meta.label;
        const bodyLines = [];
        i++;
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          bodyLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        const bodyHtml = renderBlocks(bodyLines.join("\n"), tokens, opts);
        html += `<div class="callout ${meta.cls}"><div class="callout-title"><span>${meta.icon}</span><span>${renderInline(customTitle, tokens)}</span></div>${bodyHtml}</div>`;
        continue;
      }

      // Standard blockquote
      if (/^>\s?/.test(trimmed)) {
        const bqLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          bqLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        html += `<div class="callout callout-note">${renderBlocks(bqLines.join("\n"), tokens, opts)}</div>`;
        continue;
      }

      // Markdown table
      if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1].trim())) {
        const parseRow = (r) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());
        const headers = parseRow(lines[i]);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith("|")) {
          rows.push(parseRow(lines[i]));
          i++;
        }
        html += `<table class="md-table"><thead><tr>${headers.map(h => `<th>${renderInline(h, tokens)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${renderInline(c, tokens)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const res = flushList(false, i);
        html += res.html;
        i = res.nextIdx;
        continue;
      }

      // Ordered list
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const res = flushList(true, i);
        html += res.html;
        i = res.nextIdx;
        continue;
      }

      // Standalone block token (like display math or code fence)
      if (/^\u0000TOK\d+\u0000$/.test(trimmed)) {
        html += restoreTokens(trimmed, tokens);
        i++;
        continue;
      }

      // Paragraph (combine consecutive plain lines)
      const pLines = [];
      while (i < lines.length) {
        const l = lines[i];
        const t = l.trim();
        if (!t || /^---+$/.test(t) || /^#{1,4}\s+/.test(t) || /^>/.test(t) || /^\s*[-*+]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l) || /^\u0000TOK\d+\u0000$/.test(t)) {
          break;
        }
        pLines.push(renderInline(t, tokens));
        i++;
      }
      html += `<p>${pLines.join("<br>")}</p>`;
    }

    return html;
  }

  function renderMarkdown(md, opts = {}) {
    if (!md) return "";
    const { text, tokens } = extractMathAndCode(md);
    return `<div class="md-content">${renderBlocks(text, tokens, { collapsibleProofs: true, hideProofs: false, ...opts })}</div>`;
  }

  global.SessionMarkdown = { renderMarkdown, renderLatex };
})(window);
