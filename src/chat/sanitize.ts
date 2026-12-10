const SCRIPT_STYLE_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_TAG_RE = /<\/?[a-zA-Z!][^>]*>/g;
const MULTI_SPACE_RE = /[ \t]{2,}/g;

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Strips control characters, script/style blocks, and HTML tags from untrusted text
 * so messages and metadata remain safe plain text across widget and dashboard.
 */
export function sanitizeText(raw: string): string {
  return stripControlChars(raw)
    .replace(SCRIPT_STYLE_RE, "")
    .replace(HTML_TAG_RE, "")
    .replace(MULTI_SPACE_RE, " ")
    .trim();
}
