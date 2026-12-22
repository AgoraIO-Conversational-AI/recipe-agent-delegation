import { RtcTokenBuilder } from 'agora-token';
import { NextRequest } from 'next/server';
import { TRIP_BACKEND, TRIP_GREETING, TRIP_PROMPT } from '../lib/trip';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function getJson(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

const APP_ID = '0123456789abcdef0123456789abcdef';
process.env.NEXT_PUBLIC_AGORA_APP_ID = APP_ID;
process.env.NEXT_AGORA_APP_CERTIFICATE = 'fedcba9876543210fedcba9876543210';
process.env.NEXT_OPENAI_API_KEY = 'test-openai-api-key';
delete process.env.NEXT_RESPONSES_MODEL;
delete process.env.AGENT_INSTRUCTIONS;
delete process.env.AGENT_BACKEND_INSTRUCTIONS;
delete process.env.NEXT_AGENT_GREETING;
// Check the SDK's default host, not one set in the shell.
delete process.env.AGORA_AGENTS_V3_BASE_URL;

const V3_HOST = 'https://agents.api.agora.io';
const SESSIONS_PATH = `/v1/projects/${APP_ID}/sessions`;

// Every check runs offline. Any request that escapes a mocked transport is
// counted here and fails the run.
let unexpectedNetworkCalls = 0;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  unexpectedNetworkCalls++;
  throw new Error(`Unexpected network call: ${String(input)}`);
}) as typeof fetch;

type CapturedRequest = {
  method: string;
  origin: string;
  path: string;
  authorization: string | null;
  body: Record<string, unknown> | null;
};

// Intercepts the SDK transport so the real v3 request serialization is checked
// offline. `respond` returns the mocked Agora response for each request.
async function withV3Transport<T>(
  respond: (request: CapturedRequest) => Response,
  run: (requests: CapturedRequest[]) => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  const requests: CapturedRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const request: CapturedRequest = {
      method: init?.method ?? 'GET',
      origin: url.origin,
      path: decodeURIComponent(url.pathname),
      authorization: new Headers(init?.headers).get('Authorization'),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    requests.push(request);
    return respond(request);
  }) as typeof fetch;
  try {
    return await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function verifyGenerateAgoraTokenRoute() {
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const originalBuildTokenWithRtm = RtcTokenBuilder.buildTokenWithRtm;
  let tokenBuilderArgs: unknown[] | null = null;

  RtcTokenBuilder.buildTokenWithRtm = ((...args: unknown[]) => {
    tokenBuilderArgs = args;
    return 'mock-rtc-rtm-token';
  }) as typeof RtcTokenBuilder.buildTokenWithRtm;

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/generate-agora-token?uid=4321&channel=test-channel',
    );
    const response = await generateAgoraToken(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'GET /api/generate-agora-token should return 200',
    );
    assert(
      body.token === 'mock-rtc-rtm-token',
      'GET /api/generate-agora-token should return the built token',
    );
    assert(
      body.uid === '4321',
      'GET /api/generate-agora-token should preserve the requested uid',
    );
    assert(
      body.channel === 'test-channel',
      'GET /api/generate-agora-token should preserve the requested channel',
    );

    assert(
      Array.isArray(tokenBuilderArgs),
      'GET /api/generate-agora-token should call buildTokenWithRtm',
    );
    assert(
      tokenBuilderArgs?.[2] === 'test-channel',
      'buildTokenWithRtm should use the requested channel',
    );
    assert(
      tokenBuilderArgs?.[3] === '4321',
      'buildTokenWithRtm should receive the requested uid as account string',
    );
  } finally {
    RtcTokenBuilder.buildTokenWithRtm = originalBuildTokenWithRtm;
  }
}

