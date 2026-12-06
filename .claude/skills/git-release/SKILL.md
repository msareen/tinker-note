---
name: git-release
description: >
  Tag and publish a GitHub release for this repo. Use when the user says
  "release", "cut a release", "tag a release", "publish a release", or asks to
  ship a new version of the app or the CLI. This repo holds two independently
  versioned packages — the Next app (@msareen/tinker-note) and the CLI
  (@msareen/tinker-note-cli) — so releases are per-component with prefixed
  tags. npm publishing is done by hand by the user; this skill verifies it
  happened and links the published package in the release notes.
metadata:
  author: tinker-note
---

# git-release (pointer)

The canonical skill lives at `.agents/skills/git-release/SKILL.md` (shared by every
coding agent). Read that file now and follow it exactly. Don't duplicate its content
here; edit the `.agents` copy instead.
