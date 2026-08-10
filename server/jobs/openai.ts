import fs from "fs";
import path from "path";

// OpenAI Responses API call for product identification.
//
// Plain fetch rather than an SDK: it is one request, and it keeps the dependency
// list small (the project just dropped @google/genai for the same reason).

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

// OpenAI rejects oversized images, and base64 inflates a file by ~33%. Fail with
// something readable rather than shipping 25MB and getting an opaque API error.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const PROMPT = [
  "You are cataloguing products for an e-commerce store.",
  "Look at this supplier photograph and identify the product shown.",
  "Return a concise, specific, retail-ready product name of at most 70 characters.",
  "Describe the product itself - do not mention the photo, background, or lighting.",
].join(" ");

export class OpenAiError extends Error {}

/**
 * Builds the public URL OpenAI will fetch the image from.
 *
 * OpenAI retrieves this from their own network, so a loopback or unset host can
 * never work. Failing here gives a usable message instead of an opaque API error.
 */
export function imageToPublicUrl(productId: number, filename: string): string {
  const base = (process.env.APP_URL || "").trim().replace(/\/$/, "");

  if (!base) {
    throw new OpenAiError(
      "Image delivery is set to URL mode but APP_URL is not configured. Set APP_URL " +
        "to a publicly reachable address, or switch Image delivery mode to Base64."
    );
  }

  let host: string;
  try {
    host = new URL(base).hostname;
  } catch {
    throw new OpenAiError(`APP_URL is not a valid URL: ${base}`);
  }

  const isLocal =
    host === "localhost" ||
    host === "::1" ||
    host.endsWith(".local") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);

  if (isLocal) {
    throw new OpenAiError(
      `APP_URL points at ${host}, which OpenAI cannot reach from their network. ` +
        "Use a public address (or a tunnel), or switch Image delivery mode to Base64."
    );
  }

  return `${base}/uploads/${productId}/${encodeURIComponent(filename)}`;
}

/** Reads an uploaded image off disk and encodes it as a data URL. */
export function imageToDataUrl(uploadsRoot: string, productId: number, filename: string): string {
  const filePath = path.join(uploadsRoot, String(productId), filename);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new OpenAiError(`Image file is missing on disk: ${filename}`);
  }

  if (stat.size > MAX_IMAGE_BYTES) {
    throw new OpenAiError(
      `Image ${filename} is ${(stat.size / 1024 / 1024).toFixed(1)}MB, above the ` +
        `${MAX_IMAGE_BYTES / 1024 / 1024}MB limit for identification.`
    );
  }

  const mime = MIME_BY_EXT[path.extname(filename).toLowerCase()] || "image/jpeg";
  return `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
}

/** Pulls the structured payload out of a Responses API result. */
function readStructuredOutput(body: any): { productName: string } {
  const message = Array.isArray(body?.output)
    ? body.output.find((item: any) => item.type === "message")
    : null;
  const content = message?.content?.[0];

  if (content?.type === "refusal") {
    throw new OpenAiError(`Model refused the request: ${content.refusal}`);
  }
  if (content?.type !== "output_text" || typeof content.text !== "string") {
    throw new OpenAiError("Unexpected response shape from OpenAI");
  }

  let parsed: any;
  try {
    parsed = JSON.parse(content.text);
  } catch {
    throw new OpenAiError("OpenAI returned text that was not valid JSON");
  }

  if (!parsed?.productName || typeof parsed.productName !== "string") {
    throw new OpenAiError("OpenAI response did not include a productName");
  }
  return { productName: parsed.productName.trim() };
}

export async function identifyProductFromImage(opts: {
  apiKey: string;
  model: string;
  /** Either a public https URL or a base64 data URL - the API accepts both. */
  imageUrl: string;
  signal: AbortSignal;
}): Promise<string> {
  let res: Response;
  try {
    res = await fetch(OPENAI_RESPONSES_URL, {
      method: "POST",
      signal: opts.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: PROMPT },
              { type: "input_image", image_url: opts.imageUrl, detail: "auto" },
            ],
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "product_identification",
            schema: {
              type: "object",
              properties: {
                productName: {
                  type: "string",
                  description: "Concise retail-ready product name, max 70 characters",
                },
              },
              required: ["productName"],
              additionalProperties: false,
            },
            strict: true,
          },
        },
      }),
    });
  } catch (err: any) {
    // Surfaced as-is so the runner can tell a cancellation from a real failure.
    if (err?.name === "AbortError") throw err;
    throw new OpenAiError(`Could not reach OpenAI: ${err.message}`);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new OpenAiError(
      `OpenAI returned ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`
    );
  }

  return readStructuredOutput(await res.json()).productName;
}
