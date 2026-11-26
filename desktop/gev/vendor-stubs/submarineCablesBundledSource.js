// JARVIS stand-in: the TeleGeography submarine cable data is CC BY-NC-SA 3.0 and is not vendored.
// The layer asks for it, gets a plain failure and reports itself as unavailable.
export function createBundledCableSource() {
  return {
    label: 'TeleGeography (not included in JARVIS)', // i18n-ignore: data provider name
    async fetch() {
      throw new Error('submarine cable data is not included in this build')
    },
  }
}
