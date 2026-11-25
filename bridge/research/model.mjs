/**
 * What the engine needs from a model, whichever one it is (fake-model.mjs for
 * tests and demos, anthropic-model.mjs for the real thing):
 *
 *   search({ subtopic:{id,title,query}, date, signal }) -> { results:[{url,title,pageAge}], evidence:[{url,text}], usage }
 *   synthesize({ topic, evidence:[{id,text}], signal }) -> { claims, conflicts, usage }      (validated by schema.synthReply)
 *   compose({ kind, topic, claims, signal })            -> block spec                        (validated by schema.composeReply[kind])
 *
 * `usage` is { tokens: number }. Every method rejects with a ModelError
 * carrying one of schema.ERR_CODES. A model never produces a URL the search
 * tool did not return, a source id or any markup: the engine owns all of those.
 */

export class ModelError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'ModelError'
    this.code = code
  }
}

export const MODEL_METHODS = Object.freeze(['search', 'synthesize', 'compose'])
