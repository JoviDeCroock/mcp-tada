// Purpose-built type-level JSON Schema -> TS mapper.
// Deliberately not a general-purpose json-schema-to-ts replacement: it supports the subset
// that shows up in real tool schemas (draft-07 and 2020-12), and stays cheap in instantiations.
//
// Spec-mapping decisions:
// - `additionalProperties` default (i.e. absent) in **input** mode: the object stays closed to
//   its declared `properties` (no stray index signature). This favors clean hover output and
//   excess-property checking for arguments *you* construct, over strict spec fidelity ("true"
//   is the JSON Schema default, which would add `[k: string]: unknown`).
// - `additionalProperties` default (i.e. absent) in **output** mode: the object stays open,
//   gaining `& { [k: string]: unknown }`. A tool's `structuredContent` is a value *the server*
//   constructed; it may legitimately include fields the schema didn't declare, and closing the
//   type there would make reading an undeclared-but-present key a compile error instead of the
//   `unknown` it actually is. `additionalProperties: false` still closes the object in both
//   modes, since that is the server explicitly opting into a closed contract. Use `FromSchema`
//   for input schemas (arguments) and `FromOutputSchema` for output schemas
//   (`structuredContent`); both share the same recursive mapper via an internal mode parameter.
// - `additionalProperties: false` with no `properties` at all -> `Record<string, never>`-ish
//   empty object (closed).
// - No `properties` and no `additionalProperties` restriction -> `[k: string]: unknown` index
//   signature, since the object is genuinely open.
// - A schema with `properties` but no `type` at all is still treated as an object (seen in the
//   wild: 7 of 23 surveyed servers omit `type` around `properties`).
// - `type` as an array (e.g. `["object", "null"]`) maps to the union of each named type mapped
//   individually (so `["object", "null"]` is `ObjectType | null`, not just a nullable wrapper).
// - `$ref` is resolved against the root schema passed as the second type parameter: `#` (the
//   root itself), any local JSON Pointer (`#/$defs/A`, `#/definitions/A`, `#/properties/a/items`,
//   with `~0` / `~1` unescaped), and a plain-name `#anchor` declared by the root or one of its
//   `$defs` / `definitions` entries. External and `$dynamicRef` references map to `unknown`.
//   Recursion is capped at 8 levels; beyond that we bail to `unknown` rather than blow up the
//   compiler.
// - `patternProperties` cannot be expressed key-by-key (TS has no regex keys), so every pattern's
//   value schema is unioned into one string index signature next to the declared `properties`.
// - `if` / `then` / `else` cannot be evaluated at the type level, so the result is the union of
//   the base schema intersected with `then` and the base schema intersected with `else` (each
//   branch's `properties` map as usual, and its `required` list makes those base properties
//   required). A branch that is absent contributes the base schema unchanged. `if` itself is
//   ignored: the union already covers both outcomes.

type Prim = {
  string: string;
  number: number;
  integer: number;
  boolean: boolean;
  null: null;
};

// "input": arguments you construct, closed by default (excess-property checked).
// "output": structuredContent the server constructed, open by default.
type Mode = "input" | "output";

// Collapse intersections into a single flat object for nicer hover output.
type Simplify<T> = { [K in keyof T]: T[K] } & {};

type Keys<T> = T extends readonly (infer K)[] ? K & string : never;

// JSON Pointer (RFC 6901) handling for local refs: split on "/", then unescape "~1" before "~0".
type ReplaceAll<
  S extends string,
  F extends string,
  T extends string,
> = S extends `${infer A}${F}${infer B}` ? `${A}${T}${ReplaceAll<B, F, T>}` : S;
type PointerSegments<P extends string> = P extends `${infer Head}/${infer Rest}`
  ? [ReplaceAll<ReplaceAll<Head, "~1", "/">, "~0", "~">, ...PointerSegments<Rest>]
  : [ReplaceAll<ReplaceAll<P, "~1", "/">, "~0", "~">];

