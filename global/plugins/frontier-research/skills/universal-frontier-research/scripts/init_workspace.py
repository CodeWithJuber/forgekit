#!/usr/bin/env python3
"""Create a non-destructive workspace for a frontier-research cycle."""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
import re
import sys
import unicodedata


def slugify(value: str) -> str:
    """Return a portable ASCII slug, retaining a hash for non-ASCII-only topics."""
    normalized = unicodedata.normalize("NFKD", value)
    ascii_value = normalized.encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_value).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)[:80].strip("-")
    if slug:
        return slug
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()[:10]
    return f"topic-{digest}"


def templates(topic: str, slug: str, timestamp: str) -> dict[str, str]:
    quoted_topic = json.dumps(topic, ensure_ascii=False)
    return {
        "00_state.yaml": f"""schema_version: 1
topic: {quoted_topic}
slug: {json.dumps(slug)}
status: active
current_phase: phase_0_status_check
domains: []
open_question: null
active_hypotheses: []
blockers: []
decision: null
created_utc: {json.dumps(timestamp)}
updated_utc: {json.dumps(timestamp)}
""",
        "01_boundary_map.md": """# Boundary Map

## Target and open status

- Precise question:
- Problem type:
- Scope and regime:
- Open status checked UTC:
- Status evidence and search coverage:
- Solved / partially solved / still-open criteria:

## Bottleneck sub-questions

| ID | Sub-question | Exact obstruction | Evidence |
| --- | --- | --- | --- |
| B1 |  |  |  |

## Existing approaches and failure mechanisms

| Approach | Tested regime | Exact failure or limitation | Source |
| --- | --- | --- | --- |
|  |  |  |  |

## Hidden assumptions

| ID | Assumption | Why it is believed | Evidence needed | What happens if relaxed |
| --- | --- | --- | --- | --- |
| A1 |  |  |  |  |

## Current boundary conclusion

""",
        "02_evidence_ledger.md": """# Evidence Ledger

Record only sources, text, equations, and results actually inspected. Separate source claims from interpretation.

## Source register

| ID | Epistemic label | Source type | Exact title or corpus | Precise locator / retrieved URL | Retrieved UTC | Supported claim | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 |  |  |  |  |  |  |  |

## Exact evidence excerpts

### S1

- Exact quotation, equation, datum, or textual reading:
- Interpretation [INFERENCE]:
- Limitations:

## Contradictions and tensions

| ID | Sources or results in tension | Possible reconciliation | Check needed |
| --- | --- | --- | --- |
| C1 |  |  |  |

## Prior-art search log

| Hypothesis | Query and source searched | Coverage and date | Matching or closest prior art |
| --- | --- | --- | --- |
|  |  |  |  |

## Unverified leads

- [UNVERIFIED]
""",
        "03_hypotheses_ranked.md": """# Ranked Hypotheses

## Divergent candidate pool

| ID | Candidate angle | Ideation lens | Merge / reject reason |
| --- | --- | --- | --- |
| R1 |  |  |  |

## Triage matrix

Scores are heuristic, not probabilities. Define any scale used.

| Rank | Hypothesis | Novelty evidence | Leverage | Domain rigor | Tractability | Fastest kill test |
| --- | --- | --- | --- | --- | --- | --- |
| 1 |  |  |  |  |  |  |

## H1 — [NOVEL HYPOTHESIS]

- Two-sentence pitch:
- Challenged assumption:
- Observable prediction / constructive step / textual consequence:
- Prior-art basis and search limits:
- Structural or cross-domain basis:
- Kill test [DESIGNED | EXECUTED | BLOCKED]:
- Exact rejection condition:
- Result:
- Main risk:
- Decision [PERSIST | PIVOT | NARROW SCOPE | RE-SEARCH | BLOCKED]:

Duplicate this section for additional finalists.
""",
        "04_verification_log.md": """# Verification Log

Never change a planned test into an executed result. Append all negative, inconclusive, and blocked outcomes.

## Test template

- Test ID:
- Hypothesis:
- Status [DESIGNED | EXECUTED | BLOCKED]:
- Date UTC:
- Research question and minimal test case:
- Exact procedure, derivation, command, or source query:
- Code / environment / dataset / corpus versions:
- Parameters and seed:
- Baseline, controls, or alternative interpretations:
- Predeclared rejection condition:
- Raw output, checked counterexample range, or exact source locators:
- Interpretation:
- Uncertainty and limitations:
- Partial progress:
- Next decision [PERSIST | PIVOT | NARROW SCOPE | RE-SEARCH | BLOCKED]:
""",
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Initialize research_<slug>/ without overwriting existing files."
    )
    parser.add_argument("topic", help="Topic or open question used to name the workspace")
    parser.add_argument(
        "--root", type=Path, default=Path.cwd(), help="Parent directory (default: current directory)"
    )
    parser.add_argument("--slug", help="Optional workspace slug; normalized to lowercase ASCII")
    args = parser.parse_args()
    if not args.topic.strip():
        parser.error("topic must not be empty")
    return args


def main() -> int:
    args = parse_args()
    topic = args.topic.strip()
    slug = slugify(args.slug or topic)
    timestamp = datetime.now(timezone.utc).isoformat()
    root = args.root.expanduser().resolve()
    workspace = root / f"research_{slug}"

    try:
        root.mkdir(parents=True, exist_ok=True)
        workspace.mkdir(exist_ok=True)
    except OSError as exc:
        print(f"Could not create workspace: {exc}", file=sys.stderr)
        return 1

    created: list[str] = []
    preserved: list[str] = []
    for name, content in templates(topic, slug, timestamp).items():
        path = workspace / name
        try:
            with path.open("x", encoding="utf-8", newline="\n") as handle:
                handle.write(content)
            created.append(name)
        except FileExistsError:
            preserved.append(name)
        except OSError as exc:
            print(f"Could not write {path}: {exc}", file=sys.stderr)
            return 1

    print(f"Workspace: {workspace}")
    print("Created: " + (", ".join(created) if created else "none"))
    print("Preserved without overwriting: " + (", ".join(preserved) if preserved else "none"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
