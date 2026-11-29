import sanitizeHtml from 'sanitize-html';

const allowedTags = [
  'a', 'b', 'blockquote', 'br', 'caption', 'code', 'dd', 'div', 'dl', 'dt', 'em',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'li', 'ol', 'p', 'pre',
  's', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'u', 'ul',
];

function externalUrl(value, protocols, origin) {
  if (!value) return undefined;
  let url;
  try { url = new URL(value); } catch { return undefined; }
  if (!protocols.includes(url.protocol) || url.username || url.password || url.origin === origin ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
      /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/i.test(url.hostname)) return undefined;
  return url.href;
}

export function htmlDocument(parsed, { images, origin }) {
  const body = parsed.html
    ? sanitizeHtml(parsed.html.slice(0, 500_000), {
      allowedTags: images ? [...allowedTags, 'img'] : allowedTags,
      allowedAttributes: {
        a: ['href', 'target', 'rel'],
        img: ['src', 'alt', 'loading', 'referrerpolicy'],
        td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan', 'scope'],
      },
      allowProtocolRelative: false,
      allowedSchemes: ['https', 'http'],
      allowedSchemesByTag: { img: ['https'] },
      nonTextTags: ['script', 'style', 'textarea', 'option', 'svg', 'math', 'iframe', 'form', 'object'],
      transformTags: {
        a: (_tag, attrs) => {
          const href = externalUrl(attrs.href, ['https:', 'http:'], origin);
          return { tagName: 'a', attribs: href ? { href, target: '_blank', rel: 'noopener noreferrer' } : {} };
        },
        img: (_tag, attrs) => {
          const src = externalUrl(attrs.src, ['https:'], origin);
          return { tagName: 'img', attribs: src ? {
            src, alt: attrs.alt ?? '', loading: 'lazy', referrerpolicy: 'no-referrer',
          } : {} };
        },
      },
      exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src,
    })
    : '<pre>' + (parsed.text ?? '').slice(0, 300_000)
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</pre>';
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<style>body{font:16px/1.6 system-ui,sans-serif;margin:0;padding:12px;overflow-wrap:anywhere}' +
    'img{max-width:100%;height:auto}pre{white-space:pre-wrap}table{border-collapse:collapse}' +
    'td,th{padding:.25em .5em;border:1px solid #bbb}a{color:#25507a}</style></head><body>' + body + '</body></html>';
}

export function readerHeaders(images) {
  return {
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; " +
      (images ? 'img-src https:; ' : "img-src 'none'; ") +
      "base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
}
