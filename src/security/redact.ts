/**
 * Redaction of sensitive data in URLs and free text (manifests, CLI output).
 */

const SENSITIVE_PARAM =
  /^(.*[_-])?(token|secret|password|passwd|pwd|pass|api[_-]?key|apikey|key|auth|authorization|signature|sig|session|sessionid|sid|credential|credentials|code|jwt|access[_-]?token)$/i;

/** Redacts values of sensitive query parameters (and any credentials) in a URL. */
export function redactUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  url.username = '';
  url.password = '';
  if (url.search) {
    const params = [...url.searchParams].map(([name, v]) => [
      name,
      SENSITIVE_PARAM.test(name) ? 'REDACTED' : v,
    ]);
    url.search = new URLSearchParams(params).toString();
  }
  return url.toString();
}

const URL_IN_TEXT = /\b(?:https?|wss?):\/\/[^\s"'<>`]+/gi;

/**
 * Redacts every URL embedded in a message (e.g. Chromium errors quote the failing URL) and,
 * when given, replaces the absolute output root with `<output>`.
 */
export function redactText(text: string, outputDir?: string): string {
  let result = text.replace(URL_IN_TEXT, (match) => {
    // Keep trailing punctuation outside the URL.
    const trailing = /[).,;:!?\]]+$/.exec(match)?.[0] ?? '';
    const url = match.slice(0, match.length - trailing.length);
    const redacted = redactUrl(url);
    let normalized = url;
    try {
      normalized = new URL(url).toString();
    } catch {
      // not a URL after all
    }
    return (redacted === normalized ? url : redacted) + trailing;
  });
  if (outputDir) result = result.split(outputDir).join('<output>');
  return result;
}
