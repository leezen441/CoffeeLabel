import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import {
  GEMINI_RESPONSE_SCHEMA,
  SYSTEM_PROMPT,
  ScanSchema,
  type ScanResult,
  exampleTurns,
} from "@/lib/scanRules";

export const dynamic = "force-dynamic";
/** A photo takes a few seconds to read; the Vercel default is shorter. */
export const maxDuration = 60;

const ANTHROPIC_MODEL = process.env.SCAN_MODEL || "claude-haiku-4-5";
const GEMINI_MODEL = process.env.GEMINI_SCAN_MODEL || "gemini-2.5-flash";

const MEDIA = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
type Media = (typeof MEDIA)[number];

type ParsedImage = { mediaType: Media; data: string };

const MAX_IMAGES = 4;
const MAX_IMAGE_BASE64 = 4_000_000;
const MAX_TEXT_CHARS = 12_000;

function parseDataUrl(raw: unknown): ParsedImage | "too-large" | "bad-image" {
  if (typeof raw !== "string") return "bad-image";
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!match || !MEDIA.includes(match[1] as Media)) return "bad-image";
  if (match[2].length > MAX_IMAGE_BASE64) return "too-large";
  return { mediaType: match[1] as Media, data: match[2] };
}

function normalizeResult(raw: Partial<ScanResult>): ScanResult {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const arr = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  return {
    roaster: str(raw.roaster),
    coffeeName: str(raw.coffeeName),
    variety: str(raw.variety),
    origin: str(raw.origin),
    processes: arr(raw.processes),
    altitude: str(raw.altitude),
    roastLevel: num(raw.roastLevel),
    roastDate: str(raw.roastDate),
    netWeight: str(raw.netWeight),
    tastingNotes: arr(raw.tastingNotes),
    restFrom: num(raw.restFrom),
    restTo: num(raw.restTo),
    unsure: arr(raw.unsure),
  };
}

function buildInstruction(hasImages: boolean, text: string, corrections: string): string {
  const parts: string[] = [];
  if (hasImages && text) {
    parts.push("Read these coffee bag photo(s) together with the pasted text below into the fields.");
  } else if (hasImages) {
    parts.push("Read these coffee bag photo(s) into the fields.");
  } else {
    parts.push("Extract the coffee label fields from this pasted text.");
  }
  if (text) {
    parts.push(`\nPasted text:\n${text}`);
  }
  if (corrections) {
    parts.push(corrections);
  }
  return parts.join("\n");
}

type ProviderOutcome =
  | { ok: true; label: ScanResult; provider: "gemini" | "claude" }
  | { ok: false; error: string; status: number; detail?: string };

async function discoverGeminiFlashModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(8_000) },
    );
    if (!res.ok) return [];
    const body = (await res.json()) as {
      models?: { name?: string; supportedGenerationMethods?: string[] }[];
    };
    const all = (body.models ?? [])
      .filter(
        (m) =>
          m.name &&
          /gemini/i.test(m.name) &&
          !/audio|tts|image-generation|live|embedding|aqa|robotics|computer-use|deep-research/i.test(
            m.name,
          ) &&
          m.supportedGenerationMethods?.includes("generateContent"),
      )
      .map((m) => m.name!.replace(/^models\//, ""));
    // Prefer flash and flash-lite models first (fastest & highest free-tier quota).
    const flash = all.filter((n) => /flash/i.test(n)).reverse();
    const rest = all.filter((n) => !/flash/i.test(n)).reverse();
    return [...flash, ...rest];
  } catch {
    return [];
  }
}

async function callGeminiModel(
  apiKey: string,
  model: string,
  contents: unknown[],
): Promise<ProviderOutcome> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: GEMINI_RESPONSE_SCHEMA,
        },
      }),
    });
  } catch {
    return {
      ok: false,
      error: "failed",
      status: 502,
      detail: `Gemini timeout (${model})`,
    };
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let msg = errText.slice(0, 220);
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      if (parsed?.error?.message) msg = parsed.error.message;
    } catch {
      // keep raw snippet
    }
    if (
      (res.status === 400 || res.status === 401 || res.status === 403) &&
      /api key|permission|unauthenticated/i.test(msg)
    ) {
      return { ok: false, error: "bad-key", status: 503, detail: `Gemini ${res.status}: ${msg}` };
    }
    if (res.status === 429) {
      return { ok: false, error: "rate-limited", status: 429, detail: `Gemini 429 (${model}): ${msg}` };
    }
    return {
      ok: false,
      error: "failed",
      status: res.status === 400 ? 400 : 502,
      detail: `Gemini ${res.status} (${model}): ${msg}`,
    };
  }

  const body = (await res.json()) as {
    candidates?: {
      finishReason?: string;
      content?: { parts?: { text?: string }[] };
    }[];
  };
  const candidate = body.candidates?.[0];
  if (candidate?.finishReason === "SAFETY") {
    return { ok: false, error: "refused", status: 422 };
  }
  const rawText = candidate?.content?.parts?.map((p) => p.text ?? "").join("").trim();
  if (!rawText) {
    return { ok: false, error: "unreadable", status: 422, detail: `Gemini (${model}) returned empty output` };
  }
  try {
    const parsed = JSON.parse(rawText) as Partial<ScanResult>;
    return { ok: true, label: normalizeResult(parsed), provider: "gemini" };
  } catch {
    return { ok: false, error: "unreadable", status: 422, detail: `Gemini (${model}) returned invalid JSON` };
  }
}