async function verifyGenerateAgoraTokenReplacesZeroUid() {
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const originalBuildTokenWithRtm = RtcTokenBuilder.buildTokenWithRtm;
  let tokenBuilderArgs: unknown[] | null = null;

  RtcTokenBuilder.buildTokenWithRtm = ((...args: unknown[]) => {
    tokenBuilderArgs = args;
    return 'mock-rtc-rtm-token';
  }) as typeof RtcTokenBuilder.buildTokenWithRtm;

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/generate-agora-token?uid=0&channel=test-channel',
    );
    const response = await generateAgoraToken(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'GET /api/generate-agora-token?uid=0 should return 200',
    );
    assert(
      typeof body.uid === 'string' && body.uid !== '0',
      'GET /api/generate-agora-token?uid=0 should generate an RTM-safe uid',
    );
    assert(
      Array.isArray(tokenBuilderArgs) && tokenBuilderArgs[3] === body.uid,
      'buildTokenWithRtm should mint the token for the generated uid',
    );
  } finally {
    RtcTokenBuilder.buildTokenWithRtm = originalBuildTokenWithRtm;
  }
}

async function verifyChatCompletionsMissingEnv() {
  const { createChatCompletionsHandler } =
    await import('../lib/chat-completions');
  const originalApiKey = process.env.NEXT_LLM_API_KEY;
  const originalUrl = process.env.NEXT_LLM_URL;

  delete process.env.NEXT_LLM_API_KEY;
  delete process.env.NEXT_LLM_URL;

  const handler = createChatCompletionsHandler({
    createOpenAIClient: (() => {
      throw new Error('createOpenAI should not be called when env is missing');
    }) as never,
    streamTextImpl: (() => {
      throw new Error('streamText should not be called when env is missing');
    }) as never,
  });

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/chat/completions',
      {
        body: JSON.stringify({ messages: [] }),
        method: 'POST',
      },
    );
    const response = await handler(request);
    const body = await getJson(response);

    assert(
      response.status === 500,
      'POST /api/chat/completions should reject missing LLM env',
    );
    assert(
      body.error === 'NEXT_LLM_API_KEY and NEXT_LLM_URL must be set',
      'POST /api/chat/completions should explain missing LLM env',
    );
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.NEXT_LLM_API_KEY;
    } else {
      process.env.NEXT_LLM_API_KEY = originalApiKey;
    }
    if (originalUrl === undefined) {
      delete process.env.NEXT_LLM_URL;
    } else {
      process.env.NEXT_LLM_URL = originalUrl;
    }
  }
}

async function verifyChatCompletionsInvalidJson() {
  const { createChatCompletionsHandler } =
    await import('../lib/chat-completions');
  const originalApiKey = process.env.NEXT_LLM_API_KEY;
  const originalUrl = process.env.NEXT_LLM_URL;
  process.env.NEXT_LLM_API_KEY = 'test-key';
  process.env.NEXT_LLM_URL = 'https://example.test/v1/chat/completions';

  const handler = createChatCompletionsHandler({
    createOpenAIClient: (() => {
      throw new Error('createOpenAI should not be called for invalid JSON');
    }) as never,
    streamTextImpl: (() => {
      throw new Error('streamText should not be called for invalid JSON');
    }) as never,
  });

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/chat/completions',
      {
        body: '{not json',
        method: 'POST',
      },
    );
    const response = await handler(request);
    const body = await getJson(response);

    assert(
      response.status === 400,
      'POST /api/chat/completions should reject invalid JSON',
    );
    assert(
      body.error === 'Invalid JSON body',
      'POST /api/chat/completions should explain invalid JSON',
    );
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.NEXT_LLM_API_KEY;
    } else {
      process.env.NEXT_LLM_API_KEY = originalApiKey;
    }
    if (originalUrl === undefined) {
      delete process.env.NEXT_LLM_URL;
    } else {
      process.env.NEXT_LLM_URL = originalUrl;
    }
  }
}

