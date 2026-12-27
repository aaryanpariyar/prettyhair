// The shop's Google listing: its map, and its reviews through the Places API (needs GOOGLE_PLACES_API_KEY).
const HOUR = 3_600_000;
const cache = new Map(); // placeId -> { until, value: Promise }

// Google's keyless map embed takes the listing's number (cid), which is the last 8 bytes of the place id.
export function mapEmbed(placeId) {
  const b = Buffer.from(placeId, 'base64url');
  return b.length === 20 ? `https://maps.google.com/maps?cid=${b.readBigUInt64LE(12)}&output=embed` : '';
}

async function load(placeId, key) {
  const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=en`, {
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'rating,userRatingCount,reviews' }, signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`Places API answered ${r.status}`);
  const p = await r.json();
  return {
    rating: p.rating ?? null, count: p.userRatingCount ?? 0,
    reviews: (p.reviews || []).filter((x) => x.text?.text).map((x) => ({
      author: x.authorAttribution?.displayName || 'Google user', link: x.authorAttribution?.uri || '', stars: x.rating, text: x.text.text, when: x.relativePublishTimeDescription || '',
    })),
  };
}

// Asked at most once an hour per shop, so visitors never wait on Google twice and the free quota is enough.
export function googleReviews(placeId, key) {
  const none = { rating: null, count: 0, reviews: [] };
  if (!placeId || !key) return none;
  const hit = cache.get(placeId);
  if (hit && hit.until > Date.now()) return hit.value;
  const entry = { until: Date.now() + HOUR };
  entry.value = load(placeId, key).catch((e) => { console.error('Google reviews', e.message); entry.until = Date.now() + HOUR / 6; return none; });
  cache.set(placeId, entry);
  return entry.value;
}
