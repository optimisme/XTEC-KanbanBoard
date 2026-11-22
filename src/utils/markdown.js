import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';

const sanitizeOptions = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'blockquote',
    'ul', 'ol', 'li', 'strong', 'em', 'del', 'code', 'pre', 'a', 'img',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input',
  ],
  allowedAttributes: {
    a: ['href', 'title', 'rel', 'target'],
    img: ['src', 'alt', 'title'],
    code: ['class'],
    th: ['align'],
    td: ['align'],
    input: ['type', 'checked', 'disabled'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https'] },
  allowProtocolRelative: false,
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer nofollow', target: '_blank' }),
    // Only the read-only checkboxes of task lists are allowed.
    input: (tagName, attribs) => ({
      tagName,
      attribs: { type: 'checkbox', disabled: 'disabled', ...(attribs.checked !== undefined ? { checked: 'checked' } : {}) },
    }),
  },
};

// The same descriptions are asked for again and again (a task is read after
// every comment or change of state), and rendering plus sanitizing is the
// most expensive thing a read does. So the last results are kept, by text:
// the same Markdown always gives the same HTML, and nothing has to be told
// when a description changes. The size is bounded by the amount of text kept.
const CACHE_MAX_CHARS = 4 * 1024 * 1024;
const cache = new Map();
let cachedChars = 0;

// Renders Markdown to HTML that is safe to inject into the page.
export function renderMarkdown(markdown) {
  if (!markdown) return '';
  const source = String(markdown);
  const known = cache.get(source);
  if (known !== undefined) {
    // Used again: it becomes the most recent one.
    cache.delete(source);
    cache.set(source, known);
    return known;
  }
  const html = sanitizeHtml(marked.parse(source, { gfm: true, async: false }), sanitizeOptions);
  const size = source.length + html.length;
  if (size <= CACHE_MAX_CHARS / 8) {
    cache.set(source, html);
    cachedChars += size;
    // A Map lists its keys in the order they were added: the oldest go first.
    for (const [key, value] of cache) {
      if (cachedChars <= CACHE_MAX_CHARS) break;
      cache.delete(key);
      cachedChars -= key.length + value.length;
    }
  }
  return html;
}
