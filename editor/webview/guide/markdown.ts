// Tiny markdown renderer for agent replies: code blocks, inline code, bold, lists, paragraphs.
// Inline code that looks like a file reference (shop/orders.py, shop/orders.py:14) becomes a clickable link.

// Only real file extensions, so `payments.charge` or `order.id` stay plain code.
const REF = /^[\w.-]+(\/[\w.-]+)*\.(py|pyi|ts|tsx|js|jsx|mjs|json|md|txt|toml|ya?ml|cfg|ini|sql|html|css|sh|env)(:\d+([-–]\d+)?)?$/;

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function inline(text: string): string {
  return esc(text)
    .replace(/`([^`]+)`/g, (_, code: string) =>
      REF.test(code) ? `<a href="#" class="ref" data-act="ref" data-ref="${code}">${code}</a>` : `<code>${code}</code>`,
    )
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function blocks(text: string): string {
  const out: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | undefined;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    list = undefined;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      flushPara();
      const tag = bullet ? 'ul' : 'ol';
      if (!list || list.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push((bullet ?? numbered)![1]);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.replace(/^#+\s*/, ''));
    }
  }
  flushPara();
  flushList();
  return out.join('');
}

export function markdown(src: string): string {
  return src
    .split('```')
    .map((part, i) => (i % 2 ? `<pre><code>${esc(part.replace(/^[\w+-]*\n/, ''))}</code></pre>` : blocks(part)))
    .join('');
}
