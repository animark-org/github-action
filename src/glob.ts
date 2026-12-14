/** Splits on commas / newlines that are not inside `{a,b}`. */
function splitPatterns(spec: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of spec) {
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "\n" || (ch === "," && depth === 0)) {
      out.push(current);
      current = "";
    } else current += ch;
  }
  out.push(current);
  return out.map((p) => p.trim()).filter(Boolean);
}

export function globToRegExp(glob: string): RegExp {
  let re = "";
  let depth = 0;
  const g = glob.replace(/^\.?\//, "");
  for (let i = 0; i < g.length; i++) {
    const ch = g.charAt(i);
    if (ch === "*") {
      if (g.charAt(i + 1) === "*") {
        const slash = g.charAt(i + 2) === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      depth++;
      re += "(?:";
    } else if (ch === "}" && depth > 0) {
      depth--;
      re += ")";
    } else if (ch === "," && depth > 0) re += "|";
    else re += ch.replace(/[.+^$()|[\]{}]/, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Later patterns win; `!pattern` excludes. */
export function createFileMatcher(spec: string): (file: string) => boolean {
  const rules = splitPatterns(spec).map((p) => ({ include: !p.startsWith("!"), re: globToRegExp(p.replace(/^!/, "")) }));
  return (file) => rules.reduce((matched, r) => (r.re.test(file) ? r.include : matched), false);
}
