/**
 * An offline gazetteer: well-known places and their coordinates. Names and
 * coordinates are plain facts, kept here so a spoken "show Tokyo on the globe"
 * never sends a place name to anyone; only the numbers go to God's Eye.
 *
 * Matching is exact after normalisation (case, accents, punctuation, a leading
 * "the") against a name or one of its aliases. No fuzzy matching, and no
 * ambiguous names (there is no bare "Springfield", "Georgia" or "Washington").
 */

export type Place = { name: string; lat: number; lon: number; alt: number }

const CITY = 150_000
const COUNTRY = 4_000_000
const BIG = 9_000_000

/** name, lat, lon, altitude in metres, aliases */
type Row = [string, number, number, number, string[]?]

const ROWS: Row[] = [
  // cities
  ['Tokyo', 35.6762, 139.6503, CITY],
  ['London', 51.5072, -0.1276, CITY],
  ['Paris', 48.8566, 2.3522, CITY],
  ['New York', 40.7128, -74.006, CITY, ['new york city', 'nyc', 'manhattan']],
  ['Los Angeles', 34.0522, -118.2437, CITY, ['la']],
  ['San Francisco', 37.7749, -122.4194, CITY, ['sf']],
  ['Chicago', 41.8781, -87.6298, CITY],
  ['Houston', 29.7604, -95.3698, CITY],
  ['Austin', 30.2672, -97.7431, CITY],
  ['Seattle', 47.6062, -122.3321, CITY],
  ['Miami', 25.7617, -80.1918, CITY],
  ['Boston', 42.3601, -71.0589, CITY],
  ['Washington DC', 38.9072, -77.0369, CITY, ['dc', 'washington d c']],
  ['Las Vegas', 36.1699, -115.1398, CITY],
  ['Toronto', 43.6532, -79.3832, CITY],
  ['Vancouver', 49.2827, -123.1207, CITY],
  ['Montreal', 45.5019, -73.5674, CITY],
  ['Mexico City', 19.4326, -99.1332, CITY],
  ['Havana', 23.1136, -82.3666, CITY],
  ['Bogota', 4.711, -74.0721, CITY],
  ['Lima', -12.0464, -77.0428, CITY],
  ['Santiago', -33.4489, -70.6693, CITY],
  ['Buenos Aires', -34.6037, -58.3816, CITY],
  ['Sao Paulo', -23.5558, -46.6396, CITY],
  ['Rio de Janeiro', -22.9068, -43.1729, CITY, ['rio']],
  ['Caracas', 10.4806, -66.9036, CITY],
  ['Dublin', 53.3498, -6.2603, CITY],
  ['Edinburgh', 55.9533, -3.1883, CITY],
  ['Manchester', 53.4808, -2.2426, CITY],
  ['Madrid', 40.4168, -3.7038, CITY],
  ['Barcelona', 41.3851, 2.1734, CITY],
  ['Lisbon', 38.7223, -9.1393, CITY],
  ['Rome', 41.9028, 12.4964, CITY],
  ['Milan', 45.4642, 9.19, CITY],
  ['Venice', 45.4408, 12.3155, CITY],
  ['Berlin', 52.52, 13.405, CITY],
  ['Munich', 48.1351, 11.582, CITY],
  ['Amsterdam', 52.3676, 4.9041, CITY],
  ['Brussels', 50.8503, 4.3517, CITY],
  ['Vienna', 48.2082, 16.3738, CITY],
  ['Zurich', 47.3769, 8.5417, CITY],
  ['Geneva', 46.2044, 6.1432, CITY],
  ['Prague', 50.0755, 14.4378, CITY],
  ['Warsaw', 52.2297, 21.0122, CITY],
  ['Budapest', 47.4979, 19.0402, CITY],
  ['Copenhagen', 55.6761, 12.5683, CITY],
  ['Stockholm', 59.3293, 18.0686, CITY],
  ['Oslo', 59.9139, 10.7522, CITY],
  ['Helsinki', 60.1699, 24.9384, CITY],
  ['Tallinn', 59.437, 24.7536, CITY],
  ['Athens', 37.9838, 23.7275, CITY],
  ['Istanbul', 41.0082, 28.9784, CITY],
  ['Kyiv', 50.4501, 30.5234, CITY, ['kiev']],
  ['Moscow', 55.7558, 37.6173, CITY],
  ['Saint Petersburg', 59.9311, 30.3609, CITY, ['st petersburg']],
  ['Reykjavik', 64.1466, -21.9426, CITY],
  ['Cairo', 30.0444, 31.2357, CITY],
  ['Lagos', 6.5244, 3.3792, CITY],
  ['Nairobi', -1.2921, 36.8219, CITY],
  ['Johannesburg', -26.2041, 28.0473, CITY],
  ['Cape Town', -33.9249, 18.4241, CITY],
  ['Casablanca', 33.5731, -7.5898, CITY],
  ['Addis Ababa', 9.03, 38.74, CITY],
  ['Accra', 5.6037, -0.187, CITY],
  ['Dubai', 25.2048, 55.2708, CITY],
  ['Abu Dhabi', 24.4539, 54.3773, CITY],
  ['Doha', 25.2854, 51.531, CITY],
  ['Riyadh', 24.7136, 46.6753, CITY],
  ['Jerusalem', 31.7683, 35.2137, CITY],
  ['Tel Aviv', 32.0853, 34.7818, CITY],
  ['Tehran', 35.6892, 51.389, CITY],
  ['Baghdad', 33.3152, 44.3661, CITY],
  ['Karachi', 24.8607, 67.0011, CITY],
  ['Delhi', 28.6139, 77.209, CITY, ['new delhi']],
  ['Mumbai', 19.076, 72.8777, CITY, ['bombay']],
  ['Bangalore', 12.9716, 77.5946, CITY, ['bengaluru']],
  ['Kolkata', 22.5726, 88.3639, CITY, ['calcutta']],
  ['Dhaka', 23.8103, 90.4125, CITY],
  ['Kathmandu', 27.7172, 85.324, CITY],
  ['Colombo', 6.9271, 79.8612, CITY],
  ['Bangkok', 13.7563, 100.5018, CITY],
  ['Singapore', 1.3521, 103.8198, CITY],
  ['Kuala Lumpur', 3.139, 101.6869, CITY],
  ['Jakarta', -6.2088, 106.8456, CITY],
  ['Manila', 14.5995, 120.9842, CITY],
  ['Hanoi', 21.0278, 105.8342, CITY],
  ['Ho Chi Minh City', 10.8231, 106.6297, CITY, ['saigon']],
  ['Hong Kong', 22.3193, 114.1694, CITY],
  ['Shanghai', 31.2304, 121.4737, CITY],
  ['Beijing', 39.9042, 116.4074, CITY, ['peking']],
  ['Shenzhen', 22.5431, 114.0579, CITY],
  ['Taipei', 25.033, 121.5654, CITY],
  ['Seoul', 37.5665, 126.978, CITY],
  ['Osaka', 34.6937, 135.5023, CITY],
  ['Kyoto', 35.0116, 135.7681, CITY],
  ['Sydney', -33.8688, 151.2093, CITY],
  ['Melbourne', -37.8136, 144.9631, CITY],
  ['Brisbane', -27.4698, 153.0251, CITY],
  ['Perth', -31.9505, 115.8605, CITY],
  ['Auckland', -36.8485, 174.7633, CITY],
  ['Wellington', -41.2865, 174.7762, CITY],
  ['Honolulu', 21.3069, -157.8583, CITY],
  ['Anchorage', 61.2181, -149.9003, CITY],
  // countries
  ['United Kingdom', 54.0, -2.5, COUNTRY, ['uk', 'britain', 'great britain']],
  ['United States', 39.8, -98.6, COUNTRY, ['usa', 'us', 'america', 'united states of america', 'the states']],
  ['Canada', 56.1, -106.3, COUNTRY],
  ['Mexico', 23.6, -102.5, COUNTRY],
  ['Brazil', -10.8, -52.9, COUNTRY],
  ['Argentina', -38.4, -63.6, COUNTRY],
  ['France', 46.6, 2.4, COUNTRY],
  ['Germany', 51.2, 10.4, COUNTRY],
  ['Spain', 40.2, -3.7, COUNTRY],
  ['Italy', 42.8, 12.6, COUNTRY],
  ['Ireland', 53.2, -8.0, COUNTRY],
  ['Norway', 64.5, 11.5, COUNTRY],
  ['Sweden', 62.0, 15.0, COUNTRY],
  ['Finland', 64.5, 26.3, COUNTRY],
  ['Poland', 52.1, 19.4, COUNTRY],
  ['Ukraine', 49.0, 31.4, COUNTRY],
  ['Turkey', 39.0, 35.2, COUNTRY],
  ['Russia', 61.5, 99.0, BIG],
  ['Egypt', 26.8, 30.8, COUNTRY],
  ['South Africa', -29.0, 25.1, COUNTRY],
  ['Nigeria', 9.1, 8.7, COUNTRY],
  ['Kenya', 0.2, 37.9, COUNTRY],
  ['Saudi Arabia', 24.0, 45.1, COUNTRY],
  ['Iran', 32.4, 53.7, COUNTRY],
  ['India', 22.9, 79.6, COUNTRY],
  ['Pakistan', 30.4, 69.3, COUNTRY],
  ['China', 35.9, 104.2, BIG],
  ['Japan', 37.6, 138.0, COUNTRY],
  ['South Korea', 36.4, 127.8, COUNTRY],
  ['Thailand', 15.1, 101.0, COUNTRY],
  ['Indonesia', -2.5, 118.0, COUNTRY],
  ['Australia', -25.7, 134.5, BIG],
  ['New Zealand', -41.8, 172.8, COUNTRY],
  // regions
  ['Europe', 54.5, 15.3, BIG],
  ['Asia', 34.0, 100.0, 20_000_000],
  ['Africa', 1.6, 17.3, 15_000_000],
  ['North America', 48.0, -100.0, 15_000_000],
  ['South America', -15.0, -60.0, 15_000_000],
  ['Antarctica', -82.9, 0.0, 12_000_000],
  ['the Arctic', 85.0, 0.0, 8_000_000, ['arctic']],
  ['Middle East', 29.3, 42.5, BIG],
  ['Scandinavia', 62.0, 15.0, BIG],
  ['the Alps', 46.5, 9.5, 600_000, ['alps']],
  ['the Mediterranean', 35.0, 18.0, BIG, ['mediterranean']],
  ['the Caribbean', 17.0, -75.0, BIG, ['caribbean']],
  ['the Sahara', 23.0, 12.0, BIG, ['sahara']],
  ['the Himalayas', 28.0, 85.0, 1_200_000, ['himalayas']],
  ['Hawaii', 20.8, -156.3, 500_000],
  ['Greenland', 72.0, -40.0, BIG],
  ['Iceland', 64.9, -18.6, 1_200_000],
  ['the Pacific', 0.0, -160.0, 20_000_000, ['pacific', 'pacific ocean']],
  ['the Atlantic', 25.0, -40.0, 20_000_000, ['atlantic', 'atlantic ocean']],
  ['the Indian Ocean', -20.0, 80.0, 20_000_000, ['indian ocean']],
  ['the North Pole', 90.0, 0.0, BIG, ['north pole']],
  ['the South Pole', -90.0, 0.0, BIG, ['south pole']],
]

const TO_PLACE = (r: Row): Place => ({ name: r[0], lat: r[1], lon: r[2], alt: r[3] })

export const PLACES: readonly Place[] = ROWS.map(TO_PLACE)

/** Lower case, accents folded, punctuation gone, a leading "the" dropped. */
export function normalisePlace(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '')
}

const INDEX = new Map<string, Place>()
/** Every normalised key with the row it came from, for the collision test. */
export const KEYS: [string, string][] = []
for (const r of ROWS) {
  for (const k of [r[0], ...(r[4] ?? [])]) {
    const key = normalisePlace(k)
    KEYS.push([key, r[0]])
    if (!INDEX.has(key)) INDEX.set(key, TO_PLACE(r))
  }
}

/** The place for an exact name, or null. Never guesses. */
export function resolvePlace(name: string): Place | null {
  return INDEX.get(normalisePlace(name)) ?? null
}
