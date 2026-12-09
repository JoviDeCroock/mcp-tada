import { describe, expect, it } from "vitest";
import { combineMcpTada, readOnly } from "../src/index.js";
import { mockMcpTada } from "../src/testing.js";
import type { introspection } from "./fixtures/everything.introspection.d.ts";

describe("mockMcpTada", () => {
  it("wraps a bare structuredContent the way a server would", async () => {
    const mcp = mockMcpTada<introspection>({
      tools: {
        "get-structured-content": ({ location }) => ({
          temperature: 20,
          conditions: `sunny in ${location}`,
          humidity: 40,
        }),
      },
    });
    const result = await mcp.callTool("get-structured-content", { location: "Chicago" });
    expect(result.isError).toBeUndefined();
    if (result.isError) throw new Error("unexpected");
    expect(result.structuredContent.conditions).toBe("sunny in Chicago");
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify(result.structuredContent) },
    ]);
  });

  it("serializes the structured payload once and preserves explicit content", async () => {
    type Snapshot = {
      tools: {
        sample: {
          inputSchema: { type: "object" };
          outputSchema: {
            type: "object";
            properties: { structuredContent: { type: "number" } };
            required: ["structuredContent"];
          };
        };
      };
    };
    const payload = { structuredContent: 0 };
    const mock = mockMcpTada<Snapshot>({
      tools: { sample: { structuredContent: payload, isError: false } },
    });
    expect(await mock.tools.sample()).toEqual({
      isError: false,
      content: [{ type: "text", text: JSON.stringify(payload) }],
      structuredContent: payload,
    });
    const quiet = mockMcpTada<Snapshot>({
      tools: { sample: { structuredContent: payload, content: [] } },
    });
    expect(await quiet.tools.sample()).toEqual({ structuredContent: payload, content: [] });
  });

  it("mirrors null structured content from a tool without an output schema", async () => {
    const mcp = mockMcpTada<introspection>({
      tools: { echo: { structuredContent: null, _meta: { trace: "abc" } } },
    });
    expect(await mcp.tools.echo({ message: "hi" })).toEqual({
      structuredContent: null,
      _meta: { trace: "abc" },
      content: [{ type: "text", text: "null" }],
    });
  });

  it("reads inherited result fields and serializes the payload once", async () => {
    let reads = 0;
    class Result {
      get structuredContent() {
        return ++reads;
      }
      get _meta() {
        return { trace: "abc" };
      }
      get isError() {
        return false as const;
      }
    }
    const mcp = mockMcpTada<introspection>({ tools: { echo: new Result() } });
    expect(await mcp.tools.echo({ message: "hi" })).toEqual({
      structuredContent: 1,
      _meta: { trace: "abc" },
      isError: false,
      content: [{ type: "text", text: "1" }],
    });
    expect(reads).toBe(1);
  });

  it("reads each own envelope getter once when generating content", async () => {
    const envelope = { structuredContent: 1, _meta: { trace: "abc" }, isError: false as const };
    const fields = { ...envelope, content: undefined, extension: "extra" };
    const reads = new Set<string>();
    for (const [key, value] of Object.entries(fields)) {
      Object.defineProperty(envelope, key, {
        enumerable: true,
        get() {
          if (reads.has(key)) throw new Error(`read ${key} twice`);
          reads.add(key);
          return value;
        },
      });
    }
    const mcp = mockMcpTada<introspection>({ tools: { echo: envelope } });
    expect(await mcp.tools.echo({ message: "hi" })).toEqual({
      ...fields,
      content: [{ type: "text", text: "1" }],
    });
    expect(reads).toEqual(new Set(Object.keys(fields)));
  });

  it("rejects payloads that cannot produce a JSON text block", async () => {
    const mcp = mockMcpTada<introspection>({
      tools: { echo: { structuredContent: { toJSON: () => undefined } } },
    });
    await expect(mcp.tools.echo({ message: "hi" })).rejects.toThrow(/echo.*JSON-serializable/);
  });

  it("passes a full result through untouched, including errors", async () => {
    const mcp = mockMcpTada<introspection>({
      tools: {
        "get-sum": { content: [{ type: "text", text: "boom" }], isError: true },
      },
    });
    const result = await mcp.tools["get-sum"]({ a: 1, b: 2 });
    expect(result).toEqual({ content: [{ type: "text", text: "boom" }], isError: true });
  });

  it("records calls with their args, and throws for an unmocked tool", async () => {
    const mcp = mockMcpTada<introspection>({
      tools: { echo: ({ message }) => ({ content: [{ type: "text", text: message }] }) },
    });
    await mcp.callTool("echo", { message: "hi" });
    await mcp.tools.echo({ message: "again" });
    expect(mcp.calls).toEqual([
      { name: "echo", args: { message: "hi" } },
      { name: "echo", args: { message: "again" } },
    ]);
    await expect(mcp.callTool("get-sum", { a: 1, b: 2 })).rejects.toThrow(
      'no mock handler for tool "get-sum"',
    );
    mcp.reset();
    expect(mcp.calls).toEqual([]);
  });

  it("lists only the mocked tools and prompts", async () => {
    const mcp = mockMcpTada<introspection>({
      tools: { echo: { content: [] } },
      prompts: {
        "args-prompt": ({ city }) => ({
          messages: [{ role: "user", content: { type: "text", text: `Weather in ${city}?` } }],
        }),
      },
    });
    expect((await mcp.listTools()).map((t) => t.name)).toEqual(["echo"]);
    expect((await mcp.listPrompts()).map((p) => p.name)).toEqual(["args-prompt"]);
    const prompt = await mcp.getPrompt("args-prompt", { city: "Chicago" });
    expect(JSON.stringify(prompt.messages)).toContain("Chicago");
    expect(mcp.promptCalls).toEqual([{ name: "args-prompt", args: { city: "Chicago" } }]);
  });

  it("answers resources by URI and templates by name, and records both", async () => {
    const mcp = mockMcpTada<introspection>({
      resources: {
        "demo://resource/static/document/architecture.md": {
          contents: [{ uri: "demo://a", mimeType: "text/markdown", text: "# a" }],
        },
      },
      resourceTemplates: {
        "Dynamic Text Resource": ({ resourceId }) => ({
          contents: [{ uri: `demo://${resourceId}`, mimeType: "text/plain", text: resourceId }],
        }),
      },
    });
    const a = await mcp.readResource("demo://resource/static/document/architecture.md");
    expect(a.contents[0]).toMatchObject({ text: "# a" });
    const t = await mcp.readResourceTemplate("Dynamic Text Resource", { resourceId: "7" });
    expect(t.contents[0]).toMatchObject({ uri: "demo://7", text: "7" });
    expect(mcp.resourceCalls).toEqual([
      { uri: "demo://resource/static/document/architecture.md" },
      { name: "Dynamic Text Resource", params: { resourceId: "7" } },
    ]);
    await expect(mcp.readResource("demo://nope")).rejects.toThrow(
      /no mock handler for resource "demo:\/\/nope"/,
    );
    await expect(
      mcp.readResourceTemplate("Dynamic Blob Resource", { resourceId: "1" }),
    ).rejects.toThrow(/no mock handler for resource template "Dynamic Blob Resource"/);
    expect((await mcp.listResources()).map((r) => r.uri)).toEqual([
      "demo://resource/static/document/architecture.md",
    ]);
    expect((await mcp.listResourceTemplates()).map((r) => r.name)).toEqual([
      "Dynamic Text Resource",
    ]);
    mcp.reset();
    expect(mcp.resourceCalls).toEqual([]);
  });

  it("explains itself when the code under test reaches for the SDK client", () => {
    const mcp = mockMcpTada<introspection>();
    expect(() => mcp.client.listTools()).toThrow("no underlying SDK Client");
  });

  it("works with readOnly and combineMcpTada like a real client", async () => {
    const mcp = mockMcpTada<introspection>({
      tools: { "get-sum": { content: [{ type: "text", text: "3" }] } },
    });
    const ro = readOnly(mcp);
    expect((await ro.listTools()).map((t) => t.name)).toEqual([]);
    const combined = combineMcpTada({ every: mcp });
    const result = await combined.callTool("every__get-sum", { a: 1, b: 2 });
    expect(JSON.stringify(result.content)).toContain("3");
    expect(mcp.calls).toEqual([{ name: "get-sum", args: { a: 1, b: 2 } }]);
  });
});
