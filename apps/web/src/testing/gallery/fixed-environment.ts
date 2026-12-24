// The same picture on every run: the clock starts at 20/12/2026 10:15 in Vietnam (and runs on, so timers still work)
// and "random" element ids repeat. Imported first by main.ts, before anything reads the time.
const START = Date.UTC(2026, 11, 20, 3, 15)
const shift = START - Date.now()
const RealDate = Date
const now = () => RealDate.now() + shift

globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, newTarget) => Reflect.construct(target, args.length > 0 ? args : [now()], newTarget) as Date,
  get: (target, key) => (key === 'now' ? now : (Reflect.get(target, key) as unknown)),
})

let seed = 1
Math.random = () => {
  seed = (seed * 16_807) % 2_147_483_647
  return seed / 2_147_483_647
}
