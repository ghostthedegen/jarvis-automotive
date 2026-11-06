/**
 * The voice-check model's folder under public/models (scripts/vendor.mjs), and
 * its identity in a stored voice profile: a profile made with another model is
 * not comparable and is not used. Its own module so the worker can share it
 * without importing the page's code.
 */
export const SPEAKER_MODEL = 'wespeaker-voxceleb-resnet34-LM'