async function verifyChatCompletionsSseDone() {
  const { createChatCompletionsHandler } =
    await import('../lib/chat-completions');
  const originalApiKey = process.env.NEXT_LLM_API_KEY;
  const originalUrl = process.env.NEXT_LLM_URL;
  process.env.NEXT_LLM_API_KEY = 'test-key';
  process.env.NEXT_LLM_URL = 'https://example.test/v1/chat/completions';

  let capturedBaseUrl: string | undefined;
  let capturedModelId: string | undefined;
  let capturedMessages: unknown;

  const handler = createChatCompletionsHandler({
    createOpenAIClient: ((options: { baseURL?: string }) => {
      capturedBaseUrl = options.baseURL;
      return (modelId: string) => {
        capturedModelId = modelId;
        return { modelId };
      };
    }) as never,
    streamTextImpl: ((options: { messages?: unknown }) => {
      capturedMessages = options.messages;
      return {
        textStream: (async function* () {
          yield 'hello';
          yield ' world';
        })(),
      };
    }) as never,
  });

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/chat/completions',
      {
        body: JSON.stringify({
          model: 'caller-model-ignored-for-routing',
          messages: [{ role: 'user', content: 'Hi' }],
        }),
        method: 'POST',
      },
    );
    const response = await handler(request);
    const text = await response.text();

    assert(
      response.status === 200,
      'POST /api/chat/completions should return 200 for a valid request',
    );
    assert(
      response.headers.get('content-type') === 'text/event-stream',
      'POST /api/chat/completions should return SSE content type',
    );
    assert(
      capturedBaseUrl === 'https://example.test/v1',
      'POST /api/chat/completions should pass base URL without /chat/completions',
    );
    assert(
      capturedModelId === 'gpt-4o',
      'POST /api/chat/completions should route to the pinned server model',
    );
    assert(
      JSON.stringify(capturedMessages) ===
        JSON.stringify([{ role: 'user', content: 'Hi' }]),
      'POST /api/chat/completions should pass request messages to streamText',
    );
    assert(
      text.includes('data: [DONE]'),
      'POST /api/chat/completions should terminate with [DONE]',
    );
    assert(
      text.includes('"content":"hello"') && text.includes('"content":" world"'),
      'POST /api/chat/completions should stream text chunks as OpenAI-compatible deltas',
    );
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.NEXT_LLM_API_KEY;
    } else {
      process.env.NEXT_LLM_API_KEY = originalApiKey;
    }
    if (originalUrl === undefined) {
      delete process.env.NEXT_LLM_URL;
    } else {
      process.env.NEXT_LLM_URL = originalUrl;
    }
  }
}

async function verifyInviteAgentValidation() {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const request = new NextRequest('http://localhost:3000/api/invite-agent', {
    body: JSON.stringify({ channel_name: 'missing-requester' }),
    method: 'POST',
  });
  const response = await inviteAgent(request);
  const body = await getJson(response);

  assert(
    response.status === 400,
    'POST /api/invite-agent should reject missing fields',
  );
  assert(
    body.error === 'channel_name and requester_id are required',
    'POST /api/invite-agent should explain validation failure',
  );
}

