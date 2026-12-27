---
version: "0.1.2"
level: auto
processes:
  design: auto
  implementation: auto
  testing: auto
  documentation: auto
---

This format is based on [AI-DECLARATION.md](https://ai-declaration.md/en/0.1.2).

## Notes

- Written by Claude, an AI coding agent, in unattended sessions. The contract in `spec/api.d.ts` is Claude's too, and the owner approved it on 2026-12-27. The code, the tests and this documentation were then written to it. No human has reviewed any of those.
- What checks exist: tests that make, open, replace and damage real keys in temporary home folders on Windows 10, with the system's real access lists, links and drive checks; tests of the sync-program checks on made-up settings files; and tests of the Linux and macOS checks on text written from those systems' documentation and source. A second AI model reviewed the finished code against the contract, and its findings were fixed.
- What doesn't: no human code review, no security audit, and no run on Linux or macOS. Nor has it been tried with a real roaming profile, a real network drive, or a home folder that OneDrive, Dropbox, Google Drive or iCloud Drive really syncs. Where those programs write down what they sync is mostly undocumented by their makers.
