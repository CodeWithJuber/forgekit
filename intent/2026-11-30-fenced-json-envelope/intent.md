---
title: Fenced JSON envelope
source: review
status: draft
date: 2026-11-30
---

# Fenced JSON envelope

## Problem
A live Claude reply to the harness code step returned its `{answer, memoryProposals}` object
inside a Markdown fence. `message()` in `src/harness_router.js` only parsed replies starting with
`{`, so the raw envelope became the exported answer and the trace recorded `proposals: []`.
Replaying the exact bytes gave zero proposals; removing only the fence gave one.

## Goal
A reply that is exactly one fenced JSON object is read as the envelope. Nothing else changes:
every field and proposal check stays, and what is not exactly that shape stays raw text.
