import type { Presigner } from "../../app.js";

const TIMEOUT_MS = 3000;

async function download(url: string, fetchImpl: typeof fetch): Promise<Response | null> {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? res : null;
  } catch {
    return null;
  }
}

/**
 * The org's logo from monexa-auth (`/branding/orgs/:slug/logo`), as PNG or JPEG bytes.
 * Fetched on every render (no cache: the API keeps no state between requests). Null when the
 * org has none or the service is unreachable: the document then shows the org name instead.
 */
export async function fetchLogo(
  authIssuer: string,
  slug: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<Buffer | null> {
  if (!slug) return null;
  const url = new URL(`/branding/orgs/${encodeURIComponent(slug)}/logo`, authIssuer).href;
  const res = await download(url, fetchImpl);
  if (!res) return null;
  const bytes = Buffer.from(await res.arrayBuffer());
  // React-PDF draws PNG and JPEG only.
  if ((res.headers.get("content-type") ?? "").includes("webp")) {
    // Loaded here, not at boot: sharp slows every cold start and only WebP logos need it.
    const { default: sharp } = await import("sharp");
    return sharp(bytes).png().toBuffer();
  }
  return bytes;
}

/** A letterhead background from storage; null when it cannot be read. */
export async function loadBackground(
  presigner: Pick<Presigner, "presignDownload">,
  s3Key: string,
  fetchImpl: typeof fetch = fetch
): Promise<Buffer | null> {
  try {
    const { url } = await presigner.presignDownload({ key: s3Key, filename: "letterhead.jpg" });
    const res = await download(url, fetchImpl);
    return res ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}
