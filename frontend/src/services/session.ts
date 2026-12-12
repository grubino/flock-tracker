/** Who is signed in right now, read straight from storage (the same place the API client reads it). */

export function getAuthToken(): string | null {
  return localStorage.getItem('auth_token');
}

/** Lower-cased email of the signed-in user, or null when nobody is signed in. */
export function getSignedInEmail(): string | null {
  try {
    const raw = localStorage.getItem('user_data');
    const email = raw ? (JSON.parse(raw) as { email?: unknown }).email : null;
    return typeof email === 'string' && email ? email.toLowerCase() : null;
  } catch {
    return null;
  }
}
