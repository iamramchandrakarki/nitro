import { isCanonicalPath, resolveDotSegments } from "h3";

const CANONICAL_OPTS = { decodeSlashes: true };
const MERGED_OPTS = { decodeSlashes: true, mergeSlashes: true };
const ENCODED_SEPARATORS_RE = /%(?:25)*(?:2f|5c)/gi;
const EXACT_PASSES = 8;
const MAX_PASSES = 24;

export function getURLPathname(input: string): string {
  const path = /^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(input)
    ? input.replace(/^(?:[a-z][a-z\d+.-]*:)?\/\//i, "").replace(/^[^/?#]*/, "")
    : input;
  const end = path.search(/[#?]/);
  return end === -1 ? path : path.slice(0, end);
}

export function isTargetPathInScope(pathname: string, base: string): boolean {
  if (base) return isPathInScope(pathname, base);
  const run = /^(?:[/\\]|%(?:25)*(?:2f|5c))+/i.exec(pathname);
  return run === null || run[0] === "/";
}

export function isRequestPathInScope(pathname: string, base: string): boolean {
  const decodedBase = decodePathForScope(base);
  if (decodedBase === base) return isPathInScope(pathname, base);
  return (
    isEveryReadingInScope(pathname, base) &&
    isEveryReadingInScope(decodePathForScope(pathname), decodedBase)
  );
}

function isPathInScope(pathname: string, base: string): boolean {
  if (!base) return true;
  if (!isEveryReadingInScope(pathname, base)) return false;
  const decoded = decodePathForScope(pathname);
  return decoded === pathname || isEveryReadingInScope(decoded, base);
}

function isEveryReadingInScope(pathname: string, base: string): boolean {
  if (isCanonicalPath(pathname, MERGED_OPTS)) return isCanonicalInScope(pathname, base);
  return (
    isCanonicalInScope(resolveDotSegments(pathname, CANONICAL_OPTS), base) &&
    isCanonicalInScope(resolveDotSegments(pathname, MERGED_OPTS), base)
  );
}

function isCanonicalInScope(canonical: string, base: string): boolean {
  return canonical === base || canonical.startsWith(base + "/");
}

export function decodePathForScope(pathname: string): string {
  let decoded = pathname;
  for (let pass = 0; hasDecodableEscape(decoded); pass++) {
    if (pass >= MAX_PASSES) return decoded;
    const input = pass < EXACT_PASSES ? decoded : flattenNesting(decoded);
    let next: string;
    try {
      next = decodePreservingSeparators(input);
    } catch {
      return input;
    }
    if (next === input) return input;
    decoded = next;
  }
  return decoded;
}

function decodePreservingSeparators(value: string): string {
  if (!value.includes("%")) return value;
  ENCODED_SEPARATORS_RE.lastIndex = 0;
  let result = "";
  let lastIndex = 0;
  for (let match; (match = ENCODED_SEPARATORS_RE.exec(value));) {
    result += decodeURIComponent(value.slice(lastIndex, match.index)) + match[0];
    lastIndex = match.index + match[0].length;
  }
  return result + decodeURIComponent(value.slice(lastIndex));
}

function hasDecodableEscape(value: string): boolean {
  for (let index = value.indexOf("%"); index !== -1; index = value.indexOf("%", index + 1)) {
    const byte = escapeByte(value, nestingEnd(value, index));
    if (byte !== 47 && byte !== 92) return true;
  }
  return false;
}

function flattenNesting(path: string): string {
  let flat = "";
  let last = 0;
  for (let index = path.indexOf("%"); index !== -1; index = path.indexOf("%", index + 1)) {
    const end = nestingEnd(path, index);
    if (end === index + 1) continue;
    const byte = escapeByte(path, end);
    if (byte === 47 || byte === 92) continue;
    flat += path.slice(last, index) + (byte === -1 ? "%25" : "%");
    last = end;
  }
  return last === 0 ? path : flat + path.slice(last);
}

function nestingEnd(value: string, index: number): number {
  let end = index + 1;
  while (value.charCodeAt(end) === 50 && value.charCodeAt(end + 1) === 53) end += 2;
  return end;
}

function escapeByte(value: string, index: number): number {
  const high = hexDigit(value.charCodeAt(index));
  const low = hexDigit(value.charCodeAt(index + 1));
  return high === -1 || low === -1 ? -1 : high * 16 + low;
}

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 97 && code <= 102) return code - 87;
  if (code >= 65 && code <= 70) return code - 55;
  return -1;
}
