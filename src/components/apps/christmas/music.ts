/**
 * 圣诞树背景音乐：Web Audio 实时合成，**不加载任何音频文件**。
 *
 * 为什么不用 mp3：圣诞歌几乎都有版权，仓库里塞一首既增加体积又有授权风险；
 * 而 Jingle Bells（1857）是公有领域，用钟琴音色现场合成反而更贴「八音盒 + 雪夜」的氛围，
 * 离线、零请求、可循环无限长。
 *
 * 浏览器自动播放策略要求**用户手势之后**才能出声，所以 start() 必须在点击/触摸回调里调；
 * 页面会在首次交互时自动调一次，也提供手动开关。
 */

/** 速度：八分音符一步，104 BPM 约每步 0.29s */
const BPM = 104
const STEP_SECONDS = 60 / BPM / 2

/** 8 小节 × 8 个八分音符的旋律（MIDI 音高，0 = 休止）：Jingle Bells 主歌 */
const MELODY: number[] = [
  64, 64, 64, 0, 64, 64, 64, 0,
  64, 67, 60, 62, 64, 0, 0, 0,
  65, 65, 65, 65, 65, 64, 64, 0,
  64, 62, 62, 64, 62, 0, 67, 0,
  64, 64, 64, 0, 64, 64, 64, 0,
  64, 67, 60, 62, 64, 0, 0, 0,
  65, 65, 65, 65, 65, 64, 64, 0,
  67, 67, 65, 62, 60, 0, 0, 0,
]

/** 每小节的和弦（C – C – F – G – C – C – F – C）与低音根音 */
const CHORDS: number[][] = [
  [60, 64, 67],
  [60, 64, 67],
  [65, 69, 72],
  [67, 71, 74],
  [60, 64, 67],
  [60, 64, 67],
  [65, 69, 72],
  [60, 64, 67],
]
const BASS: number[] = [48, 48, 53, 55, 48, 48, 53, 48]

const MASTER_LEVEL = 0.62

function midiToFreq(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12)
}

/** 一段带衰减的白噪声，用作雪橇铃的「叮」 */
function createNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * 0.2)
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < length; i++) {
    const decay = 1 - i / length
    data[i] = (Math.random() * 2 - 1) * decay ** 6
  }
  return buffer
}

export interface ChristmasMusic {
  /** 开始播放（幂等）。必须由用户手势触发，否则浏览器会拒绝出声 */
  start: () => void
  /** 停止调度并把音量淡到 0，已调度的余音自然收尾 */
  stop: () => void
  dispose: () => void
}

