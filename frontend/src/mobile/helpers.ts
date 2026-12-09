import { useLocation, useNavigate } from 'react-router-dom';
import { AnimalType, EventType } from '../types';
import type { Animal, Location } from '../types';
import { parseDateWithoutTimezone } from '../utils/dateUtils';

/* ---------- Dates ---------- */

const pad = (n: number) => String(n).padStart(2, '0');

/** Today (or an offset from today) as YYYY-MM-DD in the phone's own time zone. */
export function localDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function friendlyDate(iso?: string | null): string {
  if (!iso) return '';
  const day = iso.slice(0, 10);
  if (day === localDate()) return 'Today';
  if (day === localDate(-1)) return 'Yesterday';
  if (day === localDate(1)) return 'Tomorrow';
  return parseDateWithoutTimezone(day).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function daysFromToday(iso: string): number {
  const ms = parseDateWithoutTimezone(iso).getTime() - parseDateWithoutTimezone(localDate()).getTime();
  return Math.round(ms / 86_400_000);
}

/* ---------- Labels ---------- */

export const titleCase = (value: string) =>
  value.toLowerCase().split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** Most common field jobs first. */
export const EVENT_TYPES: EventType[] = [
  EventType.HEALTH_CHECK, EventType.DEWORMING,
  EventType.DELICING, EventType.MITE_TREATMENT,
  EventType.MEDICATION, EventType.TREATMENT,
  EventType.INJURY, EventType.LAMBING,
  EventType.BREEDING, EventType.BRED,
  EventType.BIRTH, EventType.DEATH,
  EventType.SLAUGHTER, EventType.SOLD,
  EventType.OTHER,
];

export const animalName = (a: Pick<Animal, 'name' | 'tag_number'>) => a.name || `Tag ${a.tag_number}`;

export function animalKind(a: Pick<Animal, 'animal_type' | 'sheep_gender' | 'chicken_gender'>): string {
  if (a.animal_type === AnimalType.SHEEP && a.sheep_gender) return titleCase(a.sheep_gender);
  if (a.animal_type === AnimalType.CHICKEN && a.chicken_gender) return titleCase(a.chicken_gender);
  return titleCase(a.animal_type);
}

export const locationName = (l: Location) => (l.paddock_name ? `${l.name} - ${l.paddock_name}` : l.name);

export function animalSubtitle(a: Animal): string {
  return [
    animalKind(a),
    a.name ? `Tag ${a.tag_number}` : null,
    a.current_location ? locationName(a.current_location) : null,
  ].filter(Boolean).join(' · ');
}

export function matchesAnimal(a: Animal, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const place = a.current_location ? locationName(a.current_location) : '';
  return [a.name, a.tag_number, place].some(v => v?.toLowerCase().includes(q));
}

export const byAnimalName = (a: Animal, b: Animal) =>
  animalName(a).localeCompare(animalName(b), undefined, { numeric: true });

/* ---------- Saving ---------- */

export type Sent<T> = { queued: false; data: T } | { queued: true };

/**
 * The API client stores a write in the offline queue when there is no signal and then
 * rejects with `isQueued`. For the person holding the phone that is a successful save.
 */
export async function sendOrQueue<T>(request: Promise<{ data: T }>): Promise<Sent<T>> {
  try {
    const response = await request;
    return { queued: false, data: response.data };
  } catch (error) {
    if ((error as { isQueued?: boolean }).isQueued) return { queued: true };
    throw error;
  }
}

export function errorText(error: unknown): string {
  const e = error as { response?: { data?: { detail?: unknown } }; code?: string };
  const detail = e?.response?.data?.detail;
  if (typeof detail === 'string') return detail;
  if (e?.code === 'ERR_NETWORK') return 'No signal. Try again when you are connected.';
  return 'That did not save. Please try again.';
}

/* ---------- Navigation ---------- */

/** Leave the current screen: back to wherever we came from, or to `fallback`. */
export function useExit(fallback = '/'): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  return () => {
    if (location.key !== 'default') navigate(-1);
    else navigate(fallback, { replace: true });
  };
}
