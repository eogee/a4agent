export function matchTokens(haystack: string[], query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const text = haystack.join(" ").toLowerCase();
  return tokens.every((token) => text.includes(token));
}
