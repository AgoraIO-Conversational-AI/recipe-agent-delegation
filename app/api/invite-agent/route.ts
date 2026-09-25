import { NextRequest, NextResponse } from 'next/server';
import {
  AgoraClient,
  Agent,
  Area,
  ExpiresIn,
  OpenAIGPTLive,
} from 'agora-agents';
import { ClientStartRequest, AgentResponse } from '@/types/conversation';
import { TRIP_GREETING, TRIP_PROMPT, TRIP_BACKEND } from '@/lib/trip';
import { DEFAULT_AGENT_UID } from '@/lib/agora';
import { storeAgentSession } from '@/lib/agent-sessions';

// First thing the agent says when a user joins the channel.
const GREETING =
  process.env.NEXT_AGENT_GREETING ??
  TRIP_GREETING;
const INSTRUCTIONS =
  process.env.AGENT_INSTRUCTIONS ??
  TRIP_PROMPT;

// agentUid identifies the AI in the RTC channel and shares its default with the client.
// Delegated reasoning + MCP tools. The MCP server (trip-planner: get_forecast
// + save_trip) is reached over its public URL so the cloud agent can call it.
const RESPONSES_MODEL = process.env.NEXT_RESPONSES_MODEL ?? 'gpt-6-astra';
// Public URL of the trip-planner MCP server. Optional: set it to enable the
// tools (get_forecast + save_trip). The cloud agent must be able to reach it,
// so it has to be a public URL, not localhost.
const MCP_ENDPOINT = process.env.NEXT_MCP_ENDPOINT?.trim();
const BACKEND_INSTRUCTIONS = process.env.AGENT_BACKEND_INSTRUCTIONS ?? TRIP_BACKEND;

const agentUid = String(DEFAULT_AGENT_UID);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

// Prior turns are separate from the persistent system prompt.
function readPriorMessages(): { role: 'user' | 'assistant'; content: string }[] {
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

export async function POST(request: NextRequest) {
  try {
    // --- 1. Parse request ---

    const body: ClientStartRequest = await request.json();
    const { requester_id, channel_name } = body;

    // Validate required env vars on first request so misconfiguration surfaces
    // with a clear error message rather than a silent failure.
    const appId = requireEnv('NEXT_PUBLIC_AGORA_APP_ID');
    const appCertificate = requireEnv('NEXT_AGORA_APP_CERTIFICATE');

    if (!channel_name || !requester_id) {
      return NextResponse.json(
        { error: 'channel_name and requester_id are required' },
        { status: 400 },
      );
    }

    const priorMessages = readPriorMessages();

    // --- 2. Build and start the agent ---

    // area: change to Area.EU or Area.AP for European or Asia-Pacific deployments.
    const client = new AgoraClient({
      area: Area.US,
      appId,
      appCertificate,
    });

    // OpenAI GPT Live handles audio end-to-end; there is no ASR/LLM/TTS cascade.
    const agent = new Agent({
      client,
      // RTM is required for transcript events in the browser client.
      advancedFeatures: { enable_rtm: true, enable_tools: Boolean(MCP_ENDPOINT) },
      // Required for browser RTM events:
      // - data_channel: 'rtm' enables RTM delivery path for state/metrics/errors
      // - enable_error_message emits AGENT_ERROR payloads
      // - enable_metrics emits AGENT_METRICS latency payloads
      parameters: {
        // web client → ultra-low-latency chorus profile
        audio_scenario: 'chorus',
        data_channel: 'rtm',
        enable_error_message: true,
        enable_metrics: true,
      },
    })
      .withMllm(
        new OpenAIGPTLive({
          apiKey: requireEnv('NEXT_OPENAI_API_KEY'),
          greeting: GREETING,
          model: 'gpt-live-1',
          voice: 'cedar',
          prompt: INSTRUCTIONS,
          messages: priorMessages,
          // Delegate reasoning + tool use to a Responses model.
          delegation: 'responses',
          responsesModel: RESPONSES_MODEL,
          // Lowest first-audio latency (no avatar in the SDK MLLM path).
          outputBufferMs: -1,
          // Tools served over MCP by the trip-planner server (only when configured).
          ...(MCP_ENDPOINT
            ? {
                mcpServers: [
                  {
                    name: 'trip-planner',
                    endpoint: MCP_ENDPOINT,
                    transport: 'streamable_http',
                    timeout_ms: 30000,
                  },
                ],
              }
            : {}),
          // Backend model's own instructions (passthrough to delegation.responses).
          params: { responses_params: { instructions: BACKEND_INSTRUCTIONS } },
        }),
      );

    // The delegate only sees the MCP tools when tools are enabled.
    const readyAgent = MCP_ENDPOINT ? agent.withTools(true) : agent;

    // remoteUids restricts the agent to only process audio from this user
    const session = readyAgent.createSession({
      channel: channel_name,
      agentUid,
      remoteUids: [requester_id],
      idleTimeout: 30,
      expiresIn: ExpiresIn.hours(1),
      debug: true, // enable debug to show restful API calls in the console
    });

    const agentId = await session.start();
    storeAgentSession(agentId, session);

    return NextResponse.json({
      agent_id: agentId,
      create_ts: Math.floor(Date.now() / 1000),
      state: 'RUNNING',
    } as AgentResponse);
  } catch (error) {
    console.error('Error starting conversation:', error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'Failed to start conversation',
      },
      { status: 500 },
    );
  }
}
