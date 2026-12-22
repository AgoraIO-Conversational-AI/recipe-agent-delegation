# recipe-agent-delegation

**A voice agent that stays responsive while a second model thinks.**

A full-duplex [OpenAI GPT Live](https://platform.openai.com/) voice agent, built on the
[Agora Conversational AI Engine](https://docs.agora.io/en/conversational-ai/overview/product-overview),
that **delegates** reasoning and tool use to a separate Responses model (`gpt-6-astra`). The
delegate drives a genuinely slow tool over **MCP** (Model Context Protocol), so the voice loop
keeps listening and talking while the thinking happens off the critical path.

Built with the official [`agora-agents`](https://www.npmjs.com/package/agora-agents) 3.0.0 SDK
(v3 ephemeral sessions on `https://agents.api.agora.io`) and Next.js. Adapted from the
[OpenAI GPT Live + Next.js sample](https://github.com/AgoraIO-Community/OpenAI-Agora-Voice-Agents-NextJS).

## Quick start

```bash
# 1. tools: run the trip-planner MCP server and expose it at a public HTTPS URL
cd mcp-server && pip install -r requirements.txt && python server.py

# 2. app
cp env.local.example .env.local     # App ID, certificate, OpenAI key, NEXT_MCP_ENDPOINT
pnpm install
pnpm run dev                        # http://localhost:3000
```

The full walkthrough — architecture, the delegation config, how it's verified, and its
limitations — is in **[docs/ai/RECIPE.md](docs/ai/RECIPE.md)**.

## Layout

```
app/            Next.js app + API routes (invite-agent starts an ephemeral v3 session)
components/     browser conversation client (agora-rtc-react + agent toolkit)
lib/rtc-agent.ts  GPT Live agent: delegation, Responses model, MCP server
lib/trip.ts     front-model and backend-model prompts
mcp-server/     the trip-planner MCP server: get_forecast + save_trip
docs/ai/        the recipe walkthrough
```

## Notes

- **GPT Live is a preview provider**; your Agora project needs the `live-models` preview
  feature enabled.
- **v2 version**: the previous `agora-agents` 2.8.1 version of this recipe is frozen on the
  [`v2`](https://github.com/AgoraIO-Conversational-AI/recipe-agent-delegation/tree/v2) branch.
- **No avatar with GPT Live**: the `agora-agents` SDK does not allow an avatar with an MLLM;
  avatars require the cascading ASR + LLM + TTS pipeline. This recipe is voice-only.
