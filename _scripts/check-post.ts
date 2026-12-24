// Check post pull requests for content that should not be published unseen.
// Everything is an allowlist: whatever is not known to be harmless is reported
// and needs a maintainer's review. Never runs post code.
//
//   source  before rendering: which files changed, post metadata, and whether
//           the frozen results in _freeze/ match the post's source
//   page    after rendering: scripts, embeds, links etc. in the rendered HTML
//
// Usage: quarto run check-post.ts <source|page> <repo dir> [base ref]
//
// Set REVIEWED=true to report findings without failing (the workflow does this
// when a maintainer adds the "html-reviewed" label).
//
// It cannot tell whether a number or figure really came from the post's code.
import { parse as parseYaml } from "https://deno.land/std@0.224.0/yaml/mod.ts";
import { html, parse, parseFragment } from "npm:parse5@7.2.1";

const [mode, repo, base = "HEAD^1"] = Deno.args;
if (!["source", "page"].includes(mode) || !repo) {
  console.error("Usage: check-post.ts <source|page> <repo dir> [base ref]");
  Deno.exit(2);
}
const here = new URL(".", import.meta.url);

// --- reporting -------------------------------------------------------------
type Finding = { file: string; what: string; detail: string };
const findings: Finding[] = [];
const notes = new Map<string, Set<string>>();
const report = (file: string, what: string, detail = "") => {
  if (!findings.some((f) => f.file === file && f.what === what && f.detail === detail)) {
    findings.push({ file, what, detail });
  }
};
const note = (title: string, value: string) =>
  notes.set(title, (notes.get(title) ?? new Set()).add(value));

