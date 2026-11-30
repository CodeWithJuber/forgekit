---
title: Persona state for synthetic users
source: idea
status: draft
date: 2026-11-30
---

# Persona state for synthetic users

## Problem
The app evaluator (`global/crew/app-evaluator.md`) is "a skeptical stranger with a browser": it
clicks through a running app, but nothing says which stranger. Every run tests the same implied
user, usually an expert who never gets confused, never gives up and never has a screen reader.
Bugs that only a first-time user, a hurried expert or a user with an accessibility need would
hit go unseen.

HumanLM (Wu et al., arXiv:2603.03303, v1 dated 07 Feb 2026, read 2026-11-30) argues that user
simulators fail when they imitate surface style instead of "psychologically grounded state
dimensions that drive how real users respond". The paper defines six dimensions in its Section
3.2: belief, goal, value, stance, emotion and communication, and trains a model with
reinforcement learning to generate states that match real responses.

## Proposed outcome
Take only the idea of an explicit state, as a prompt-level schema. A JSON Schema for a fictional
synthetic user (identity, ordered goals, beliefs with confidence, knowledge level, an emotion
from a closed set, constraints, and update rules), five example personas, and `src/persona_state.js`
with `validatePersona`, `renderPersonaPrompt`, `applyEvent` and `refuseRealPerson`.

Measured by `test/persona_state.test.js`: the schema and the examples agree, errors name the
field path, `applyEvent` is deterministic and bounded, the prompt is bounded, real-person
identities are refused, and `__proto__` keys do nothing.

## Affected users and systems
People who run `forge sprint` and the app evaluator. New files only: the schema, the examples,
one module and its test. The coordinator wires the evaluator text and a CLI later.

## Constraints
- No reinforcement learning, no training, no model call. The state is data in a prompt.
- Never a real named person, and no consent flow: a persona that looks like a real person is
  refused, not accepted with permission.
- Zero runtime dependencies; the validator implements only the schema keywords this schema uses.
- Every limit and threshold is a named, exported, hand-set constant.
- Tests run offline and in memory.

## Open questions
none
