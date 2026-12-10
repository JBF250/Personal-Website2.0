import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import pistolModelUrl from '../../assets/models/ServicePistol.glb?url'
import suppressorModelUrl from '../../assets/models/Suppressor.glb?url'
import silencedShotUrl from '../../assets/audio/silenced-shot-2.mp3?url'
import silencedCrackUrl from '../../assets/audio/silenced-shot-1.wav?url'

export type AimMode = 'static' | 'moving' | 'precision'
export type AimState = 'idle' | 'playing' | 'paused' | 'finished'

export interface AimConfig {
  mode: AimMode
  duration: number
  sensitivity: number
  fov: number
}

export interface AimStats {
  score: number
  hits: number
  shots: number
  accuracy: number
  combo: number
  bestCombo: number
  timeLeft: number
  ammo: number
  magSize: number
  reloading: boolean
  reloadProgress: number
  ads: boolean
}

export interface AimResult
  extends Omit<AimStats, 'ammo' | 'magSize' | 'reloading' | 'reloadProgress' | 'ads'> {
  avgReaction: number
  missed: number
}

export interface AimTrainerHandle {
  start: () => void
  resume: () => void
  stop: () => void
}

interface AimTrainerProps {
  config: AimConfig
  onStateChange?: (state: AimState) => void
  onStatsUpdate?: (stats: AimStats) => void
  onHit?: (perfect: boolean) => void
  onFinish?: (result: AimResult) => void
}

interface ModeConfig {
  radius: number
  lifetime: number
  maxActive: number
  spawnInterval: number
  moving: boolean
  color: number
  core: number
}

const MODES: Record<AimMode, ModeConfig> = {
  static: { radius: 0.62, lifetime: 3.4, maxActive: 5, spawnInterval: 0.42, moving: false, color: 0x22d3ee, core: 0xecfeff },
  moving: { radius: 0.55, lifetime: 3.6, maxActive: 4, spawnInterval: 0.55, moving: true, color: 0x818cf8, core: 0xe0e7ff },
  precision: { radius: 0.34, lifetime: 2.7, maxActive: 6, spawnInterval: 0.46, moving: false, color: 0xfb923c, core: 0xfff7ed },
}

const ROOM = { minX: -10, maxX: 10, minY: 1.3, maxY: 6.4, minZ: -30, maxZ: -8 }
// 玩家可活动范围（网格大厅）
const ARENA = { minX: -12, maxX: 12, minZ: -31, maxZ: 4 }
const MAG_SIZE = 12
const RELOAD_TIME = 1.6

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v)
const rand = (a: number, b: number) => a + Math.random() * (b - a)
const damp = (cur: number, target: number, lambda: number, dt: number) =>
  cur + (target - cur) * (1 - Math.exp(-lambda * dt))

type TargetKind = 'normal' | 'golden' | 'decoy'

interface TargetData {
  group: THREE.Group
  face: THREE.Mesh
  base: THREE.Vector3
  axis: 'x' | 'y'
  amp: number
  speed: number
  phase: number
  born: number
  expireAt: number
  radius: number
  kind: TargetKind
}

// ---------------- 音效（WebAudio 实时合成，无外部素材） ----------------
class Sfx {
  private ctx: AudioContext | null = null
  private noise: AudioBuffer | null = null
  private master: GainNode | null = null
  private shaper: WaveShaperNode | null = null
  private reverb: ConvolverNode | null = null
  private samples: Record<string, AudioBuffer> = {}
  private samplesLoading = false

  ensure() {
    if (!this.ctx) {
      try {
        const ctx = new AudioContext()
        this.ctx = ctx

        const len = Math.floor(ctx.sampleRate * 0.5)
        const buf = ctx.createBuffer(1, len, ctx.sampleRate)
        const data = buf.getChannelData(0)
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
        this.noise = buf

        const master = ctx.createGain()
        master.gain.value = 0.95
        const comp = ctx.createDynamicsCompressor()
        comp.threshold.value = -14
        comp.knee.value = 10
        comp.ratio.value = 3.5
        comp.attack.value = 0.004
        comp.release.value = 0.16
        master.connect(comp).connect(ctx.destination)
        this.master = master

        // 轻度饱和：给枪声增加冲击力和"厚度"
        const shaper = ctx.createWaveShaper()
        const curve = new Float32Array(1024)
        for (let i = 0; i < 1024; i++) {
          const x = (i / 1023) * 2 - 1
          curve[i] = Math.tanh(x * 2.6)
        }
        shaper.curve = curve
        shaper.oversample = '2x'
        shaper.connect(master)
        this.shaper = shaper

        // 短促的室内混响，让枪声有空间感
        const irLen = Math.floor(ctx.sampleRate * 0.22)
        const ir = ctx.createBuffer(2, irLen, ctx.sampleRate)
        for (let ch = 0; ch < 2; ch++) {
          const d = ir.getChannelData(ch)
          for (let i = 0; i < irLen; i++) {
            const k = 1 - i / irLen
            d[i] = (Math.random() * 2 - 1) * k * k * k * 0.7
          }
        }
        const conv = ctx.createConvolver()
        conv.buffer = ir
        conv.connect(master)
        this.reverb = conv
      } catch {
        return
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => undefined)
    this.loadSamples()
  }

  /** 加载 CC0 消音枪声素材（OpenGameArt / Freesound 公共领域） */
  private loadSamples() {
    const ctx = this.ctx
    if (!ctx || this.samplesLoading) return
    this.samplesLoading = true
    const list: [string, string][] = [
      ['shot', silencedShotUrl],
      ['crack', silencedCrackUrl],
    ]
    for (const [key, url] of list) {
      fetch(url)
        .then((r) => r.arrayBuffer())
        .then((buf) => ctx.decodeAudioData(buf))
        .then((buffer) => {
          this.samples[key] = buffer
        })
        .catch(() => undefined)
    }
  }

  /** 播放素材，统一经过饱和与混响总线 */
  private playSample(buf: AudioBuffer, t: number, rate: number, gain: number, wet: number) {
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = rate
    const g = ctx.createGain()
    g.gain.value = gain
    src.connect(g)
    g.connect(this.shaper ?? this.master!)
    if (this.reverb) {
      const send = ctx.createGain()
      send.gain.value = wet
      g.connect(send).connect(this.reverb)
    }
    src.start(t)
  }

  private get ready() {
    return !!(this.ctx && this.noise && this.master)
  }

  /** 噪声脉冲：枪口气流、机械刮擦、脚步 */
  private burst(
    t: number,
    dur: number,
    type: BiquadFilterType,
    freq: number,
    q: number,
    gain: number,
    wet = 0.22
  ) {
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = this.noise!
    src.playbackRate.value = rand(0.92, 1.08)
    const filt = ctx.createBiquadFilter()
    filt.type = type
    filt.frequency.value = freq
    filt.Q.value = q
    const g = ctx.createGain()
    g.gain.setValueAtTime(gain, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    src.connect(filt).connect(g)
    g.connect(this.shaper ?? this.master!)
    if (this.reverb) {
      const send = ctx.createGain()
      send.gain.value = wet
      g.connect(send).connect(this.reverb)
    }
    src.start(t, Math.random() * 0.25, dur + 0.03)
  }

  /** 音调脉冲：低频冲击、金属咔哒、提示音 */
  private tone(
    t: number,
    type: OscillatorType,
    f0: number,
    f1: number,
    dur: number,
    gain: number,
    wet = 0.12
  ) {
    const ctx = this.ctx!
    const osc = ctx.createOscillator()
    osc.type = type
    osc.frequency.setValueAtTime(f0, t)
    osc.frequency.exponentialRampToValueAtTime(Math.max(18, f1), t + dur)
    const g = ctx.createGain()
    g.gain.setValueAtTime(gain, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(g)
    g.connect(this.shaper ?? this.master!)
    if (this.reverb) {
      const send = ctx.createGain()
      send.gain.value = wet
      g.connect(send).connect(this.reverb)
    }
    osc.start(t)
    osc.stop(t + dur + 0.02)
  }

  /** 消音手枪：真实素材为主 + 低频冲击补强 + 套筒机械声 */
  shoot() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    const shot = this.samples.shot
    const crack = this.samples.crack

    if (shot) {
      this.playSample(shot, now, rand(0.94, 1.06), 0.95, 0.3)
      // 素材本身偏干，补一层低频闷响增加力量
      this.tone(now, 'sine', 145, 42, 0.16, 0.45, 0.22)
      this.tone(now + 0.004, 'triangle', 92, 46, 0.11, 0.22, 0.16)
      if (crack) this.playSample(crack, now + 0.002, rand(0.98, 1.04), 0.3, 0.12)
      // 套筒回位
      this.burst(now + 0.06, 0.04, 'bandpass', 2600, 2, 0.08, 0.18)
      return
    }

    // 素材尚未解码完成时的合成兜底
    this.tone(now, 'sine', 150, 38, 0.17, 0.6, 0.25)
    this.tone(now + 0.004, 'triangle', 95, 45, 0.12, 0.28, 0.2)
    this.burst(now, 0.11, 'bandpass', 420, 0.7, 0.5, 0.3)
    this.burst(now + 0.002, 0.075, 'bandpass', 1300, 0.8, 0.42, 0.25)
    this.burst(now + 0.006, 0.04, 'highpass', 3600, 0.7, 0.22, 0.15)
    this.tone(now + 0.01, 'square', 2400, 900, 0.03, 0.07, 0.1)
    this.burst(now + 0.05, 0.045, 'bandpass', 2600, 2, 0.08, 0.18)
  }

  /** 空仓击锤声 */
  empty() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    this.tone(now, 'square', 2600, 1700, 0.018, 0.045, 0.05)
    this.burst(now, 0.03, 'bandpass', 2800, 2, 0.09, 0.05)
  }

  /** 按下弹匣释放钮 */
  magOut() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    this.tone(now, 'square', 1800, 1200, 0.02, 0.04, 0.04)
    this.burst(now + 0.01, 0.1, 'bandpass', 1150, 1.2, 0.1, 0.1)
    this.burst(now + 0.08, 0.09, 'lowpass', 700, 0.8, 0.06, 0.08)
  }

