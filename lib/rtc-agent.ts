import { AgoraClient, Agent, OpenAIGPTLive } from 'agora-agents';
import { TRIP_BACKEND, TRIP_GREETING, TRIP_PROMPT } from '@/lib/trip';

export type PriorMessage = { role: 'user' | 'assistant'; content: string };

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

// Area is optional. The v3 SDK defaults to the global host, https://agents.api.agora.io.
export function createClient() {
  return new AgoraClient({
    appId: requireEnv('NEXT_PUBLIC_AGORA_APP_ID'),
    appCertificate: requireEnv('NEXT_AGORA_APP_CERTIFICATE'),
  });
}

// Prior turns are separate from the persistent instructions.
export function readPriorMessages(): PriorMessage[] {
  const raw = process.env.AGENT_PRIOR_MESSAGES;
  if (!raw?.trim()) return [];

  const errorMessage =
    'AGENT_PRIOR_MESSAGES must be a JSON array of user/assistant messages with string content';
  let messages: unknown;
  try {
    messages = JSON.parse(raw);
  } catch {
    throw new Error(errorMessage);
  }
  if (!Array.isArray(messages)) throw new Error(errorMessage);
  return messages.map((message) => {
    if (
      !message ||
      (message.role !== 'user' && message.role !== 'assistant') ||
      typeof message.content !== 'string'
    ) {
      throw new Error(errorMessage);
    }
    return { role: message.role, content: message.content };
  });
}

// OpenAI GPT Live handles audio end-to-end; there is no STT/LLM/TTS cascade.
// It delegates reasoning and MCP tool calls to a Responses model
// (default gpt-6-astra). GPT Live owns turn detection, so the agent sets none.
export function buildAgent(client: AgoraClient, priorMessages: PriorMessage[]) {
  const responsesModel = process.env.NEXT_RESPONSES_MODEL ?? 'gpt-6-astra';
  // Public URL of the trip-planner MCP server. Optional: set it to enable the
  // tools (get_forecast + save_trip). The cloud agent must be able to reach it,
  // so it has to be a public URL, not localhost.
  const mcpEndpoint = process.env.NEXT_MCP_ENDPOINT?.trim();
  // The delegate's own instructions (passthrough to delegation.responses).
  const backendInstructions =
    process.env.AGENT_BACKEND_INSTRUCTIONS ?? TRIP_BACKEND;

  return new Agent({
    client,
    // First thing the agent says when a user joins the channel.
    greeting: process.env.NEXT_AGENT_GREETING ?? TRIP_GREETING,
    instructions: process.env.AGENT_INSTRUCTIONS ?? TRIP_PROMPT,
    messages: priorMessages,
  }).withMllm(
    new OpenAIGPTLive({
      apiKey: requireEnv('NEXT_OPENAI_API_KEY'),
      model: 'gpt-live-1',
      voice: 'cedar',
      // Delegate reasoning + tool use to a Responses model.
      delegation: 'responses',
      responsesModel,
      // Lowest first-audio latency (no avatar in this recipe).
      outputBufferMs: -1,
      // The delegate only sees the MCP tools when tools are enabled.
      toolEnabled: Boolean(mcpEndpoint),
      ...(mcpEndpoint
        ? {
            mcpServers: [
              {
                // agora-agents 3.0.0 accepts only letters and digits in an
                // MCP server name, so use tripPlanner here. The MCP server in
                // mcp-server/server.py keeps its own name; the two need not match.
                name: 'tripPlanner',
                endpoint: mcpEndpoint,
                transport: 'streamable_http',
                timeout_ms: 30000,
              },
            ],
          }
        : {}),
      params: { responses_params: { instructions: backendInstructions } },
    }),
  );
}
