import { places } from '../data/world';

// Build-time content fingerprint invalidates the browser cache when any record changes.
const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(places)));
export const recordsVersion = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 12);
