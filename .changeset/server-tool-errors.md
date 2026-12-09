---
"mcp-tada-server": minor
---

Tools with an output schema can return `{ isError: true, content: [...] }` with optional structured error details. Wrap successful data with that same shape in `{ structuredContent: data }`.