// --- helpers ---------------------------------------------------------------
const read = (path: string) => Deno.readTextFileSync(`${repo}/${path}`);
const exists = (path: string) => {
  try {
    Deno.lstatSync(`${repo}/${path}`);
    return true;
  } catch {
    return false;
  }
};
const ext = (path: string) => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? "";
async function sha256(bytes: Uint8Array) {
  // Read CRLF as LF so that git's line ending conversion on Windows doesn't matter.
  const lf = bytes.filter((b, i) => !(b === 13 && bytes[i + 1] === 10));
  const digest = await crypto.subtle.digest("SHA-256", lf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function git(...args: string[]) {
  const out = new Deno.Command("git", { args: ["-C", repo, ...args] }).outputSync();
  if (!out.success) throw new Error(new TextDecoder().decode(out.stderr));
  return new TextDecoder().decode(out.stdout);
}

// --- changed files ---------------------------------------------------------
type Change = { path: string; status: string; mode: string };
const changes: Change[] = [];
const raw = git("diff", "--raw", "-z", "--no-renames", base, "HEAD").split("\0");
for (let i = 0; i + 1 < raw.length; i += 2) {
  const [, newMode, , , status] = raw[i].split(" ");
  changes.push({ path: raw[i + 1], status, mode: newMode });
}
const slugs = new Set<string>();
for (const { path } of changes) {
  const slug = /^(?:_freeze\/)?posts\/([^/]+)\//.exec(path)?.[1];
  if (slug) slugs.add(slug);
}
const isPostPR = changes.some(({ path }) => /^(_freeze|posts)\//.test(path));

// --- source mode -----------------------------------------------------------
const DATA_FILES = ["csv", "json", "parquet", "rds", "bib", "txt", "r", "py"];
const IMAGES = ["png", "jpg", "jpeg", "gif", "webp"];
// Library files a browser neither runs nor renders as a page.
const INERT_LIB_FILES = [
  ...IMAGES, "map", "scss", "txt", "json", "yaml", "yml", "md", "woff", "woff2", "ttf", "eot", "",
];
const METADATA = new Set([
  "title", "subtitle", "description", "abstract", "author", "name", "url", "orcid",
  "affiliation", "affiliations", "email", "date", "date-modified", "categories", "image",
  "image-alt", "bibliography", "jupyter", "engine", "lang", "draft",
  "execute", "echo", "warning", "message", "error", "eval", "include", "output", "cache",
  "format", "html", "toc", "toc-depth", "toc-title", "number-sections", "df-print",
  "code-fold", "code-summary", "code-tools", "code-line-numbers", "code-overflow",
  "fig-width", "fig-height", "fig-align", "fig-dpi", "fig-format", "fig-cap-location",
  "tbl-cap-location", "knitr", "opts_chunk", "dpi", "dev", "out.width", "fig.width", "fig.height",
]);
const SHORTCODES = new Set(["pagebreak", "kbd", "lipsum"]);

async function checkFiles() {
  const known = new Set(
    Deno.readTextFileSync(new URL("widget-libs.txt", here)).split("\n")
      .filter((l) => l && !l.startsWith("#")).map((l) => l.split(" ")[0]),
  );
  // A full site render also puts some of Quarto's own files in _freeze/site_libs.
  const share = Deno.env.get("QUARTO_SHARE_PATH");
  const addQuarto = async (dir: string) => {
    for (const e of Deno.readDirSync(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) await addQuarto(p);
      else if (/\.(js|css)$/.test(e.name)) known.add(await sha256(Deno.readFileSync(p)));
    }
  };
  if (share && changes.some((c) => c.path.startsWith("_freeze/site_libs/"))) {
    for (const d of ["formats/html", "projects/website"]) await addQuarto(`${share}/${d}`);
  }

  for (const { path, status, mode: fileMode } of changes) {
    if (!/^(100644|100755|000000)$/.test(fileMode)) {
      report(path, "Symbolic link or submodule");
      continue;
    }
    const post = /^posts\/([^/]+)\/(.+)$/.exec(path);
    const frozen = /^_freeze\/posts\/([^/]+)\/(.+)$/.exec(path);
    const slug = (post ?? frozen)?.[1];
    if (slug && !exists(`posts/${slug}/index.qmd`)) {
      report(path, "Changes something in posts/ that is not a Quarto post");
    } else if (status === "D" && (slug || path.startsWith("_freeze/"))) {
      continue;
    } else if (post) {
      if (post[2] !== "index.qmd" && ![...DATA_FILES, ...IMAGES].includes(ext(path))) {
        report(path, "File type that is not expected in a post folder");
      }
    } else if (frozen) {
      if (
        frozen[2] !== "index/execute-results/html.json" &&
        !(/^index\/figure-html\/[^/]+$/.test(frozen[2]) && IMAGES.includes(ext(path)))
      ) report(path, "File that is not expected in frozen results");
    } else if (path.startsWith("_freeze/site_libs/")) {
      if (
        !INERT_LIB_FILES.includes(ext(path)) &&
        !known.has(await sha256(Deno.readFileSync(`${repo}/${path}`)))
      ) report(path, "Library file that does not match a known release (see _scripts/widget-libs.txt)");
    } else {
      report(path, "A post pull request should only change its post folder and _freeze/");
    }
  }
}

function checkMetadata(file: string, text: string) {
  const front = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!front) return report(file, "No metadata block at the top of the post");
  const walk = (value: unknown, path: string) => {
    if (Array.isArray(value)) value.forEach((v) => walk(v, path));
    else if (value && typeof value === "object" && !(value instanceof Date)) {
      for (const [k, v] of Object.entries(value)) {
        const p = path ? `${path}: ${k}` : k;
        if (METADATA.has(k)) walk(v, p);
        else report(file, "Metadata option that is not on the allowlist", p);
      }
    } else if (typeof value === "string" && /<[a-z!/?]|\{=|`\s*\{?r\b/i.test(value)) {
      report(file, "HTML or code in the metadata", `${path}: ${value}`);
    }
  };
  try {
    walk(parseYaml(front[1]), "");
  } catch (e) {
    report(file, "Metadata cannot be parsed", String(e));
  }
  // Pandoc also reads metadata blocks in the middle of a document. Looks inside
  // code blocks as well, so it doesn't depend on parsing them like Pandoc does.
  const rest = text.slice(front[0].length).split(/\r?\n/);
  rest.forEach((l, i) => {
    if (/^---\s*$/.test(l) && !rest[i - 1]?.trim() && rest[i + 1]?.trim()) {
      report(file, "Second metadata block (or a --- rule without an empty line after it)", rest[i + 1]);
    }
  });
}

function checkText(file: string, text: string) {
  for (const [, name] of text.matchAll(/\{\{<\s*([^\s>]+)/g)) {
    if (!SHORTCODES.has(name)) report(file, "Shortcode that is not on the allowlist", name);
  }
  if (/[\u202a-\u202e\u2066-\u2069]/.test(text)) {
    report(file, "Invisible characters that change the text direction");
  }
}

// A document as a sequence of text lines and code cells. Empty lines are left
// out because the engines add and remove them.
type Token = { line: string } | { code: string[] };
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const closes = (line: string, fence: string) => {
  const t = line.trim();
  return t.length >= fence.length && [...t].every((c) => c === fence[0]);
};

function sourceTokens(file: string, text: string): Token[] {
  const out: Token[] = [];
  let fence = "";
  let cell: string[] | null = null;
  for (const l of text.split(/\r?\n/).map((l) => l.trimEnd())) {
    if (fence) {
      if (closes(l, fence)) {
        if (cell) out.push({ code: cell });
        else out.push({ line: l });
        fence = "";
        cell = null;
      } else if (!l) continue;
      else if (!cell) out.push({ line: l });
      else if (!/^\s*#\|/.test(l)) cell.push(l);
      continue;
    }
    if (!l) continue;
    const m = FENCE.exec(l);
    if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      fence = m[1];
      const lang = /^\s*\{([A-Za-z]\w*)\b.*\}$/.exec(m[2])?.[1];
      if (lang) {
        cell = [];
        if (["ojs", "mermaid", "dot"].includes(lang)) {
          report(file, "Cell type that runs in the browser", lang);
        }
        continue;
      }
    }
    out.push({ line: l });
  }
  return out;
}

function frozenTokens(text: string): Token[] {
  const out: Token[] = [];
  let fence = "";
  let depth = 0;
  let cell: string[] = [];
  let isCode = false;
  for (const l of text.split(/\r?\n/).map((l) => l.trimEnd())) {
    if (!l) continue;
    if (fence) {
      if (closes(l, fence)) {
        if (!depth) out.push({ line: l });
        fence = "";
        isCode = false;
      } else if (!depth) out.push({ line: l });
      else if (isCode) cell.push(l);
      continue;
    }
    const m = FENCE.exec(l);
    if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      fence = m[1];
      isCode = depth > 0 && /\.cell-code\b/.test(m[2]);
      if (!depth) out.push({ line: l });
    } else if (depth) {
      if (/^\s*:{3,}\s*[^\s:]/.test(l)) depth++;
      else if (/^\s*:{3,}$/.test(l) && --depth === 0) {
        out.push({ code: cell });
        cell = [];
      }
    } else if (/^\s*:{3,}\s*\{.*\.cell(?![\w-]).*\}$/.test(l)) depth = 1;
    else out.push({ line: l });
  }
  if (depth) out.push({ line: "(unclosed output block)" });
  return out;
}

// Inline code such as `r x` or `{python} x` is replaced by its value.
const INLINE = /`(?:r |\{\w+\}\s)[^`]*`/;
function sameLine(file: string, source: string, frozen: string) {
  if (source === frozen) return true;
  if (!INLINE.test(source)) return false;
  const pattern = source.split(new RegExp(INLINE, "g"))
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.{0,200}?)");
  const m = new RegExp(`^${pattern}$`).exec(frozen);
  m?.slice(1).forEach((v) => note("Values of inline code (compare with the text)", `${file}: ${v}`));
  return m !== null;
}

function compare(file: string, source: string, frozen: string) {
  const a = sourceTokens(file, source);
  const b = frozenTokens(frozen);
  const WHAT = "Frozen results differ from the source";
  let i = 0;
  for (const t of b) {
    if ("code" in t) {
      // Cells may be hidden completely, so skip source cells until one fits.
      let s = a[i];
      while (s && "code" in s && t.code.length && s.code.join("\n") !== t.code.join("\n")) s = a[++i];
      if (!s || !("code" in s)) {
        return report(file, WHAT, `Code or output without a matching cell: ${t.code.join("\n") || "(output only)"}`);
      }
    } else {
      while (i < a.length && "code" in a[i]) i++;
      const s = a[i] as { line: string } | undefined;
      if (!s || !sameLine(file, s.line, t.line)) {
        return report(file, WHAT, `Frozen: ${t.line}\nSource: ${s?.line ?? "(end of file)"}`);
      }
    }
    i++;
  }
  const left = a.slice(i).find((t) => "line" in t) as { line: string } | undefined;
  if (left) report(file, WHAT, `Only in the source: ${left.line}`);
}

const isEmpty = (v: unknown) => !v || (typeof v === "object" && Object.keys(v).length === 0);

function checkPost(slug: string) {
  const qmd = `posts/${slug}/index.qmd`;
  if (!exists(qmd)) return;
  const source = read(qmd);
  checkMetadata(qmd, source);
  checkText(qmd, source);

  const json = `_freeze/posts/${slug}/index/execute-results/html.json`;
  if (!exists(json)) return; // check-freeze.sh reports missing results
  const { result, ...top } = JSON.parse(read(json));
  for (const k of Object.keys(top)) {
    if (k !== "hash") report(json, "Unknown field in frozen results", k);
  }
  for (const [k, v] of Object.entries(result)) {
    const ok = ["engine", "markdown", "supporting", "includes", "postProcess"].includes(k) ||
      (k === "filters" &&
        (v as string[]).every((f) => ["quarto", "rmarkdown/pagebreak.lua"].includes(f))) ||
      (["engineDependencies", "preserve"].includes(k) && isEmpty(v));
    if (!ok) report(json, "Unknown field in frozen results", `${k}: ${JSON.stringify(v)}`);
  }
  checkMetadata(json, result.markdown);
  checkText(json, result.markdown);
  compare(json, source, result.markdown);
}

// --- page mode -------------------------------------------------------------
const words = (s: string) => s.trim().split(/\s+/);
const TAGS = new Set(words(`
  html head body title meta link style script main header footer nav section article aside div
  span p br hr wbr h1 h2 h3 h4 h5 h6 ul ol li dl dt dd a b i u s em strong small mark sub sup del
  ins code pre kbd samp var cite q blockquote abbr dfn time figure figcaption img picture table
  caption colgroup col thead tbody tfoot tr th td button details summary input label
  svg g path rect circle ellipse line polyline polygon text tspan defs clipPath linearGradient
  radialGradient stop symbol use marker pattern mask desc
  math mrow mi mn mo ms mtext mspace msup msub msubsup mfrac msqrt mroot mover munder munderover
  mtable mtr mtd mstyle mpadded mphantom semantics annotation`));
const URL_ATTRS = new Set(words(
  "href src srcset data action formaction poster background ping cite longdesc xlink:href",
));
// Tags that the Jupyter engine adds to every post with a table or widget.
const JUPYTER = new Set([
  "https://cdn.jsdelivr.net/npm/requirejs@2.3.6/require.min.js sha384-c9c+LnTbwQ3aujuU7ULEPVvgLs+Fn6fJUvIGTsuu1ZcCf11fiEubah0ttpca4ntM sha384-6V1/AdqZRWk1KAlWbKBlGhN7VG4iE/yAZcO6NZPMF8od0vukrvr0tg4qY6NSrItx",
  "https://cdn.jsdelivr.net/npm/jquery@3.5.1/dist/jquery.min.js sha384-ZvpUoO/+PpLXR1lu4jmpXWu80pZlYUAfxl5NsBMWOEPSjUn/6Z/hRTt8+pR6L4N2",
]);
const JUPYTER_INLINE = "define('jquery', [],function() {return window.jQuery;})";
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,/i;
// The only code DT writes for formatRound() and its siblings: literals as arguments.
const LITERAL = String.raw`(?:null|true|false|-?[\d.]+|"[^"\\]*"|'[^'\\]*')`;
const DT_FORMAT = new RegExp(
  String.raw`^function\(data, type, row, meta\) \{\s*return type !== 'display' \? data : DTWidget\.format\w+\(data(?:, ${LITERAL})*\);\s*\}$`,
);

// deno-lint-ignore no-explicit-any
type Node = any;
type Attrs = Record<string, string>;
const attrsOf = (n: Node): Attrs =>
  Object.fromEntries(n.attrs.map((a: Node) => [(a.prefix ? `${a.prefix}:` : "") + a.name, a.value]));
const textOf = (n: Node): string => n.value ?? (n.childNodes ?? []).map(textOf).join("");
// Pages at different depths link to the same files with different prefixes.
const signature = (tag: string, attrs: Attrs) =>
  tag + JSON.stringify(Object.entries(attrs).sort().map(([k, v]) => [k, v.replace(/^(\.{1,2}\/)+/, "")]));
const walkHtml = (n: Node, visit: (n: Node) => void) => {
  visit(n);
  (n.content ? [n.content] : n.childNodes ?? []).forEach((c: Node) => walkHtml(c, visit));
};

// Everything active that Quarto itself puts on pages the pull request didn't touch.
const baseline = new Set<string>();
function addBaseline(file: string) {
  walkHtml(parse(read(file)), (n) => {
    if (!n.tagName) return;
    baseline.add(signature(n.tagName, attrsOf(n)));
    if (["script", "style"].includes(n.tagName)) baseline.add(`${n.tagName}:${textOf(n)}`);
  });
}

function checkUrl(file: string, tag: string, attr: string, value: string) {
  const values = attr === "srcset" ? value.split(",").map((v) => v.trim().split(/\s+/)[0]) : [value];
  for (const v of values) {
    let url: URL;
    try {
      url = new URL(v, "https://opensourcefootball.com/posts/x/"); // parses like a browser
    } catch {
      report(file, "Invalid URL", `<${tag} ${attr}="${v}">`);
      continue;
    }
    if (["http:", "https:"].includes(url.protocol)) {
      // Quarto's "Edit this page" links point to this repository
      const own = url.hostname === "opensourcefootball.com" ||
        url.href.startsWith("https://github.com/nflverse/open-source-football/");
      if (!own) {
        note(tag === "a" ? "External links" : "External content", url.href);
      }
    } else if (!(url.protocol === "mailto:" && tag === "a") && !(tag === "img" && DATA_IMAGE.test(v))) {
      report(file, "URL type that is not allowed", `<${tag} ${attr}="${v.slice(0, 300)}">`);
    }
  }
}

function checkCss(file: string, css: string) {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/\\/g, "");
  const bad = /@import[^;]*|position\s*:\s*fixed/i.exec(plain)?.[0] ??
    [...plain.matchAll(/(?:url|image-set|src)\(\s*["']?([^"')]*)/gi)]
      .find(([, u]) => !/^(#|data:(image|font|application\/font))/i.test(u))?.[0];
  if (bad) report(file, "CSS that loads files or covers the page", bad.slice(0, 300));
}

function checkElement(file: string, tag: string, attrs: Attrs) {
  if (baseline.has(signature(tag, attrs))) return;
  const show = `<${tag}${Object.entries(attrs).map(([k, v]) => ` ${k}="${v}"`).join("")}>`.slice(0, 500);
  if (!TAGS.has(tag)) report(file, "HTML element that is not on the allowlist", show);
  if (tag === "input" && attrs.type !== "checkbox") report(file, "Input field", show);
  if (tag === "meta" && "http-equiv" in attrs) report(file, "Meta tag that can redirect", show);
  if (tag === "link" && /^\s*(https?:)?[/\\]{2}/i.test(attrs.href ?? "") &&
    !/^(canonical|license)$/i.test(attrs.rel ?? "")) report(file, "External stylesheet or resource", show);
  for (const [k, v] of Object.entries(attrs)) {
    const key = k.toLowerCase();
    if (key.startsWith("on") || ["srcdoc", "is", "data-bs-html", "data-bs-content"].includes(key)) {
      report(file, "Attribute that can run code", show);
    } else if (URL_ATTRS.has(key)) checkUrl(file, tag, key, v);
    else if (key === "style") checkCss(file, v);
  }
}

function checkWidget(file: string, text: string) {
  let data: Node;
  try {
    data = JSON.parse(text);
  } catch {
    return report(file, "Widget data that is not valid JSON", text.slice(0, 500));
  }
  for (const path of [data?.evals ?? []].flat()) {
    // htmlwidgets escapes dots in names with a backslash
    const keys = String(path).split(/(?<!\\)\./).map((k) => k.replace(/\\\./g, "."));
    const code = keys.reduce((o: Node, k: string) => o?.[k], data.x);
    if (typeof code !== "string" || !DT_FORMAT.test(code.trim())) {
      report(file, "Widget with custom JavaScript", `${path}: ${JSON.stringify(code)?.slice(0, 2000)}`);
    }
  }
  if (!isEmpty(data?.jsHooks)) {
    report(file, "Widget with custom JavaScript", JSON.stringify(data.jsHooks).slice(0, 2000));
  }
  const visit = (v: Node, key: string) => {
    if (typeof v === "string") {
      if (/ajax|^s?url$/i.test(key)) report(file, "Widget that loads data from a URL", `${key}: ${v}`);
      // deno-lint-ignore no-control-regex
      if (/^(javascript|vbscript|data:text)/i.test(v.replace(/[\x00-\x20]/g, ""))) {
        report(file, "URL type that is not allowed", v.slice(0, 300));
      } else if (/^\s*https?:/i.test(v)) note("External URLs in widgets", v.slice(0, 300));
      if (/<[a-z!/?]/i.test(v)) checkTree(file, parseFragment(v));
    } else if (Array.isArray(v)) v.forEach((x) => visit(x, key));
    else if (v && typeof v === "object") {
      // reactable builds HTML elements from { name, attribs, children }
      if (typeof v.name === "string" && v.attribs && /^[a-z]/.test(v.name)) {
        checkElement(file, v.name, Object.fromEntries(
          Object.entries(v.attribs).filter(([, a]) => typeof a === "string") as [string, string][],
        ));
      }
      for (const [k, x] of Object.entries(v)) {
        if (/ajax/i.test(k) && x && typeof x === "object") {
          report(file, "Widget that loads data from a URL", JSON.stringify(x).slice(0, 300));
        }
        visit(x, k);
      }
    }
  };
  visit(data, "");
}

function checkScript(file: string, node: Node) {
  const attrs = attrsOf(node);
  const text = textOf(node);
  if (baseline.has(signature("script", attrs)) && (attrs.src || baseline.has(`script:${text}`))) return;
  if ("src" in attrs) {
    // All .js files in _freeze/site_libs were compared with known releases in
    // source mode; any others in site_libs come from Quarto. Other file types
    // are not compared, but browsers would run them as scripts too.
    if (/^(\.\.\/)+site_libs\/(?!.*\.\.)[\w@.+/-]+\.js$/.test(attrs.src)) return;
    if (JUPYTER.has(`${attrs.src} ${attrs.integrity}`)) return;
    return report(file, "Unknown script", `<script src="${attrs.src}">`);
  }
  if (attrs.type === "application/json" && "data-for" in attrs) return checkWidget(file, text);
  if (attrs.type === "application/htmlwidget-sizing") {
    try {
      JSON.parse(text);
      return;
    } catch { /* reported below */ }
  }
  if (baseline.has(`script:${text}`) || text.trim() === JUPYTER_INLINE) return;
  report(file, "Unknown inline script", text.trim().slice(0, 2000));
}

function checkTree(file: string, tree: Node) {
  const visit = (n: Node, code: boolean) => {
    if (n.tagName) {
      if (n.tagName === "script" && n.namespaceURI === html.NS.HTML) return checkScript(file, n);
      if (n.tagName === "script") return report(file, "Unknown inline script", textOf(n).slice(0, 2000));
      if (n.tagName === "style") {
        if (!baseline.has(`style:${textOf(n)}`)) checkCss(file, textOf(n));
        return;
      }
      checkElement(file, n.tagName, attrsOf(n));
      code ||= ["code", "pre"].includes(n.tagName);
    } else if (n.nodeName === "#text" && !code) {
      // MathJax can create links and attributes from formulas anywhere on the page.
      const m = /\\(href|require|style|cssId|class|csname|data)\b.*/.exec(n.value);
      if (m) report(file, "TeX command that creates links or HTML", m[0].slice(0, 300));
    }
    (n.content ? [n.content] : n.childNodes ?? []).forEach((c: Node) => visit(c, code));
  };
  visit(tree, false);
}

// --- run -------------------------------------------------------------------
if (!isPostPR) {
  console.log("No changes in posts/ or _freeze/, nothing to check.");
  Deno.exit(0);
}
if (mode === "source") {
  await checkFiles();
  slugs.forEach(checkPost);
} else {
  const site = "_site";
  for (const p of ["about.html", "contributing.html", "check-baseline/index.html"]) {
    if (exists(`${site}/${p}`)) addBaseline(`${site}/${p}`);
    else throw new Error(`${site}/${p} is missing: render the site first`);
  }
  for (const slug of slugs) {
    const page = `${site}/posts/${slug}/index.html`;
    if (exists(`posts/${slug}/index.qmd`)) checkTree(page, parse(read(page)));
  }
}

// Text from the pull request must not be able to start a workflow command
// (":: at the start of a line") or break out of the code block in the summary.
const reviewed = Deno.env.get("REVIEWED") === "true";
const esc = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const block = (s: string) => s.split(/\r?\n/).map((l) => `    ${l}`).join("\n");
let md = `## Post check: ${mode}\n\n`;
md += findings.length
  ? `${findings.length} finding(s)${reviewed ? ", accepted by the \`html-reviewed\` label" : ""}\n\n`
  : "No findings.\n\n";
for (const { file, what, detail } of findings) {
  const level = reviewed ? "warning" : "error";
  console.log(`::${level} title=${what.replace(/[,:]/g, "")}::${esc(`${file}: ${what}. ${detail.slice(0, 500)}`)}`);
  md += `- **${what}**\n\n${block(file + (detail ? `\n${detail}` : ""))}\n\n`;
}
for (const [title, values] of notes) {
  console.log(`${title}:`);
  values.forEach((v) => console.log(`  | ${v.replace(/[\r\n]+/g, " ")}`));
  md += `**${title}**\n\n${block([...values].join("\n"))}\n\n`;
}
console.log(`${mode}: ${findings.length} finding(s) in ${[...slugs].join(", ") || "_freeze/"}`);
const summary = Deno.env.get("GITHUB_STEP_SUMMARY");
if (summary) Deno.writeTextFileSync(summary, md, { append: true });
if (findings.length && !reviewed) {
  console.log("A maintainer can accept these findings by adding the html-reviewed label after a review.");
  Deno.exit(1);
}