// Walk the segments down from the root; a missing key resolves to `unknown`. Tuple indices
// ("0", "1", ...) are keys of the tuple type, so `#/anyOf/0` walks like any other segment.
type WalkPointer<Node, Path> = Path extends [infer K, ...infer Rest]
  ? K extends keyof Node
    ? WalkPointer<Node[K], Rest>
    : unknown
  : Node;

// A plain-name `$anchor` on the root or on one of its `$defs` / `definitions` entries.
type AnchorIn<D, A> = D extends object
  ? { [K in keyof D]: D[K] extends { $anchor: A } ? D[K] : never }[keyof D]
  : never;
type FindAnchor<Root, A> =
  | (Root extends { $anchor: A } ? Root : never)
  | AnchorIn<Root extends { $defs: infer D } ? D : never, A>
  | AnchorIn<Root extends { definitions: infer D } ? D : never, A> extends infer Found
  ? [Found] extends [never]
    ? unknown
    : Found
  : unknown;

// Resolve a local ref against the root schema: "#", "#/json/pointer", or "#anchor".
type ResolveRef<Ref, Root> = Ref extends "#"
  ? Root
  : Ref extends `#/${infer Pointer}`
    ? WalkPointer<Root, PointerSegments<Pointer>>
    : Ref extends `#${infer Anchor}`
      ? FindAnchor<Root, Anchor>
      : unknown;

// Split declared properties into required (non-optional) and optional buckets.
type ObjOf<P, R, Root, Depth extends number, M extends Mode> = {
  [K in keyof P as K extends R ? K : never]: FromSchemaAt<P[K], Root, Depth, M>;
} & {
  [K in keyof P as K extends R ? never : K]?: FromSchemaAt<P[K], Root, Depth, M>;
};

// additionalProperties handling:
// - `false` -> closed, regardless of mode.
// - a schema -> index signature of it, regardless of mode.
// - absent -> closed in input mode, open (`{ [k: string]: unknown }`) in output mode.
type AdditionalProps<S, Root, Depth extends number, M extends Mode> = S extends {
  additionalProperties: false;
}
  ? {}
  : S extends { additionalProperties: infer AP }
    ? AP extends true
      ? { [k: string]: unknown }
      : { [k: string]: FromSchemaAt<AP, Root, Depth, M> }
    : M extends "output"
      ? { [k: string]: unknown }
      : {};

// `patternProperties`: one index signature whose value is the union of every pattern's schema.
type PatternProps<S, Root, Depth extends number, M extends Mode> = S extends {
  patternProperties: infer PP;
}
  ? { [k: string]: FromSchemaAt<PP[keyof PP], Root, Depth, M> }
  : {};

type ObjectType<S, Root, Depth extends number, M extends Mode> = S extends { properties: infer P }
  ? Simplify<
      ObjOf<P, S extends { required: infer R } ? Keys<R> : never, Root, Depth, M> &
        AdditionalProps<S, Root, Depth, M> &
        PatternProps<S, Root, Depth, M>
    >
  : S extends { patternProperties: unknown }
    ? PatternProps<S, Root, Depth, M>
    : S extends { additionalProperties: false }
      ? Record<string, never>
      : { [k: string]: unknown };

// Tuple/array type: prefixItems -> tuple, items -> element type, items: false -> [].
type ArrayType<S, Root, Depth extends number, M extends Mode> = S extends { prefixItems: infer PI }
  ? PI extends readonly unknown[]
    ? { [K in keyof PI]: FromSchemaAt<PI[K], Root, Depth, M> }
    : unknown[]
  : S extends { items: false }
    ? []
    : S extends { items: infer I }
      ? FromSchemaAt<I, Root, Depth, M>[]
      : unknown[];

// Maps a single named type (an element of `type` or a `type` array) to its TS type, given the
// enclosing schema `S` for the "object" and "array" cases which need to see `properties`/`items`.
type MapType<T, S, Root, Depth extends number, M extends Mode> = T extends "object"
  ? ObjectType<S, Root, Depth, M>
  : T extends "array"
    ? ArrayType<S, Root, Depth, M>
    : T extends keyof Prim
      ? Prim[T]
      : unknown;

// Union over every type named in a `type: [...]` array.
type TypeArrayUnion<
  Ts,
  S,
  Root,
  Depth extends number,
  M extends Mode,
