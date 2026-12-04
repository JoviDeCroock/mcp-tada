import { describe, expectTypeOf, test } from "vitest";
import type { FromOutputSchema, FromSchema } from "../src/schema.js";

describe("FromSchema", () => {
  test("primitive types", () => {
    expectTypeOf<FromSchema<{ type: "string" }>>().toEqualTypeOf<string>();
    expectTypeOf<FromSchema<{ type: "number" }>>().toEqualTypeOf<number>();
    expectTypeOf<FromSchema<{ type: "integer" }>>().toEqualTypeOf<number>();
    expectTypeOf<FromSchema<{ type: "boolean" }>>().toEqualTypeOf<boolean>();
    expectTypeOf<FromSchema<{ type: "null" }>>().toEqualTypeOf<null>();

    // @ts-expect-error number is not string
    expectTypeOf<FromSchema<{ type: "string" }>>().toEqualTypeOf<number>();
  });

  test("type as an array of primitives", () => {
    expectTypeOf<FromSchema<{ type: ["string", "null"] }>>().toEqualTypeOf<string | null>();

    // @ts-expect-error missing null branch
    expectTypeOf<FromSchema<{ type: ["string", "null"] }>>().toEqualTypeOf<string>();
  });

  test("const", () => {
    expectTypeOf<FromSchema<{ const: "fixed" }>>().toEqualTypeOf<"fixed">();

    // @ts-expect-error wrong literal
    expectTypeOf<FromSchema<{ const: "fixed" }>>().toEqualTypeOf<"other">();
  });

  test("enum", () => {
    expectTypeOf<FromSchema<{ enum: ["a", "b", "c"] }>>().toEqualTypeOf<"a" | "b" | "c">();

    // @ts-expect-error missing a member
    expectTypeOf<FromSchema<{ enum: ["a", "b", "c"] }>>().toEqualTypeOf<"a" | "b">();
  });

  test("anyOf / oneOf unions", () => {
    type AnyOf = FromSchema<{ anyOf: [{ type: "string" }, { type: "number" }] }>;
    expectTypeOf<AnyOf>().toEqualTypeOf<string | number>();

    type OneOf = FromSchema<{ oneOf: [{ type: "string" }, { type: "boolean" }] }>;
    expectTypeOf<OneOf>().toEqualTypeOf<string | boolean>();

    // @ts-expect-error missing boolean member
    expectTypeOf<OneOf>().toEqualTypeOf<string>();
  });

  test("allOf intersection", () => {
    type S = {
      allOf: [
        { type: "object"; properties: { a: { type: "string" } }; required: ["a"] },
        { type: "object"; properties: { b: { type: "number" } }; required: ["b"] },
      ];
    };
    type AllOf = FromSchema<S>;
    expectTypeOf<AllOf>().toEqualTypeOf<{ a: string; b: number }>();

    // @ts-expect-error missing required member b
    expectTypeOf<AllOf>().toEqualTypeOf<{ a: string }>();
  });

  test("object with required and optional properties", () => {
    type S = {
      type: "object";
      properties: { a: { type: "string" }; b: { type: "number" } };
      required: ["a"];
    };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ a: string; b?: number }>();

    // @ts-expect-error b must stay optional, not required
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ a: string; b: number }>();
  });

  test("additionalProperties: false closes the object", () => {
    type S = {
      type: "object";
      properties: { a: { type: "string" } };
      required: ["a"];
      additionalProperties: false;
    };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ a: string }>();

    const value: FromSchema<S> = { a: "hi" };
    // @ts-expect-error object is closed, no stray properties allowed
    const bad: FromSchema<S> = { a: "hi", extra: 1 };
    void value;
    void bad;
  });

  test("additionalProperties: <schema> adds an index signature", () => {
    type S = {
      type: "object";
      properties: { a: { type: "string" } };
      required: ["a"];
      additionalProperties: { type: "number" };
    };
    type R = FromSchema<S>;
    const value = null as unknown as R;
    expectTypeOf(value.a).toEqualTypeOf<string>();
    expectTypeOf(value["extra"]).toEqualTypeOf<number | undefined>();

    // @ts-expect-error additional values are number, not string
    expectTypeOf(value["extra"]).toEqualTypeOf<string | undefined>();
  });

  test("object with no properties stays open by default", () => {
    type S = { type: "object" };
    type R = FromSchema<S>;
    const value: R = { anything: 1 };
    expectTypeOf(value.anything).toEqualTypeOf<unknown>();
  });

  test("array with items", () => {
    type S = { type: "array"; items: { type: "string" } };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<string[]>();

    // @ts-expect-error number[] is wrong element type
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<number[]>();
  });

  test("array with prefixItems becomes a tuple", () => {
    type S = { type: "array"; prefixItems: [{ type: "string" }, { type: "number" }] };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<[string, number]>();

    // @ts-expect-error tuple order matters
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<[number, string]>();
  });

  test("array with items: false becomes an empty tuple", () => {
    type S = { type: "array"; items: false };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<[]>();
  });

  test("$ref resolves against #/$defs", () => {
    type Root = {
      $ref: "#/$defs/Point";
      $defs: { Point: { type: "object"; properties: { x: { type: "number" } }; required: ["x"] } };
    };
    expectTypeOf<FromSchema<Root>>().toEqualTypeOf<{ x: number }>();

    // @ts-expect-error wrong shape
    expectTypeOf<FromSchema<Root>>().toEqualTypeOf<{ x: string }>();
  });

  test("$ref resolves against #/definitions (draft-07)", () => {
    type Root = {
      $ref: "#/definitions/Point";
      definitions: {
        Point: { type: "object"; properties: { y: { type: "number" } }; required: ["y"] };
      };
    };
    expectTypeOf<FromSchema<Root>>().toEqualTypeOf<{ y: number }>();
  });

  test("recursive $ref is capped and falls back to unknown", () => {
    type Root = {
      $ref: "#/$defs/Node";
      $defs: {
        Node: {
          type: "object";
          properties: { value: { type: "number" }; next: { $ref: "#/$defs/Node" } };
          required: ["value"];
        };
      };
    };
    // Should not blow up the compiler; deep-enough levels collapse to unknown.
    type R = FromSchema<Root>;
    expectTypeOf<R["value"]>().toEqualTypeOf<number>();
  });

  test('$ref "#" recurses into the root schema', () => {
    type Root = {
      type: "object";
      properties: { name: { type: "string" }; child: { $ref: "#" } };
      required: ["name"];
    };
    type R = FromSchema<Root>;
    expectTypeOf<R["name"]>().toEqualTypeOf<string>();
    expectTypeOf<NonNullable<R["child"]>["name"]>().toEqualTypeOf<string>();
  });

  test("$ref resolves a deeper JSON Pointer, with ~0 / ~1 unescaped and tuple indices", () => {
    type Root = {
      type: "object";
      properties: {
        a: { $ref: "#/$defs/Shapes/properties/point" };
        b: { $ref: "#/$defs/a~1b~0c" };
        c: { $ref: "#/$defs/Pair/prefixItems/1" };
        d: { $ref: "#/$defs/Missing/properties/x" };
      };
      required: ["a", "b", "c", "d"];
      $defs: {
        Shapes: { type: "object"; properties: { point: { type: "number" } } };
        "a/b~c": { type: "boolean" };
        Pair: { type: "array"; prefixItems: [{ type: "string" }, { type: "integer" }] };
      };
    };
    expectTypeOf<FromSchema<Root>>().toEqualTypeOf<{
      a: number;
      b: boolean;
      c: number;
      d: unknown;
    }>();
  });

  test("$ref resolves a plain-name $anchor in $defs or definitions", () => {
    type Root = {
      type: "object";
      properties: {
        id: { $ref: "#ident" };
        legacy: { $ref: "#old" };
        missing: { $ref: "#nope" };
      };
      required: ["id", "legacy", "missing"];
      $defs: { Identifier: { $anchor: "ident"; type: "string" } };
      definitions: { Old: { $anchor: "old"; type: "integer" } };
    };
    expectTypeOf<FromSchema<Root>>().toEqualTypeOf<{
      id: string;
      legacy: number;
      missing: unknown;
    }>();
  });

  test("external and $dynamicRef references stay unknown", () => {
    type Root = {
      type: "object";
      properties: {
        ext: { $ref: "https://example.com/schema.json#/$defs/A" };
        dyn: { $dynamicRef: "#node" };
      };
      required: ["ext", "dyn"];
    };
    expectTypeOf<FromSchema<Root>>().toEqualTypeOf<{ ext: unknown; dyn: unknown }>();
  });

  test("nullable: true adds null", () => {
    type S = { anyOf: [{ type: "string" }]; nullable: true };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<string | null>();
  });

  test("default without required keeps property optional", () => {
    type S = {
      type: "object";
      properties: { count: { type: "number"; default: 3 } };
    };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ count?: number }>();
  });

  test("unknown/empty schema", () => {
    expectTypeOf<FromSchema<Record<string, never>>>().toEqualTypeOf<unknown>();
    expectTypeOf<FromSchema<unknown>>().toEqualTypeOf<unknown>();
  });

  test("properties with no type is still treated as an object (type omitted in the wild)", () => {
    type S = {
      properties: { a: { type: "string" } };
      required: ["a"];
    };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ a: string }>();

    // @ts-expect-error b doesn't exist on this schema
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ a: string; b: number }>();
  });

  test('type: ["object", "null"] maps to the object shape unioned with null', () => {
    type S = {
      type: ["object", "null"];
      properties: { a: { type: "string" } };
      required: ["a"];
    };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ a: string } | null>();

    // @ts-expect-error missing the null branch
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<{ a: string }>();
  });

  test('type: ["array", "null"] maps to the array shape unioned with null', () => {
    type S = { type: ["array", "null"]; items: { type: "string" } };
    expectTypeOf<FromSchema<S>>().toEqualTypeOf<string[] | null>();
  });
});