async function verifyInviteAgentSuccess(
  priorMessages?: string,
  mcpEndpoint?: string,
) {
  const originalPriorMessages = process.env.AGENT_PRIOR_MESSAGES;
  const originalMcpEndpoint = process.env.NEXT_MCP_ENDPOINT;
  if (priorMessages === undefined) delete process.env.AGENT_PRIOR_MESSAGES;
  else process.env.AGENT_PRIOR_MESSAGES = priorMessages;
  if (mcpEndpoint === undefined) delete process.env.NEXT_MCP_ENDPOINT;
  else process.env.NEXT_MCP_ENDPOINT = mcpEndpoint;
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');

  try {
    await withV3Transport(
      () =>
        Response.json(
          { agent_session_id: 'mock-agent-id', status: 'running', create_ts: 1 },
          { status: 201 },
        ),
      async (requests) => {
        const response = await inviteAgent(
          new NextRequest('http://localhost:3000/api/invite-agent', {
            body: JSON.stringify({
              requester_id: '4321',
              channel_name: 'test-channel',
            }),
            method: 'POST',
          }),
        );
        const body = await getJson(response);

        assert(
          response.status === 200,
          'POST /api/invite-agent should return 200 on success',
        );
        assert(
          body.agent_id === 'mock-agent-id',
          'POST /api/invite-agent should return the started session id',
        );
        assert(
          body.state === 'running',
          'POST /api/invite-agent should return the v3 session status',
        );
        assert(
          requests.length === 1,
          'POST /api/invite-agent should make exactly one v3 request',
        );
        const [start] = requests;
        assert(
          start.method === 'POST' &&
            start.origin === V3_HOST &&
            start.path === `${SESSIONS_PATH}/ephemeral`,
          'POST /api/invite-agent should start an ephemeral session on the global v3 host',
        );
        assert(
          start.authorization?.startsWith('agora token=') === true,
          'The v3 start request should use server-side Agora token auth',
        );

        const payload = start.body as {
          agent_id?: unknown;
          agent: {
            advanced_features?: unknown;
            parameters?: unknown;
            instructions: string;
            greeting: { mode: string; text: string };
            messages: unknown;
            pipeline: {
              mode: string;
              asr?: unknown;
              llm?: unknown;
              tts?: unknown;
              turn_detection?: unknown;
              mllm: {
                vendor: string;
                model: string;
                credential: { mode: string; fields: { api_key: string } };
                mcp_servers?: unknown;
                params: Record<string, unknown>;
              };
            };
          };
          transport: {
            type: string;
            channel: string;
            uid: string;
            subscribe_uids: string[];
            audio_scenario: string;
            token: string;
          };
          lifecycle: { idle_timeout_ms: number; max_duration_ms: number };
        };
        const { agent, transport, lifecycle } = payload;
        const mllm = agent.pipeline.mllm;

        assert(
          !payload.agent_id && !agent.advanced_features && !agent.parameters,
          'POST /api/invite-agent should send an inline v3 agent without v2 fields',
        );
        assert(
          !agent.pipeline.asr &&
            !agent.pipeline.llm &&
            !agent.pipeline.tts &&
            !agent.pipeline.turn_detection,
          'GPT Live replaces STT, LLM and TTS and owns turn detection',
        );

        assert(
          transport.type === 'rtc' &&
            transport.channel === 'test-channel' &&
            transport.uid === '123456' &&
            JSON.stringify(transport.subscribe_uids) === '["4321"]' &&
            transport.audio_scenario === 'chorus' &&
            typeof transport.token === 'string' &&
            transport.token.length > 0,
          'POST /api/invite-agent should scope the RTC transport to the requesting user',
        );
        assert(
          lifecycle.idle_timeout_ms === 30000 &&
            lifecycle.max_duration_ms === 3600000,
          'POST /api/invite-agent should set the session lifecycle',
        );
        assert(
          agent.instructions === TRIP_PROMPT &&
            agent.greeting.mode === 'text' &&
            agent.greeting.text === TRIP_GREETING,
          'POST /api/invite-agent should send the trip prompt and greeting',
        );
        assert(
          JSON.stringify(agent.messages) ===
            JSON.stringify(
              priorMessages?.trim() ? JSON.parse(priorMessages) : [],
            ),
          'POST /api/invite-agent should pass prior messages through',
        );
        assert(
          agent.pipeline.mode === 'realtime' &&
            mllm.vendor === 'openai_gpt_live' &&
            mllm.model === 'gpt-live-1' &&
            mllm.credential.mode === 'byok' &&
            mllm.credential.fields.api_key === 'test-openai-api-key',
          'POST /api/invite-agent should configure OpenAI GPT Live with BYOK',
        );
        assert(
          JSON.stringify(mllm.params) ===
            JSON.stringify({
              responses_params: { instructions: TRIP_BACKEND },
              voice: 'cedar',
              output_buffer_ms: -1,
              tool_enabled: Boolean(mcpEndpoint),
              delegation: 'responses',
              responses_model: 'gpt-6-astra',
            }),
          'POST /api/invite-agent should delegate reasoning to the Responses model',
        );
        assert(
          JSON.stringify(mllm.mcp_servers) ===
            JSON.stringify(
              mcpEndpoint
                ? [
                    {
                      name: 'tripPlanner',
                      endpoint: mcpEndpoint,
                      transport: 'streamable_http',
                      timeout_ms: 30000,
                    },
                  ]
                : undefined,
            ),
          'POST /api/invite-agent should attach the trip-planner MCP server only when configured',
        );
      },
    );
  } finally {
    if (originalPriorMessages === undefined) delete process.env.AGENT_PRIOR_MESSAGES;
    else process.env.AGENT_PRIOR_MESSAGES = originalPriorMessages;
    if (originalMcpEndpoint === undefined) delete process.env.NEXT_MCP_ENDPOINT;
    else process.env.NEXT_MCP_ENDPOINT = originalMcpEndpoint;
  }
}