> = Ts extends readonly (infer T)[] ? MapType<T, S, Root, Depth, M> : never;

type WithNullable<S, T> = S extends { nullable: true } ? T | null : T;

type Prev8 = [never, 0, 1, 2, 3, 4, 5, 6, 7];

// One `then` / `else` branch applied to the base type `B`: the branch's own schema (usually a
// partial `properties` map) is intersected in, and its `required` names become required on `B`.
type ApplyBranch<B, Branch, Root, Depth extends number, M extends Mode> = Simplify<
  B &
    (Branch extends { properties: unknown } ? FromSchemaAt<Branch, Root, Depth, M> : unknown) &
    (Branch extends { required: infer R }
      ? { [K in keyof B as K extends Keys<R> ? K : never]-?: B[K] }
      : unknown)
>;

// `if` / `then` / `else`: the base schema without the three keywords, once with `then` applied
// and once with `else` applied. A missing branch is the base unchanged.
type Conditional<S, Root, Depth extends number, M extends Mode> =
  FromSchemaAt<Omit<S, "if" | "then" | "else">, Root, Depth, M> extends infer B
    ?
        | (S extends { then: infer T } ? ApplyBranch<B, T, Root, Depth, M> : B)
        | (S extends { else: infer E } ? ApplyBranch<B, E, Root, Depth, M> : B)
    : never;

// The recursive worker, threading the root schema (for $ref), a recursion depth cap, and the
// input/output mode (for additionalProperties defaulting).
type FromSchemaAt<S, Root, Depth extends number, M extends Mode> = [Depth] extends [never]
  ? unknown
  : S extends { $ref: infer R extends string }
    ? FromSchemaAt<ResolveRef<R, Root>, Root, Prev8[Depth], M>
    : S extends { if: unknown }
      ? Conditional<S, Root, Depth, M>
      : S extends { const: infer C }
        ? C
        : S extends { enum: readonly (infer E)[] }
          ? E
          : S extends { allOf: readonly (infer A)[] }
            ? Simplify<UnionToIntersection<FromSchemaAt<A, Root, Depth, M>>>
            : S extends { anyOf: readonly (infer A)[] }
              ? WithNullable<S, FromSchemaAt<A, Root, Depth, M>>
              : S extends { oneOf: readonly (infer A)[] }
                ? WithNullable<S, FromSchemaAt<A, Root, Depth, M>>
                : S extends { type: infer T extends readonly unknown[] }
                  ? WithNullable<S, TypeArrayUnion<T, S, Root, Depth, M>>
                  : S extends { type: "array" }
                    ? WithNullable<S, ArrayType<S, Root, Depth, M>>
                    : S extends { type: "object" }
                      ? WithNullable<S, ObjectType<S, Root, Depth, M>>
                      : S extends { type: infer T }
                        ? WithNullable<S, MapType<T, S, Root, Depth, M>>
                        : S extends { properties: unknown }
                          ? WithNullable<S, ObjectType<S, Root, Depth, M>>
                          : unknown;

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (
  k: infer I,
) => void
  ? I
  : never;

/**
 * Maps a JSON Schema (draft-07 or 2020-12 flavored) to its TypeScript type, in **input** mode:
 * objects are closed to their declared `properties` unless `additionalProperties` says
 * otherwise. Use this for a tool's `inputSchema` (arguments you construct).
 * Pass the root schema as the second type parameter so `$ref` can resolve against it;
 * defaults to `S` itself, which is correct for a schema that only refs its own `$defs`.
 */
export type FromSchema<S, Root = S> = FromSchemaAt<S, Root, 8, "input">;

/**
 * Same mapping as `FromSchema`, in **output** mode: objects with no `additionalProperties`
 * declared stay open (`& { [k: string]: unknown }`) rather than closed, since a server's
 * `structuredContent` may legitimately include fields its `outputSchema` didn't declare. Use
 * this for a tool's `outputSchema`.
 */
export type FromOutputSchema<S, Root = S> = FromSchemaAt<S, Root, 8, "output">;