async function scanWithGemini(
  apiKey: string,
  images: ParsedImage[],
  instruction: string,
): Promise<ProviderOutcome> {
  const contents = [
    ...exampleTurns().map((t) => ({
      role: t.role === "assistant" ? "model" : "user",
      parts: [{ text: t.content }],
    })),
    {
      role: "user",
      parts: [
        ...images.map((img) => ({
          inlineData: { mimeType: img.mediaType, data: img.data },
        })),
        { text: instruction },
      ],
    },
  ];

  const tried = new Set<string>();
  const initial = Array.from(
    new Set([
      GEMINI_MODEL,
      "gemini-flash-latest",
      "gemini-flash-lite-latest",
      "gemini-2.5-flash-lite",
    ]),
  );
  let lastError: ProviderOutcome = { ok: false, error: "failed", status: 502 };

  for (const model of initial) {
    tried.add(model);
    const out = await callGeminiModel(apiKey, model, contents);
    if (out.ok || out.error === "bad-key" || out.error === "refused") return out;
    lastError = out;
  }

  // If the default models are retired (404) or overloaded (503), try other
  // available models returned by the API.
  const discovered = await discoverGeminiFlashModels(apiKey);
  let extraTries = 0;
  for (const model of discovered) {
    if (tried.has(model)) continue;
    tried.add(model);
    const out = await callGeminiModel(apiKey, model, contents);
    if (out.ok || out.error === "bad-key" || out.error === "refused") return out;
    lastError = out;
    extraTries += 1;
    if (extraTries >= 6) break;
  }

  return lastError;
}

async function scanWithClaude(
  images: ParsedImage[],
  instruction: string,
): Promise<ProviderOutcome> {
  try {
    const client = new Anthropic();
    const userContent: Anthropic.MessageParam["content"] = [
      ...images.map((img) => ({
        type: "image" as const,
        source: {
          type: "base64" as const,
          media_type: img.mediaType,
          data: img.data,
        },
      })),
      { type: "text" as const, text: instruction },
    ];

    const response = await client.messages.parse({
      model: ANTHROPIC_MODEL,
      max_tokens: 2000,
      output_config: { format: zodOutputFormat(ScanSchema) },
      system: [
        {
          type: "text",
          text: SYSTEM_PROMPT,
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [
        ...exampleTurns(),
        { role: "user", content: userContent },
      ],
    });

    if (response.stop_reason === "refusal") {
      return { ok: false, error: "refused", status: 422 };
    }
    if (!response.parsed_output) {
      return { ok: false, error: "unreadable", status: 422 };
    }
    return { ok: true, label: response.parsed_output, provider: "claude" };
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return { ok: false, error: "bad-key", status: 503 };
    }
    if (err instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "rate-limited", status: 429 };
    }
    return { ok: false, error: "failed", status: 502 };
  }
}

export async function POST(request: Request) {
  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  const hasClaude = Boolean(process.env.ANTHROPIC_API_KEY);
  if (!geminiKey && !hasClaude) {
    return Response.json({ error: "no-key" }, { status: 503 });
  }

  let body: { image?: unknown; images?: unknown; text?: unknown; hints?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "bad-request" }, { status: 400 });
  }

  const rawImages = Array.isArray(body.images)
    ? body.images.slice(0, MAX_IMAGES)
    : body.image !== undefined
      ? [body.image]
      : [];

  const images: ParsedImage[] = [];
  for (const raw of rawImages) {
    const parsed = parseDataUrl(raw);
    if (parsed === "too-large") {
      return Response.json({ error: "too-large" }, { status: 413 });
    }
    if (parsed === "bad-image") {
      return Response.json({ error: "bad-image" }, { status: 400 });
    }
    images.push(parsed);
  }

  const text =
    typeof body.text === "string" ? body.text.trim().slice(0, MAX_TEXT_CHARS) : "";

  if (images.length === 0 && !text) {
    return Response.json({ error: "bad-request" }, { status: 400 });
  }

  const corrections =
    Array.isArray(body.hints) && body.hints.length > 0
      ? `\n\nThis person has corrected earlier scans. Apply the same reading here when it fits:\n${body.hints
          .filter((h): h is string => typeof h === "string")
          .slice(0, 20)
          .map((h) => `- ${h}`)
          .join("\n")}`
      : "";

  const instruction = buildInstruction(images.length > 0, text, corrections);

  const preferClaude = process.env.SCAN_PROVIDER === "anthropic" && hasClaude;
  const order: ("gemini" | "claude")[] = preferClaude
    ? [...(hasClaude ? (["claude"] as const) : []), ...(geminiKey ? (["gemini"] as const) : [])]
    : [...(geminiKey ? (["gemini"] as const) : []), ...(hasClaude ? (["claude"] as const) : [])];

  let last: ProviderOutcome = { ok: false, error: "no-key", status: 503 };
  for (const provider of order) {
    const outcome =
      provider === "gemini"
        ? await scanWithGemini(geminiKey, images, instruction)
        : await scanWithClaude(images, instruction);
    if (outcome.ok) {
      return Response.json({ label: outcome.label, provider: outcome.provider });
    }
    last = outcome;
  }

  return Response.json(
    { error: last.error, ...(last.detail ? { detail: last.detail } : {}) },
    { status: last.status },
  );
}
