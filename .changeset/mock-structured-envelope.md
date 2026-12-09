---
"mcp-tada": minor
---

Mock tool results can omit `content` when returning `structuredContent` to generate a JSON text block. Wrap mock payloads that have their own `structuredContent` field in `{ structuredContent: payload }`.
