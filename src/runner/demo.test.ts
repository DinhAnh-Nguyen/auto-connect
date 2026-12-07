import { describe, expect, it } from "vitest";
import { parseResolveOutput } from "../resolve/index.js";
import { createDemoRunner } from "./demo.js";

describe("demo runner", () => {
  it("returns one confident made-up candidate on example.com and connects", async () => {
    const runner = createDemoRunner(0);
    const res = await runner.resolve({ query: "connect me with Kevin Tran from SAIT", note: null });
    if (!res.ok) throw new Error("resolve failed");
    const [c] = parseResolveOutput(res.value).candidates;
    expect(c).toMatchObject({ name: "Kevin Tran", linkedinUrl: "https://example.com/in/kevin-tran" });
    expect(await runner.act({ linkedinUrl: "x", note: null })).toEqual({ ok: true, value: "connected" });
  });
});

describe("demo draft", () => {
  it("follows a 'just say' instruction word for word", async () => {
    const res = await createDemoRunner(0).draftNote({ query: "q", name: "Jane Doe", title: null, instruction: "Instead, just say Hi Jane!" });
    expect(res).toEqual({ ok: true, value: "Hi Jane!" });
  });
});
