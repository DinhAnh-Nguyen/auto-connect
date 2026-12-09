/**
 * The tool registry (ADR-0018, A1). Every tool the agent can call is a small, typed function here.
 * Claude sees a name, a description and an input schema; our code owns everything else.
 *
 * The most important field is `effect`, the side-effect class (agent-plan 4.2). It works like HTTP's safe
 * and unsafe methods: a turn's grant lists which classes it may use, and the bridge refuses the rest.
 */
import { z } from "zod";
import type { ToolCallResult, ToolInfo } from "../agent/mcp-server.js";
import type { Lang } from "../store/store.js";
import type { ToolHost, TurnGrant } from "./bridge.js";

/**
 * - `read_local`: reads the owner's own data. Free, private, unlimited.
 * - `write_local`: changes the owner's own data, reversibly (A7 adds undo).
 * - `read_external`: costs money, time or account risk, so it is budgeted.
 * - `propose_external`: never acts. It records a proposal for policy and the owner's tap.
 */
export type Effect = "read_local" | "write_local" | "read_external" | "propose_external";
export const EFFECTS: readonly Effect[] = ["read_local", "write_local", "read_external", "propose_external"];

/** What a tool knows about the turn calling it. Never holds a secret Claude could be tricked into echoing. */
export interface ToolContext {
  turnId: number;
  lang: Lang;
  now: Date;
  /** The owner's own words in this turn and the recent conversation: links and emails in a draft must come from here. */
  ownerText: string;
}

export interface Tool<S extends z.ZodType = z.ZodType> {
  /** snake_case, ≤ 64 chars; becomes mcp__ac__<name> for Claude. */
  name: string;
  description: string;
  effect: Effect;
  input: S;
  /** Returns text for Claude (usually JSON). Throw ToolError for a message Claude should read. */
  run(input: z.output<S>, ctx: ToolContext): Promise<string> | string;
}

/** A refusal or problem Claude should see and work around ("no such person", "denied: cap reached"). */
export class ToolError extends Error {
  override name = "ToolError";
}

/** Keeps each tool's input type while storing them side by side (TypeScript can't hold a list of different generics). */
export function defineTool<S extends z.ZodType>(tool: Tool<S>): Tool {
  return tool;
}

export interface Registry {
  readonly tools: readonly Tool[];
  get(name: string): Tool | undefined;
  /** Names of the tools whose effect is in `effects`. */
  namesFor(effects: readonly Effect[]): string[];
  /** The MCP tools/list entries for these names. */
  infos(names: Iterable<string>): ToolInfo[];
  /** Validates the input and runs the tool. Never throws: every failure becomes an error result. */
  run(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolCallResult>;
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** JSON Schema for Claude, without the $schema header (MCP wants a plain object schema). */
export function inputSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function createRegistry(tools: readonly Tool[], log: (line: string) => void = console.error): Registry {
  const byName = new Map<string, Tool>();
  for (const t of tools) {
    if (!NAME.test(t.name)) throw new Error(`bad tool name: ${t.name}`);
    if (byName.has(t.name)) throw new Error(`duplicate tool: ${t.name}`);
    byName.set(t.name, t);
  }
  return {
    tools,
    get: (name) => byName.get(name),
    namesFor: (effects) => tools.filter((t) => effects.includes(t.effect)).map((t) => t.name),
    infos(names) {
      const out: ToolInfo[] = [];
      for (const n of names) {
        const t = byName.get(n);
        if (t) out.push({ name: t.name, description: t.description, inputSchema: inputSchemaOf(t.input) });
      }
      return out;
    },
    async run(name, rawInput, ctx) {
      const tool = byName.get(name);
      if (!tool) return { text: `Unknown tool ${name}.`, isError: true };
      // Parse, don't validate: past this line the input has the tool's exact type.
      const parsed = tool.input.safeParse(rawInput);
      if (!parsed.success) {
        const why = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
        return { text: `Invalid input for ${name}: ${why}`, isError: true };
      }
      try {
        return { text: await tool.run(parsed.data, ctx), isError: false };
      } catch (e) {
        if (e instanceof ToolError) return { text: e.message, isError: true };
        log(`tool ${name} failed in turn ${String(ctx.turnId)}: ${e instanceof Error ? e.message : String(e)}`);
        return { text: `${name} failed. Carry on without it.`, isError: true };
      }
    },
  };
}

/** Plugs the registry into the bridge. `ctxFor` turns a grant into the turn's context (language, clock). */
export function registryHost(registry: Registry, ctxFor: (grant: TurnGrant) => ToolContext): ToolHost {
  return {
    list: (grant) => registry.infos(grant.allowed),
    call: (grant, name, args) => registry.run(name, args, ctxFor(grant)),
  };
}
