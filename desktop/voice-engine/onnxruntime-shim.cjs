'use strict'
// The native runtime stays out of the bundle: it ships in resources\voice as
// real files, because a .node addon and its DLL cannot run from inside the asar.
const path = require('node:path')
const Module = require('node:module')

const hit = process.argv.find((a) => a.startsWith('--voice-dir='))
const ort = path.join(hit ? hit.slice('--voice-dir='.length) : '', 'ort')
// Lets onnxruntime-node find its sibling, onnxruntime-common.
process.env.NODE_PATH = ort
Module._initPaths()
module.exports = require(path.join(ort, 'onnxruntime-node'))
