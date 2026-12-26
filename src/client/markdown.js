/**
 * Lightweight, zero-dependency, XSS-safe Markdown renderer that emits
 * `data-line="<1-based line>"` on every block element so per-line comments
 * can attach directly to rendered sections.
 */

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeUrl(url) {
  const trimmed = (url || '').trim();
  return /^(?:https?:|mailto:|file:|#|\/)/i.test(trimmed);
}

export function renderInlineMarkdown(text) {
  let out = escapeHtml(text);
  // Inline code spans (protect contents from further formatting)
  const codeTokens = [];
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    const token = `\u0000CODE${codeTokens.length}\u0000`;
    codeTokens.push(
      `<code class="px-1 py-0.5 rounded bg-doom-bg-dark border border-doom-border/60 text-doom-cyan font-mono text-[0.9em]">${code}</code>`
    );
    return token;
  });

  // Links: [label](url)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const rawUrl = url.replace(/&amp;/g, '&');
    if (!isSafeUrl(rawUrl)) return `${label} (${url})`;
    const isExternal = /^https?:/i.test(rawUrl);
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${escapeHtml(rawUrl)}"${attrs} class="text-doom-blue hover:underline break-words">${label}</a>`;
  });

  // Bold, italic, strikethrough
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong class="font-bold text-doom-fg-light">$1</strong>');
  out = out.replace(/~~([^~]+)~~/g, '<del class="opacity-70">$1</del>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em class="italic">$2</em>');

  // Restore code spans
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
  return out;
}

const ALERT_STYLES = {
  NOTE: 'border-doom-blue/60 bg-doom-blue/10 text-doom-blue',
  TIP: 'border-doom-green/60 bg-doom-green/10 text-doom-green',
  IMPORTANT: 'border-doom-violet/60 bg-doom-violet/10 text-doom-violet',
  WARNING: 'border-doom-yellow/60 bg-doom-yellow/10 text-doom-yellow',
  CAUTION: 'border-doom-red/60 bg-doom-red/10 text-doom-red'
};

/**
 * Renders markdown into an array of line-annotated blocks:
 * `[{ line: number, quote: string, html: string }]`
 */
