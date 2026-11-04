/**
 * Fresh Read Extension
 *
 * Provides a `read_fresh` tool that reads a file in a fresh context
 * (no conversation history) and answers a specific question about it.
 * This avoids polluting the main context with large file contents.
 *
 * The tool makes a fresh LLM call with:
 *   - A minimal system prompt (extractor, not coder)
 *   - The file content
 *   - The specific question
 *
 * Returns only the concise answer, keeping the main context clean.
 *
 * Place in .pi/extensions/ for auto-discovery.
 */

import { Type } from "@earendil-works/pi-ai";
import { uuidv7 } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const EXTRACTOR_SYSTEM_PROMPT = `You are a document reader. You are given a document and a question.
Answer the question concisely, using only information from the document.
Do not add filler, preamble, or commentary. No markdown formatting unless the answer requires code.
If the question cannot be answered from the document, say so in one sentence.
Output only the answer.`;

export default function (pi: ExtensionAPI) {
  const cwd = process.cwd();

  pi.registerTool(
    defineTool({
      name: "read_fresh",
      label: "Fresh Read",
      description: `Read a file in a fresh context (no conversation history) and get a concise answer to a specific question about it. Use this instead of \`read\` when you need specific information from a large file and want to avoid filling the context with the full file content. The answer is based solely on the file content, not the conversation.`,
      parameters: Type.Object({
        path: Type.String({
          description: "Path to the file to read (relative to project root or absolute)",
        }),
        question: Type.String({
          description:
            "The specific question to answer about the file content. Be precise — the answer will be returned without the full file content.",
        }),
      }),

      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const filePath = resolve(cwd, params.path);

        // Read the file
        let fileContent: string;
        try {
          fileContent = readFileSync(filePath, "utf-8");
        } catch (err: any) {
          return {
            content: [{ type: "text", text: `Error reading file: ${err.message}` }],
            isError: true,
          };
        }

        // Truncate very large files for the extractor
        if (fileContent.length > 200000) {
          fileContent = fileContent.slice(0, 200000) + "\n... [truncated]";
        }

        // Make a fresh LLM call with minimal context
        const model = ctx.model;
        if (!model) {
          return {
            content: [{ type: "text", text: "No model available for fresh read." }],
            isError: true,
          };
        }

        try {
          const response = await ctx.modelRegistry.complete(
            model,
            {
              systemPrompt: EXTRACTOR_SYSTEM_PROMPT,
              messages: [
                {
                  role: "user",
                  content: [
                    {
                      type: "text",
                      text: `<document>\n${fileContent}\n</document>\n\nQuestion: ${params.question}`,
                    },
                  ],
                  timestamp: Date.now(),
                },
              ],
            },
            {
              maxTokens: 2048,
              signal: ctx.signal,
              cacheRetention: "none",
              sessionId: uuidv7(),
            },
          );

          const answer = response.content
            .filter((c): c is { type: "text"; text: string } => c.type === "text")
            .map((c) => c.text)
            .join("\n");

          if (response.stopReason === "aborted") {
            return {
              content: [{ type: "text", text: "Fresh read was cancelled." }],
              isError: true,
            };
          }

          return {
            content: [
              {
                type: "text",
                text: `[read_fresh: ${params.path}]\nQ: ${params.question}\nA: ${answer}`,
              },
            ],
            details: { path: params.path, question: params.question },
          };
        } catch (err: any) {
          return {
            content: [{ type: "text", text: `Error during fresh read: ${err.message}` }],
            isError: true,
          };
        }
      },
    }),
  );
}