export function createChristmasMusic(): ChristmasMusic {
  let ctx: AudioContext | null = null
  let master: GainNode | null = null
  let noise: AudioBuffer | null = null
  let timer = 0
  let nextTime = 0
  let step = 0

  function ensureContext(): AudioContext | null {
    if (ctx) return ctx
    const Ctor =
      typeof window !== 'undefined'
        ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined
    if (!Ctor) return null
    ctx = new Ctor()
    master = ctx.createGain()
    master.gain.value = 0
    // 压缩器兜底：钟琴叠加延迟后峰值可能碰到 0dB，压一下避免爆音
    const compressor = ctx.createDynamicsCompressor()
    compressor.threshold.value = -16
    compressor.knee.value = 12
    compressor.ratio.value = 3
    compressor.attack.value = 0.006
    compressor.release.value = 0.22
    master.connect(compressor)
    compressor.connect(ctx.destination)

    // 一条短延迟当作简易混响：钟琴要有「空场」的尾巴，否则像手机铃声
    const delay = ctx.createDelay(1)
    delay.delayTime.value = 0.27
    const feedback = ctx.createGain()
    feedback.gain.value = 0.3
    const wet = ctx.createGain()
    wet.gain.value = 0.22
    master.connect(delay)
    delay.connect(feedback)
    feedback.connect(delay)
    delay.connect(wet)
    wet.connect(ctx.destination)

    noise = createNoiseBuffer(ctx)
    return ctx
  }

  function playBell(midi: number, time: number, duration: number, level: number) {
    if (!ctx || !master) return
    const freq = midiToFreq(midi)
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0.0001, time)
    gain.gain.exponentialRampToValueAtTime(level, time + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration)
    gain.connect(master)

    // 非整数倍泛音（2.01 / 3.02 / 4.98）让音色像金属钟琴而不是纯正弦
    const partials: Array<[number, number, OscillatorType]> = [
      [1, 1, 'sine'],
      [2.01, 0.34, 'sine'],
      [3.02, 0.16, 'triangle'],
      [4.98, 0.07, 'sine'],
    ]
    for (const [mult, amp, type] of partials) {
      const osc = ctx.createOscillator()
      osc.type = type
      osc.frequency.value = freq * mult
      const partialGain = ctx.createGain()
      partialGain.gain.value = amp
      osc.connect(partialGain)
      partialGain.connect(gain)
      osc.start(time)
      osc.stop(time + duration + 0.05)
    }
  }

  function playBass(midi: number, time: number, duration: number) {
    if (!ctx || !master) return
    const freq = midiToFreq(midi)
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0.0001, time)
    gain.gain.linearRampToValueAtTime(0.26, time + 0.05)
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration)
    const lowpass = ctx.createBiquadFilter()
    lowpass.type = 'lowpass'
    lowpass.frequency.value = 620
    gain.connect(lowpass)
    lowpass.connect(master)

    for (const [mult, type] of [[1, 'sine'], [2, 'triangle']] as Array<[number, OscillatorType]>) {
      const osc = ctx.createOscillator()
      osc.type = type
      osc.frequency.value = freq * mult
      const partialGain = ctx.createGain()
      partialGain.gain.value = mult === 1 ? 1 : 0.25
      osc.connect(partialGain)
      partialGain.connect(gain)
      osc.start(time)
      osc.stop(time + duration + 0.05)
    }
  }

  function playPad(freqs: number[], time: number, duration: number) {
    if (!ctx || !master) return
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0.0001, time)
    gain.gain.linearRampToValueAtTime(0.055, time + 0.55)
    gain.gain.linearRampToValueAtTime(0.0001, time + duration)
    gain.connect(master)

    for (const midi of freqs) {
      for (const detune of [-5, 5]) {
        const osc = ctx.createOscillator()
        osc.type = 'triangle'
        osc.frequency.value = midiToFreq(midi)
        osc.detune.value = detune
        const partialGain = ctx.createGain()
        partialGain.gain.value = 0.33
        osc.connect(partialGain)
        partialGain.connect(gain)
        osc.start(time)
        osc.stop(time + duration + 0.08)
      }
    }
  }

  function playSleigh(time: number) {
    if (!ctx || !master || !noise) return
    const src = ctx.createBufferSource()
    src.buffer = noise
    const highpass = ctx.createBiquadFilter()
    highpass.type = 'highpass'
    highpass.frequency.value = 5200
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0.06, time)
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.19)
    src.connect(highpass)
    highpass.connect(gain)
    gain.connect(master)
    src.start(time)
    src.stop(time + 0.21)
  }

  function scheduleStep(index: number, when: number) {
    const midi = MELODY[index]
    if (midi > 0) playBell(midi, when, 1.05, 0.3)
    if (index % 4 === 0) playSleigh(when)
    if (index % 8 === 0) {
      const bar = Math.floor(index / 8)
      playPad(CHORDS[bar], when, STEP_SECONDS * 7.4)
      playBass(BASS[bar], when, STEP_SECONDS * 3.4)
    }
    if (index % 8 === 4) {
      const bar = Math.floor(index / 8)
      playBass(BASS[bar] + 7, when, STEP_SECONDS * 2.6)
    }
  }

  function tick() {
    if (!ctx) return
    const horizon = ctx.currentTime + 0.45
    while (nextTime < horizon) {
      scheduleStep(step % MELODY.length, nextTime)
      step += 1
      nextTime += STEP_SECONDS
    }
  }

  function stopScheduler() {
    if (timer) {
      window.clearInterval(timer)
      timer = 0
    }
    if (ctx && master) {
      const now = ctx.currentTime
      master.gain.cancelScheduledValues(now)
      master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), now)
      master.gain.linearRampToValueAtTime(0.0001, now + 0.45)
    }
  }

  const api: ChristmasMusic = {
    start() {
      const audio = ensureContext()
      if (!audio || !master) return
      if (audio.state === 'suspended') void audio.resume()
      if (timer) return
      const now = audio.currentTime
      master.gain.cancelScheduledValues(now)
      master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), now)
      master.gain.linearRampToValueAtTime(MASTER_LEVEL, now + 0.8)
      nextTime = now + 0.12
      step = 0
      timer = window.setInterval(tick, 120)
    },
    stop: stopScheduler,
    dispose() {
      stopScheduler()
      if (ctx) {
        void ctx.close()
        ctx = null
        master = null
        noise = null
      }
    },
  }

  return api
}
