// JARVIS stand-in for the Nepal scene rules: no minimum hold, visuals unchanged, nothing to cancel.
export const nepalScenePresentation = {
  minimumHoldSec: () => 0,
  resolveVisual: (_shot, visual) => visual,
  cancelMotion: () => {},
}
