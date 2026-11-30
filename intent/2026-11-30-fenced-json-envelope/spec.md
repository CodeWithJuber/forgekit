# Spec: Fenced JSON envelope

## Requirements

- **FR-001**: At the `code` step, when the whole reply, trimmed, starts and ends with a three-backtick fence, has no other three-backtick run inside, and its first line after the opening fence is empty or `json` (any case, surrounding spaces ignored), the text after that first line is the envelope candidate, provided it starts with `{` after leading whitespace. Test: the captured reply and the variants `JSON`, `Json`, no tag, CRLF line ends and surrounding blank space each recover one proposal and the `answer` field as the exported answer.
- **FR-002**: The candidate goes through the existing parse and the existing checks unchanged (answer is a non-empty string, at most 12 memory proposals with text, level and layer, bounded skill proposals). A recovered proposal is admitted or refused by those checks only. Test: a fenced envelope with 13 proposals throws `invalid_memory_proposals`.
- **FR-003**: These stay raw text, returned as the reply was received: text before or after the fence, two fences, a fence around an array, string or invalid JSON, an unterminated fence, a language tag other than `json`, a fenced object without `answer` and a proposal list. Test: each case returns `finalText` equal to the input and no `proposals`.
- **FR-004**: Only the `code` step unwraps; other steps return the reply as is. Test: the captured reply at the `checkpoint` step is returned unchanged.
- **FR-005**: The unwrap uses one trim, `startsWith`, `endsWith`, `includes` and `indexOf` and no regular expression, so its time is linear in the reply length. The router already refuses replies over `MAX_REPLY_BYTES` (2 MiB). Test: replies of 900 KiB made of braces, backticks, spaces or an unterminated string return as raw text in under 3 s.
- **FR-006**: `test/fixtures/harness/fenced-envelope-reply.txt` holds only the model's reply bytes from the review (the `answer` field of `harness-anthropic-1024.json`), and the regression reads it.

## Areas of concern
- A fence tag line longer than the reply is still cut with `indexOf` and `trim` on one line: linear.
- Models may add a tag such as `jsonc`; that stays raw text on purpose (FR-003).

## Clarifications
- Where text surrounds the fence the reply is prose with an example, not an envelope; guessing
  would let quoted JSON in an ordinary answer propose memory, so it stays raw.
- The several-MB case cannot reach the parser: the 2 MiB reply cap rejects it first. The test uses
  the largest size under the cap.

## Design

One pure helper, `unwrapFencedObject`, in `src/harness_router.js` next to `message()`. It trims,
checks the fence at both ends, rejects any inner fence, reads the tag from the first line and
returns the body only when it starts with `{`; otherwise it returns the input. `message()` parses
its result with the existing code and checks.
