# AI providers

Norsona asks an AI for Hub playlists, custom playlists ("Generate a Playlist"), Special lists, the Daylist, and "Analyze with AI" in Library entities. The admin picks the provider in Settings → GenAI. Only that provider is ever asked: Norsona never falls back to another one, because that could change cost, privacy or where data goes without anyone choosing it.

Each provider keeps its own settings, so switching back and forth loses nothing. Every field can also come from the server's environment. A value saved in Settings wins over the environment.

## Supported providers

| Provider | What it talks to | Credentials | Model list | Tool calling |
|---|---|---|---|---|
| OpenAI | OpenAI's API, through its Responses interface | API key | Yes | Per model: Test Connection finds out |
| Anthropic | Anthropic's Messages API | API key | Yes | Every Claude model |
| Google Gemini | The Gemini API (AI Studio) | API key | Yes | Per model |
| Google Vertex AI | Gemini in your own Google Cloud project | Service account key (JSON) with the Vertex AI User role | No: type the model id | Per model |
| Ollama | Ollama's own API (`/api/chat`) | None, or a key for a server behind one | Yes | Per model |
| Azure OpenAI | A deployment in Azure OpenAI or Azure AI Foundry | API key | No: type the deployment name | Per model |
| Amazon Bedrock | Bedrock's Converse API, for every model Bedrock hosts | Bedrock API key, or an access key pair | Yes (inference profiles and on-demand models) | Per model |
| Other OpenAI-compatible server | Chat Completions on any server that speaks it: LM Studio, Ollama's `/v1`, OpenRouter, vLLM, Mistral, DeepSeek, xAI, Cohere's compatibility API | API key (optional for local servers) | Yes | Per model: Test Connection finds out |

**OpenAI** is asked through its Responses interface, where OpenAI documents tool calling. Newer OpenAI models (gpt-6.1-terra) refuse tools on Chat Completions while they reason. Nothing is stored at OpenAI (`store: false`): the model's reasoning before a tool call comes back encrypted and is sent back with the tool's result, so it carries on from it. OpenAI's address typed into the "Other OpenAI-compatible server" entry also goes through Responses.

