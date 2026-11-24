/**
 * Obsidian-flavored Markdown + KaTeX + Syntax Highlighting + Images + Collapsible Proofs/Code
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
    return String(str || "").replace(/[&<>"']/g, m => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[m]));
  }

  // Single-pass tokenizer for Python / JS / C++ syntax highlighting (never corrupts HTML entities)
  const CODE_TOKEN_RE = /(#[^\n]*|\/\/[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(@[a-zA-Z_]\w*)|\b(def|class|if|elif|else|while|for|in|return|and|or|not|is|None|True|False|break|continue|pass|from|import|as|try|except|finally|with|lambda|yield|const|let|var|function|struct|void|int|bool|auto)\b|\b(self|range|len|min|max|sum|abs|zip|reversed|enumerate|sorted|print|list|dict|set|tuple)\b|\b(\d+(?:\.\d+)?)\b/g;

  function highlightCode(raw, lang) {
    if (!lang || lang === "text" || lang === "plain") return escapeHtml(raw);
    let out = "";
    let last = 0;
    CODE_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = CODE_TOKEN_RE.exec(raw)) !== null) {
      if (m.index > last) out += escapeHtml(raw.slice(last, m.index));
      const full = escapeHtml(m[0]);
      if (m[1]) out += `<span class="hl-com">${full}</span>`;
      else if (m[2]) out += `<span class="hl-str">${full}</span>`;
      else if (m[3]) out += `<span class="hl-dec">${full}</span>`;
      else if (m[4]) out += `<span class="hl-kw">${full}</span>`;
      else if (m[5]) out += `<span class="hl-bi">${full}</span>`;
      else if (m[6]) out += `<span class="hl-num">${full}</span>`;
      else out += full;
      last = m.index + m[0].length;
    }
    if (last < raw.length) out += escapeHtml(raw.slice(last));
    return out;
  }

  function renderCodeBlock(lang, code, opts) {
    const clean = code.trimEnd();
    const label = (lang || "code").toLowerCase();
    const encoded = encodeURIComponent(clean);
    const block = `
      <div class="code-wrap">
        <div class="code-bar">
          <span class="code-lang">${escapeHtml(label)}</span>
          <button type="button" class="code-copy-btn" data-copy-code="${encoded}">📋 Копировать</button>
        </div>
        <pre><code class="lang-${escapeHtml(label)}">${highlightCode(clean, label)}</code></pre>
      </div>
    `.trim();

    if (opts && opts.hideCode) {
      return `<details class="proof-spoiler code-spoiler"><summary>💻 Код (${escapeHtml(label)}) <span class="spoiler-sub">(напиши в уме или на листке, затем проверь)</span></summary><div class="proof-inner">${block}</div></details>`;
    }
    return block;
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
      } catch (e) {}
    }
    const safe = escapeHtml(cleaned);
    return displayMode ? `<div class="mb"><code>${safe}</code></div>` : `<span class="m"><code>${safe}</code></span>`;
  }

  function extractMathAndCode(src, opts) {
    const tokens = [];
    const put = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000TOK${idx}\u0000`;
    };

    // 1. Fenced code blocks ```lang ... ```
    let s = src.replace(/```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g, (_, lang, code) => {
      return put(renderCodeBlock(lang, code, opts));
    });

    // 2. Display math $$ ... $$
    s = s.replace(/\$\$([\s\S]*?)\$\$/g, (_, tex) => {
      return put(renderLatex(tex, true));
    });

    // 3. Inline code `...`
    s = s.replace(/`([^`\n]+)`/g, (_, code) => {
      return put(`<code>${escapeHtml(code)}</code>`);
    });

    // 4. Inline math $ ... $
    s = s.replace(/\$([^\n$]+?)\$/g, (_, tex) => {
      return put(renderLatex(tex, false));
    });

    // 5. Markdown images ![alt](src) -> protect before inline escaping
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
      const safeAlt = escapeHtml(alt);
      const safeUrl = escapeHtml(url);
      return put(
        `<figure class="md-figure"><img src="${safeUrl}" alt="${safeAlt}" class="md-img" loading="lazy" data-zoom-src="${safeUrl}" data-zoom-alt="${safeAlt}" title="Нажми, чтобы увеличить схему">${safeAlt ? `<figcaption>${safeAlt} <span class="zoom-hint">(нажми для увеличения)</span></figcaption>` : ""}</figure>`
      );
    });

    return { text: s, tokens };
  }

  function restoreTokens(html, tokens) {
    return html.replace(/\u0000TOK(\d+)\u0000/g, (_, i) => tokens[Number(i)] || "");
  }

  function renderInline(line, tokens) {
    let out = escapeHtml(line);
    out = out.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
    out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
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
        const subLines = [];
        while (idx < lines.length && lines[idx].trim() !== "" && /^\s{2,}/.test(lines[idx]) && !re.test(lines[idx].trimStart() === lines[idx] ? lines[idx] : "")) {
          const cur = lines[idx];
          if (/^\s{2,}[-*+]\s+/.test(cur) || /^\s{2,}\d+[.)]\s+/.test(cur) || /^\s{2,}\u0000TOK\d+\u0000/.test(cur)) {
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

      if (/^---+$/.test(trimmed)) {
        html += "<hr>";
        i++;
        continue;
      }

      const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        const level = hm[1].length;
        const headingText = hm[2].trim();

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
          html += `<details class="proof-spoiler"${openAttr}><summary>${renderInline(headingText, tokens)}${opts.hideProofs ? ' <span class="spoiler-sub">(нажми, чтобы проверить себя)</span>' : ""}</summary><div class="proof-inner">${innerHtml}</div></details>`;
          continue;
        }

        const tag = `h${Math.min(4, Math.max(2, level))}`;
        html += `<${tag}>${renderInline(headingText, tokens)}</${tag}>`;
        i++;
        continue;
      }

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

      if (/^>\s?/.test(trimmed)) {
        const bqLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          bqLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        html += `<div class="callout callout-note">${renderBlocks(bqLines.join("\n"), tokens, opts)}</div>`;
        continue;
      }

      if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1].trim())) {
        const parseRow = (r) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());
        const headers = parseRow(lines[i]);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith("|")) {
          rows.push(parseRow(lines[i]));
          i++;
        }
        html += `<div class="table-scroll"><table class="md-table"><thead><tr>${headers.map(h => `<th>${renderInline(h, tokens)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${renderInline(c, tokens)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const res = flushList(false, i);
        html += res.html;
        i = res.nextIdx;
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        const res = flushList(true, i);
        html += res.html;
        i = res.nextIdx;
        continue;
      }

      if (/^\u0000TOK\d+\u0000$/.test(trimmed)) {
        html += restoreTokens(trimmed, tokens);
        i++;
        continue;
      }

      const pLines = [];
      while (i < lines.length) {
        const l = lines[i];
        const t = l.trim();
        if (!t || /^---+$/.test(t) || /^#{1,4}\s+/.test(t) || /^>/.test(t) || t.startsWith("|") || /^\s*[-*+]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l) || /^\u0000TOK\d+\u0000$/.test(t)) {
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
    const mergedOpts = { collapsibleProofs: true, hideProofs: false, hideCode: false, ...opts };
    const { text, tokens } = extractMathAndCode(md, mergedOpts);
    return `<div class="md-content">${renderBlocks(text, tokens, mergedOpts)}</div>`;
  }

  global.SessionMarkdown = { renderMarkdown, renderLatex };
})(window);
