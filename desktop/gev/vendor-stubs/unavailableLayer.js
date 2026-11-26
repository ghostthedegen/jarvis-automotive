// JARVIS stand-in for a God's Eye layer whose data is not vendored. It registers under the real id, so layer
// state, scenes and the catalog metadata still line up, but it draws nothing, never enables, and reports itself
// as unavailable. Only the calls the client makes on an event layer are implemented.
export function createUnavailableLayer(id, name) {
  const none = () => {}
  return {
    id,
    name,
    showInTogglePanel: false,
    icon: '',
    source: 'not included in JARVIS',
    updateInterval: 0,
    init: async () => {},
    enable: async () => {},
    disable: async () => {},
    update: async () => true,
    destroy: none,
    attachDataManager: none,
    attachMapStackController: none,
    attachSceneController: none,
    cancelSceneMotion: none,
    setParams: none,
    getParams: () => ({}),
    getStats: () => ({ count: 0, status: 'unavailable', source: 'not included in JARVIS', coverage: '' }),
    getPlaybackState: () => ({ enabled: false, playing: false, progress: 0, split: 0 }),
    getCinematicState: () => null,
  }
}
