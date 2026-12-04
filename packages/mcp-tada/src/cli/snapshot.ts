// Parsing a previously generated introspection snapshot back into data, either from the
// `.d.ts` mcp-tada emits (a JSON type literal with JSDoc comments above tool and prompt keys) or from
// the `--json` dump. The emitter in introspect.ts is written to keep the `.d.ts` literal
// strict, quoted-key JSON, so this is a straightforward strip-comments-then-JSON.parse.
import type { IntrospectMeta } from "./introspect.js";

export type SnapshotMeta = Pick<
  IntrospectMeta,
  "protocolVersion" | "ttlMs" | "cacheScope" | "cacheHints" | "extensions"
>;

/** Read protocol/cache metadata independently of the stable introspection data contract.
 * Older snapshots have no hints. No capture timestamp is inserted into deterministic files.
 */
export function parseDtsSnapshotMeta(text: string): SnapshotMeta {
  const marker = text.indexOf("export type introspection");
  if (marker === -1) throw new Error('Could not find "export type introspection" in snapshot file');
  const header = text.slice(0, marker);
  const field = (name: string) =>
    header
      .split("\n")
      .find((line) => line.startsWith(`// ${name}: `))
      ?.slice(name.length + 5);
  const meta: SnapshotMeta = {};
  const protocol = field("protocolVersion");
  const ttl = field("ttlMs");
  const scope = field("cacheScope");
  const hints = field("cacheHints");
  const extensions = field("capabilities.extensions");
  if (protocol !== undefined) meta.protocolVersion = protocol;
  if (ttl !== undefined && Number.isFinite(Number(ttl))) meta.ttlMs = Number(ttl);
  if (scope !== undefined) meta.cacheScope = scope;
  if (hints !== undefined) {
    const parsed: unknown = JSON.parse(hints);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("Invalid snapshot cacheHints");
    for (const pages of Object.values(parsed)) {
      if (
        !Array.isArray(pages) ||
        pages.some(
          (p) =>
            typeof p !== "object" ||
            p === null ||
            Array.isArray(p) ||
            (p.ttlMs !== undefined && (typeof p.ttlMs !== "number" || !Number.isFinite(p.ttlMs))) ||
            (p.cacheScope !== undefined && p.cacheScope !== "public" && p.cacheScope !== "private"),
        )
      )
        throw new Error("Invalid snapshot cacheHints");
    }
    meta.cacheHints = parsed as NonNullable<SnapshotMeta["cacheHints"]>;
  }
  if (extensions !== undefined) {
    const parsed: unknown = JSON.parse(extensions);
    if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== "string"))
      throw new Error("Invalid snapshot capabilities.extensions");
    meta.extensions = parsed as string[];
  }
  return meta;
}

/** The behavioural hints a server may attach to a tool (`Tool["annotations"]` in the SDK). */
export interface ToolAnnotationsSnapshot {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  [key: string]: unknown;
}

export interface ToolSnapshot {
  inputSchema: unknown;
  outputSchema?: unknown;
  /** Present only when the server sent `annotations` for the tool. */
  annotations?: ToolAnnotationsSnapshot;
}

/** One prompt argument as recorded in the snapshot. The description goes into the prompt's
 * JSDoc block instead, so a reworded description does not read as drift. */
export interface PromptArgumentSnapshot {
  name: string;
  required?: boolean;
}

export interface PromptSnapshot {
  arguments: PromptArgumentSnapshot[];
}

/** One static resource, keyed by its URI in the snapshot. Its description goes into the JSDoc
 * block; `name` and `mimeType` are recorded because a caller can observe them. */
export interface ResourceSnapshot {
  name: string;
  mimeType?: string;
}

/** One resource template, keyed by its name in the snapshot. */
export interface ResourceTemplateSnapshot {
  uriTemplate: string;
  mimeType?: string;
}

export interface IntrospectionData {
  tools: Record<string, ToolSnapshot>;
  /** Present only when the server declares the `prompts` capability (possibly empty). */
  prompts?: Record<string, PromptSnapshot>;
  /** Present only when the server declares the `resources` capability (possibly empty). */
  resources?: Record<string, ResourceSnapshot>;
  /** Present only when the server declares the `resources` capability (possibly empty). */
  resourceTemplates?: Record<string, ResourceTemplateSnapshot>;
}

export type SnapshotFormat = "dts" | "json";

/** Infer snapshot format from a file path's extension. */
export function detectFormat(path: string): SnapshotFormat {
  return path.endsWith(".json") ? "json" : "dts";
}

export function parseSnapshotText(text: string, format: SnapshotFormat): IntrospectionData {
  return format === "json" ? parseJsonSnapshot(text) : parseDtsSnapshot(text);
}

function parseJsonSnapshot(text: string): IntrospectionData {
  const data = JSON.parse(text) as unknown;
  assertIntrospectionData(data);
  return data;
}

/** Strip `/** ... *\/` JSDoc blocks (mcp-tada only ever emits these outside of string values). */
function stripJsDoc(text: string): string {
  return text.replace(/\/\*\*[\s\S]*?\*\//g, "");
}

/** Extract the balanced `{ ... }` substring starting at `startIdx`, string-literal aware. */
function extractBalancedObject(text: string, startIdx: number): string {
  if (text[startIdx] !== "{") {
    throw new Error(`Expected '{' at position ${startIdx}`);
  }
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return text.slice(startIdx, i + 1);
      }
    }
  }
  throw new Error("Unbalanced braces while parsing introspection snapshot");
}

export function parseDtsSnapshot(text: string): IntrospectionData {
  const withoutJsDoc = stripJsDoc(text);
  const marker = "export type introspection";
  const markerIdx = withoutJsDoc.indexOf(marker);
  if (markerIdx === -1) {
    throw new Error('Could not find "export type introspection" in snapshot file');
  }
  const eqIdx = withoutJsDoc.indexOf("=", markerIdx);
  if (eqIdx === -1) {
    throw new Error('Could not find "=" after "export type introspection"');
  }
  const braceStart = withoutJsDoc.indexOf("{", eqIdx);
  if (braceStart === -1) {
    throw new Error("Could not find the introspection type literal's opening brace");
  }
  const literal = extractBalancedObject(withoutJsDoc, braceStart);
  let data: unknown;
  try {
    data = JSON.parse(literal);
  } catch (err) {
    throw new Error(`Failed to parse introspection snapshot as JSON: ${(err as Error).message}`);
  }
  assertIntrospectionData(data);
  return data;
}

function assertIntrospectionData(data: unknown): asserts data is IntrospectionData {
  if (
    typeof data !== "object" ||
    data === null ||
    !("tools" in data) ||
    typeof (data as { tools: unknown }).tools !== "object" ||
    (data as { tools: unknown }).tools === null
  ) {
    throw new Error('Parsed snapshot is missing a top-level "tools" object');
  }
  for (const key of ["prompts", "resources", "resourceTemplates"] as const) {
    const value = (data as Record<string, unknown>)[key];
    if (value !== undefined && (typeof value !== "object" || value === null)) {
      throw new Error(`Parsed snapshot has a top-level "${key}" that is not an object`);
    }
  }
}