export function renderMarkdownBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const lineNum = i + 1;
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = raw.match(/^\s*(`{3,})(.*)$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = (fenceMatch[2] || '').trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const langBadge = lang
        ? `<div class="text-[10px] font-mono uppercase tracking-wider text-doom-fg-dark px-3 pt-2 pb-1 border-b border-doom-border/50">${escapeHtml(lang)}</div>`
        : '';
      blocks.push({
        line: lineNum,
        quote: `${fence}${lang}${codeLines[0] ? ' ' + codeLines[0].trim() : ''}`.slice(0, 80),
        html: `<pre class="rounded-lg bg-doom-bg-dark border border-doom-border overflow-x-auto my-1">${langBadge}<code class="block p-3 text-[11px] sm:text-xs font-mono text-doom-fg-light whitespace-pre leading-relaxed">${escapeHtml(codeLines.join('\n'))}</code></pre>`
      });
      continue;
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      blocks.push({
        line: lineNum,
        quote: '---',
        html: '<hr class="border-doom-border my-2" />'
      });
      i++;
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const sizes = [
        'text-base sm:text-lg font-bold text-doom-fg-light pt-2',
        'text-sm sm:text-base font-bold text-doom-fg-light pt-2 border-b border-doom-border/50 pb-1',
        'text-xs sm:text-sm font-bold text-doom-blue pt-1.5',
        'text-xs sm:text-sm font-semibold text-doom-fg-light pt-1',
        'text-xs font-semibold text-doom-fg pt-1',
        'text-xs font-medium text-doom-fg-dark pt-1'
      ];
      blocks.push({
        line: lineNum,
        quote: text.slice(0, 80),
        html: `<h${level} class="${sizes[level - 1]} leading-snug">${renderInlineMarkdown(text)}</h${level}>`
      });
      i++;
      continue;
    }

    // Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())
    ) {
      const parseRow = (rowStr) =>
        rowStr
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(raw);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr class="bg-doom-bg-dark border-b border-doom-border">${headers
        .map((h) => `<th class="px-2.5 py-1.5 text-left font-semibold text-doom-fg-light text-[11px] sm:text-xs">${renderInlineMarkdown(h)}</th>`)
        .join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(
          (r) =>
            `<tr class="border-b border-doom-border/40 last:border-b-0">${r
              .map((c) => `<td class="px-2.5 py-1.5 text-[11px] sm:text-xs text-doom-fg align-top">${renderInlineMarkdown(c)}</td>`)
              .join('')}</tr>`
        )
        .join('')}</tbody>`;
      blocks.push({
        line: lineNum,
        quote: headers.join(' | ').slice(0, 80),
        html: `<div class="overflow-x-auto rounded-lg border border-doom-border my-1"><table class="w-full border-collapse">${thead}${tbody}</table></div>`
      });
      continue;
    }

    // Blockquote / GitHub Alert
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const alertMatch = quoteLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
      if (alertMatch) {
        const kind = alertMatch[1].toUpperCase();
        const style = ALERT_STYLES[kind] || ALERT_STYLES.NOTE;
        const bodyLines = [alertMatch[2], ...quoteLines.slice(1)].filter(Boolean);
        blocks.push({
          line: lineNum,
          quote: `[!${kind}] ${bodyLines[0] || ''}`.slice(0, 80),
          html: `<div class="rounded-lg border-l-4 px-3 py-2 my-1 text-xs leading-relaxed ${style}"><div class="font-bold text-[10px] uppercase tracking-wider mb-0.5">${kind}</div><div class="text-doom-fg">${bodyLines.map(renderInlineMarkdown).join('<br/>')}</div></div>`
        });
      } else {
        blocks.push({
          line: lineNum,
          quote: quoteLines[0]?.slice(0, 80) || '',
          html: `<blockquote class="border-l-2 border-doom-border pl-3 py-0.5 text-xs text-doom-fg-dark italic leading-relaxed">${quoteLines.map(renderInlineMarkdown).join('<br/>')}</blockquote>`
        });
      }
      continue;
    }

    // Unordered or ordered list item (one block per item so comments can target individual bullets!)
    const bulletMatch = raw.match(/^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/);
    if (bulletMatch) {
      const indentLevel = Math.min(4, Math.floor(bulletMatch[1].length / 2));
      const padLeft = indentLevel * 14;
      let itemText = bulletMatch[2];
      const checkMatch = itemText.match(/^\[( |x|X)\]\s+(.*)$/);
      let marker = /^\s*\d+\./.test(raw) ? raw.match(/^\s*(\d+\.)/)[1] : '•';
      if (checkMatch) {
        marker = checkMatch[1].toLowerCase() === 'x' ? '☑' : '☐';
        itemText = checkMatch[2];
      }
      blocks.push({
        line: lineNum,
        quote: itemText.slice(0, 80),
        html: `<div class="flex items-start gap-2 text-xs sm:text-[13px] text-doom-fg leading-relaxed" style="padding-left:${padLeft}px"><span class="text-doom-fg-dark shrink-0 font-mono text-[11px] mt-0.5">${escapeHtml(marker)}</span><span class="flex-1 min-w-0 break-words">${renderInlineMarkdown(itemText)}</span></div>`
      });
      i++;
      continue;
    }

    // Regular paragraph line
    blocks.push({
      line: lineNum,
      quote: trimmed.slice(0, 80),
      html: `<p class="text-xs sm:text-[13px] text-doom-fg leading-relaxed break-words">${renderInlineMarkdown(trimmed)}</p>`
    });
    i++;
  }

  return blocks;
}

export function renderMarkdownHtml(markdown) {
  return renderMarkdownBlocks(markdown)
    .map((b) => `<div data-line="${b.line}">${b.html}</div>`)
    .join('\n');
}
