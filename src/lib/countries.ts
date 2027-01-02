/**
 * ISO 3166-1 alpha-2 country utilities for the country-first checkout.
 *
 * The Gamma Markets spec (kind 30406 `country` tags) uses ISO 3166-1 alpha-2
 * codes, so the checkout works in codes end-to-end — display names come from
 * the browser's own `Intl.DisplayNames` (localised, no bundled name table).
 */

// The order processor runs from its own Docker build context. Share its
// ISO table so checkout and invoicing accept exactly the same destinations.
import { COUNTRY_CODES } from '../../order-service/lib/countryCodes.js';
export { COUNTRY_CODES, toAlpha2 } from '../../order-service/lib/countryCodes.js';

/** Localised display name for a country code (falls back to the code itself). */
export function countryName(code: string): string {
  try {
    const names = new Intl.DisplayNames(undefined, { type: 'region' });
    return names.of(code.toUpperCase()) || code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

export interface CountryEntry {
  code: string;
  name: string;
}

/** All countries as {code, name}, sorted by localised display name. */
export function allCountries(): CountryEntry[] {
  return COUNTRY_CODES.map((code) => ({ code, name: countryName(code) })).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

/**
 * Best-effort ship-to default from the browser locale (e.g. "en-GB" -> "GB").
 * Returns undefined when the locale has no usable region subtag.
 */
export function detectLocaleCountry(): string | undefined {
  try {
    const locale = navigator.language;
    const region = new Intl.Locale(locale).region;
    return region && COUNTRY_CODES.includes(region.toUpperCase())
      ? region.toUpperCase()
      : undefined;
  } catch {
    return undefined;
  }
}
