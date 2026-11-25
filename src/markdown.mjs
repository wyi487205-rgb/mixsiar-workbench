const defaultEscapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function formatInline(escapedLine) {
  const codeTokens = [];
  let text = escapedLine.replace(/`([^`]+)`/g, (_match, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return text.replace(/\u0000CODE(\d+)\u0000/g, (_match, idx) => codeTokens[Number(idx)]);
}

/**
 * Safely render lightweight Markdown into HTML.
 * Escapes all raw HTML before formatting headings, lists, bold, inline code, and paragraphs.
 */
export function renderSafeMarkdown(markdown, escapeHtml = defaultEscapeHtml) {
  const source = String(markdown ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source) return '';

  const lines = source.split('\n');
  const blocks = [];
  let listType = null;
  let listItems = [];
  let paraLines = [];

  const flushList = () => {
    if (!listType) return;
    blocks.push(`<${listType}>${listItems.map((item) => `<li>${item}</li>`).join('')}</${listType}>`);
    listType = null;
    listItems = [];
  };

  const flushPara = () => {
    if (!paraLines.length) return;
    blocks.push(`<p>${paraLines.join('<br>')}</p>`);
    paraLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      flushPara();
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushList();
      flushPara();
      const level = Math.min(4, headingMatch[1].length + 1);
      blocks.push(`<h${level}>${formatInline(escapeHtml(headingMatch[2]))}</h${level}>`);
      continue;
    }

    const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      flushPara();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(formatInline(escapeHtml(ulMatch[1])));
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      flushPara();
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(formatInline(escapeHtml(olMatch[1])));
      continue;
    }

    flushList();
    paraLines.push(formatInline(escapeHtml(trimmed)));
  }

  flushList();
  flushPara();
  return blocks.join('\n');
}
