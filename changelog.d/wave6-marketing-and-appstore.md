### Added

- **`forge discover-audit` finds near-duplicate pages**, such as programmatic SEO pages built from
  one template with a city or product swapped. Text most pages share (navigation, footer) is left
  out, pages are compared by word 4-shingles with MinHash and LSH banding, and each candidate
  pair is confirmed by exact Jaccard similarity of at least 0.8 (hand-set). Each group is a
  warning that cites Google's canonicalization page and spam policies. A pair that a canonical
  settles is not reported; canonicals are matched by path only, ignoring the host. Only the first
  2,000 shingles of a page are compared, and a note says when that cap may have made a group
  wrong. The audit reads 50 pages from a folder and 20 from a URL by default, so a large template
  section is judged on a sample.
