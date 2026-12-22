/**
 * Asset, node and material names come from untrusted files and end up in terminals, Markdown
 * and agent prompts. Strip control and bidi characters and cap the length.
 */
export function cleanText(value: string, max = 400): string {
  const clean = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function quoteName(name: string): string {
  return name ? `"${cleanText(name, 64)}"` : "(unnamed)";
}

/** `"a", "b", "c" and 4 more` */
export function listNames(names: string[], max = 3): string {
  const unique = [...new Set(names)];
  const shown = unique.slice(0, max).map(quoteName).join(", ");
  return unique.length > max ? `${shown} and ${unique.length - max} more` : shown;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${round(bytes / 1024)} KB`;
  return `${round(bytes / 1024 ** 2)} MB`;
}

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

export function round(value: number, digits = 2): number {
  if (value !== 0 && Math.abs(value) < 0.01) return Number(value.toPrecision(2));
  return Number(value.toFixed(digits));
}

export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${formatCount(count)} ${count === 1 ? noun : many}`;
}

/** File name without directory or final extension. */
export function fileStem(file: string): string {
  const base = file.split("/").pop() ?? file;
  return base.replace(/\.[^.]+$/, "") || base;
}