  /** 弹匣插入 */
  magIn() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    this.tone(now, 'sine', 170, 72, 0.09, 0.16, 0.14)
    this.burst(now, 0.05, 'bandpass', 1900, 1.4, 0.12, 0.12)
    this.tone(now + 0.045, 'square', 1500, 950, 0.025, 0.05, 0.05)
  }

  /** 拉套筒上膛 */
  rack() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    this.burst(now, 0.045, 'bandpass', 2300, 1.4, 0.16, 0.12)
    this.tone(now + 0.01, 'square', 2100, 900, 0.03, 0.05, 0.06)
    this.burst(now + 0.13, 0.05, 'bandpass', 2700, 1.8, 0.14, 0.12)
    this.tone(now + 0.14, 'square', 1700, 800, 0.028, 0.045, 0.06)
  }

  penalty() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    this.tone(now, 'sawtooth', 240, 78, 0.19, 0.12, 0.1)
  }

  /** 命中钢靶的金属声 */
  hit(perfect: boolean) {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    this.tone(now, 'sine', perfect ? 1760 : 1240, perfect ? 1760 : 1240, 0.16, 0.16, 0.3)
    this.tone(now + 0.004, 'sine', perfect ? 2640 : 1860, perfect ? 2640 : 1860, 0.09, 0.07, 0.2)
    this.burst(now, 0.03, 'highpass', 4200, 0.7, 0.08, 0.15)
  }

  finish() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    ;[660, 880, 1180].forEach((f, i) => this.tone(now + i * 0.11, 'sine', f, f, 0.22, 0.11, 0.2))
  }

  /** 脚步 */
  step() {
    if (!this.ready) return
    const now = this.ctx!.currentTime + 0.001
    this.burst(now, 0.06, 'lowpass', 380, 0.8, 0.05, 0.06)
    this.tone(now, 'sine', 96, 58, 0.07, 0.05, 0.05)
  }
}

// ---------------- 粒子池 ----------------
class AimParticles {
  readonly points: THREE.Points
  private readonly max = 180
  private readonly pos: Float32Array
  private readonly col: Float32Array
  private readonly vel: Float32Array
  private readonly life: Float32Array
  private cursor = 0

  constructor(scene: THREE.Scene) {
    this.pos = new Float32Array(this.max * 3)
    this.col = new Float32Array(this.max * 3)
    this.vel = new Float32Array(this.max * 3)
    this.life = new Float32Array(this.max)
    for (let i = 0; i < this.max; i++) this.pos[i * 3 + 1] = -999
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3))
    const mat = new THREE.PointsMaterial({
      size: 0.16,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    this.points = new THREE.Points(geo, mat)
    this.points.frustumCulled = false
    scene.add(this.points)
  }

  burst(p: THREE.Vector3, color: number, count: number, speed = 6) {
    const r = ((color >> 16) & 0xff) / 255
    const g = ((color >> 8) & 0xff) / 255
    const b = (color & 0xff) / 255
    for (let n = 0; n < count; n++) {
      const i = this.cursor
      this.cursor = (this.cursor + 1) % this.max
      const i3 = i * 3
      this.pos[i3] = p.x
      this.pos[i3 + 1] = p.y
      this.pos[i3 + 2] = p.z
      this.vel[i3] = rand(-1, 1) * speed
      this.vel[i3 + 1] = rand(-1, 1) * speed
      this.vel[i3 + 2] = rand(-1, 1) * speed
      this.col[i3] = r
      this.col[i3 + 1] = g
      this.col[i3 + 2] = b
      this.life[i] = rand(0.25, 0.55)
    }
  }

  update(dt: number) {
    let dirty = false
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue
      const i3 = i * 3
      this.life[i] -= dt
      if (this.life[i] <= 0) {
        this.pos[i3 + 1] = -999
      } else {
        this.vel[i3 + 1] -= 2.5 * dt
        this.pos[i3] += this.vel[i3] * dt
        this.pos[i3 + 1] += this.vel[i3 + 1] * dt
        this.pos[i3 + 2] += this.vel[i3 + 2] * dt
      }
      dirty = true
    }
    if (dirty) {
      const attrs = this.points.geometry.attributes
      attrs.position.needsUpdate = true
      attrs.color.needsUpdate = true
    }
  }

  dispose() {
    this.points.geometry.dispose()
    ;(this.points.material as THREE.Material).dispose()
    this.points.parent?.remove(this.points)
  }
}

// ---------------- 引擎 ----------------
interface EngineCallbacks {
  getConfig: () => AimConfig
  onState: (s: AimState) => void
  onStats: (s: AimStats) => void
  onHit: (perfect: boolean) => void
  onFinish: (r: AimResult) => void
}

