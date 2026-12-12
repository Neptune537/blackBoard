/**
 * Privacy filter for location / coordinate strings in feed & telemetry UI.
 * Mirrors game `LocationDisclosurePolicy` — never surface raw lat/lon.
 */

export type LocationDisclosurePolicy = 'hidden' | 'sector' | 'full';

const LAT_LON_RE =
  /(-?\d{1,3}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})/g;
const EXPLICIT_COORD_RE =
  /\b(?:lat(?:itude)?|lon(?:g(?:itude)?)?)\s*[:=]?\s*-?\d+\.?\d*\b/gi;

export function disclosedSectorSummary(
  policy: LocationDisclosurePolicy,
  sectorLabel = 'Undisclosed Sector',
): string {
  if (policy === 'hidden') return 'Undisclosed Sector';
  return sectorLabel || 'Undisclosed Sector';
}

/** Strip raw coordinate pairs / lat-lon labels from operator-facing text. */
export function filterDisclosedText(
  text: string,
  policy: LocationDisclosurePolicy = 'hidden',
): string {
  if (!text) return text;
  if (policy === 'full') return text;
  let out = text.replace(LAT_LON_RE, '[coords redacted]');
  out = out.replace(EXPLICIT_COORD_RE, '[coords redacted]');
  if (policy === 'hidden' && /\[coords redacted\]/i.test(out)) {
    // Prefer a single sector cue when anything looked like coordinates.
    return out.replace(/\[coords redacted\]/gi, disclosedSectorSummary('hidden'));
  }
  return out;
}

export function redactCrashLocationFields<T extends { disclosed_sector?: string; lat?: unknown; lon?: unknown; latitude?: unknown; longitude?: unknown }>(
  report: T,
  policy: LocationDisclosurePolicy = 'hidden',
): T {
  const next = { ...report };
  delete (next as { lat?: unknown }).lat;
  delete (next as { lon?: unknown }).lon;
  delete (next as { latitude?: unknown }).latitude;
  delete (next as { longitude?: unknown }).longitude;
  next.disclosed_sector = disclosedSectorSummary(
    policy,
    typeof report.disclosed_sector === 'string' ? report.disclosed_sector : undefined,
  );
  return next;
}
