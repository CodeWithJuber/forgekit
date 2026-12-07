// Which paths are test files, by name alone: a test folder, a `.test`/`.spec` suffix, Go and
// Rust `_test` files and Python `test_*.py`. A leaf module (no imports) so the verify gate,
// the test-integrity check and the ship guards can ask without loading the substrate.

const TEST_FILE_RE =
  /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$|_test\.(py|go|rs)$|(^|\/)test_[^/]+\.py$/i;

export const isTestFile = (f) => TEST_FILE_RE.test(String(f));