async function verifyInvalidPriorMessages() {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const original = process.env.AGENT_PRIOR_MESSAGES;
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    return Response.json({});
  }) as typeof fetch;
  try {
    for (const invalid of ['{bad', '{}', 'null', '[null]', '[1]',
      '[{"role":"user","content":42}]', '[{"role":"system","content":"instructions"}]']) {
      process.env.AGENT_PRIOR_MESSAGES = invalid;
      const response = await inviteAgent(new NextRequest('http://localhost:3000/api/invite-agent', {
        method: 'POST',
        body: JSON.stringify({ requester_id: '1234', channel_name: 'test-channel' }),
      }));
      const body = await getJson(response);
      assert(response.status === 500, 'Invalid server history should return 500');
      assert(body.error === 'AGENT_PRIOR_MESSAGES must be a JSON array of user/assistant messages with string content',
        'Invalid history should explain the expected format without echoing content');
    }
    assert(requests === 0, 'Invalid history must not start a session');
  } finally {
    globalThis.fetch = originalFetch;
    if (original === undefined) delete process.env.AGENT_PRIOR_MESSAGES;
    else process.env.AGENT_PRIOR_MESSAGES = original;
  }
}

async function verifyRtcLimits() {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const maxChannel = 'é'.repeat(32); // 64 UTF-8 bytes
  const invite = (channel_name: string, requester_id: string | number) =>
    inviteAgent(
      new NextRequest('http://localhost:3000/api/invite-agent', {
        body: JSON.stringify({ channel_name, requester_id }),
        method: 'POST',
      }),
    );
  const token = (channel: string, uid: string) =>
    generateAgoraToken(
      new NextRequest(
        `http://localhost:3000/api/generate-agora-token?${new URLSearchParams({ channel, uid })}`,
      ),
    );

  await withV3Transport(
    () =>
      Response.json(
        { agent_session_id: 'mock-agent-id', status: 'starting', create_ts: 1 },
        { status: 201 },
      ),
    async (requests) => {
      for (const [name, response, message] of [
        ['invite channel', await invite(`${maxChannel}x`, '4321'), '64 bytes'],
        ['invite uid', await invite('test-channel', '2147483648'), '2147483647'],
        ['invite numeric uid', await invite('test-channel', 2147483648), '2147483647'],
        // The SDK rejects this one: the agent joins with an integer UID.
        ['invite uid type', await invite('test-channel', 'user-a'), 'UID type'],
        ['token channel', await token(`${maxChannel}x`, '4321'), '64 bytes'],
        ['token uid', await token('test-channel', '2147483648'), '2147483647'],
      ] as const) {
        const body = await getJson(response);
        assert(
          response.status === 400 && String(body.error).includes(message),
          `${name} over the limit should return 400 with the reason: ${JSON.stringify(body)}`,
        );
      }
      assert(requests.length === 0, 'Invalid RTC input must not reach the API');
      assert(
        (await token(maxChannel, '2147483647')).status === 200,
        'Accept a token at both limits',
      );
      const accepted = await invite(maxChannel, '2147483647');
      const startRequests: number = requests.length;
      assert(
        accepted.status === 200 && startRequests === 1,
        'Accept an invite at both limits',
      );
    },
  );
}

