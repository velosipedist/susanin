# LLM capabilities for authoring: DeepSeek vision, web search, tools, limits, and embeddings

- **Ticket:** [#116](https://github.com/velosipedist/susanin/issues/116) (wayfinder map [#106](https://github.com/velosipedist/susanin/issues/106))
- **Research date:** 2026-12-28
- **Model snapshot:** `deepseek-flash` is served by `DeepSeek-V4.1-Flash-1214` ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/), [Change Log 2026-12-14](https://api-docs.deepseek.com/updates/)).
- **Scope:** provider capabilities relevant to the mobile-first admin authoring flow — photo understanding, summarization, tool/structured output, web search citations, context/latency/limits/pricing, and embeddings for later semantic retrieval. No live API calls were made for this report; all claims are from primary provider documentation accessed on the research date. Live verification items are listed at the end.

## Short answer

| Need | Fit with current DeepSeek integration | Recommendation |
| --- | --- | --- |
| Photo understanding (site photos, plaques, signs, screenshots, maps) | **Supported natively** by `deepseek-flash` (text + image input), with significant limits per image (resized to ~1300×1300 px, max 1024 tokens/image) and JPEG/PNG/GIF/WebP only. | Use `deepseek-flash` as primary. Convert HEIC/HEIF and oversized images first; use DeepSeek OCR / File Parsing for dense text or documents. Add Gemini Flash as an optional fallback. |
| Summarization / finding extraction | **Strong fit**: 1M context, thinking mode by default, JSON output, function tools, optional server-side web search. | Use `deepseek-flash`. Keep text-format JSON prompted output when server web search is enabled; validate/parse JSON defensively. |
| Server-side web search + citations | **Supported** through `deepseek_web_search` (and `deepseek_read_url`), with structured citations in response metadata rather than inline in `content`. | Use `deepseek_web_search` for conversational fact-checking/research; capture `annotations` and `server_tool_calls.sources` because the current helper discards them. Consider the direct Search API for deterministic query pipelines. |
| Function calling / strict structured output | **Supported**, including thinking-mode tools and beta `strict` mode, with constraints (`json_object` is forbidden beside server web tools; thinking-mode tool loops must echo `reasoning_content`; forced `tool_choice` requires thinking disabled). | Keep current text JSON approach for web-search calls. Use `strict` tools or two-step calls when schema reliability matters. |
| Embeddings | **Not offered by DeepSeek** — no embedding endpoint or model in the API. | Defer per map #106 (SQLite FTS5 first). If semantic retrieval is added later: OpenAI `text-embedding-3-small` for lowest cost, Gemini Embedding 2 for multilingual/multimodal, or local BGE-M3 for offline/privacy. |

## 1. Current DeepSeek model and modality facts

- `deepseek-flash` = **DeepSeek-V4.1-Flash-1214**. The API exposes two model IDs: `deepseek-flash` and `deepseek-v4-pro` ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/), [List Models](https://api-docs.deepseek.com/api/list-models/)).
- `deepseek-flash` metadata: context window **1,048,576 tokens (1M)**, max output **393,216 tokens (384K)**, input modalities **text + image**, output **text**, thinking effort levels `low` / `high` / `max` (default `high`) ([List Models](https://api-docs.deepseek.com/api/list-models/), [Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)).
- `deepseek-v4-pro` is **text-input only**; the pricing feature table marks Vision as “Not supported” for `deepseek-v4-pro` ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)). Photo tasks must use `deepseek-flash`.
- Legacy names `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` are accepted temporarily but route to the newest Flash model and are billed at Flash rates ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/), [Change Log 2026-09-10](https://api-docs.deepseek.com/updates/)).
- Thinking mode is enabled by default with default effort `high`; `reasoning_effort` accepts `none` (disables thinking), `low`, `high`, `max`. `max_tokens` range is 1–384K; defaults are **8K** in non-thinking mode, **64K** in thinking mode, and **128K** with `reasoning_effort: max` ([Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/), [Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode/)).

## 2. Photo and image understanding

### What `deepseek-flash` accepts

- `deepseek-flash` accepts images alongside text for describing pictures, reading text from screenshots, analyzing charts, etc. Supported formats: **JPEG, PNG, GIF, WebP**; format is detected from file content, not filename/MIME ([Vision](https://api-docs.deepseek.com/guides/vision/)).
- Three input methods ([Vision](https://api-docs.deepseek.com/guides/vision/)):
  1. **Base64 data URL** inline in an `image_url` content part; counts toward the 48 MiB request body limit.
  2. **Public `http(s)` URL** (≤ 8192 characters; image ≤ 32 MiB; download must finish within 60 seconds).
  3. **Files API `file_id`** (`file-api-...`) via a `file` content part; useful for reuse or images > 32 MiB, up to 64 MiB.
- `detail` levels for `image_url`: `low` downscales to 512×512 (faster/cheaper); `high`, `original`, and `auto` keep the original image ([Vision](https://api-docs.deepseek.com/guides/vision/)).
- Images are accepted in `user`, `system`, and `tool` messages; images in `assistant` messages return `400` ([Vision](https://api-docs.deepseek.com/guides/vision/)). Responses API also accepts images in `function_call_output` / `custom_tool_call_output` outputs ([Responses API](https://api-docs.deepseek.com/guides/responses_api/)).

### Limits that matter for Telegram photos

From [Vision: Limits](https://api-docs.deepseek.com/guides/vision/):

- Request body limit: **48 MiB**.
- Max single image: **32 MiB** via base64/URL, **64 MiB** via Files API `file_id`.
- Max images per request: **600**.
- Max total image size per request: 64 MiB without `file_id` images; up to 200 MiB including `file_id` images.
- Max image dimension: **8192 px per side**; drops to **4096 px per side** when a request contains 15 or more images.
- **HEIC/HEIF is not listed as supported.** iPhone photos may arrive as HEIC when sent as a document; convert to JPEG/PNG/WebP before calling DeepSeek.

### Image token cost

- Before inference, images are resized: images below roughly 544×544 are scaled up, larger images are scaled down preserving aspect ratio so total pixel count is roughly **1300×1300**. Each image is capped at **1024 tokens**, independently of other images in the request ([Vision: Token Usage](https://api-docs.deepseek.com/guides/vision/)). Image tokens are billed as normal input tokens.
- Deriving from published Flash off-peak input price ($0.15/1M tokens), a max-size image costs about **$0.00015**; at peak ($0.30/1M) about **$0.0003**. Text context and output dominate typical photo-authoring cost.

### Text-heavy photos, scans, and documents

- **OCR API** (`POST /v1/tools/ocr`): recognizes text page-by-page from PDF, Word, PowerPoint, and images including PNG, JPEG, WebP, GIF, BMP, TIFF. Limits: 100 MiB, 1,000 pages, 180 seconds total; price **$0.225 per 1,000 pages**; max 15 concurrent recognitions per account ([OCR](https://api-docs.deepseek.com/guides/ocr/)). It returns raw per-page text and layout/coordinate tokens; it does not pass the file to a chat model.
- **File Parsing** (`POST /files` then reference `file_id` in chat): `text_recognition` extracts text only; `rich_layout_recognition` also crops figures/charts/photos into the model context at their original positions. Parsing time limit 120 seconds after submission; up to 20 documents / 8 MiB text per chat request; billed per page at the OCR rate at upload, then as input tokens in chat; uploaded originals are not downloadable ([File Parsing](https://api-docs.deepseek.com/guides/document_parsing/)).

### Safety and refusal behavior for images

- With `safety_check: {"level": "high"}`, inputs and outputs are reviewed; images that fail are refused, and the response names the blocked images (e.g. `messages.1.content.0`) in `message.refusal` in Chat Completions ([Model Content Safety](https://api-docs.deepseek.com/guides/safety/), [Vision: Restrictions](https://api-docs.deepseek.com/guides/vision/)).
- A request that declares web tools **without** `safety_check` can also end with a refusal. Chat Completions refusal shape: `finish_reason: "content_filter"`, `content: ""`, `message.refusal` with blocked image names; tokens consumed before refusal are billed, and `safety_check` review tokens are billed as output tokens ([Model Content Safety](https://api-docs.deepseek.com/guides/safety/)).

## 3. Server-side web search and citation behavior

### Available tools

DeepSeek exposes two server-side tools for `deepseek-flash` in Messages, Responses, and Chat Completions APIs: `deepseek_web_search` and `deepseek_read_url`. The service runs the search/fetch; the client does not execute them ([Web Tools](https://api-docs.deepseek.com/guides/web_tools/)).

- **Thinking disabled + `deepseek_web_search`**: the model decides whether to search and answers with citations ([Web Tools: Web Search](https://api-docs.deepseek.com/guides/web_tools/)).
- **Thinking enabled + `deepseek_web_search`**: “deep thinking search” — over several reasoning steps the model searches, opens pages, and finds text on its own; up to about **20 tool calls** before answering. Steps are `search`, `open_page`, `find_in_page` ([Web Tools: Deep Thinking Search](https://api-docs.deepseek.com/guides/web_tools/)).
- **`deepseek_read_url`**: reads URLs found in the last user message (first 10 distinct URLs considered). When thinking is enabled and `deepseek_web_search` is also declared, the round uses deep thinking search and does **not** read links separately; links are read only with thinking disabled or when only `deepseek_read_url` is declared ([Web Tools: URL Reading](https://api-docs.deepseek.com/guides/web_tools/)).
- Image search is part of `deepseek_web_search` when the user message contains images (and is supported by the standalone Search API) ([Web Tools: Image Search](https://api-docs.deepseek.com/guides/web_tools/), [Search](https://api-docs.deepseek.com/guides/search/)).

### Citation format (Chat Completions — what the current client uses)

- `message.content` has **no citation markers**. Citations are in `message.annotations` as `url_citation` items with `url`, `title`, `start_index`, and `end_index`; indexes count Unicode code points in `content`. `title` is the URL when the title is unknown ([Web Tools: Chat Completions API](https://api-docs.deepseek.com/guides/web_tools/)).
- Server tool calls and sources are in `message.server_tool_calls`, one entry per step, with `kind` (`search`, `deep_search`, `read_link`, `image_search`, `deep_image_search`), `action`, `status`, and `sources` (title, url, snippet, site_name, site_icon, published_at) or `page` metadata ([Web Tools: Chat Completions API](https://api-docs.deepseek.com/guides/web_tools/)).
- The Messages/Responses API formats use content blocks (`text` blocks with `citations`, `server_tool_use`, `web_search_tool_result`, `web_fetch_tool_result`); for Responses, citations are `url_citation` annotations with Unicode code-point indexes ([Web Tools: Citations](https://api-docs.deepseek.com/guides/web_tools/), [Web Tools: Responses API](https://api-docs.deepseek.com/guides/web_tools/)).
- In streaming Chat Completions, the complete `server_tool_calls` and `annotations` are sent once in the last chunk carrying `finish_reason`; progress events arrive in `server_tool_event` ([Web Tools: Chat Completions API](https://api-docs.deepseek.com/guides/web_tools/)).

### Multi-turn behavior and provenance implication

- The API is stateless; pass history back on every request. Citations are ignored when passed back. Search results, opened pages, and thinking from earlier rounds are **not** added to later-round context — only the answer text is retained; a `read_link` page can be restored from its `signature` if the previous assistant message/server tool blocks are passed back unchanged ([Web Tools: Multi-turn Conversations](https://api-docs.deepseek.com/guides/web_tools/)).
- **Implication for authoring provenance:** if citations/source URLs are needed for findings or fact-check provenance, capture `annotations` and `server_tool_calls[].sources` from the response that performed the search and persist them. They cannot be reconstructed from `content` or from a later turn.
- **Current integration gap:** `apps/api/src/extract/deepseek.ts` reads only `choices[0].message.content`, so it currently discards citations, server tool sources, reasoning, and usage.

### Direct Search API vs server tool

- Standalone **Search API** (`POST https://api.deepseek.com/v1/tools/search`) returns structured results with `rerank_score`, `title`, `url`, `snippet`, `summary`, optional page `content`, `site_name`, `date`, and `authority` (0–4, ≥3 highly authoritative); it supports query operators (`site:`, `-site:`, `lang:`, `after:`, `before:`, phrases) and text/image search ([Search](https://api-docs.deepseek.com/guides/search/)).
- Pricing: standalone Search API and Fetch API are **$0.75 per 1,000 successful requests** each. Search QPS limit is **100 per account** (shared across text and image search) ([Search: Billing](https://api-docs.deepseek.com/guides/search/), [Search: Rate Limits](https://api-docs.deepseek.com/guides/search/), [Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)).
- **Server-side tools are not billed per search/fetch** (since 2026-11-18): `deepseek_web_search` / `deepseek_read_url` calls return results that are appended to model context and billed only as model token usage ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/), [Web Tools: Usage and Billing](https://api-docs.deepseek.com/guides/web_tools/)).
- **Recommendation:** use `deepseek_web_search` for conversational research/fact-checking with citations; use the direct Search API when the pipeline needs deterministic queries and structured authority/date metadata (e.g., automated source checks in the fact-check worklist).

### Tool constraints with web search

- `tool_choice` cannot name `deepseek_web_search` or `deepseek_read_url` (returns `400`); the model decides whether to search. `tool_choice: "none"` turns off all tools, including URL reading; `tool_choice: "required"` is treated as `auto` when web tools are declared ([Web Tools](https://api-docs.deepseek.com/guides/web_tools/), [Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/)).
- In Chat Completions, declaring web tools forces plain-text response formatting: **`response_format` other than `text`, `logprobs`, and `top_logprobs` return `400`**; `web_search_options` also returns `400` in a request that declares these tools ([Web Tools: Chat Completions API](https://api-docs.deepseek.com/guides/web_tools/)).
- In the Responses API, `deepseek_web_search` / `deepseek_read_url` cannot be declared together with OpenAI-style `web_search`; `custom`, `namespace`, and `tool_search` tools are not supported in that combination, and `text.format` other than `text` returns `400` ([Web Tools: Responses API](https://api-docs.deepseek.com/guides/web_tools/)).
- “Another server tool is declared” returns `400` with `tools: other tools cannot be used together with deepseek_web_search, deepseek_read_url, safety_check or title yet` ([Web Tools: Errors](https://api-docs.deepseek.com/guides/web_tools/)). The Chinese error table classifies this as declaring another *server-side* tool; the docs do not explicitly document whether client `function` tools can be mixed with `deepseek_web_search` in one request (see “Verification still needed”).
- When `deepseek_web_search`, `deepseek_read_url`, `safety_check: high`, or `title` is enabled, several generation parameters are ignored in Chat Completions: `temperature`, `top_p`, `frequency_penalty`, `presence_penalty`, `stop`, `seed`, `n`, `preserve_thinking`, `parallel_tool_calls`. `max_tokens` still works, but limits output **per inference step**, not total output of a round ([Build a Chatbot: Ignored Parameters](https://api-docs.deepseek.com/guides/build_a_chatbot/)).

## 4. Structured output, function calling, and tool use

### JSON Output

- `response_format: {"type": "json_object"}` enables JSON Output; `text` is the only other response format ([Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/)).
- Requirements and caveats ([JSON Output](https://api-docs.deepseek.com/guides/json_mode/)):
  - Include the word “json” in the system or user prompt and provide an example of the desired shape.
  - Set `max_tokens` adequately to avoid truncated JSON.
  - If output cannot be recognized as JSON, the API replaces non-JSON content with spaces (`U+0020`), so `content` can be blank even with `finish_reason: "stop"`; handle blank content and retry.
  - Partial truncation can still occur with `finish_reason: "length"`.
- **The `json_object` + tools constraint verified:** the documented restriction is with **server-side web tools**: in Chat Completions (and Responses `text.format`), response formatting must be `text` when `deepseek_web_search` / `deepseek_read_url` are declared, so `json_object` cannot be combined with them. The current code's approach — `response_format: {type: "text"}` plus a prompt requiring JSON-only output — matches this constraint ([Web Tools](https://api-docs.deepseek.com/guides/web_tools/), [deepseek.ts](../../apps/api/src/extract/deepseek.ts)).
- The docs do not document a general ban on `json_object` combined with client-side `function` tools; if that combination is used, verify it against the live API before relying on it.

### Function calling / client tools

- `deepseek-flash` supports `function` tools and parallel tool calls; tool calls work in thinking mode (supported since DeepSeek-V3.2) ([Tool Calls](https://api-docs.deepseek.com/guides/tool_calls/), [Thinking Mode: Tool Calls](https://api-docs.deepseek.com/guides/thinking_mode/)).
- Thinking-mode tool-call requirement: when a request carries `tools`, **`reasoning_content` from all previous turns must be passed back** in subsequent requests, even turns without tool calls, or the API returns `400`. Temperature, presence penalty, and frequency penalty have no effect in thinking mode ([Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode/)).
- `tool_choice`: defaults to `auto` when tools are present; `required` and named-tool choices are **not supported in thinking mode** (returns `400`); disable thinking first if forcing a tool ([Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/)).
- Function arguments are not guaranteed valid JSON outside strict mode, and the model may hallucinate parameters; validate arguments in code ([Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/)).
- **Strict mode (Beta):** use `base_url = https://api.deepseek.com/beta`, set `"strict": true` on function definitions. Server validates the JSON schema; supported types include object, string, number, integer, boolean, array, enum, anyOf, and `$ref`/`$def`. All object properties must be required and `additionalProperties: false`; `minLength`, `maxLength`, `minItems`, `maxItems` are unsupported ([Tool Calls: strict Mode](https://api-docs.deepseek.com/guides/tool_calls/)).
- **Deferred tool loading:** supported for `deepseek-flash` in the Anthropic and Responses APIs only; not available in Chat Completions; cannot be combined with `deepseek_web_search` or `deepseek_read_url` ([Tool Calls: Deferred Tool Loading](https://api-docs.deepseek.com/guides/tool_calls/)). Not needed for the current authoring flow.

## 5. Context, latency, timeouts, and failure handling

### Context and output limits

- Context window: **1,048,576 tokens** total input + output; max output: **393,216 tokens** ([List Models](https://api-docs.deepseek.com/api/list-models/)).
- Default output cap: 8K non-thinking / 64K thinking / 128K at `reasoning_effort: max`; accepted `max_tokens` range 1–384K ([Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/)).
- Token rough ratios from DeepSeek docs: 1 English character ≈ 0.3 token; 1 Chinese character ≈ 0.6 token; actual usage is returned by the API ([Token & Token Usage](https://api-docs.deepseek.com/quick_start/token_usage/)).
- With web tools, `max_tokens` caps each inference step, not the whole multi-step round; deep thinking search can append search results and opened-page text to context, so input tokens and round duration can grow substantially ([Build a Chatbot](https://api-docs.deepseek.com/guides/build_a_chatbot/), [Web Tools](https://api-docs.deepseek.com/guides/web_tools/)).

### Latency and timeout behavior

- DeepSeek does not publish latency numbers or a response-time SLA in these docs.
- The API uses HTTP keep-alive while waiting: non-streaming requests may receive repeated empty lines, streaming requests receive `: keep-alive` SSE comments. **If inference has not started after 10 minutes, the server closes the connection** ([Rate Limit & Isolation: Request Keep-Alive Mechanism](https://api-docs.deepseek.com/quick_start/rate_limit/)).
- If an error occurs after generation has started (inference timeout/interruption), HTTP status is already `200`. Non-streaming Chat Completions returns a body like `{"error": {...}, "usage": {...}}` with empty/missing `choices`; streaming ends with an error chunk and no `[DONE]`. Clients must inspect the body/events even on HTTP 200 ([Web Tools: Generation Failures](https://api-docs.deepseek.com/guides/web_tools/)).
- OCR allows up to 180 seconds total; File Parsing allows 120 seconds after submission and the upload response is only returned after parsing, so client/proxy timeouts must cover upload + parsing ([OCR](https://api-docs.deepseek.com/guides/ocr/), [File Parsing](https://api-docs.deepseek.com/guides/document_parsing/)).

### Error codes and retry guidance

Official error codes ([Error Codes](https://api-docs.deepseek.com/quick_start/error_codes/)):

| HTTP | Meaning | Retry? |
| --- | --- | --- |
| 400 | Invalid format / bad request | No — fix request |
| 401 | Authentication failure | No — fix key |
| 402 | Insufficient balance | No — top up |
| 408 | Request timeout (upload slow / OCR / ASR) | Yes/retry smaller |
| 413 | Request too large | No — reduce file |
| 422 | Invalid parameters | No — fix parameters |
| 429 | Rate limit / concurrency exceeded | Yes — pace/backoff |
| 500 / 503 / 504 | Server error / overloaded / gateway timeout | Yes — retry with backoff |

### Observations on the current helper

`apps/api/src/extract/deepseek.ts` currently:

- Uses `deepseek-flash`, thinking enabled, `deepseek_web_search`, `response_format: {type: "text"}`, `stream: false`.
- Sets a **120-second** client timeout (`AbortSignal.timeout(120_000)`) and retries any failure up to 4 attempts with 2s/4s/8s backoff, honoring numeric `Retry-After`.
- Reads only `choices[0].message.content`; it does not inspect `finish_reason`, `message.refusal`, `annotations`, `server_tool_calls`, or streaming/error-body shapes.
- Accepts only `string` message content, so image content blocks are not yet representable.

**Risks/fit notes:**

- A 120-second timeout can cut off deep thinking search (up to ~20 server tool calls) or a queued request that the server would otherwise keep alive up to 10 minutes. Consider streaming (to keep the connection alive and surface progress) or a longer timeout (e.g., 300–600 seconds) for photo/research calls.
- Retrying HTTP 400/401/402/422 is wasteful; restrict transport retries to 408/429/5xx/network timeouts, honoring `Retry-After` for 429.
- On refusal, Chat Completions returns `content: ""` with `finish_reason: "content_filter"`, so the current `typeof content !== "string"` check will accept an empty answer. Check `finish_reason`, `message.refusal`, and blank `content` (also relevant to JSON mode).
- To support photos, extend the request/response types to content arrays (`text` + `image_url` data URL or `file`), enforce format/size checks, and capture source metadata if provenance is required.

## 6. Rate limits and pricing (as of 2026-12-28)

### Rate / concurrency limits

- Account-level concurrency: **2,500** concurrent requests for `deepseek-flash`; **500** for `deepseek-v4-pro`. Exceeding returns HTTP 429. Limits are account-level regardless of API key; higher concurrency can be requested at no extra cost ([Rate Limit & Isolation](https://api-docs.deepseek.com/quick_start/rate_limit/)).
- No RPM/TPM limits are published in the current rate-limit page.
- Optional `user_id` parameter provides content-safety isolation, KVCache isolation, and scheduling isolation (ASCII letters/digits/`_`/`-`, ≤ 512 bytes; no private info) ([Rate Limit & Isolation](https://api-docs.deepseek.com/quick_start/rate_limit/)).
- Search API: 100 QPS per account, shared across text/image search ([Search: Rate Limits](https://api-docs.deepseek.com/guides/search/)).
- OCR and document parsing: max 15 in-progress per account each (counted separately) ([OCR](https://api-docs.deepseek.com/guides/ocr/), [File Parsing](https://api-docs.deepseek.com/guides/document_parsing/)).

### Token pricing

Published rates per 1M tokens ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)):

| Model | Tier | Input (cache hit) | Input (cache miss) | Output |
| --- | --- | ---: | ---: | ---: |
| `deepseek-flash` (V4.1-Flash-1214) | **Off-peak** | $0.003 | $0.15 | $0.60 |
| `deepseek-flash` | **Peak** | $0.006 | $0.30 | $1.20 |
| `deepseek-v4-pro` (V4-Pro-0813) | Off-peak | $0.022 | $0.66 | $1.98 |
| `deepseek-v4-pro` | Peak | $0.044 | $1.32 | $3.96 |

- Peak hours: **01:00–04:00 and 06:00–10:00 UTC, Monday–Friday**, excluding Chinese public holidays. All other hours (including weekends and Chinese public holidays) are off-peak, at half the peak rate ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)).
- Context caching is enabled by default and works on overlapping prefix matches; cache hits are best-effort, require a fully matching persisted prefix unit, and caches expire after hours to days. Stable system prompts and reused tour content prefixes benefit from cache-hit pricing ([Context Caching](https://api-docs.deepseek.com/guides/kv_cache/)).
- Server-side web search/fetch tool calls are not billed per call; their results count as model input tokens ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)). Standalone Search API / Fetch API: $0.75 per 1,000 successful requests ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/), [Search: Billing](https://api-docs.deepseek.com/guides/search/)).
- OCR / File Parsing: $0.225 per 1,000 pages (successfully recognized pages) ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/), [OCR: Billing](https://api-docs.deepseek.com/guides/ocr/)).
- Other listed prices: TTS $0.45 per 10,000 characters list ($0.225 limited-time 50% off); ASR $0.116 per hour list ($0.058 limited-time) ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)).
- Vision tokens are included under normal input-token billing, bounded at ≤ 1024 tokens/image ([Vision](https://api-docs.deepseek.com/guides/vision/)).
- Worked example: a 1M-input / 100K-output Flash call at off-peak costs $0.15 + $0.06 = **$0.21** (ignoring cache hits); the same at peak costs $0.30 + $0.12 = **$0.42**. For admin-only authoring volumes, cost is negligible relative to engineering effort; the main cost drivers are deep-thinking search rounds and large outputs.

## 7. Embeddings: DeepSeek availability and alternatives

### DeepSeek: no embeddings API documented

- DeepSeek's API lists only two models, `deepseek-flash` and `deepseek-v4-pro`, both with `output_modalities: ["text"]` ([List Models](https://api-docs.deepseek.com/api/list-models/)).
- Models & Pricing has no embedding model or embedding pricing section ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)).
- The DeepSeek API docs have no embeddings guide (`/guides/embeddings` is not found; the documentation index lists Search, OCR, ASR, TTS, file parsing, etc., but no embeddings endpoint).
- **Conclusion:** as of 2026-12-28 DeepSeek offers **no embedding API**. Do not base semantic retrieval on DeepSeek; use a separate provider/model if/when needed.

### Alternatives (primary docs)

| Option | Model / form | Input limit | Dimensions | Price (paid tier) | Notes / sources |
| --- | --- | --- | --- | --- | --- |
| **OpenAI** | `text-embedding-3-small` | 8,192 tokens | 1,536 default (configurable) | **$0.02 / 1M input tokens** | Cheapest hosted option; text-only; ([OpenAI pricing](https://developers.openai.com/api/docs/pricing), [OpenAI embeddings guide](https://developers.openai.com/api/docs/guides/embeddings)) |
| **OpenAI** | `text-embedding-3-large` | 8,192 tokens | 3,072 default (configurable) | **$0.13 / 1M input tokens** | Higher-quality/larger storage; text-only; ([OpenAI pricing](https://developers.openai.com/api/docs/pricing), [OpenAI embeddings guide](https://developers.openai.com/api/docs/guides/embeddings)) |
| **Google Gemini** | `gemini-embedding-001` | 2,048 tokens | 128–3,072 (default/recommended 3,072; 768/1536 common) | **$0.15 / 1M input tokens**; free tier available; Batch $0.075/1M | Text-only; task-type parameter; non-3072 dims must be manually normalized ([Gemini Embeddings](https://ai.google.dev/gemini-api/docs/embeddings#model-versions), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-embedding)) |
| **Google Gemini** | `gemini-embedding-2` | 8,192 tokens shared across modalities | Flexible 128–3,072 (default 3,072; recommended 768/1536/3072) | **$0.20 / 1M text input tokens**; image $0.45/1M ($0.00012/image); free tier; Batch 50% off | Multimodal (text, image, video, audio, PDF), 100+ languages; embedding space incompatible with `gemini-embedding-001` (re-embed on migration); task instructions formatted in prompt ([Gemini Embeddings](https://ai.google.dev/gemini-api/docs/embeddings#model-versions), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-embedding-2)) |
| **Self-hosted open weight** | `BAAI/bge-m3` | 8,192 tokens | 1,024 | Model weights free (MIT); self-host compute/ops cost | 100+ languages, dense + sparse + ColBERT, ONNX/sentence-transformers; no per-call API fee ([BGE-M3 model card](https://huggingface.co/BAAI/bge-m3#specs)) |

### Recommendation for Susanin

- **Now:** follow map #106 — retrieval starts with SQLite FTS5 and exact entity links; **no embedding infrastructure in this effort**. Do not add an embedding dependency yet.
- **If semantic retrieval is added later:**
  - Lowest cost/simplest hosted API: **OpenAI `text-embedding-3-small`** at $0.02/1M tokens, 1,536 dims, 8K context. For a small corpus, total embedding spend is effectively zero.
  - If multilingual or image/photo semantic search is needed: **Gemini Embedding 2** at $0.20/1M text tokens, 8K context, 100+ languages, and multimodal input (useful later if photos should participate in retrieval). Note the $0.20 vs $0.02 difference is still tiny at tour-corpus scale.
  - If data must stay local/offline or per-call API cost must be zero: **BGE-M3** (1024 dims, 8K tokens, multilingual, MIT), accepting model-serving and maintenance burden; this conflicts with the repo's preference to minimize maintenance surface, so favor hosted unless privacy requires otherwise.
- Whichever is chosen: pin model/version and dimensions, store them with vectors, and re-embed if the embedding model/space changes. Do not switch between `gemini-embedding-001` and `gemini-embedding-2` without re-embedding.

## 8. Capability fit and fallback recommendation for authoring

### Primary: `deepseek-flash` for photo understanding and summarization

**Fit: high, with caveats.**

- **Photo understanding:** native image input works with the same OpenAI-compatible endpoint already used by `apps/api/src/extract/deepseek.ts`. Telegram photos are typically JPEG (supported); send as base64 data URL or upload via Files API. Resize/convert HEIC/HEIF, keep ≤ 32 MiB, ≤ 8192 px sides, and ≤ 600 images/request.
- **Image quality caveat:** automatic downscaling to roughly 1300×1300 px and a 1024-token/image cap mean fine text on distant plaques/maps or dense documents may be unreadable. For dense text: crop/zoom the region, use `detail: "low"` only when fine detail is unnecessary, or use the **OCR / File Parsing** APIs. For document photos with charts/figures, `rich_layout_recognition` preserves figures ([Vision](https://api-docs.deepseek.com/guides/vision/), [File Parsing](https://api-docs.deepseek.com/guides/document_parsing/)).
- **Summarization:** 1M context can hold full tour/topic context and multiple findings; thinking mode improves extraction; JSON output or strict tools can structure Milestone-field findings. Use off-peak scheduling for batch backfills; use stable prompt prefixes to benefit from context caching.
- **Web research/citations:** `deepseek_web_search` handles fact-check-style research and returns citations/sources; remember to capture them from response metadata (not `content`), and expect multi-step latency/cost with thinking enabled.
- **Do not use `deepseek-v4-pro` for photos:** it is text-only and more expensive ([Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)). `deepseek-flash` is both cheaper and multimodal.

### Fallback provider: Google Gemini Flash tier (photo + summarization)

A fallback provider is not required for day-1 capability, but is prudent for DeepSeek outage/refusals, unsupported HEIC/HEIF inputs, or if DeepSeek vision quality is insufficient on the photo evaluation set.

- **Google Gemini API** (`gemini-3.8-flash` is the current Flash-tier model in pricing; all Gemini model versions are multimodal per image-understanding docs) can serve as a **single fallback provider for both photo understanding and summarization** ([Gemini image understanding](https://ai.google.dev/gemini-api/docs/image-understanding), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.8-flash)).
- Gemini image support includes **PNG, JPEG, WEBP, HEIC, HEIF** — HEIC/HEIF is a practical advantage for iPhone photos that DeepSeek does not accept directly. Max 3,600 image files/request; inline requests limited to 20 MB total; Files API for larger files; token usage is 258 tokens if both dimensions ≤ 384 px, otherwise tiled at 768×768 with 258 tokens per tile ([Gemini image understanding](https://ai.google.dev/gemini-api/docs/image-understanding)).
- Pricing for `gemini-3.8-flash` (paid Standard tier, per 1M tokens): **$0.75 input / $3.75 output through 2026-12-31**, increasing to **$1.50 input / $7.50 output starting 2027-01-01**; context caching $0.075/$0.15 through 2026-12-31, then $0.15/$0.30; free tier available but free-tier content is used to improve Google products (paid tier is not) ([Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.8-flash)).
- Because Gemini Flash is several times more expensive than DeepSeek Flash, keep it as a **fallback/secondary**, not the default, unless DeepSeek fails the photo quality evaluation or HEIC support is required in the primary path.

### Fallback / adjunct for text-heavy photos and documents

- **DeepSeek OCR API** ($0.225/1,000 pages, 15 concurrent) for extracting text from photos/scans without sending the image to a chat model ([OCR](https://api-docs.deepseek.com/guides/ocr/)).
- **DeepSeek File Parsing** (`text_recognition` / `rich_layout_recognition`) for PDFs/Office docs and document photos where figures matter ([File Parsing](https://api-docs.deepseek.com/guides/document_parsing/)).
- For HEIC/HEIF in a DeepSeek-only path, convert to JPEG before upload; conversion is cheaper than switching providers for every photo.

## 9. Integration recommendations (fit with current code)

1. **Keep `deepseek-flash` + thinking + `deepseek_web_search` + `response_format: "text"`** for research/summarization calls that need citations; this combination is supported and matches the provider's documented constraint that server web tools require `text` response format ([Web Tools](https://api-docs.deepseek.com/guides/web_tools/)).
2. **Extend the client for multimodal content:** `ChatMessage.content` should accept an array of `text` and `image_url` content parts; add validation for JPEG/PNG/GIF/WebP, ≤ 32 MiB inline / ≤ 64 MiB file_id, ≤ 8192 px sides (≤ 4096 px when ≥ 15 images), and handle refusal (`finish_reason: "content_filter"`, `message.refusal`) ([Vision](https://api-docs.deepseek.com/guides/vision/), [Model Content Safety](https://api-docs.deepseek.com/guides/safety/)).
3. **Capture provenance:** return `annotations` (citations) and `server_tool_calls[].sources` alongside `content` from research calls; persist them on findings/changesets because they are not recoverable later ([Web Tools](https://api-docs.deepseek.com/guides/web_tools/)). If provenance is not needed, keep the simpler string API.
4. **Harden JSON parsing:** continue prompt-enforced JSON with `response_format: "text"` when web tools are present; parse defensively and retry on blank `content` / invalid JSON. If schema reliability becomes a problem, consider a two-call flow (search → structured extraction) or beta strict function tools without server web tools ([JSON Output](https://api-docs.deepseek.com/guides/json_mode/), [Tool Calls](https://api-docs.deepseek.com/guides/tool_calls/)).
5. **Fix retry/timeout behavior:** don't retry 400/401/402/422; retry 408/429/5xx/network errors with backoff honoring `Retry-After`; parse HTTP 200 error bodies; consider streaming or a longer timeout for deep thinking search/photo calls given the 10-minute server wait window ([Error Codes](https://api-docs.deepseek.com/quick_start/error_codes/), [Rate Limit & Isolation](https://api-docs.deepseek.com/quick_start/rate_limit/), [Web Tools: Generation Failures](https://api-docs.deepseek.com/guides/web_tools/)).
6. **Don't add embeddings now:** keep SQLite FTS5 per map #106; revisit with OpenAI/Gemini embedding or local BGE-M3 only if semantic retrieval becomes a requirement ([List Models](https://api-docs.deepseek.com/api/list-models/), [Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)).
7. **Chat Completions tool declaration detail:** the Chat Completions docs/examples declare server tools as `{"type": "deepseek_web_search"}` (no `name` field), while the current helper also sends `name: "deepseek_web_search"`. The API reference schema only defines `type` for this tool; verify whether the extra field is ignored or remove it if a future API change rejects it ([Web Tools](https://api-docs.deepseek.com/guides/web_tools/), [Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/)).

## 10. Verification still needed (live checks)

These are not answered conclusively by docs and should be tested with real API calls before relying on them:

1. **Actual latency** for (a) single photo + summarization and (b) photo + deep thinking search; docs publish no latency numbers, and the current 120s timeout may be too short for (b).
2. **Client `function` tools + `deepseek_web_search` in the same Chat Completions request:** the docs' error text only explicitly forbids other server-side tools; verify whether combining client function tools with server web tools is accepted and behaves as expected.
3. **`json_object` + client function tools** in the same request (no documented general ban, but not explicitly shown as supported); also verify thinking-mode `reasoning_content` round-trip in practice.
4. **DeepSeek vision quality** on the actual authoring photo set (HK tour sites, plaques, signs, maps, Chinese/English text, rotated images); provider benchmarks in the changelog list vision-related indices (e.g., Chartography 83.0, BabyVision 92.5, ZeroBench-main 51.0 with tools at 2026-10-17) but not a task-specific evaluation ([Change Log 2026-10-17](https://api-docs.deepseek.com/updates/)).
5. **Refusal/error shapes** in the current non-streaming Chat Completions client, especially whether `content` is empty and whether `message.refusal` is populated for blocked images.

## Sources

All DeepSeek pages accessed 2026-12-28:

- [Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/) — model versions, modalities, context/output limits, token pricing, peak/off-peak windows, tool/OCR pricing.
- [List Models API](https://api-docs.deepseek.com/api/list-models/) — machine-readable context window, max output, input/output modalities, effort levels.
- [Vision](https://api-docs.deepseek.com/guides/vision/) — image input methods, formats, limits, token accounting, restrictions.
- [OCR](https://api-docs.deepseek.com/guides/ocr/) — image/document text recognition, limits, pricing, concurrency.
- [File Parsing](https://api-docs.deepseek.com/guides/document_parsing/) — document parsing purposes, limits, billing.
- [Web Tools](https://api-docs.deepseek.com/guides/web_tools/) — `deepseek_web_search`, `deepseek_read_url`, deep thinking search, citations, Chat Completions/Responses formats, billing, errors.
- [Search API](https://api-docs.deepseek.com/guides/search/) — standalone search, structured result fields, query operators, pricing, QPS.
- [Tool Calls](https://api-docs.deepseek.com/guides/tool_calls/) — function calling, thinking-mode constraints, deferred loading, strict mode.
- [JSON Output](https://api-docs.deepseek.com/guides/json_mode/) — JSON mode requirements and caveats.
- [Chat Completions API](https://api-docs.deepseek.com/api/create-chat-completion/) — request/response schema, `max_tokens`, `response_format`, `tool_choice`, function schema.
- [Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode/) — default/effort levels, tool calls, `reasoning_content` rules.
- [Responses API](https://api-docs.deepseek.com/guides/responses_api/) — image input, tool support compatibility, Responses-specific constraints.
- [Rate Limit & Isolation](https://api-docs.deepseek.com/quick_start/rate_limit/) — concurrency, `user_id`, keep-alive/10-minute wait.
- [Error Codes](https://api-docs.deepseek.com/quick_start/error_codes/) — HTTP error meanings.
- [Token & Token Usage](https://api-docs.deepseek.com/quick_start/token_usage/) — token ratio and image token calculator reference.
- [Build a Chatbot](https://api-docs.deepseek.com/guides/build_a_chatbot/) — ignored parameters with web tools/safety/title.
- [Model Content Safety](https://api-docs.deepseek.com/guides/safety/) — safety check, refusal shapes, image refusals, billing.
- [Context Caching](https://api-docs.deepseek.com/guides/kv_cache/) — cache persistence, hit rules, best-effort behavior.
- [Change Log](https://api-docs.deepseek.com/updates/) — V4.1-Flash release and updates, 2026-12-14/2026-10-17/2026-09-10 entries.
- [DeepSeek-V4.1-Flash announcement](https://api-docs.deepseek.com/news/news260910/) — native multimodal support, pricing, model routing.

Other providers / sources:

- [Gemini API Embeddings](https://ai.google.dev/gemini-api/docs/embeddings) — `gemini-embedding-2` / `gemini-embedding-001` modalities, token limits, dimensions, task instructions, incompatibility.
- [Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing) — embedding prices, `gemini-3.8-flash` pricing and tier/date notes.
- [Gemini API Image Understanding](https://ai.google.dev/gemini-api/docs/image-understanding) — image input methods, supported formats (including HEIC/HEIF), file/token limits.
- [OpenAI API Pricing](https://developers.openai.com/api/docs/pricing) — `text-embedding-3-small` / `-large` prices.
- [OpenAI Embeddings Guide](https://developers.openai.com/api/docs/guides/embeddings) — default dimensions (1536 / 3072) and dimensions parameter.
- [OpenAI text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small) — model page/pricing.
- [BAAI/bge-m3 model card](https://huggingface.co/BAAI/bge-m3) — MIT license, 1024 dims, 8192 tokens, 100+ languages, dense/sparse/ColBERT.

Repository context:

- [apps/api/src/extract/deepseek.ts](../../apps/api/src/extract/deepseek.ts) — current DeepSeek client behavior.
- [Wayfinder map #106](https://github.com/velosipedist/susanin/issues/106) — authoring flow constraints (SQLite FTS5 first, no vector DB in this effort).