describe("FromOutputSchema", () => {
  test("objects with additionalProperties unspecified stay open, unlike FromSchema", () => {
    type S = {
      type: "object";
      properties: { a: { type: "string" } };
      required: ["a"];
    };
    type Out = FromOutputSchema<S>;

    // Reading an undeclared key is `unknown`, not a compile error.
    const value = null as unknown as Out;
    expectTypeOf(value["extra"]).toEqualTypeOf<unknown>();

    // The declared key still keeps its real type.
    expectTypeOf(value.a).toEqualTypeOf<string>();

    // FromSchema (input mode) stays closed: excess property is still an error.
    const closed: FromSchema<S> = { a: "hi" };
    // @ts-expect-error input mode stays closed to declared properties
    const bad: FromSchema<S> = { a: "hi", extra: 1 };
    void closed;
    void bad;
  });

  test("additionalProperties: false still closes the object in output mode", () => {
    type S = {
      type: "object";
      properties: { a: { type: "string" } };
      required: ["a"];
      additionalProperties: false;
    };
    expectTypeOf<FromOutputSchema<S>>().toEqualTypeOf<{ a: string }>();
  });

  test("patternProperties becomes an index signature next to declared properties", () => {
    type S = {
      type: "object";
      properties: { id: { type: "string" } };
      required: ["id"];
      patternProperties: { "^x-": { type: "number" }; "^meta-": { type: "boolean" } };
    };
    const value = null as unknown as FromSchema<S>;
    expectTypeOf(value.id).toEqualTypeOf<string>();
    expectTypeOf(value["x-anything"]).toEqualTypeOf<number | boolean | undefined>();

    // With no declared properties at all, the object is just the index signature.
    type Bare = { type: "object"; patternProperties: { "^[a-z]+$": { type: "string" } } };
    expectTypeOf<FromSchema<Bare>>().toEqualTypeOf<{ [k: string]: string }>();

    // `additionalProperties: false` no longer seals the object when patterns are allowed.
    type Sealed = Bare & { additionalProperties: false };
    expectTypeOf<FromSchema<Sealed>>().toEqualTypeOf<{ [k: string]: string }>();
  });

  test("if / then / else unions the base with each branch applied", () => {
    type S = {
      type: "object";
      properties: {
        kind: { enum: ["file", "url"] };
        path: { type: "string" };
        url: { type: "string" };
      };
      required: ["kind"];
      if: { properties: { kind: { const: "file" } } };
      then: { required: ["path"] };
      else: { required: ["url"]; properties: { headers: { type: "object" } } };
    };
    type T = FromSchema<S>;
    const asFile: T = { kind: "file", path: "a" };
    const asUrl: T = { kind: "url", url: "https://x", headers: { a: 1 } };
    // @ts-expect-error neither branch's required property is present
    const neither: T = { kind: "file" };
    void asFile;
    void asUrl;
    void neither;

    // Only `then`: the `else` side is the base unchanged.
    type ThenOnly = {
      type: "object";
      properties: { a: { type: "string" }; b: { type: "number" } };
      if: { properties: { a: { const: "x" } } };
      then: { required: ["b"] };
    };
    expectTypeOf<FromSchema<ThenOnly>>().toEqualTypeOf<
      { a?: string; b: number } | { a?: string; b?: number }
    >();
  });
});
