// Carousel units are a full card width; velocity is card widths per second.
const EDGE = .26
const SPRING = 15
const PROJECT_SECONDS = .15

export const boundFeature = (position: number, last: number) => Math.max(0, Math.min(position, last))

export function featurePosition(raw: number, last: number) {
  const edge = boundFeature(raw, last)
  const over = raw - edge
  return edge + over * EDGE / (EDGE + Math.abs(over))
}

export type GestureSample = { time: number; position: number }
export function recordFeatureSample(samples: GestureSample[], time: number, position: number) {
  // A short, recent window ignores earlier movement and releases after a hold.
  const first = samples.findIndex((sample) => time - sample.time <= 100)
  if (first === -1) samples.length = 0
  else if (first > 0) samples.splice(0, first)
  samples.push({ time, position })
  if (samples.length > 8) samples.shift()
}

export function featureVelocity(samples: GestureSample[], releasedAt: number) {
  const first = samples[0]
  const last = samples.at(-1)
  if (!first || !last || releasedAt - last.time > 75 || last.time - first.time < 16) return 0
  return Math.max(-5, Math.min(5, (last.position - first.position) * 1000 / (last.time - first.time)))
}

export function featureDestination(position: number, velocity: number, last: number) {
  return boundFeature(Math.round(position + velocity * PROJECT_SECONDS), last)
}

// Analytic, critically-damped spring. Starts from the presented value and
// release velocity, doesn't integrate across dropped frames, and is naturally
// interruptible by a new pointer. The caller supplies the animation clock.
export function featureSpring(start: number, target: number, velocity: number, seconds: number) {
  const offset = start - target
  const term = velocity + SPRING * offset
  const decay = Math.exp(-SPRING * seconds)
  return {
    position: target + (offset + term * seconds) * decay,
    velocity: (velocity - SPRING * term * seconds) * decay,
  }
}
