// WI-20: librarian client extension (spec §8).
//
// Registers the memory_ask / memory_update tools, injects the static
// prompt block into sections.memory, and registers `/memory resend`
// (WI-22 — WI-24 extends this same command with init/status). All runtime
// logic lives in ./lib.ts (pure node) so tests can exercise it without pi
// packages; this file uses type-only imports from @earendil-works (erased by
// tsx, never resolved at runtime — no node_modules exists up the tree from
// v1/, see F-037).
//
// Tool `parameters` are plain JSON-schema objects: pi validates args with
// ajv against the schema at runtime (not TypeBox), so no TypeBox runtime is
// needed. Casts below satisfy the ToolDefinition<TSchema> type constraint.

import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { loadConfig } from "../config.ts";
import { formatResend, memoryAsk, memoryInit, memoryStatus, memoryUpdate, readProjectId, resendOutbox, STATIC_PROMPT_BLOCK, WRITE_TRIGGER_RE, WRITE_TRIGGER_TEXT } from "./lib.js";

export default function (pi: {
  registerTool: (def: ToolDefinition<never>) => void;
  on: ((
    event: "session_start",
    cb: (event: { reason?: string }, ctx: { cwd: string }) => void,
  ) => void) &
  ((
    event: "before_agent_start",
    cb: (
      event: {
        systemPromptOptions: { sections: Record<string, string | undefined> };
        messageType?: string;
        prompt?: string;
      },
      ctx: { cwd: string },
    ) => void,
  ) => void);
  registerCommand: (
    name: string,
    options: {
      description?: string;
      handler: (
        args: string,
        ctx: { cwd: string; ui: { notify: (text: string, kind?: string) => void } },
      ) => Promise<void> | void;
    },
  ) => void;
}) {
  const config = loadConfig();
  const socketPath = config.socketPath;

  const askParams = {
    type: "object",
    properties: {
      question: {
        type: "string",
        description: "The question to ask about past decisions, findings, or preferences.",
      },
      context: {
        type: "string",
        description: "Optional extra context for the question (what you are doing and why).",
      },
    },
    required: ["question"],
  } as unknown as ToolDefinition<never>["parameters"];

  const updateParams = {
    type: "object",
    properties: {
      content: {
        type: "string",
        description: "The durable memory to record (a finding, decision, preference, or fact).",
      },
      why: {
        type: "string",
        description: "One-line reason this is worth remembering.",
      },
      provenance: {
        type: "string",
        enum: ["user", "inferred"],
        description: '"user" if the user said it, else "inferred".',
      },
    },
    required: ["content", "why", "provenance"],
  } as unknown as ToolDefinition<never>["parameters"];

  // Tools are registered only for projects with a memory id (session_start,
  // or right after a successful `/memory init`), so uninitialized projects
  // never see tools that their prompt does not explain.
  let toolsRegistered = false;
  const registerMemoryTools = () => {
  if (toolsRegistered) return;
  toolsRegistered = true;

  pi.registerTool({
    name: "memory_ask",
    label: "Memory Ask",
    description: "Ask the project memory store a question. Returns the librarian's answer drawn from the store.",
    parameters: askParams,
    async execute(
      _toolCallId: string,
      params: { question: string; context?: string },
      _signal?: AbortSignal,
      _onUpdate?: unknown,
      ctx?: { cwd?: string },
    ): Promise<AgentToolResult> {
      const result = await memoryAsk(socketPath, ctx?.cwd ?? process.cwd(), params.question, params.context, config.model);
      return result as AgentToolResult;
    },
  });

  pi.registerTool({
    name: "memory_update",
    label: "Memory Update",
    description: "Record a durable memory in the project store. The librarian decides where it goes.",
    parameters: updateParams,
    async execute(
      _toolCallId: string,
      params: { content: string; why: string; provenance: string },
      _signal?: AbortSignal,
      _onUpdate?: unknown,
      ctx?: { cwd?: string },
    ): Promise<AgentToolResult> {
      const result = await memoryUpdate(socketPath, ctx?.cwd ?? process.cwd(), params.content, params.why, params.provenance, config.model);
      return result as AgentToolResult;
    },
  });
  };

  pi.on("session_start", (_event, ctx) => {
    if (readProjectId(ctx.cwd)) registerMemoryTools();
  });

  // `/memory` command (WI-22/WI-24, spec §8 [D]): no args = status,
  // `init`, `resend`. Do NOT register a second command "memory" (F-043).
  pi.registerCommand("memory", {
    description: "Memory commands: `/memory` (status), `/memory init`, `/memory resend`.",
    handler: async (args, ctx) => {
      const sub = (args ?? "").trim();
      if (sub === "init") {
        const init = await memoryInit(socketPath, ctx.cwd, config.model);
        if (init.ok) registerMemoryTools();
        ctx.ui.notify(init.text, "info");
        return;
      }
      if (sub === "resend") {
        ctx.ui.notify(formatResend(await resendOutbox(socketPath, ctx.cwd)), "info");
        return;
      }
      if (sub === "") {
        const res = await memoryStatus(socketPath, ctx.cwd, config.model);
        ctx.ui.notify(res.content[0].text, "info");
        return;
      }
      ctx.ui.notify("unknown /memory subcommand (available: no args = status, init, resend)", "info");
    },
  });

  // Static block only when the project has a memory id (spec §8: no index;
  // the disabled state is WI-24). Write-trigger reminder (spec §8 [A]): own
  // section so sections.memory stays stable; gated on the same projectId.
  pi.on("before_agent_start", (event, ctx) => {
    const sections = event.systemPromptOptions.sections;
    if (!readProjectId(ctx.cwd)) {
      delete sections.memory;
      delete sections.memory_write_hint;
      return;
    }
    sections.memory = STATIC_PROMPT_BLOCK;
    if (event.messageType === "user" && WRITE_TRIGGER_RE.test(event.prompt ?? "")) {
      sections.memory_write_hint = WRITE_TRIGGER_TEXT;
    } else {
      delete sections.memory_write_hint;
    }
  });
}
