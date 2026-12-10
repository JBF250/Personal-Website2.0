import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import * as THREE from 'three'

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
}

export interface AimResult extends AimStats {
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

const ROOM = { minX: -11.5, maxX: 11.5, minY: 0.9, maxY: 8.6, minZ: -30, maxZ: -11 }

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v)
const rand = (a: number, b: number) => a + Math.random() * (b - a)
const damp = (cur: number, target: number, lambda: number, dt: number) =>
  cur + (target - cur) * (1 - Math.exp(-lambda * dt))

type TargetKind = 'normal' | 'golden' | 'decoy'

interface TargetData {
  group: THREE.Group
  mesh: THREE.Mesh
  base: THREE.Vector3
  axis: 'x' | 'y'
  amp: number
  speed: number
  phase: number
  born: number
  expireAt: number
  radius: number
  ring: THREE.Mesh
  kind: TargetKind
}

// ---------------- 音效（WebAudio 合成，无外部资源） ----------------
class Sfx {
  private ctx: AudioContext | null = null
  private noise: AudioBuffer | null = null

  ensure() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext()
        const len = Math.floor(this.ctx.sampleRate * 0.12)
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate)
        const d = buf.getChannelData(0)
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len)
        this.noise = buf
      } catch {
        return
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => undefined)
  }

  shoot() {
    const ctx = this.ctx
    if (!ctx || !this.noise) return
    const now = ctx.currentTime
    // 消音器：短促的高频气流声，没有低频爆响
    const src = ctx.createBufferSource()
    src.buffer = this.noise
    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.value = 2200
    bp.Q.value = 0.9
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0.14, now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055)
    src.connect(bp).connect(gain).connect(ctx.destination)
    src.start(now)
    src.stop(now + 0.07)

    // 套筒/击锤的机械声
    const click = ctx.createOscillator()
    click.type = 'square'
    click.frequency.value = 1800
    const cg = ctx.createGain()
    cg.gain.setValueAtTime(0.04, now)
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.02)
    click.connect(cg).connect(ctx.destination)
    click.start(now)
    click.stop(now + 0.025)
  }

  penalty() {
    const ctx = this.ctx
    if (!ctx) return
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    osc.type = 'sawtooth'
    osc.frequency.setValueAtTime(240, now)
    osc.frequency.exponentialRampToValueAtTime(80, now + 0.18)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.13, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2)
    osc.connect(g).connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.21)
  }

  hit(perfect: boolean) {
    const ctx = this.ctx
    if (!ctx) return
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(perfect ? 1420 : 920, now)
    osc.frequency.exponentialRampToValueAtTime(perfect ? 1900 : 1160, now + 0.06)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.2, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13)
    osc.connect(g).connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.14)
  }

  finish() {
    const ctx = this.ctx
    if (!ctx) return
    const now = ctx.currentTime
    ;[660, 880, 1180].forEach((f, i) => {
      const osc = ctx.createOscillator()
      osc.type = 'sine'
      osc.frequency.value = f
      const g = ctx.createGain()
      const t = now + i * 0.11
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.015)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22)
      osc.connect(g).connect(ctx.destination)
      osc.start(t)
      osc.stop(t + 0.24)
    })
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
  private readonly sphereGeo = new THREE.SphereGeometry(1, 20, 16)
  private readonly ringGeo = new THREE.TorusGeometry(1.25, 0.045, 8, 28)
  private readonly coreGeo = new THREE.SphereGeometry(0.32, 12, 10)
  private targetMat!: THREE.MeshStandardMaterial
  private coreMat!: THREE.MeshBasicMaterial
  private ringMat!: THREE.MeshBasicMaterial
  private goldenMat!: THREE.MeshStandardMaterial
  private goldenRingMat!: THREE.MeshBasicMaterial
  private decoyMat!: THREE.MeshStandardMaterial
  private decoyRingMat!: THREE.MeshBasicMaterial
  private readonly glowMat: THREE.SpriteMaterial
  private readonly gun: THREE.Group
  private readonly muzzle: THREE.Mesh
  private readonly muzzleLight: THREE.PointLight

  // 输入绑定（用于 dispose）
  private readonly onKeyDown: (e: KeyboardEvent) => void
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

    // 目标材质（每次开局的模式颜色会重新设置）
    this.targetMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x0ea5e9,
      emissiveIntensity: 1.1,
      roughness: 0.25,
      metalness: 0.35,
      transparent: true,
      opacity: 0.92,
    })
    this.coreMat = new THREE.MeshBasicMaterial({ color: 0xecfeff })
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.55 })
    this.goldenMat = new THREE.MeshStandardMaterial({
      color: 0xffd54a,
      emissive: 0xffa000,
      emissiveIntensity: 1.35,
      roughness: 0.2,
      metalness: 0.7,
      transparent: true,
      opacity: 0.95,
    })
    this.goldenRingMat = new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.75 })
    this.decoyMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xb91c1c,
      emissiveIntensity: 1.15,
      roughness: 0.3,
      metalness: 0.3,
      transparent: true,
      opacity: 0.92,
    })
    this.decoyRingMat = new THREE.MeshBasicMaterial({ color: 0xfca5a5, transparent: true, opacity: 0.6 })
    this.mats.push(
      this.targetMat,
      this.coreMat,
      this.ringMat,
      this.goldenMat,
      this.goldenRingMat,
      this.decoyMat,
      this.decoyRingMat
    )
    this.geos.push(this.sphereGeo, this.ringGeo, this.coreGeo)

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

    this.setupRoom()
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

    // 输入
    this.onMouseMove = (e) => this.handleMouseMove(e)
    this.onMouseDown = (e) => this.handleMouseDown(e)
    this.onMouseUp = (e) => this.handleMouseUp(e)
    this.onLockChange = () => this.handleLockChange()
    this.onContextMenu = (e) => e.preventDefault()
    this.onKeyDown = (e) => {
      if (e.key === 'Escape' && this.state === 'playing') {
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

    this.resizeObserver = new ResizeObserver(() => this.onResize())
    this.resizeObserver.observe(this.container)
    this.onResize()

    this.clock.start()
    this.raf = requestAnimationFrame(this.loop)
  }

  // -------- 场景 --------
  private setupRoom() {
    this.scene.background = new THREE.Color(0x05070f)
    this.scene.fog = new THREE.FogExp2(0x05070f, 0.014)

    this.scene.add(new THREE.AmbientLight(0x556677, 1.1))
    const key = new THREE.DirectionalLight(0xffffff, 1.5)
    key.position.set(6, 14, 10)
    this.scene.add(key)
    const fill = new THREE.PointLight(0x38bdf8, 40, 45, 2)
    fill.position.set(0, 7, -14)
    this.scene.add(fill)

    const floorMat = new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.9, metalness: 0.3 })
    this.mats.push(floorMat)
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(26, 52), floorMat)
    this.geos.push(floor.geometry)
    floor.rotation.x = -Math.PI / 2
    floor.position.z = -13
    this.scene.add(floor)

    const grid = new THREE.GridHelper(52, 52, 0x22d3ee, 0x12324a)
    ;(grid.material as THREE.Material).transparent = true
    ;(grid.material as THREE.Material).opacity = 0.28
    ;(grid.material as THREE.Material).depthWrite = false
    this.mats.push(grid.material as THREE.Material)
    grid.position.set(0, 0.01, -13)
    this.scene.add(grid)

    const wallMat = new THREE.MeshStandardMaterial({ color: 0x0d1726, roughness: 0.85, metalness: 0.2 })
    const neonMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee })
    const neonPink = new THREE.MeshBasicMaterial({ color: 0xf472b6 })
    this.mats.push(wallMat, neonMat, neonPink)

    const wallGeo = new THREE.BoxGeometry(1, 1, 1)
    this.geos.push(wallGeo)
    const addBox = (
      mat: THREE.Material,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number
    ) => {
      const m = new THREE.Mesh(wallGeo, mat)
      m.scale.set(w, h, d)
      m.position.set(x, y, z)
      this.scene.add(m)
      return m
    }

    // 地面/墙面/天花板
    addBox(wallMat, 26, 12, 1, 0, 6, -39)
    addBox(wallMat, 1, 12, 52, -13, 6, -13)
    addBox(wallMat, 1, 12, 52, 13, 6, -13)
    addBox(wallMat, 26, 1, 52, 0, 11.5, -13)
    addBox(wallMat, 26, 12, 1, 0, 6, 13)

    // 霓虹灯条
    addBox(neonMat, 0.12, 0.12, 50, -12.4, 1.1, -13)
    addBox(neonPink, 0.12, 0.12, 50, 12.4, 1.1, -13)
    addBox(neonMat, 0.12, 0.12, 50, -12.4, 10.4, -13)
    addBox(neonPink, 0.12, 0.12, 50, 12.4, 10.4, -13)
    for (let z = -34; z <= 4; z += 6) {
      addBox(neonMat, 24, 0.07, 0.07, 0, 10.9, z)
    }

    // 后墙面板
    for (let i = -2; i <= 2; i++) {
      addBox(wallMat, 4.4, 6.5, 0.25, i * 4.8, 5.2, -38.4)
      addBox(neonMat, 4.6, 0.06, 0.06, i * 4.8, 8.5, -38.25)
      addBox(neonPink, 4.6, 0.06, 0.06, i * 4.8, 1.95, -38.25)
    }

    // 侧墙装饰
    for (let z = -34; z <= 2; z += 8) {
      addBox(neonMat, 0.08, 5.5, 0.08, -12.45, 4.5, z)
      addBox(neonPink, 0.08, 5.5, 0.08, 12.45, 4.5, z)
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
      g.add(m)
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
    g.add(guard)
    box(frameMat, 0.018, 0.058, 0.014, 0, -0.072, 0.005)

    // 消音器
    const suppressor = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.34, 18), suppMat)
    this.geos.push(suppressor.geometry)
    suppressor.rotation.x = Math.PI / 2
    suppressor.position.set(0, 0.055, -0.545)
    g.add(suppressor)
    for (const z of [-0.42, -0.5, -0.66]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0535, 0.006, 6, 18), frameMat)
      this.geos.push(ring.geometry)
      ring.position.set(0, 0.055, z)
      g.add(ring)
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
    else if (e.button === 2) this.ads = true
  }

  private handleMouseUp(e: MouseEvent) {
    if (e.button === 2) this.ads = false
  }

  private handleLockChange() {
    const locked = document.pointerLockElement === this.renderer.domElement
    if (!locked && this.state === 'playing') {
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

    const sizeScale = kind === 'golden' ? 0.78 : kind === 'decoy' ? 1.1 : 1
    const radius = cfg.radius * sizeScale * rand(0.92, 1.08)
    const sphereMat =
      kind === 'golden' ? this.goldenMat : kind === 'decoy' ? this.decoyMat : this.targetMat
    const ringMat =
      kind === 'golden' ? this.goldenRingMat : kind === 'decoy' ? this.decoyRingMat : this.ringMat

    const group = new THREE.Group()
    group.position.set(
      rand(ROOM.minX, ROOM.maxX),
      rand(ROOM.minY, ROOM.maxY),
      rand(ROOM.minZ, ROOM.maxZ)
    )

    const sphere = new THREE.Mesh(this.sphereGeo, sphereMat)
    sphere.scale.setScalar(radius)
    group.add(sphere)

    const core = new THREE.Mesh(this.coreGeo, this.coreMat)
    core.scale.setScalar(radius * 0.75)
    group.add(core)

    const ring = new THREE.Mesh(this.ringGeo, ringMat)
    ring.scale.setScalar(radius)
    ring.rotation.x = Math.PI / 2
    group.add(ring)

    const glow = new THREE.Sprite(this.glowMat)
    glow.scale.setScalar(radius * 4.4)
    group.add(glow)

    const lifetime = cfg.lifetime * (1 - progress * 0.28) * (kind === 'golden' ? 0.82 : 1)

    const data: TargetData = {
      group,
      mesh: sphere,
      base: group.position.clone(),
      axis: Math.random() < 0.5 ? 'x' : 'y',
      amp: rand(1.2, 2.6),
      speed: rand(0.9, 1.7),
      phase: rand(0, Math.PI * 2),
      born: this.elapsed,
      expireAt: this.elapsed + lifetime,
      radius,
      ring,
      kind,
    }
    sphere.userData.targetData = data
    this.scene.add(group)
    this.targets.push(data)
    this.hittables.push(sphere)
  }

  private removeTarget(data: TargetData) {
    this.scene.remove(data.group)
    const i = this.targets.indexOf(data)
    if (i >= 0) this.targets.splice(i, 1)
    const hi = this.hittables.indexOf(data.mesh)
    if (hi >= 0) this.hittables.splice(hi, 1)
  }

  private clearTargets() {
    for (const t of this.targets) this.scene.remove(t.group)
    this.targets = []
    this.hittables = []
  }

  private shoot() {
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
    this.stats = { score: 0, hits: 0, shots: 0, combo: 0, bestCombo: 0, missed: 0, reactionSum: 0, reactionCount: 0 }

    const cfg = this.cb.getConfig()
    this.modeCfg = MODES[cfg.mode]
    this.runMode = cfg.mode
    this.targetMat.color.setHex(this.modeCfg.color)
    this.targetMat.emissive.setHex(this.modeCfg.color)
    this.coreMat.color.setHex(this.modeCfg.core)
    this.ringMat.color.setHex(this.modeCfg.color)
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

    // 相机
    this.camera.rotation.y = this.yaw
    this.camera.rotation.x = this.pitch
    const targetFov = this.ads ? 52 : cfg.fov
    this.camera.fov = damp(this.camera.fov, targetFov, 14, dt)
    this.camera.updateProjectionMatrix()

    // 枪械后坐 / 摆动 / 开镜位移
    this.recoil = damp(this.recoil, 0, 16, dt)
    this.swayX = damp(this.swayX, 0, 10, dt)
    this.swayY = damp(this.swayY, 0, 10, dt)
    const gp = this.ads ? { x: 0, y: -0.115, z: -0.5 } : { x: 0.32, y: -0.28, z: -0.7 }
    this.gun.position.x = damp(this.gun.position.x, gp.x + this.swayX * 0.6, 14, dt)
    this.gun.position.y = damp(this.gun.position.y, gp.y + this.swayY * 0.6, 14, dt)
    this.gun.position.z = damp(this.gun.position.z, gp.z + this.recoil * 0.45, 16, dt)
    this.gun.rotation.x = damp(this.gun.rotation.x, this.recoil * 0.9 + this.swayY * 0.5, 16, dt)
    this.gun.rotation.y = damp(this.gun.rotation.y, this.swayX * 0.8, 14, dt)

    if (this.flashTimer > 0) {
      this.flashTimer -= dt
      this.muzzleLight.intensity = Math.max(0, this.muzzleLight.intensity - dt * 160)
      if (this.flashTimer <= 0) {
        this.muzzle.visible = false
        this.muzzleLight.intensity = 0
      }
    }

    // 目标
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i]
      if (this.modeCfg.moving) {
        const v = Math.sin(this.elapsed * t.speed * 2 + t.phase) * t.amp
        if (t.axis === 'x') t.group.position.x = clamp(t.base.x + v, ROOM.minX, ROOM.maxX)
        else t.group.position.y = clamp(t.base.y + v, ROOM.minY, ROOM.maxY)
      }
      t.group.rotation.z += dt * 0.5
      t.ring.rotation.z += dt * 1.1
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
    if (this.statTimer >= 0.1) {
      this.statTimer = 0
      this.emitStats()
    }
  }

  private updateIdleVisuals(dt: number) {
    this.recoil = damp(this.recoil, 0, 10, dt)
    this.gun.position.z = damp(this.gun.position.z, -0.7, 10, dt)
    this.gun.rotation.x = damp(this.gun.rotation.x, 0, 10, dt)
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
    this.renderer.domElement.removeEventListener('contextmenu', this.onContextMenu)
    if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock?.()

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
      if (o instanceof THREE.Mesh && o.geometry) o.geometry.dispose()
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
