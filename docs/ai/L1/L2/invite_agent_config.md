> **When to Read This:** Load this document when changing the OpenAI GPT Live agent, its delegation or MCP settings, its greeting, credentials, or session options.

# Invite Agent Config

The route `app/api/invite-agent/route.ts` receives `{ requester_id, channel_name }`, checks RTC limits, and starts an ephemeral v3 session for that RTC user. The agent is built in `lib/rtc-agent.ts`:

```ts
// The v3 SDK uses the global host, https://agents.api.agora.io, by default.
const client = new AgoraClient({
  appId: requireEnv('NEXT_PUBLIC_AGORA_APP_ID'),
  appCertificate: requireEnv('NEXT_AGORA_APP_CERTIFICATE'),
});

const agent = new Agent({
  client,
  greeting: process.env.NEXT_AGENT_GREETING ?? TRIP_GREETING,
  instructions: process.env.AGENT_INSTRUCTIONS ?? TRIP_PROMPT,
  messages: priorMessages,
}).withMllm(new OpenAIGPTLive({
  apiKey: requireEnv('NEXT_OPENAI_API_KEY'),
  model: 'gpt-live-1',
  voice: 'cedar',
  delegation: 'responses',
  responsesModel, // NEXT_RESPONSES_MODEL, default gpt-6-astra
  outputBufferMs: -1,
  toolEnabled: Boolean(mcpEndpoint),
  ...(mcpEndpoint
    ? {
        mcpServers: [
          {
            name: 'tripPlanner',
            endpoint: mcpEndpoint,
            transport: 'streamable_http',
            timeout_ms: 30000,
          },
        ],
      }
    : {}),
  params: { responses_params: { instructions: backendInstructions } },
}));

const session = agent.createSession({
  channel: channel_name,
  agentUid: String(DEFAULT_AGENT_UID),
  remoteUids: [requester_id],
  idleTimeout: 30,
  maxDuration: 3600,
  audioScenario: 'chorus',
});
```

`OpenAIGPTLive` emits `agent.pipeline.mllm` with `vendor: "openai_gpt_live"`, `model: "gpt-live-1"`, `url: "wss://api.openai.com/v1/live/sessions"`, and a BYOK `credential`. Its `params` carry `voice`, `delegation: "responses"`, `responses_model`, `output_buffer_ms: -1`, `tool_enabled`, and `responses_params.instructions`; the MCP server goes in `mcp_servers`. Instructions, the greeting, and prior turns are agent-level v3 fields. GPT Live owns turn detection, so the agent sets no `turnDetection`. Do not add `.withStt()`, `.withLlm()`, or `.withTts()` to this demo.

`agora-agents@3.0.0` validates MCP server names as letters and digits only, so the agent names the server `tripPlanner`. A hyphenated name such as `trip-planner` fails in the SDK with `UnsupportedFieldError` before any request. The MCP server in `mcp-server/server.py` keeps its own name; the two need not match.

`session.start()` returns the session ID, which the route returns as `agent_id`. The stop route calls `client.sessions.stop({ agentSessionId })` with that ID. It keeps no in-memory state, so any server instance can stop any session. A 404 `TaskNotFound` or 409 `TaskNotRunning`/`TaskConflict` means the session is already stopped and returns `state: "already-stopping"`; other errors return 500.

Limits: `channel_name` may be at most 64 bytes and `requester_id` at most 2147483647; larger values return 400 before any request. `V3ValidationError` from the SDK also returns 400.

Required server environment:

```bash
NEXT_PUBLIC_AGORA_APP_ID=...
NEXT_AGORA_APP_CERTIFICATE=...
NEXT_OPENAI_API_KEY=...
```

`NEXT_AGENT_GREETING`, `AGENT_INSTRUCTIONS`, `AGENT_BACKEND_INSTRUCTIONS`, `NEXT_RESPONSES_MODEL`, and `NEXT_MCP_ENDPOINT` are optional. `instructions` is persistent system guidance; `greeting` is only the first spoken turn. Session UIDs stay strings on the wire and `remoteUids` stays an array. RTM carries transcripts and agent state; v3 sessions do not send agent metrics or error events over RTM.

Verify changes with `pnpm run typecheck`, `pnpm run verify:api`, and `pnpm run build`.

## Seed prior conversation

Set `AGENT_PRIOR_MESSAGES` in `.env.local` to a JSON array of prior user and assistant text messages, in chronological order:

```dotenv
AGENT_PRIOR_MESSAGES='[{"role":"user","content":"I am planning a trip to Kyoto."},{"role":"assistant","content":"How many days will you be staying?"},{"role":"user","content":"Three days. I enjoy gardens and local food."}]'
```

The invite route sends these as `agent.messages`, separately from `AGENT_INSTRUCTIONS`, which supplies `agent.instructions`. Unset, blank, or `[]` means no prior conversation. Invalid JSON or entries without a user/assistant role and string content fail locally before starting an agent. This demo keeps system guidance in the prompt; the SDK's broader messages surface is unchanged.

Restart the demo after editing `.env.local`. Start a session and ask “What city was I planning to visit?” to try the seeded context. These turns seed model context; they are not added to the browser's live transcript. This static demo history is shared by every new session; a real application should load the authenticated user's own history server-side. Debug request logging includes the supplied message content.
