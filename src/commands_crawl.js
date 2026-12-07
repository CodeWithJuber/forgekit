// The `crawl` entry of the command registry. src/commands.js imports it into COMMANDS and lists it
// in GROUPS; it lives in its own module so the crawl command has a short import closure. The usage
// line and examples are built with commandLine(), so they name the command as it is typed in the
// package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("crawl");

export const CRAWL_COMMAND = {
  summary:
    "polite best-first crawler — robots.txt groups and longest-match rules, per-host Crawl-delay, a BM25 frontier toward --goal, main content by text density as Markdown, SimHash near-duplicates, and per-page provenance (status, final URL, SHA-256 of the bytes); a public crawl never requests a private or loopback address; page text is labelled untrusted and instruction-like spans are flagged",
  usage: `${CMD} <url> [--goal "<terms>"] [--max-pages <n>] [--max-depth <n>] [--delay-ms <ms>] [--out <dir>] [--external] [--json]`,
  strict: true,
  flags: [
    {
      flag: '--goal "<terms>"',
      desc: "what you are looking for: links whose anchor text and URL path best match it are fetched first (BM25 × 0.8^depth); without it the crawl is breadth-first",
    },
    {
      flag: "--max-pages <n>",
      int: { min: 1, max: 10000 },
      desc: "stop after this many page fetches (default 50)",
    },
    {
      flag: "--max-depth <n>",
      int: { min: 0, max: 20 },
      desc: "links from the start page and sitemap URLs are depth 1 (default 3)",
    },
    {
      flag: "--delay-ms <ms>",
      int: { min: 0, max: 600000 },
      desc: "minimum gap between two requests to one host; robots.txt Crawl-delay raises it (default 1000)",
    },
    {
      flag: "--out <dir>",
      desc: "write one Markdown file per page with a provenance front-matter block, plus pages.jsonl",
    },
    {
      flag: "--external",
      desc: "follow links to other origins (default: the start page's origin only)",
    },
    {
      flag: "--json",
      desc: "print the whole result: pages with Markdown and provenance, skips, stats",
    },
  ],
  examples: [
    `${CMD} https://docs.example.com --goal "rate limits retry-after" --max-pages 20`,
    `${CMD} https://example.com/blog --max-depth 1 --out crawl/`,
    `${CMD} https://example.com --json`,
  ],
};
