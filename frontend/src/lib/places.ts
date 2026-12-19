/**
 * Turning place-search results into short, readable suggestions.
 *
 * Amazon Location often repeats the name inside the address
 * ("Khan Market, Khan Market, Lodhi Estate, Delhi 110003, India") and returns
 * several entries for the same spot. Here each result becomes a title plus a
 * short locality line, and repeats are dropped.
 */
import type { Landmark, Place } from "../api/types";

export interface PlaceLabel {
  title: string;
  detail: string;
}

/** Address parts worth showing under the title. */
const MAX_DETAIL_PARTS = 3;

function parts(text: string): string[] {
  return text
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "Khan Market" + "Lodhi Estate, Delhi 110003": no repeats, no country. */
export function placeLabel(place: Pick<Place, "name" | "address">): PlaceLabel {
  // Some results put the whole address in the name; its first part is the name.
  const title = parts(place.name)[0] ?? place.name.trim();
  const detail: string[] = [];
  for (const part of parts(place.address)) {
    if (same(part, title) || same(part, "India") || detail.some((d) => same(d, part))) continue;
    detail.push(part);
  }
  return { title, detail: detail.slice(0, MAX_DETAIL_PARTS).join(", ") };
}

/** Results that read the same are the same place to a person: keep the first. */
export function distinctPlaces(places: Place[]): Place[] {
  const seen = new Set<string>();
  return places.filter((p) => {
    const { title, detail } = placeLabel(p);
    const key = `${title}|${detail}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Preset places whose name contains the typed text; all of them when nothing is typed. */
export function matchingLandmarks(query: string, landmarks: Landmark[]): Landmark[] {
  const q = query.trim().toLowerCase();
  return q ? landmarks.filter((l) => l.name.toLowerCase().includes(q)) : landmarks;
}

/** A pin's address in a field-sized form: "Khan Market Road, Lodhi Estate". */
export function pinLabel(place: Pick<Place, "name" | "address">): string {
  const { title } = placeLabel(place);
  // The first locality after the title, skipping bare house numbers like "5".
  const locality = parts(place.address).find((p) => !same(p, title) && !/^\d+[a-z]?$/i.test(p) && !same(p, "India"));
  return locality ? `${title}, ${locality}` : title;
}