async function verifyStopConversationValidation() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  const request = new NextRequest(
    'http://localhost:3000/api/stop-conversation',
    {
      body: JSON.stringify({}),
      method: 'POST',
    },
  );
  const response = await stopConversation(request);
  const body = await getJson(response);

  assert(
    response.status === 400,
    'POST /api/stop-conversation should reject missing agent_id',
  );
  assert(
    body.error === 'agent_id is required',
    'POST /api/stop-conversation should explain validation failure',
  );
}

function stopRequest(agentId: string) {
  return new NextRequest('http://localhost:3000/api/stop-conversation', {
    body: JSON.stringify({ agent_id: agentId }),
    method: 'POST',
  });
}

async function verifyStopConversationSuccess() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');

  await withV3Transport(
    () =>
      Response.json({
        agent_session_id: 'mock-agent-id',
        status: 'stopping',
        create_ts: 1,
        stop_ts: null,
        failure: null,
      }),
    async (requests) => {
      const response = await stopConversation(stopRequest('mock-agent-id'));
      const body = await getJson(response);
      assert(
        response.status === 200 &&
          body.success === true &&
          body.state === undefined,
        'POST /api/stop-conversation should return success',
      );
      assert(
        requests.length === 1 &&
          requests[0].method === 'POST' &&
          requests[0].origin === V3_HOST &&
          requests[0].path === `${SESSIONS_PATH}/mock-agent-id:stop` &&
          requests[0].authorization?.startsWith('agora token=') === true,
        'POST /api/stop-conversation should statelessly stop the requested v3 session id',
      );
    },
  );
}

async function verifyStopConversationAlreadyStopped() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');

  for (const [status, reason] of [
    [404, 'TaskNotFound'],
    [409, 'TaskNotRunning'],
    [409, 'TaskConflict'],
  ] as const) {
    await withV3Transport(
      () => Response.json({ reason, detail: 'session not running' }, { status }),
      async (requests) => {
        const response = await stopConversation(stopRequest('mock-agent-id'));
        const body = await getJson(response);
        assert(
          requests.length === 1 &&
            response.status === 200 &&
            body.success === true &&
            body.state === 'already-stopping',
          `POST /api/stop-conversation should treat ${status} ${reason} as already stopped`,
        );
      },
    );
  }
}

async function verifyStopConversationFailure() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    for (const [status, reason] of [
      [500, 'InternalError'],
      [404, 'ProjectNotFound'],
      [409, 'IdempotencyKeyConflict'],
    ] as const) {
      await withV3Transport(
        () => Response.json({ reason, detail: 'stop failed' }, { status }),
        async () => {
          const response = await stopConversation(stopRequest('mock-agent-id'));
          const body = await getJson(response);
          assert(
            response.status === 500 &&
              typeof body.error === 'string' &&
              body.error.length > 0 &&
              body.success === undefined,
            `POST /api/stop-conversation should report a ${status} ${reason} stop failure`,
          );
        },
      );
    }
  } finally {
    console.error = originalConsoleError;
  }
}

async function main() {
  await verifyGenerateAgoraTokenRoute();
  await verifyGenerateAgoraTokenReplacesZeroUid();
  await verifyChatCompletionsMissingEnv();
  await verifyChatCompletionsInvalidJson();
  await verifyChatCompletionsSseDone();
  await verifyInviteAgentValidation();
  await verifyInviteAgentSuccess();
  await verifyInviteAgentSuccess('[]');
  await verifyInviteAgentSuccess('   ');
  await verifyInviteAgentSuccess(JSON.stringify([
    { role: 'user', content: 'I am planning a trip to Kyoto.' },
    { role: 'assistant', content: 'How many days will you be staying?' },
    { role: 'user', content: 'Three days.' },
  ]));
  await verifyInviteAgentSuccess(undefined, 'https://mcp.example.test/mcp');
  await verifyInvalidPriorMessages();
  await verifyRtcLimits();
  await verifyStopConversationValidation();
  await verifyStopConversationSuccess();
  await verifyStopConversationAlreadyStopped();
  await verifyStopConversationFailure();

  assert(
    unexpectedNetworkCalls === 0,
    `API contract checks must make no network calls (saw ${unexpectedNetworkCalls})`,
  );

  console.log('API contract checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