class AimGame {
  private readonly container: HTMLElement
  private readonly cb: EngineCallbacks

  private readonly scene = new THREE.Scene()
  private readonly camera: THREE.PerspectiveCamera
  private readonly renderer: THREE.WebGLRenderer
  private readonly clock = new THREE.Clock()
  private readonly raycaster = new THREE.Raycaster()
  private readonly center = new THREE.Vector2(0, 0)
  private readonly particles: AimParticles
  private readonly sfx = new Sfx()

  private raf = 0
  private disposed = false
  private resizeObserver: ResizeObserver | null = null
  private state: AimState = 'idle'

  private yaw = 0
  private pitch = 0
  private ads = false
  private recoil = 0
  private flashTimer = 0
  private swayX = 0
  private swayY = 0

  private targets: TargetData[] = []
  private hittables: THREE.Mesh[] = []
  private elapsed = 0
  private spawnTimer = 0
  private statTimer = 0
  private modeCfg: ModeConfig = MODES.static
  private runMode: AimMode = 'static'

  private stats = {
    score: 0,
    hits: 0,
    shots: 0,
    combo: 0,
    bestCombo: 0,
    missed: 0,
    reactionSum: 0,
    reactionCount: 0,
  }

  // 共享资源
  private readonly geos: THREE.BufferGeometry[] = []
  private readonly mats: THREE.Material[] = []
  private readonly textures: THREE.Texture[] = []
  private readonly plateGeo = new THREE.CylinderGeometry(1, 1, 0.09, 44, 1, false)
  private readonly rimGeo = new THREE.TorusGeometry(1, 0.05, 6, 44)
  private readonly bossGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.07, 20)
  private readonly targetSideMat: THREE.MeshStandardMaterial
  private readonly targetBackMat: THREE.MeshStandardMaterial
  private readonly targetCapMats: Partial<Record<TargetKind, THREE.MeshStandardMaterial>> = {}
  private readonly targetBossMats: Partial<Record<TargetKind, THREE.MeshBasicMaterial>> = {}
  private readonly targetTextures: Partial<Record<TargetKind, THREE.CanvasTexture>> = {}
  private readonly glowMat: THREE.SpriteMaterial
  private readonly gun: THREE.Group
  private readonly muzzle: THREE.Mesh
  private readonly muzzleLight: THREE.PointLight
  private proceduralGun: THREE.Group | null = null
  private gunLoading = false
  private gunMixer: THREE.AnimationMixer | null = null
  private gunClips: Record<string, THREE.AnimationClip> = {}
  private sight: THREE.Group | null = null
  private dotSprite: THREE.Sprite | null = null
  private sightY = 0.115

  // 玩家移动
  private readonly keys = new Set<string>()
  private readonly playerPos = new THREE.Vector3(0, 1.7, 0)
  private walkPhase = 0
  private stepTimer = 0
  private strafeLean = 0

  // 弹药 / 换弹
  private ammo = MAG_SIZE
  private reloading = false
  private reloadT = 0
  private reloadStage = 0

  // 输入绑定（用于 dispose）
  private readonly onKeyDown: (e: KeyboardEvent) => void
  private readonly onKeyUp: (e: KeyboardEvent) => void
  private readonly onMouseMove: (e: MouseEvent) => void
  private readonly onMouseDown: (e: MouseEvent) => void
  private readonly onMouseUp: (e: MouseEvent) => void
  private readonly onLockChange: () => void
  private readonly onContextMenu: (e: Event) => void

  constructor(container: HTMLElement, cb: EngineCallbacks) {
    this.container = container
    this.cb = cb
    const w = Math.max(1, container.clientWidth)
    const h = Math.max(1, container.clientHeight)

    this.camera = new THREE.PerspectiveCamera(cb.getConfig().fov, w / h, 0.05, 160)
    this.camera.position.set(0, 1.7, 0)
    this.camera.rotation.order = 'YXZ'

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(w, h)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.1
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.domElement.style.touchAction = 'none'
    this.renderer.domElement.style.cursor = 'crosshair'
    container.appendChild(this.renderer.domElement)

    this.particles = new AimParticles(this.scene)

    // 靶体材质（靶面贴图在每局开始时按模式配色重建）
    this.targetSideMat = new THREE.MeshStandardMaterial({ color: 0x2a3542, roughness: 0.55, metalness: 0.7 })
    this.targetBackMat = new THREE.MeshStandardMaterial({ color: 0x1a222c, roughness: 0.82, metalness: 0.45 })
    this.mats.push(this.targetSideMat, this.targetBackMat)
    this.geos.push(this.plateGeo, this.rimGeo, this.bossGeo)

    // 目标外发光
    const glowCanvas = document.createElement('canvas')
    glowCanvas.width = 64
    glowCanvas.height = 64
    const gctx = glowCanvas.getContext('2d')!
    const grd = gctx.createRadialGradient(32, 32, 0, 32, 32, 32)
    grd.addColorStop(0, 'rgba(255,255,255,0.95)')
    grd.addColorStop(0.35, 'rgba(120,230,255,0.45)')
    grd.addColorStop(1, 'rgba(0,0,0,0)')
    gctx.fillStyle = grd
    gctx.fillRect(0, 0, 64, 64)
    const glowTex = new THREE.CanvasTexture(glowCanvas)
    glowTex.colorSpace = THREE.SRGBColorSpace
    this.textures.push(glowTex)
    this.glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.75,
    })
    this.mats.push(this.glowMat)

    this.setupEnvironment()
    this.gun = this.createGun()
    this.camera.add(this.gun)
    this.scene.add(this.camera)
    // 照亮武器模型的小范围补光
    const gunLight = new THREE.PointLight(0xeaf6ff, 3.2, 2.4, 2)
    gunLight.position.set(0.2, 0.1, 0.3)
    this.camera.add(gunLight)
    this.muzzle = this.gun.getObjectByName('muzzle') as THREE.Mesh
    this.muzzleLight = new THREE.PointLight(0xffd9a0, 0, 8, 2)
    this.muzzleLight.position.set(0, 0.055, -0.72)
    this.gun.add(this.muzzleLight)
    // 红点瞄准镜（程序化枪械与外部模型共用）
    this.sight = this.createSight()
    this.gun.add(this.sight)
    this.placeSight(0.1125, -0.03)
    this.loadGunModel()

    // 输入
    this.onMouseMove = (e) => this.handleMouseMove(e)
    this.onMouseDown = (e) => this.handleMouseDown(e)
    this.onMouseUp = (e) => this.handleMouseUp(e)
    this.onLockChange = () => this.handleLockChange()
    this.onContextMenu = (e) => e.preventDefault()
    this.onKeyUp = (e) => {
      this.keys.delete(e.key.toLowerCase())
    }
    this.onKeyDown = (e) => {
      const key = e.key.toLowerCase()
      if (this.state === 'playing') {
        this.keys.add(key)
        if (key === ' ' || key.startsWith('arrow')) e.preventDefault()
        if (key === 'r') this.startReload()
      }
      if (key === 'escape' && this.state === 'playing') {
        this.keys.clear()
        this.ads = false
        if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock?.()
        this.state = 'paused'
        this.cb.onState('paused')
      }
    }
    document.addEventListener('mousemove', this.onMouseMove)
    document.addEventListener('mousedown', this.onMouseDown)
    document.addEventListener('mouseup', this.onMouseUp)
    document.addEventListener('pointerlockchange', this.onLockChange)
    this.renderer.domElement.addEventListener('contextmenu', this.onContextMenu)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)

    this.resizeObserver = new ResizeObserver(() => this.onResize())
    this.resizeObserver.observe(this.container)
    this.onResize()

    this.clock.start()
    this.raf = requestAnimationFrame(this.loop)
  }

  // -------- 场景：纯网格 + 几盏灯 --------
  private setupEnvironment() {
    this.scene.background = new THREE.Color(0x03060c)
    this.scene.fog = new THREE.FogExp2(0x03060c, 0.013)

    // 只保留几盏灯作为光源
    this.scene.add(new THREE.HemisphereLight(0x9fc6ff, 0x070c14, 0.5))

    const key = new THREE.SpotLight(0xeaf6ff, 900, 90, Math.PI / 5, 0.6, 1.6)
    key.position.set(0, 18, -10)
    key.target.position.set(0, 1.6, -24)
    this.scene.add(key, key.target)

    const lampL = new THREE.PointLight(0x38bdf8, 160, 40, 2)
    lampL.position.set(-10, 7, -10)
    const lampR = new THREE.PointLight(0xf472b6, 140, 40, 2)
    lampR.position.set(10, 7, -10)
    const lampTop = new THREE.PointLight(0xeaf6ff, 120, 45, 2)
    lampTop.position.set(0, 11, -22)
    this.scene.add(lampL, lampR, lampTop)

    // 灰色网格墙体（不透明，网格纹理贴图而不是半透明线框）
    const gridCanvas = document.createElement('canvas')
    gridCanvas.width = gridCanvas.height = 128
    const gctx = gridCanvas.getContext('2d')!
    gctx.fillStyle = '#6f7884'
    gctx.fillRect(0, 0, 128, 128)
    gctx.strokeStyle = '#5b646f'
    gctx.lineWidth = 2
    for (let i = 0; i <= 128; i += 32) {
      gctx.beginPath()
      gctx.moveTo(i, 0)
      gctx.lineTo(i, 128)
      gctx.stroke()
      gctx.beginPath()
      gctx.moveTo(0, i)
      gctx.lineTo(128, i)
      gctx.stroke()
    }
    gctx.strokeStyle = '#49515b'
    gctx.lineWidth = 3
    gctx.strokeRect(1.5, 1.5, 125, 125)

    const makeWall = (w: number, h: number, repeatX: number, repeatY: number) => {
      const tex = new THREE.CanvasTexture(gridCanvas)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.wrapS = THREE.RepeatWrapping
      tex.wrapT = THREE.RepeatWrapping
      tex.repeat.set(repeatX, repeatY)
      this.textures.push(tex)
      const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.94, metalness: 0.04 })
      this.mats.push(mat)
      const geo = new THREE.PlaneGeometry(w, h)
      this.geos.push(geo)
      return new THREE.Mesh(geo, mat)
    }

    const floor = makeWall(80, 64, 40, 32)
    floor.rotation.x = -Math.PI / 2
    floor.position.set(0, 0, -14)
    this.scene.add(floor)

    const ceiling = makeWall(80, 64, 40, 32)
    ceiling.rotation.x = Math.PI / 2
    ceiling.position.set(0, 12, -14)
    this.scene.add(ceiling)

    const backWall = makeWall(80, 12, 40, 6)
    backWall.position.set(0, 6, -40)
    this.scene.add(backWall)

    for (const x of [-14, 14]) {
      const side = makeWall(64, 12, 32, 6)
      side.rotation.y = x < 0 ? Math.PI / 2 : -Math.PI / 2
      side.position.set(x, 6, -14)
      this.scene.add(side)
    }
  }

  private createGun(): THREE.Group {
    const g = new THREE.Group()
    g.position.set(0.32, -0.28, -0.7)
    g.rotation.y = -0.04

    const slideMat = new THREE.MeshStandardMaterial({ color: 0x3b4757, roughness: 0.28, metalness: 0.85 })
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x232c38, roughness: 0.5, metalness: 0.55 })
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x171f2a, roughness: 0.92, metalness: 0.08 })
    const suppMat = new THREE.MeshStandardMaterial({ color: 0x2b333e, roughness: 0.38, metalness: 0.78 })
    const sightMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0xffffff, emissiveIntensity: 0.9 })
    const accent = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x22d3ee, emissiveIntensity: 1.2 })
    this.mats.push(slideMat, frameMat, gripMat, suppMat, sightMat, accent)

    // 程序化枪身单独成组，外部模型加载完成后整体隐藏
    const body = new THREE.Group()
    g.add(body)
    this.proceduralGun = body

    const box = (
      mat: THREE.Material,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      rx = 0
    ) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
      this.geos.push(m.geometry)
      m.position.set(x, y, z)
      m.rotation.x = rx
      body.add(m)
      return m
    }

    // 套筒 / 套筒座
    box(slideMat, 0.105, 0.115, 0.5, 0, 0.055, -0.12)
    box(frameMat, 0.095, 0.082, 0.42, 0, -0.033, -0.06)

    // 握把（后倾）
    const grip = box(gripMat, 0.096, 0.33, 0.155, 0, -0.175, 0.115, -0.22)
    grip.rotation.x = -0.22
    box(gripMat, 0.104, 0.03, 0.18, 0, -0.335, 0.152, -0.22)

    // 扳机护圈 + 扳机
    const guard = new THREE.Mesh(new THREE.TorusGeometry(0.058, 0.011, 6, 16, Math.PI), frameMat)
    this.geos.push(guard.geometry)
    guard.rotation.set(Math.PI / 2, 0, 0)
    guard.position.set(0, -0.085, -0.015)
    body.add(guard)
    box(frameMat, 0.018, 0.058, 0.014, 0, -0.072, 0.005)

    // 消音器
    const suppressor = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.34, 18), suppMat)
    this.geos.push(suppressor.geometry)
    suppressor.rotation.x = Math.PI / 2
    suppressor.position.set(0, 0.055, -0.545)
    body.add(suppressor)
    for (const z of [-0.42, -0.5, -0.66]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0535, 0.006, 6, 18), frameMat)
      this.geos.push(ring.geometry)
      ring.position.set(0, 0.055, z)
      body.add(ring)
    }

    // 准星 / 照门
    box(sightMat, 0.014, 0.026, 0.018, 0, 0.124, -0.335)
    box(frameMat, 0.05, 0.02, 0.02, 0, 0.124, 0.095)
    box(sightMat, 0.009, 0.014, 0.018, -0.016, 0.131, 0.095)
    box(sightMat, 0.009, 0.014, 0.018, 0.016, 0.131, 0.095)

    // 套筒防滑纹
    for (let i = 0; i < 3; i++) {
      box(frameMat, 0.108, 0.088, 0.012, 0, 0.052, 0.045 + i * 0.026)
    }

    // 消音器尾端的状态指示灯
    box(accent, 0.018, 0.018, 0.008, 0.04, 0.09, 0.08)

    // 枪口微光（消音器几乎没有明火）
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffd9a0,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.mats.push(flashMat)
    const muzzle = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.12), flashMat)
    this.geos.push(muzzle.geometry)
    muzzle.position.set(0, 0.055, -0.72)
    muzzle.name = 'muzzle'
    muzzle.visible = false
    g.add(muzzle)

    return g
  }

  /** 红点瞄准镜：底座 + 支架 + 镜片 + 红点 */
  private createSight(): THREE.Group {
    const g = new THREE.Group()
    const mountMat = new THREE.MeshStandardMaterial({ color: 0x1b2430, roughness: 0.42, metalness: 0.8 })
    const glassMat = new THREE.MeshBasicMaterial({
      color: 0x8fe9ff,
      transparent: true,
      opacity: 0.13,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const dotMat = new THREE.SpriteMaterial({
      map: this.makeDotTexture(),
      color: 0xff2f2f,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    })
    this.mats.push(mountMat, glassMat, dotMat)

    const base = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.016, 0.11), mountMat)
    base.position.set(0, 0.008, 0)
    const postL = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.058, 0.1), mountMat)
    postL.position.set(-0.041, 0.044, 0)
    const postR = new THREE.Mesh(postL.geometry, mountMat)
    postR.position.set(0.041, 0.044, 0)
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.093, 0.012, 0.1), mountMat)
    bridge.position.set(0, 0.079, 0)
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.062, 0.055), glassMat)
    glass.position.set(0, 0.047, -0.006)

    this.dotSprite = new THREE.Sprite(dotMat)
    this.dotSprite.scale.setScalar(0.0075)
    this.dotSprite.position.set(0, 0.047, -0.012)
    this.dotSprite.visible = false

    this.geos.push(base.geometry, postL.geometry, bridge.geometry, glass.geometry)
    g.add(base, postL, postR, bridge, glass, this.dotSprite)
    return g
  }

  /** 按枪身顶部高度与安装位置安放瞄具 */
  private placeSight(topY: number, z: number) {
    if (!this.sight) return
    this.sight.position.set(0, topY + 0.004, z)
    // 红点中心 = 镜组基准 + 红点局部高度，ADS 时用它把红点对到画面正中心
    this.sightY = topY + 0.004 + 0.047
  }

  private makeDotTexture(): THREE.CanvasTexture {
    const size = 128
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')!
    const grd = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
    grd.addColorStop(0, 'rgba(255,120,120,1)')
    grd.addColorStop(0.1, 'rgba(255,40,40,1)')
    grd.addColorStop(0.18, 'rgba(255,20,20,0.55)')
    grd.addColorStop(0.34, 'rgba(255,0,0,0.12)')
    grd.addColorStop(1, 'rgba(255,0,0,0)')
    ctx.fillStyle = grd
    ctx.fillRect(0, 0, size, size)
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    this.textures.push(tex)
    return tex
  }

  /** 加载免费枪械模型（3DAssets.dev FPS Weapons pack，CC0）并装配消音器 */
  private loadGunModel() {
    if (this.gunLoading) return
    this.gunLoading = true
    const loader = new GLTFLoader()
    Promise.all([
      loader.loadAsync(pistolModelUrl),
      loader.loadAsync(suppressorModelUrl),
    ])
      .then(([pistol, suppressor]) => {
        if (this.disposed) return

        const pistolModel = pistol.scene
        pistolModel.updateMatrixWorld(true)
        const pbox = new THREE.Box3().setFromObject(pistolModel)

        const suppModel = suppressor.scene
        suppModel.updateMatrixWorld(true)
        const sbox = new THREE.Box3().setFromObject(suppModel)
        const suppLen = sbox.max.z - sbox.min.z
        const suppDia = sbox.max.y - sbox.min.y
        const suppCenter = new THREE.Vector3()
        sbox.getCenter(suppCenter)

        // 枪口在 +Z 方向，枪管轴线略低于滑套上沿
        const boreY = pbox.max.y - suppDia * 0.62
        suppModel.position.set(
          -suppCenter.x,
          boreY - suppCenter.y,
          pbox.max.z + suppLen / 2 - 0.008 - suppCenter.z
        )

        const assembly = new THREE.Group()
        assembly.add(pistolModel, suppModel)
        // 让枪口朝向相机前方（-Z）
        assembly.rotation.y = Math.PI
        assembly.scale.setScalar(2.05)
        assembly.updateMatrixWorld(true)

        const rawBox = new THREE.Box3().setFromObject(assembly)
        // 对齐到程序化枪身的位置：枪尾贴近相机，握把位于视线下方
        assembly.position.set(
          -(rawBox.max.x + rawBox.min.x) / 2,
          -0.14 - (rawBox.max.y + rawBox.min.y) / 2,
          0.14 - rawBox.max.z
        )

        this.gun.add(assembly)
        this.gun.updateMatrixWorld(true)
        if (this.proceduralGun) this.proceduralGun.visible = false

        // 换算到枪身局部坐标，用来安放瞄具与枪口光
        const invGun = new THREE.Matrix4().copy(this.gun.matrixWorld).invert()
        const localBox = new THREE.Box3().setFromObject(assembly).applyMatrix4(invGun)

        // 红点镜装在滑套顶部靠后
        this.placeSight(localBox.max.y, localBox.max.z - 0.1)

        // 枪口微光对齐到消音器前端
        const suppWorld = new THREE.Vector3()
        suppModel.getWorldPosition(suppWorld)
        this.gun.worldToLocal(suppWorld)
        this.muzzle.position.set(suppWorld.x, suppWorld.y, localBox.min.z - 0.01)
        this.muzzleLight.position.copy(this.muzzle.position)

        // 换弹动画：使用模型自带的弹匣 / 套筒动画
        this.gunMixer = new THREE.AnimationMixer(pistolModel)
        const clips: Record<string, THREE.AnimationClip> = {}
        for (const clip of pistol.animations) clips[clip.name] = clip
        this.gunClips = clips
      })
      .catch(() => {
        // 加载失败保留程序化枪械
        this.gunLoading = false
      })
  }

  // -------- 输入 --------
  private handleMouseMove(e: MouseEvent) {
    if (this.state !== 'playing') return
    if (document.pointerLockElement !== this.renderer.domElement) return
    const cfg = this.cb.getConfig()
    const fovScale = this.camera.fov / 80
    const sens = 0.0021 * cfg.sensitivity * (this.ads ? 0.55 : 1) * fovScale
    this.yaw -= e.movementX * sens
    this.pitch = clamp(this.pitch - e.movementY * sens, -1.15, 1.15)
    this.swayX = clamp(this.swayX - e.movementX * 0.00035, -0.045, 0.045)
    this.swayY = clamp(this.swayY - e.movementY * 0.00035, -0.045, 0.045)
  }

  private handleMouseDown(e: MouseEvent) {
    if (this.state !== 'playing') return
    const locked = document.pointerLockElement === this.renderer.domElement
    // 指针锁定失败时的兜底：直接点击画布也能射击
    if (!locked && e.target !== this.renderer.domElement) return
    if (e.button === 0) this.shoot()
    else if (e.button === 2 && !this.reloading) this.ads = true
  }

  private handleMouseUp(e: MouseEvent) {
    if (e.button === 2) this.ads = false
  }

  private handleLockChange() {
    const locked = document.pointerLockElement === this.renderer.domElement
    if (!locked && this.state === 'playing') {
      this.keys.clear()
      this.ads = false
      this.state = 'paused'
      this.cb.onState('paused')
    } else if (locked && this.state === 'paused') {
      this.state = 'playing'
      this.cb.onState('playing')
    }
  }

  private requestLock() {
    const el = this.renderer.domElement
    try {
      const p = el.requestPointerLock?.() as unknown as Promise<void> | undefined
      if (p && typeof p.catch === 'function') p.catch(() => undefined)
    } catch {
      /* 忽略：浏览器不支持指针锁定 */
    }
  }

  // -------- 目标 --------
  private spawnTarget() {
    const cfg = this.modeCfg
    const progress = clamp(this.elapsed / Math.max(1, this.cb.getConfig().duration), 0, 1)

    // 目标类型：普通 / 金靶（高分）/ 诱饵靶（误击扣分）
    let kind: TargetKind = 'normal'
    const roll = Math.random()
    if (this.elapsed > 6 && roll < 0.14) kind = 'decoy'
    else if (roll > 0.86) kind = 'golden'

    const sizeScale = kind === 'golden' ? 0.8 : kind === 'decoy' ? 1.05 : 1
    const radius = cfg.radius * sizeScale * rand(0.94, 1.06)

    const group = new THREE.Group()
    group.position.set(
      rand(ROOM.minX, ROOM.maxX),
      rand(ROOM.minY, ROOM.maxY),
      rand(ROOM.minZ, ROOM.maxZ)
    )
    group.scale.setScalar(radius)

    // 靶面：带环数贴图的钢板靶（圆柱侧壁为金属，正面为靶纸）
    const capMat = this.targetCapMats[kind] ?? this.targetCapMats.normal
    const plate = new THREE.Mesh(this.plateGeo, [
      this.targetSideMat,
      capMat as THREE.Material,
      this.targetBackMat,
    ])
    plate.rotation.x = Math.PI / 2
    group.add(plate)

    // 外圈金属包边
    const rim = new THREE.Mesh(this.rimGeo, this.targetSideMat)
    rim.position.z = 0.045
    group.add(rim)

    // 中心凸起的靶心
    const bossMat = this.targetBossMats[kind] ?? this.targetBossMats.normal
    const boss = new THREE.Mesh(this.bossGeo, bossMat as THREE.Material)
    boss.rotation.x = Math.PI / 2
    boss.position.z = 0.075
    group.add(boss)

    const glow = new THREE.Sprite(this.glowMat)
    glow.scale.setScalar(3.4)
    glow.position.z = -0.03
    group.add(glow)

    const lifetime = cfg.lifetime * (1 - progress * 0.28) * (kind === 'golden' ? 0.82 : 1)

    const data: TargetData = {
      group,
      face: plate,
      base: group.position.clone(),
      axis: Math.random() < 0.5 ? 'x' : 'y',
      amp: rand(1.2, 2.6),
      speed: rand(0.9, 1.7),
      phase: rand(0, Math.PI * 2),
      born: this.elapsed,
      expireAt: this.elapsed + lifetime,
      radius,
      kind,
    }
    plate.userData.targetData = data
    this.scene.add(group)
    this.targets.push(data)
    this.hittables.push(plate)
  }

  private removeTarget(data: TargetData) {
    this.scene.remove(data.group)
    const i = this.targets.indexOf(data)
    if (i >= 0) this.targets.splice(i, 1)
    const hi = this.hittables.indexOf(data.face)
    if (hi >= 0) this.hittables.splice(hi, 1)
  }

  private clearTargets() {
    for (const t of this.targets) this.scene.remove(t.group)
    this.targets = []
    this.hittables = []
  }

  /** 按模式配色重建三种靶面贴图 */
  private primeTargetTextures() {
    for (const kind of ['normal', 'golden', 'decoy'] as TargetKind[]) {
      const old = this.targetTextures[kind]
      if (old) {
        old.dispose()
        const ti = this.textures.indexOf(old)
        if (ti >= 0) this.textures.splice(ti, 1)
      }
      const color = kind === 'golden' ? 0xffc93c : kind === 'decoy' ? 0xe23b3b : this.modeCfg.color
      const tex = this.makeTargetTexture(kind, color)
      this.targetTextures[kind] = tex

      let cap = this.targetCapMats[kind as TargetKind]
      if (!cap) {
        cap = new THREE.MeshStandardMaterial({
          map: tex,
          emissive: 0xffffff,
          emissiveMap: tex,
          emissiveIntensity: 0.42,
          roughness: 0.62,
          metalness: 0.18,
        })
        this.targetCapMats[kind as TargetKind] = cap
        this.mats.push(cap)
      } else {
        cap.map = tex
        cap.emissiveMap = tex
        cap.needsUpdate = true
      }

      if (!this.targetBossMats[kind as TargetKind]) {
        const boss = new THREE.MeshBasicMaterial({ color })
        this.targetBossMats[kind as TargetKind] = boss
        this.mats.push(boss)
      }
    }
  }

  /** 画一张环数靶纸贴图 */
  private makeTargetTexture(kind: TargetKind, colorHex: number): THREE.CanvasTexture {
    const size = 256
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')!
    const cx = size / 2
    const cy = size / 2
    const R = size / 2 - 2

    const base = new THREE.Color(colorHex)
    const light = base.clone().lerp(new THREE.Color(0xf8fafc), 0.85)
    const dark = base.clone().multiplyScalar(0.3)

    ctx.fillStyle = '#05080e'
    ctx.fillRect(0, 0, size, size)

    // 10 环
    for (let i = 10; i >= 1; i--) {
      ctx.beginPath()
      ctx.arc(cx, cy, (i / 10) * R, 0, Math.PI * 2)
      ctx.fillStyle = `#${(i % 2 === 0 ? light : dark).getHexString()}`
      ctx.fill()
    }

    // 环线
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'
    ctx.lineWidth = 1
    for (let i = 1; i <= 10; i++) {
      ctx.beginPath()
      ctx.arc(cx, cy, (i / 10) * R, 0, Math.PI * 2)
      ctx.stroke()
    }

    // 靶心
    ctx.beginPath()
    ctx.arc(cx, cy, R * 0.075, 0, Math.PI * 2)
    ctx.fillStyle = `#${base.clone().lerp(new THREE.Color(0xffffff), 0.45).getHexString()}`
    ctx.fill()

    // 12 条沿半径的刻度
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'
    ctx.lineWidth = 2
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * R * 0.86, cy + Math.sin(a) * R * 0.86)
      ctx.lineTo(cx + Math.cos(a) * R * 0.97, cy + Math.sin(a) * R * 0.97)
      ctx.stroke()
    }

    if (kind === 'decoy') {
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'
      ctx.lineWidth = size * 0.055
      ctx.lineCap = 'round'
      const k = R * 0.55
      ctx.beginPath()
      ctx.moveTo(cx - k, cy - k)
      ctx.lineTo(cx + k, cy + k)
      ctx.moveTo(cx + k, cy - k)
      ctx.lineTo(cx - k, cy + k)
      ctx.stroke()
    }

    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    this.textures.push(tex)
    return tex
  }

  private shoot() {
    if (this.reloading) return
    if (this.ammo <= 0) {
      this.sfx.empty()
      this.startReload()
      return
    }
    this.ammo--
    this.stats.shots++
    this.sfx.shoot()
    this.recoil = Math.min(this.recoil + 0.1, 0.26)
    this.flashTimer = 0.055
    this.muzzle.visible = true
    this.muzzle.rotation.z = rand(0, Math.PI * 2)
    this.muzzleLight.intensity = 4

    this.raycaster.setFromCamera(this.center, this.camera)
    this.raycaster.far = 120
    const hits = this.raycaster.intersectObjects(this.hittables, false)

    if (this.ammo <= 0) this.startReload()

    if (hits.length === 0) {
      this.stats.combo = 0
      return
    }

    const hit = hits[0]
    const data = (hit.object as THREE.Mesh).userData.targetData as TargetData

    // 红色诱饵靶：误击扣分并断连
    if (data.kind === 'decoy') {
      this.stats.score = Math.max(0, this.stats.score - 150)
      this.stats.combo = 0
      this.particles.burst(data.group.position, 0xef4444, 24, 7)
      this.sfx.penalty()
      this.cb.onHit(false)
      this.removeTarget(data)
      return
    }

    const perfect = hit.point.distanceTo(data.group.position) < data.radius * 0.42

    this.stats.hits++
    this.stats.combo++
    this.stats.bestCombo = Math.max(this.stats.bestCombo, this.stats.combo)
    this.stats.reactionSum += Math.max(0, this.elapsed - data.born)
    this.stats.reactionCount++

    const mult = 1 + Math.min((this.stats.combo - 1) * 0.08, 1.0)
    const base = data.kind === 'golden' ? 300 : 100
    this.stats.score += Math.round(base * mult * (perfect ? 1.5 : 1))

    const burstColor = data.kind === 'golden' ? 0xffd54a : perfect ? 0xffe066 : this.modeCfg.color
    this.particles.burst(data.group.position, burstColor, perfect ? 26 : 16, perfect ? 8 : 6)
    this.sfx.hit(perfect)
    this.cb.onHit(perfect)
    this.removeTarget(data)
  }

  // -------- 移动 / 换弹 --------
  private updateMovement(dt: number) {
    const forward =
      (this.keys.has('w') || this.keys.has('arrowup') ? 1 : 0) -
      (this.keys.has('s') || this.keys.has('arrowdown') ? 1 : 0)
    const strafe =
      (this.keys.has('d') || this.keys.has('arrowright') ? 1 : 0) -
      (this.keys.has('a') || this.keys.has('arrowleft') ? 1 : 0)

    const sprint = this.keys.has('shift') ? 1.7 : 1
    const speed = 4.4 * sprint
    const sin = Math.sin(this.yaw)
    const cos = Math.cos(this.yaw)

    let vx = -sin * forward + cos * strafe
    let vz = -cos * forward - sin * strafe
    const len = Math.hypot(vx, vz)
    if (len > 1e-4) {
      vx /= len
      vz /= len
    }
    const moving = len > 1e-4

    if (moving) {
      this.playerPos.x = clamp(this.playerPos.x + vx * speed * dt, ARENA.minX, ARENA.maxX)
      this.playerPos.z = clamp(this.playerPos.z + vz * speed * dt, ARENA.minZ, ARENA.maxZ)
      this.walkPhase += dt * speed * 2.1
      this.stepTimer -= dt
      if (this.stepTimer <= 0) {
        this.stepTimer = this.ads ? 0.55 : sprint > 1 ? 0.3 : 0.4
        this.sfx.step()
      }
    } else {
      this.stepTimer = 0
    }

    this.strafeLean = damp(this.strafeLean, strafe, 8, dt)

    const bob = moving ? Math.sin(this.walkPhase) * 0.03 * (sprint > 1 ? 1.4 : 1) : 0
    this.camera.position.set(this.playerPos.x, 1.7 + bob, this.playerPos.z)
  }

  private startReload() {
    if (this.reloading || this.ammo >= MAG_SIZE) return
    this.reloading = true
    this.reloadT = 0
    this.reloadStage = 1
    this.ads = false
    this.sfx.magOut()
    this.playGunClip('magazine-open')
    this.emitStats()
  }

  private updateReload(dt: number) {
    if (!this.reloading) return
    this.reloadT += dt
    const p = this.reloadT / RELOAD_TIME
    if (p > 0.55 && this.reloadStage === 1) {
      this.reloadStage = 2
      this.sfx.magIn()
      this.playGunClip('magazine-close')
    }
    if (p > 0.82 && this.reloadStage === 2) {
      this.reloadStage = 3
      this.sfx.rack()
      this.playGunClip('slide-open')
    }
    if (this.reloadT >= RELOAD_TIME) {
      this.reloading = false
      this.ammo = MAG_SIZE
      this.reloadStage = 0
      this.playGunClip('slide-close')
      this.emitStats()
    }
  }

  /** 播放枪械模型自带的弹匣 / 套筒动画 */
  private playGunClip(name: string) {
    const clip = this.gunClips[name]
    if (!this.gunMixer || !clip) return
    this.gunMixer.stopAllAction()
    const action = this.gunMixer.clipAction(clip)
    action.reset()
    action.setLoop(THREE.LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
  }

  // -------- 生命周期 --------
  start() {
    this.clearTargets()
    this.elapsed = 0
    this.spawnTimer = 0
    this.statTimer = 0
    this.yaw = 0
    this.pitch = 0
    this.ads = false
    this.recoil = 0
    this.ammo = MAG_SIZE
    this.reloading = false
    this.reloadT = 0
    this.reloadStage = 0
    this.keys.clear()
    this.playerPos.set(0, 1.7, 0)
    this.camera.position.set(0, 1.7, 0)
    this.camera.rotation.z = 0
    this.stats = { score: 0, hits: 0, shots: 0, combo: 0, bestCombo: 0, missed: 0, reactionSum: 0, reactionCount: 0 }

    const cfg = this.cb.getConfig()
    this.modeCfg = MODES[cfg.mode]
    this.runMode = cfg.mode
    this.primeTargetTextures()
    this.camera.fov = cfg.fov
    this.camera.updateProjectionMatrix()

    this.state = 'playing'
    this.cb.onState('playing')
    this.requestLock()
    this.sfx.ensure()
    this.emitStats()

    // 开局先放 3 个靶
    for (let i = 0; i < 3; i++) this.spawnTarget()
  }

  resume() {
    if (this.state !== 'paused') return
    // 暂停时切换了训练模式 -> 以新配置重新开始
    if (this.cb.getConfig().mode !== this.runMode) {
      this.start()
      return
    }
    this.sfx.ensure()
    this.state = 'playing'
    this.cb.onState('playing')
    this.requestLock()
  }

  stop() {
    if (this.state === 'idle' || this.state === 'finished') return
    this.finish()
  }

  private finish() {
    if (this.state === 'finished') return
    this.state = 'finished'
    this.clearTargets()
    this.keys.clear()
    this.ads = false
    if (this.dotSprite) this.dotSprite.visible = false
    if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock?.()
    this.sfx.finish()
    this.emitStats()
    this.cb.onState('finished')
    this.cb.onFinish(this.buildResult())
  }

  private buildResult(): AimResult {
    const s = this.stats
    return {
      score: s.score,
      hits: s.hits,
      shots: s.shots,
      accuracy: s.shots > 0 ? (s.hits / s.shots) * 100 : 0,
      combo: s.combo,
      bestCombo: s.bestCombo,
      timeLeft: 0,
      avgReaction: s.reactionCount > 0 ? s.reactionSum / s.reactionCount : 0,
      missed: s.missed,
    }
  }

  private emitStats() {
    const s = this.stats
    this.cb.onStats({
      score: s.score,
      hits: s.hits,
      shots: s.shots,
      accuracy: s.shots > 0 ? (s.hits / s.shots) * 100 : 0,
      combo: s.combo,
      bestCombo: s.bestCombo,
      timeLeft: Math.max(0, this.cb.getConfig().duration - this.elapsed),
      ammo: this.ammo,
      magSize: MAG_SIZE,
      reloading: this.reloading,
      reloadProgress: this.reloading ? clamp(this.reloadT / RELOAD_TIME, 0, 1) : 0,
      ads: this.ads,
    })
  }

  private onResize() {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  // -------- 主循环 --------
  private loop = () => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.loop)
    const dt = Math.min(this.clock.getDelta(), 0.05)

    if (this.state === 'playing') this.update(dt)
    else if (this.state === 'paused' || this.state === 'finished' || this.state === 'idle') {
      this.updateIdleVisuals(dt)
    }

    this.renderer.render(this.scene, this.camera)
  }

  private update(dt: number) {
    const cfg = this.cb.getConfig()
    this.elapsed += dt
    if (this.elapsed >= cfg.duration) {
      this.finish()
      return
    }

    // 玩家自由走动
    this.updateMovement(dt)

    // 相机
    this.camera.rotation.y = this.yaw
    this.camera.rotation.x = this.pitch
    this.camera.rotation.z = damp(this.camera.rotation.z, -this.strafeLean * 0.02, 8, dt)
    const targetFov = this.ads ? 45 : cfg.fov
    this.camera.fov = damp(this.camera.fov, targetFov, 14, dt)
    this.camera.updateProjectionMatrix()

    // 换弹进度与模型动画
    this.updateReload(dt)
    this.gunMixer?.update(dt)

    // 枪械后坐 / 摆动 / 开镜位移（开镜时枪身轴线对齐画面中心）
    this.recoil = damp(this.recoil, 0, 16, dt)
    this.swayX = damp(this.swayX, 0, 10, dt)
    this.swayY = damp(this.swayY, 0, 10, dt)
    const reloadOffset = this.reloading
      ? Math.sin(clamp(this.reloadT / RELOAD_TIME, 0, 1) * Math.PI)
      : 0
    const gp = this.ads
      ? { x: 0, y: -this.sightY, z: -0.42 }
      : { x: 0.32, y: -0.28, z: -0.7 }
    // 开镜时彻底锁死枪身偏移与旋转，保证红点严格落在画面中心（即弹着点）
    const swayK = this.ads ? 0 : 1
    this.gun.position.x = damp(this.gun.position.x, gp.x + this.swayX * 0.35 * swayK, 14, dt)
    this.gun.position.y = damp(
      this.gun.position.y,
      gp.y + this.swayY * 0.35 * swayK - reloadOffset * 0.14,
      14,
      dt
    )
    this.gun.position.z = damp(this.gun.position.z, gp.z + this.recoil * 0.45, 16, dt)
    this.gun.rotation.x = damp(
      this.gun.rotation.x,
      this.ads ? 0 : this.recoil * 0.9 + this.swayY * 0.5,
      16,
      dt
    )
    this.gun.rotation.y = damp(this.gun.rotation.y, this.ads ? 0 : this.swayX * 0.8, 14, dt)
    this.gun.rotation.z = damp(this.gun.rotation.z, reloadOffset * 0.85, 10, dt)

    // 红点只在开镜且非换弹时显示
    if (this.dotSprite) this.dotSprite.visible = this.ads && !this.reloading

    if (this.flashTimer > 0) {
      this.flashTimer -= dt
      this.muzzleLight.intensity = Math.max(0, this.muzzleLight.intensity - dt * 160)
      if (this.flashTimer <= 0) {
        this.muzzle.visible = false
        this.muzzleLight.intensity = 0
      }
    }

    // 目标：始终朝向玩家，移动靶做正弦漂移
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i]
      if (this.modeCfg.moving) {
        const v = Math.sin(this.elapsed * t.speed * 2 + t.phase) * t.amp
        if (t.axis === 'x') t.group.position.x = clamp(t.base.x + v, ROOM.minX, ROOM.maxX)
        else t.group.position.y = clamp(t.base.y + v, ROOM.minY, ROOM.maxY)
      }
      t.group.rotation.y = Math.atan2(
        this.camera.position.x - t.group.position.x,
        this.camera.position.z - t.group.position.z
      )
      t.group.rotation.z = Math.sin(this.elapsed * 0.9 + t.phase) * 0.06
      if (this.elapsed > t.expireAt) {
        // 诱饵靶自然消失不打断连击
        if (t.kind !== 'decoy') {
          this.stats.missed++
          this.stats.combo = 0
        }
        this.removeTarget(t)
      }
    }

    // 生成（随时间推进加快）
    this.spawnTimer -= dt
    if (this.spawnTimer <= 0 && this.targets.length < this.modeCfg.maxActive) {
      this.spawnTarget()
      const progress = clamp(this.elapsed / Math.max(1, cfg.duration), 0, 1)
      this.spawnTimer = this.modeCfg.spawnInterval * (1 - progress * 0.35) * rand(0.85, 1.2)
    }

    this.particles.update(dt)
    this.statTimer += dt
    if (this.statTimer >= 0.05) {
      this.statTimer = 0
      this.emitStats()
    }
  }

  private updateIdleVisuals(dt: number) {
    this.recoil = damp(this.recoil, 0, 10, dt)
    this.gun.position.z = damp(this.gun.position.z, -0.7, 10, dt)
    this.gun.rotation.x = damp(this.gun.rotation.x, 0, 10, dt)
    this.gun.rotation.z = damp(this.gun.rotation.z, 0, 10, dt)
    if (this.dotSprite) this.dotSprite.visible = false
    this.particles.update(dt)
    if (this.flashTimer > 0) {
      this.flashTimer -= dt
      if (this.flashTimer <= 0) {
        this.muzzle.visible = false
        this.muzzleLight.intensity = 0
      }
    }
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.resizeObserver?.disconnect()
    document.removeEventListener('mousemove', this.onMouseMove)
    document.removeEventListener('mousedown', this.onMouseDown)
    document.removeEventListener('mouseup', this.onMouseUp)
    document.removeEventListener('pointerlockchange', this.onLockChange)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    this.renderer.domElement.removeEventListener('contextmenu', this.onContextMenu)
    if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock?.()

    this.keys.clear()
    this.gunMixer?.stopAllAction()
    this.gunMixer = null
    this.particles.dispose()
    this.renderer.forceContextLoss()
    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
    for (const g of this.geos) g.dispose()
    for (const m of this.mats) m.dispose()
    for (const t of this.textures) t.dispose()
    this.gun.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry?.dispose()
        const mat = o.material
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
        else mat?.dispose()
      }
    })
  }
}

// ---------------- React 包装 ----------------
const AimTrainerGame = forwardRef<AimTrainerHandle, AimTrainerProps>(function AimTrainerGame(
  { config, onStateChange, onStatsUpdate, onHit, onFinish },
  ref
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const gameRef = useRef<AimGame | null>(null)
  const cbRef = useRef({ config, onStateChange, onStatsUpdate, onHit, onFinish })
  cbRef.current = { config, onStateChange, onStatsUpdate, onHit, onFinish }

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const game = new AimGame(el, {
      getConfig: () => cbRef.current.config,
      onState: (s) => cbRef.current.onStateChange?.(s),
      onStats: (s) => cbRef.current.onStatsUpdate?.(s),
      onHit: (p) => cbRef.current.onHit?.(p),
      onFinish: (r) => cbRef.current.onFinish?.(r),
    })
    gameRef.current = game
    return () => {
      game.dispose()
      gameRef.current = null
    }
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      start: () => gameRef.current?.start(),
      resume: () => gameRef.current?.resume(),
      stop: () => gameRef.current?.stop(),
    }),
    []
  )

  return <div ref={containerRef} className="w-full h-full" style={{ touchAction: 'none' }} />
})

export default AimTrainerGame
