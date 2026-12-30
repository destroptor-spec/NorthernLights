// One question to the AI with tools it may ask Norsona to run (#324), for
// every feature: a cap on lookups, a deadline, the last round asking for the
// answer, and a plain question again when the server or model takes no tools.
import { AiError } from './errors';
import type { AiMessage, AiProvider, AiToolSpec } from './types';
import type { AiTool, AiToolContext } from './tools';

export interface ToolConversation {
  provider: AiProvider;
  /** The opening messages for the tools offered (empty when none or refused). */
  opening: (offered: readonly AiTool[]) => AiMessage[];
  tools: readonly AiTool[];
  maxLookups: number;
  maxRounds: number;
  /** Epoch ms: no request starts after it. */
  deadline: number;
  signal?: AbortSignal;
  /** For log lines: "[ReviewAnalysis]". */
  logTag: string;
  /** Handed to every tool. */
  context?: AiToolContext;
}

export interface ToolConversationResult {
  text: string | null;
  lookups: number;
  /** The tools were offered and taken (false when none, or the server refused them). */
  usedTools: boolean;
}

/** A lookup the answer needs couldn't be made (its service is busy or down); `message` is for the person. */
export class ToolUnavailableError extends Error {
  constructor(message: string, public readonly tool: string) {
    super(message);
    this.name = 'ToolUnavailableError';
  }
}

const spec = (tool: AiTool): AiToolSpec => ({ name: tool.name, description: tool.description, parameters: tool.parameters });
const refusedTools = (error: unknown) => error instanceof AiError && error.code === 'unsupported' && error.capability === 'tools';

async function runTool(
  tools: readonly AiTool[], name: string, rawArgs: string, logTag: string, signal?: AbortSignal, context?: AiToolContext,
): Promise<{ result: unknown }> {
  const tool = tools.find(candidate => candidate.name === name);
  if (!tool) return { result: { error: `No tool named ${name}` } };
  let args: Record<string, unknown> = {};
  try {
    const parsed = rawArgs ? JSON.parse(rawArgs) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
  } catch {
    return { result: { error: 'The arguments were not valid JSON' } };
  }
  try {
    const result = await tool.run(args, signal, context);
    console.log(`${logTag} lookup ${name} ${JSON.stringify(args).slice(0, 200)}`);
    return { result };
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn(`${logTag} lookup ${name} failed:`, (error as Error).message);
    const failure = tool.describeFailure?.(error) ?? { message: 'The lookup failed; answer from what you have.' };
    if (failure.unavailable) throw new ToolUnavailableError(failure.unavailable, name);
    return { result: { error: failure.message } };
  }
}

/**
 * Asks until the AI answers in text. Throws AiError: 'cancelled', 'timeout'
 * past the deadline, or what the provider said; ToolUnavailableError when a
 * lookup's service can't be asked.
 */
export async function runToolConversation(conversation: ToolConversation): Promise<ToolConversationResult> {
  const { provider, maxLookups, maxRounds, deadline, signal, logTag } = conversation;
  let offered = [...conversation.tools];
  let messages = conversation.opening(offered);
  let lookups = 0;

  for (let round = 0; round < maxRounds; round += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new AiError('timeout', 'The AI took too long to answer');
    const lastRound = round === maxRounds - 1 || lookups >= maxLookups;
    let message;
    try {
      message = await provider.chat({
        messages,
        ...(offered.length > 0 ? { tools: offered.map(spec), toolChoice: lastRound ? 'none' as const : 'auto' as const } : {}),
        signal,
        timeoutMs: remaining,
        maxRetries: 0,
      });
    } catch (error) {
      if (offered.length > 0 && round === 0 && refusedTools(error)) {
        // This server or model takes no tools: the question alone, as before.
        console.warn(`${logTag} the AI took no tools, asking without them:`, (error as Error).message);
        offered = [];
        messages = conversation.opening(offered);
        round = -1;
        continue;
      }
      throw error;
    }
    if (message.toolCalls.length === 0 || offered.length === 0) {
      return { text: message.text, lookups, usedTools: offered.length > 0 };
    }
    messages = [...messages, { role: 'assistant', content: message.text, toolCalls: message.toolCalls }];
    for (const call of message.toolCalls) {
      let result: unknown = { error: 'No lookups left: answer now with what you have.' };
      if (lookups < maxLookups) {
        result = (await runTool(offered, call.name, call.arguments, logTag, signal, conversation.context)).result;
      }
      lookups += 1;
      messages = [...messages, { role: 'tool', toolCallId: call.id, content: JSON.stringify(result).slice(0, 8000) }];
    }
  }
  return { text: null, lookups, usedTools: offered.length > 0 };
}
