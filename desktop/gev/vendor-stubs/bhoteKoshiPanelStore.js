// JARVIS stand-in for the Bhote Koshi panel store: the panel is never populated.
import { defineStore } from 'pinia'
import { shallowRef } from 'vue'

export const useBhoteKoshiPanelStore = defineStore('gev-bhote-koshi-panel', () => {
  const panel = shallowRef(null)
  const controls = shallowRef(null)
  return { panel, publish: () => {}, controls, connect: () => {} }
})