When a model takes no tools, Test Connection says why after "doesn't call tools" (the server's message, or that the model answered in text instead), and the server log has it as `[AI] <model> takes no tools: …`.

Mistral and Cohere need no adapter of their own: both answer the OpenAI protocol, with tools (`https://api.mistral.ai/v1`, `https://api.cohere.ai/compatibility/v1`).

"Tool calling" is what lets the AI look things up in your library or on MusicBrainz while it answers ([AI tools](#tools)). A model that takes no tools still works: the features ask it the question alone, as before.

## Settings and environment

| Provider | Settings → GenAI | Environment |
|---|---|---|
| Any | Provider | `LLM_PROVIDER` (`openai`, `anthropic`, `gemini`, `vertex`, `ollama`, `azure-openai`, `bedrock`, `openai-compatible`), `LLM_MODEL_NAME` (the model, for any provider) |
| OpenAI | API key, Model, API address (for a regional address or a gateway) | `OPENAI_API_KEY` (or `LLM_API_KEY`), `OPENAI_BASE_URL` |
| Other OpenAI-compatible server | API base URL, API key, Model | `LLM_BASE_URL`, `LLM_API_KEY` |
| Anthropic | API key, Model, API address (for a gateway) | `ANTHROPIC_API_KEY` |
| Gemini | API key, Model | `GEMINI_API_KEY` or `GOOGLE_API_KEY` |
| Vertex AI | Project ID, Location (`global` or a region), Service account key, Model | `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, `GOOGLE_APPLICATION_CREDENTIALS` (the key file) or `LLM_VERTEX_SERVICE_ACCOUNT` (its JSON) |
| Ollama | Server address, Model, API key | `OLLAMA_HOST`, `OLLAMA_API_KEY` |
| Azure OpenAI | Endpoint, API key, Deployment name, API version (`2024-10-21`) | `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT`, `OPENAI_API_VERSION` |
| Bedrock | Region, Bedrock API key or Access key ID + Secret access key (+ Session token), Model or inference profile | `AWS_REGION`, `AWS_BEARER_TOKEN_BEDROCK`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` |

Every secret above can also come from a file: `<NAME>_FILE` (Docker and Podman secrets), for example `ANTHROPIC_API_KEY_FILE=/run/secrets/anthropic`.

Example, Anthropic from the environment:

```sh
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY_FILE=/run/norsona/anthropic_key
LLM_MODEL_NAME=claude-sonnet-5-5
```

Example, Bedrock with an access key:

```sh
LLM_PROVIDER=bedrock
AWS_REGION=eu-central-1
AWS_ACCESS_KEY_ID=AKIA…
AWS_SECRET_ACCESS_KEY_FILE=/run/norsona/aws_secret
LLM_MODEL_NAME=eu.anthropic.claude-sonnet-4-5-20250929-v1:0
```

An install set up before these providers existed keeps working unchanged. With no provider saved and no `LLM_PROVIDER`, the address decides: `LLM_BASE_URL` (or the saved API base URL) pointing at another server is "Other OpenAI-compatible server", with the same address, key and model; no address, or OpenAI's, is OpenAI.

**OpenAI's own entry (1.0.0-rc.12):** OpenAI used to be reached through the compatible entry. A server set up that way (no provider saved, or the compatible one, with OpenAI's address or none) is moved to the OpenAI entry once, when it starts: the saved key and model are copied to the OpenAI entry's settings (`llmOpenAiApiKey`, `llmOpenAiModel`; a regional address to `llmOpenAiBaseUrl`) and cleared from the compatible entry, so choosing that entry later never sends the OpenAI key to another server (`server/services/ai/openAiSettingsMove.ts`). Its tool-calling result doesn't carry over: Test Connection checks the model again.

## Keys stay on the server

- Settings never sends a saved key back to a browser. The field says "Saved", and typing replaces it. Remove deletes it.
- Test Connection takes the fields as typed. A key field left blank uses the saved key.
- Errors are typed (refused credentials, rate limit, timeout, unreachable, missing model, refused tools) and have keys, tokens and anything shaped like one taken out before they're logged or shown.
- Database exports list the AI keys by name among the secrets they carry.

## Privacy

What goes to the provider: the feature's prompt (for playlists the request, the library's genre and style names and the listener's tuning; for Analyze with AI the open question and its preview), and, when tools are on, what Norsona's lookups return. A local server (LM Studio, Ollama) keeps all of it on your network. A cloud provider gets it under its own terms. "Listening history" for Generate a Playlist is off by default because it sends the listener's plays and loved songs.

## Tools

Settings → GenAI lists the tools each feature may use, with switches (`server/services/ai/registry.ts`). The admin turns them on per feature. A model known not to call tools gets none. Tool calls work the same way through every provider above: each adapter translates them to its provider's format.

- **New tools start at their default.** The saved choice records every tool there was when it was saved (`seen`), so a tool added in a later release is on or off as its default says, not off because the list predates it. A value saved before `seen` existed counts as having seen the tools of 1.0.0-rc.12.
- **A lookup that can't be made ends the question.** When MusicBrainz is still busy after the retries, or doesn't answer, Analyze with AI stops and the page shows "MusicBrainz is busy. Try again later." (or "didn't answer") as a toast, with no suggestion: an answer made without the lookup it asked for would read as checked when it isn't. An id MusicBrainz doesn't have is only reported back to the AI. A tool says this through `describeFailure` (`unavailable`), and `runToolConversation` throws `ToolUnavailableError`.
- **An AI server that refuses tools** is asked the question without them, and the suggestion then says it was answered without lookups.

## What is tested

- `server/services/ai/adapters.contract.test.ts` runs every adapter through the same cases against its provider's wire format:
  - a text answer;
  - a tool call and its result sent back, in the provider's own format;
  - an answer that isn't JSON;
  - refused credentials (with the key kept out of the message);
  - a rate limit, retried and then reported;
  - a timeout, cancelling, and an unreachable server;
  - a missing model, and a model that refuses tools;
  - listing models.
- `server/services/ai/awsSigV4.test.ts` checks Bedrock's request signing against AWS's published examples.
- `server/services/ai/googleAuth.test.ts` checks Vertex AI's service account sign-in.
- `server/services/ai/config.test.ts` checks which setting, environment variable or default each field takes.
- `server/routes/settings.ai.test.ts` checks that keys are write-only and how the connection test picks its values.
- Tried against real servers: the OpenAI-compatible adapter, and the Anthropic adapter (with a full tool round trip), against LM Studio.
- Checked against recorded wire formats only, not yet against the live services: OpenAI's Responses interface, Anthropic's API, Gemini, Vertex AI, Ollama's native API, Azure and Bedrock. Test Connection is the check on a real account: it lists the models, asks one question and tries one tool call.

## Code

- `shared/aiProviders.ts`: the catalogue (fields, settings, environment variables), shared with the settings screen.
- `server/services/ai/config.ts`: reads the chosen provider's configuration.
- `server/services/ai/index.ts`: `createAiProvider`, `getAiProvider`, `isAiConfigured`, the connection test.
- Adapters (only these know a wire format):
  - `openaiCompatible.ts` (and Azure), on the OpenAI SDK;
  - `openaiResponses.ts`: the OpenAI entry, through Responses (also on the OpenAI SDK);
  - `anthropic.ts`, `gemini.ts` (Gemini and Vertex), `ollama.ts` and `bedrock.ts`, over `fetch` through `http.ts`;
  - `googleAuth.ts` and `awsSigV4.ts` sign in, with Node's crypto.
