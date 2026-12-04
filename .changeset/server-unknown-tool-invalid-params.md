---
"mcp-tada-server": patch
---

Reject calls to an unknown tool with JSON-RPC Invalid Params (`-32602`), as the MCP specification requires, instead of Internal Error (`-32603`).
