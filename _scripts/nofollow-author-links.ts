// Post-render step: add rel="nofollow" to links to post authors' own sites, so
// that publishing a post here doesn't work as a way to collect backlinks.
//
// For each Quarto post, this covers the author links (`url` in the author
// metadata) and every other link in the post to the same website. On shared
// platforms such as GitHub only the exact author URL counts, so links to code
// stay untouched. Archived distill posts are not changed.
// Runs with Quarto's bundled Deno.
import { parse } from "https://deno.land/std@0.224.0/yaml/mod.ts";

const out = Deno.env.get("QUARTO_PROJECT_OUTPUT_DIR") ?? "_site";

// Never matched by host: platforms shared by many people, and our own sites.
const sharedHosts = [
  "github.com", "gitlab.com", "linkedin.com", "twitter.com", "x.com", "bsky.app",
  "kaggle.com", "youtube.com", "opensourcefootball.com", "nflverse.com",
];
// Shared as well, but their subdomains (user.github.io) are personal sites.
const sharedApexHosts = ["github.io", "medium.com", "substack.com"];

const within = (host: string, site: string) => host === site || host.endsWith(`.${site}`);
const isShared = (host: string) =>
  sharedApexHosts.includes(host) || sharedHosts.some((s) => within(host, s));

function toUrl(href: string): URL | undefined {
  try {
    const url = new URL(href.replace(/&amp;/g, "&"));
    return /^https?:$/.test(url.protocol) ? url : undefined;
  } catch {
    return undefined; // relative links, anchors
  }
}
const hostOf = (url: URL) => url.hostname.replace(/^www\./, "");
const normalize = (url: URL) => hostOf(url) + url.pathname.replace(/\/$/, "").toLowerCase();

function authorUrls(qmd: string): URL[] {
  const yaml = qmd.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
  const author = yaml ? (parse(yaml) as { author?: unknown }).author : undefined;
  const authors = Array.isArray(author) ? author : [author];
  return authors
    .map((a) => a && typeof a === "object" ? toUrl(String((a as { url?: string }).url)) : undefined)
    .filter((u): u is URL => u !== undefined);
}

let changed = 0;
function addNofollow(html: string, authors: URL[]): string {
  return html.replace(/<a\s[^>]*>/g, (tag) => {
    const href = tag.match(/\shref="([^"]*)"/)?.[1];
    const url = href ? toUrl(href) : undefined;
    if (!url) return tag;
    const own = authors.some((a) =>
      normalize(url) === normalize(a) ||
      (!isShared(hostOf(a)) && within(hostOf(url), hostOf(a)))
    );
    const rel = tag.match(/\srel="([^"]*)"/);
    if (!own || rel?.[1].split(/\s+/).includes("nofollow")) return tag;
    changed++;
    return rel
      ? tag.replace(rel[0], ` rel="${`${rel[1]} nofollow`.trim()}"`)
      : tag.replace(/^<a/, '<a rel="nofollow"');
  });
}

async function update(path: string, edit: (text: string) => string) {
  try {
    const text = await Deno.readTextFile(path);
    const edited = edit(text);
    if (edited !== text) await Deno.writeTextFile(path, edited);
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e; // partial render
  }
}

const posts = new Map<string, URL[]>();
for await (const dir of Deno.readDir("posts")) {
  if (!dir.isDirectory) continue;
  try {
    const urls = authorUrls(await Deno.readTextFile(`posts/${dir.name}/index.qmd`));
    if (urls.length > 0) posts.set(dir.name, urls);
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e; // archived post
  }
}

for (const [slug, urls] of posts) {
  await update(`${out}/posts/${slug}/index.html`, (html) => addNofollow(html, urls));
}

const changedInPosts = changed; // don't count the same links again in the feed

// The RSS feed contains the full posts, too.
await update(`${out}/index.xml`, (xml) =>
  xml.replace(/<item>[\s\S]*?<\/item>/g, (item) => {
    const slug = item.match(/<link>[^<]*\/posts\/([^/<]+)\//)?.[1];
    const urls = slug ? posts.get(slug) : undefined;
    return urls ? addNofollow(item, urls) : item;
  }));

console.log(`Added rel="nofollow" to ${changedInPosts} links to authors' own sites.`);
