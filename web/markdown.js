import showdown from './vendor/showdown-2.1.0.js';
import DOMPurify from './vendor/purify-3.4.11.mjs';

const converter = new showdown.Converter({tables: true, strikethrough: true});

export function markdownDocument(text) {
  const note = DOMPurify.sanitize(converter.makeHtml(text), {
    ALLOWED_TAGS: ['a', 'blockquote', 'br', 'code', 'del', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'hr', 'img', 'li', 'ol', 'p', 'pre', 'strong', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'ul'],
    ALLOWED_ATTR: ['href', 'title', 'src', 'alt', 'id', 'start'],
    ALLOW_DATA_ATTR: false
  });
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body { margin: 0; font: 16px/1.65 system-ui, sans-serif; }
main { max-width: 76ch; margin: auto; padding: 1.5rem clamp(1rem, 4vw, 2rem); overflow-wrap: anywhere; }
img { max-width: 100%; height: auto; }
pre, table { max-width: 100%; overflow-x: auto; }
pre { padding: .75rem; background: #f3f4f6; }
table { display: block; border-collapse: collapse; }
th, td { padding: .35em .65em; border: 1px solid #a2a2a2; }
blockquote { margin-inline: 0; padding-inline-start: 1em; border-inline-start: .2em solid #a2a2a2; }
</style></head><body><main>${note}</main></body></html>`;
}
