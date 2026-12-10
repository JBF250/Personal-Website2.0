import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import heroModelUrl from '../../assets/models/RobotExpressive.glb?url'
import { gameAudio } from './GameAudioManager'

export type GameState = 'ready' | 'playing' | 'dying' | 'gameover'

export interface GameStats {
  score: number
  distance: number
  speed: number
  coins: number
  combo: number
  powerups: { shield: number; magnet: number; doubleScore: number; speed: number }
}

type PowerupType = 'shield' | 'magnet' | 'double' | 'speed'
type ObstacleKind = 'low' | 'high' | 'train' | 'wide' | 'barrel' | 'sweeper'

// ==================== 调参中心 ====================
const LANE_X = [-2.4, 0, 2.4]
const TRACK_LEN = 30
const TRACK_COUNT = 7
const CITY_COUNT = 7

const C = {
  gravity: 38,
  jumpVelocity: 14.2,
  startSpeed: 17,
  maxSpeed: 46,
  speedPerMeter: 0.016,
  boostMultiplier: 1.42,
  spawnAhead: 140,
  initialFrontierZ: -46,
  playerHalfW: 0.32,
  playerHalfD: 0.42,
  standHeight: 1.72,
  slideHeight: 0.78,
  trainRoof: 2.2,
  coinValue: 25,
  magnetRange: 6.5,
  laneLambda: 14,
} as const

// ==================== 小工具 ====================
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v)
const rand = (a: number, b: number) => a + Math.random() * (b - a)
const randInt = (n: number) => Math.floor(Math.random() * n)
const pick = <T,>(arr: readonly T[]): T => arr[randInt(arr.length)]
const shuffle = <T,>(arr: readonly T[]): T[] => {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1)
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
// 帧率无关的指数平滑
const damp = (current: number, target: number, lambda: number, dt: number) =>
  current + (target - current) * (1 - Math.exp(-lambda * dt))

interface ObstacleMeta {
  kind: ObstacleKind
  hw: number
  hd: number
  yMin: number
  yMax: number
  roofY?: number
  baseX?: number
  movePhase?: number
  moveRange?: number
  moveSpeed?: number
}

interface PlayerParts {
  root: THREE.Group
  body: THREE.Group
  legL: THREE.Group
  legR: THREE.Group
  armL: THREE.Group
  armR: THREE.Group
}

interface Callbacks {
  onState: (s: GameState) => void
  onStats: (s: GameStats) => void
  onPowerup: (t: PowerupType) => void
}

// ==================== 粒子池 ====================
class ParticlePool {
  readonly points: THREE.Points
  private readonly max = 160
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
    for (let i = 0; i < this.max; i++) this.pos[i * 3 + 1] = -1000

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

  burst(x: number, y: number, z: number, color: number, count: number, spread = 3.2) {
    const r = ((color >> 16) & 0xff) / 255
    const g = ((color >> 8) & 0xff) / 255
    const b = (color & 0xff) / 255
    for (let n = 0; n < count; n++) {
      const i = this.cursor
      this.cursor = (this.cursor + 1) % this.max
      const i3 = i * 3
      this.pos[i3] = x + rand(-0.15, 0.15)
      this.pos[i3 + 1] = y + rand(-0.15, 0.15)
      this.pos[i3 + 2] = z + rand(-0.15, 0.15)
      this.vel[i3] = rand(-1, 1) * spread
      this.vel[i3 + 1] = rand(0.6, 1.4) * spread
      this.vel[i3 + 2] = rand(-1, 1) * spread
      this.col[i3] = r
      this.col[i3 + 1] = g
      this.col[i3 + 2] = b
      this.life[i] = rand(0.35, 0.7)
    }
  }

  update(dt: number, worldMove: number) {
    let dirty = false
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue
      const i3 = i * 3
      this.life[i] -= dt
      if (this.life[i] <= 0) {
        this.pos[i3 + 1] = -1000
        dirty = true
        continue
      }
      this.vel[i3 + 1] -= 9 * dt
      this.pos[i3] += this.vel[i3] * dt
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt + worldMove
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

// ==================== 游戏主体 ====================
class RunnerGame {
  private readonly container: HTMLElement
  private readonly cb: Callbacks

  private readonly scene!: THREE.Scene
  private readonly camera!: THREE.PerspectiveCamera
  private readonly renderer!: THREE.WebGLRenderer
  private readonly clock = new THREE.Clock()
  private readonly particles!: ParticlePool

  private raf = 0
  private disposed = false
  private state: GameState = 'ready'
  private resizeObserver: ResizeObserver | null = null

  // 玩家
  private player!: PlayerParts
  private proceduralParts: THREE.Object3D[] = []
  private heroModel: THREE.Group | null = null
  private mixer: THREE.AnimationMixer | null = null
  private heroActions: Record<string, THREE.AnimationAction> = {}
  private heroAction: THREE.AnimationAction | null = null
  private heroActionName = ''
  private heroLoading = false
  private lane = 1
  private px = 0
  private py = 0
  private vy = 0
  private onGround = true
  private sliding = false
  private slideTimer = 0
  private jumpBuffer = 0
  private coyote = 0
  private legPhase = 0
  private lean = 0
  private deathT = 0

  // 相机基准（震动叠加在基准上，避免累积漂移）
  private camX = 0
  private camY = 4.3
  private shake = 0

  // 数据
  private data: {
    score: number
    distance: number
    speed: number
    coins: number
    combo: number
    comboTimer: number
    statTimer: number
    powerups: { shield: number; magnet: number; doubleScore: number; speed: number }
  } = {
    score: 0,
    distance: 0,
    speed: C.startSpeed,
    coins: 0,
    combo: 0,
    comboTimer: 0,
    statTimer: 0,
    powerups: { shield: 0, magnet: 0, doubleScore: 0, speed: 0 },
  }

  // 场景实体
  private obstacles: THREE.Group[] = []
  private coins: THREE.Group[] = []
  private powerups: THREE.Group[] = []
  private tracks: THREE.Group[] = []
  private citySegs: THREE.Group[] = []
  private streaks: THREE.Mesh[] = []
  private streakMat!: THREE.MeshBasicMaterial

  private frontierZ = C.initialFrontierZ
  private patternCount = 0

  // 模板与共享资源
  private templates = new Map<string, THREE.Group>()
  private sharedGeos: THREE.BufferGeometry[] = []
  private sharedMats: THREE.Material[] = []
  private unitBox!: THREE.BoxGeometry
  private buildingMats: THREE.MeshStandardMaterial[] = []
  private sleeperGeo!: THREE.BoxGeometry
  private sleeperMat!: THREE.MeshStandardMaterial

  constructor(container: HTMLElement, cb: Callbacks) {
    this.container = container
    this.cb = cb

    const w = Math.max(1, container.clientWidth)
    const h = Math.max(1, container.clientHeight)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(62, w / h, 0.1, 320)
    this.camera.position.set(0, 4.3, 7.6)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(w, h)
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.08
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.domElement.style.touchAction = 'none'
    container.appendChild(this.renderer.domElement)

    this.unitBox = new THREE.BoxGeometry(1, 1, 1)
    this.sharedGeos.push(this.unitBox)

    this.setupScene()
    this.setupTemplates()
    this.setupPlayer()
    this.setupTrack()
    this.setupCity()
    this.setupStreaks()
    this.particles = new ParticlePool(this.scene)
    this.bindInput()
    this.resetRun()
    this.state = 'ready'

    this.clock.start()
    this.raf = requestAnimationFrame(this.loop)
  }

  // ---------------------------------------------------------------- 场景
  private mat(color: number, extra: THREE.MeshStandardMaterialParameters = {}) {
    const m = new THREE.MeshStandardMaterial({ color, ...extra })
    this.sharedMats.push(m)
    return m
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.sharedGeos.push(g)
    return g
  }

  private setupScene() {
    const scene = this.scene

    // 天空渐变
    const skyCanvas = document.createElement('canvas')
    skyCanvas.width = 2
    skyCanvas.height = 256
    const ctx = skyCanvas.getContext('2d')!
    const grad = ctx.createLinearGradient(0, 0, 0, 256)
    grad.addColorStop(0, '#1e5fc4')
    grad.addColorStop(0.45, '#69b6ef')
    grad.addColorStop(1, '#ffe3bf')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 2, 256)
    const skyTex = new THREE.CanvasTexture(skyCanvas)
    skyTex.colorSpace = THREE.SRGBColorSpace
    scene.background = skyTex
    scene.fog = new THREE.Fog(0xbfe0f5, 95, 205)

    scene.add(new THREE.HemisphereLight(0xbfe3ff, 0x5c6b78, 0.95))

    const sun = new THREE.DirectionalLight(0xfff0d2, 1.7)
    sun.position.set(-14, 26, 14)
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    sun.shadow.camera.near = 1
    sun.shadow.camera.far = 70
    sun.shadow.camera.left = -18
    sun.shadow.camera.right = 18
    sun.shadow.camera.top = 18
    sun.shadow.camera.bottom = -18
    sun.shadow.bias = -0.0008
    scene.add(sun)
    scene.add(sun.target)
    sun.target.position.set(0, 0, -8)

    // 地面
    const ground = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(420, 520)),
      this.mat(0x39424e, { roughness: 1 })
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.set(0, -0.04, -90)
    ground.receiveShadow = true
    scene.add(ground)

    // 道床
    const bed = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(9.4, 0.12, 260)),
      this.mat(0x555c66, { roughness: 1 })
    )
    bed.position.set(0, 0, -85)
    bed.receiveShadow = true
    scene.add(bed)

    // 静态钢轨（6 根）——保证运动时轨道连续
    const railMat = this.mat(0x9aa6b2, { metalness: 0.9, roughness: 0.35 })
    const railGeo = this.trackGeo(new THREE.BoxGeometry(0.09, 0.11, 260))
    for (const lx of LANE_X) {
      for (const dx of [-0.72, 0.72]) {
        const rail = new THREE.Mesh(railGeo, railMat)
        rail.position.set(lx + dx, 0.12, -85)
        rail.castShadow = false
        rail.receiveShadow = true
        scene.add(rail)
      }
    }

    // 两侧路肩
    const curbMat = this.mat(0x6b7480, { roughness: 0.9 })
    for (const side of [-1, 1]) {
      const curb = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.5, 0.42, 260)), curbMat)
      curb.position.set(side * 4.95, 0.15, -85)
      curb.receiveShadow = true
      scene.add(curb)
    }

    // 云
    const cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, fog: false })
    this.sharedMats.push(cloudMat)
    const cloudGeo = this.trackGeo(new THREE.SphereGeometry(1, 7, 5))
    for (let i = 0; i < 12; i++) {
      const g = new THREE.Group()
      const puffs = 3 + randInt(3)
      for (let p = 0; p < puffs; p++) {
        const puff = new THREE.Mesh(cloudGeo, cloudMat)
        puff.position.set(rand(-4, 4), rand(-1, 1), rand(-2, 2))
        puff.scale.setScalar(rand(1.4, 2.6))
        g.add(puff)
      }
      g.position.set(rand(-110, 110), rand(28, 46), rand(-190, -50))
      scene.add(g)
    }
  }

  // ---------------------------------------------------------------- 玩家
  private setupPlayer() {
    const root = new THREE.Group()
    const body = new THREE.Group()
    root.add(body)

    const skin = this.mat(0xffd3a8, { roughness: 0.8 })
    const shirt = this.mat(0x2f6fe4, { roughness: 0.65 })
    const pants = this.mat(0x22304a, { roughness: 0.8 })
    const shoe = this.mat(0xf1f5f9, { roughness: 0.6 })
    const cap = this.mat(0xe8453c, { roughness: 0.6 })

    const add = (parent: THREE.Object3D, mesh: THREE.Mesh) => {
      mesh.castShadow = true
      parent.add(mesh)
      return mesh
    }

    // 躯干 + 胯部
    add(body, new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.58, 0.72, 0.34)), shirt)).position.set(0, 1.06, 0)
    add(body, new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.5, 0.26, 0.32)), pants)).position.set(0, 0.7, 0)
    // 头 + 帽子
    add(body, new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.235, 14, 12)), skin)).position.set(0, 1.61, 0)
    add(
      body,
      new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.248, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2)),
        cap
      )
    ).position.set(0, 1.64, 0)
    add(body, new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.36, 0.055, 0.2)), cap)).position.set(0, 1.6, 0.23)

    const makeLeg = (x: number) => {
      const pivot = new THREE.Group()
      pivot.position.set(x, 0.72, 0)
      add(pivot, new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.19, 0.64, 0.22)), pants)).position.set(0, -0.32, 0)
      add(pivot, new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.21, 0.11, 0.31)), shoe)).position.set(0, -0.64, 0.05)
      body.add(pivot)
      return pivot
    }
    const makeArm = (x: number) => {
      const pivot = new THREE.Group()
      pivot.position.set(x, 1.32, 0)
      add(pivot, new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.15, 0.56, 0.16)), shirt)).position.set(0, -0.28, 0)
      add(pivot, new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.09, 8, 8)), skin)).position.set(0, -0.58, 0)
      body.add(pivot)
      return pivot
    }

    const legL = makeLeg(-0.16)
    const legR = makeLeg(0.16)
    const armL = makeArm(-0.37)
    const armR = makeArm(0.37)

    // 背包，增加辨识度
    add(body, new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.42, 0.5, 0.2)), this.mat(0x1c7ed6)))
      .position.set(0, 1.08, -0.27)

    // 记录程序化身体部件，外部动画模型加载完成后隐藏
    this.proceduralParts = [...body.children]

    // 护盾（拾取后显示）
    const shieldMat = this.mat(0x38bdf8, {
      transparent: true,
      opacity: 0.2,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    const shield = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.95, 16, 12)), shieldMat)
    shield.position.y = 0.95
    shield.name = 'shield'
    shield.visible = false
    body.add(shield)

    this.scene.add(root)
    this.player = { root, body, legL, legR, armL, armR }
    this.loadHeroModel()
  }

  /** 加载免费的 RobotExpressive 动画模型（three.js 官方示例，CC0） */
  private loadHeroModel() {
    if (this.heroLoading || this.heroModel) return
    this.heroLoading = true
    const loader = new GLTFLoader()
    loader.load(
      heroModelUrl,
      (gltf) => {
        if (this.disposed) return
        const model = gltf.scene
        model.rotation.y = Math.PI
        model.updateMatrixWorld(true)

        const box = new THREE.Box3().setFromObject(model)
        const size = new THREE.Vector3()
        box.getSize(size)
        const scale = 1.85 / Math.max(0.001, size.y)
        model.scale.setScalar(scale)
        model.updateMatrixWorld(true)

        const scaledBox = new THREE.Box3().setFromObject(model)
        model.position.y -= scaledBox.min.y

        model.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.castShadow = true
            o.receiveShadow = false
          }
        })

        this.heroModel = model
        this.player.body.add(model)
        for (const part of this.proceduralParts) part.visible = false

        this.mixer = new THREE.AnimationMixer(model)
        for (const name of ['Idle', 'Running', 'Jump', 'Death'] as const) {
          const clip = gltf.animations.find((a) => a.name === name)
          if (clip) this.heroActions[name] = this.mixer.clipAction(clip)
        }
        this.setHeroAction('Idle', true)
      },
      undefined,
      () => {
        // 加载失败时保留程序化角色
        this.heroLoading = false
      }
    )
  }

  private setHeroAction(name: string, force = false) {
    if (!this.mixer) return
    if (!force && this.heroActionName === name) return
    const next = this.heroActions[name]
    if (!next) return
    const prev = this.heroAction
    next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).fadeIn(0.16).play()
    if (prev && prev !== next) prev.fadeOut(0.2)
    this.heroAction = next
    this.heroActionName = name
  }

  // ---------------------------------------------------------------- 模板
  private setupTemplates() {
    this.templates.set('low', this.makeLowBarrier())
    this.templates.set('barrel', this.makeBarrel())
    this.templates.set('sweeper', this.makeSweeper())
    this.templates.set('high', this.makeHighGate())
    this.templates.set('wide', this.makeWideBarrier())
    for (const len of [12, 16, 20]) this.templates.set(`train${len}`, this.makeTrain(len))
    this.templates.set('coin', this.makeCoin())
    for (const t of ['shield', 'magnet', 'double', 'speed'] as PowerupType[]) {
      this.templates.set(`pw_${t}`, this.makePowerup(t))
    }
  }

  private makeLowBarrier(): THREE.Group {
    const g = new THREE.Group()
    const board = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.0, 0.52, 0.22)),
      this.mat(0xef4444, { roughness: 0.55, emissive: 0x5a0b0b, emissiveIntensity: 0.4 })
    )
    board.position.y = 0.68
    board.castShadow = true
    g.add(board)

    const stripeMat = this.mat(0xfef3c7, { emissive: 0xfbbf24, emissiveIntensity: 0.35 })
    for (let i = -1; i <= 1; i++) {
      const s = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.34, 0.53, 0.24)), stripeMat)
      s.position.set(i * 0.58, 0.68, 0)
      g.add(s)
    }
    const legMat = this.mat(0x475569, { roughness: 0.8 })
    for (const x of [-0.82, 0.82]) {
      const leg = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.11, 0.72, 0.14)), legMat)
      leg.position.set(x, 0.36, 0)
      leg.castShadow = true
      g.add(leg)
    }
    return g
  }

  private makeWideBarrier(): THREE.Group {
    const g = new THREE.Group()
    const board = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(4.5, 0.62, 0.24)),
      this.mat(0xf59e0b, { roughness: 0.5, emissive: 0x6b3a00, emissiveIntensity: 0.35 })
    )
    board.position.y = 0.72
    board.castShadow = true
    g.add(board)
    const stripeMat = this.mat(0x111827, {})
    for (let i = -3; i <= 3; i++) {
      const s = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.36, 0.63, 0.26)), stripeMat)
      s.position.set(i * 0.62, 0.72, 0)
      g.add(s)
    }
    return g
  }

  private makeHighGate(): THREE.Group {
    const g = new THREE.Group()
    const postMat = this.mat(0x1f2937, { metalness: 0.5, roughness: 0.5 })
    for (const x of [-1.08, 1.08]) {
      const post = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.14, 3.2, 0.14)), postMat)
      post.position.set(x, 1.6, 0)
      post.castShadow = true
      g.add(post)
    }
    // 需要滑铲通过的横梁
    const beam = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.24, 0.34, 0.3)),
      this.mat(0xf59e0b, { emissive: 0xb45309, emissiveIntensity: 0.55 })
    )
    beam.position.y = 1.55
    beam.castShadow = true
    g.add(beam)

    const stripeMat = this.mat(0x111827, {})
    for (let i = -2; i <= 2; i++) {
      const s = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.26, 0.35, 0.32)), stripeMat)
      s.position.set(i * 0.45, 1.55, 0)
      g.add(s)
    }

    // 上部围栏（阻止玩家直接跳过）
    const fence = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.2, 1.4, 0.08)),
      new THREE.MeshStandardMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide,
        emissive: 0xfbbf24,
        emissiveIntensity: 0.25,
      })
    )
    this.sharedMats.push(fence.material as THREE.Material)
    fence.position.y = 2.42
    g.add(fence)

    const top = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(2.26, 0.12, 0.16)), postMat)
    top.position.y = 3.14
    g.add(top)
    return g
  }

  private makeTrain(length: number): THREE.Group {
    const g = new THREE.Group()
    const W = 2.24
    const H = C.trainRoof
    const bodyMat = this.mat(0xe2e8f0, { roughness: 0.42, metalness: 0.35 })
    const darkMat = this.mat(0x334155, { roughness: 0.6, metalness: 0.4 })
    const glassMat = this.mat(0x1e3a8a, { emissive: 0x1d4ed8, emissiveIntensity: 0.55, roughness: 0.15, metalness: 0.8 })
    const stripeMat = this.mat(0xfbbf24, { emissive: 0xf59e0b, emissiveIntensity: 0.4 })

    const under = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(W * 0.94, 0.42, length)), darkMat)
    under.position.y = 0.21
    under.castShadow = true
    g.add(under)

    const body = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(W, H - 0.42, length)), bodyMat)
    body.position.y = 0.42 + (H - 0.42) / 2
    body.castShadow = true
    body.receiveShadow = true
    g.add(body)

    // 顶部圆角条
    const roof = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(W * 0.9, 0.14, length * 0.98)), darkMat)
    roof.position.y = H + 0.06
    g.add(roof)

    // 侧面窗户
    const winZ = Math.max(2, Math.floor(length / 2.4))
    for (const side of [-1, 1]) {
      for (let i = 0; i < winZ; i++) {
        const z = -length / 2 + 1.2 + (i * (length - 2.4)) / Math.max(1, winZ - 1)
        const win = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.06, 0.62, 1.05)), glassMat)
        win.position.set(side * (W / 2 + 0.005), 1.52, z)
        g.add(win)
      }
      const stripe = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.05, 0.13, length * 0.92)), stripeMat)
      stripe.position.set(side * (W / 2 + 0.01), 0.95, 0)
      g.add(stripe)
    }

    // 车头（面向玩家的一侧是 +z）
    const windshield = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(W * 0.72, 0.78, 0.06)), glassMat)
    windshield.position.set(0, 1.6, length / 2 + 0.005)
    g.add(windshield)

    const lightMat = this.mat(0xfffbe6, { emissive: 0xfff2b0, emissiveIntensity: 1.4 })
    for (const x of [-0.62, 0.62]) {
      const light = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.3, 0.16, 0.05)), lightMat)
      light.position.set(x, 0.78, length / 2 + 0.02)
      g.add(light)
    }

    // 车轮
    const wheelGeo = this.trackGeo(new THREE.CylinderGeometry(0.26, 0.26, 0.16, 10))
    for (const side of [-1, 1]) {
      for (const dz of [-length / 2 + 1.6, length / 2 - 1.6]) {
        const wheel = new THREE.Mesh(wheelGeo, darkMat)
        wheel.rotation.z = Math.PI / 2
        wheel.position.set(side * (W / 2 - 0.02), 0.26, dz)
        g.add(wheel)
      }
    }
    return g
  }

  private makeBarrel(): THREE.Group {
    const g = new THREE.Group()
    const barrel = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.56, 0.56, 1.16, 16)),
      this.mat(0xb45309, { roughness: 0.6, metalness: 0.25 })
    )
    barrel.rotation.z = Math.PI / 2
    barrel.position.y = 0.56
    barrel.castShadow = true
    g.add(barrel)
    const ringMat = this.mat(0x78716c, { metalness: 0.85, roughness: 0.3 })
    for (const x of [-0.42, 0.42]) {
      const ring = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(0.57, 0.055, 8, 18)), ringMat)
      ring.position.set(x, 0.56, 0)
      ring.rotation.y = Math.PI / 2
      g.add(ring)
    }
    return g
  }

  private makeSweeper(): THREE.Group {
    const g = new THREE.Group()
    const board = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(1.35, 1.5, 0.24)),
      this.mat(0xdc2626, { emissive: 0x7f1d1d, emissiveIntensity: 0.5 })
    )
    board.position.y = 0.85
    board.castShadow = true
    g.add(board)
    const stripeMat = this.mat(0xfde68a, { emissive: 0xfbbf24, emissiveIntensity: 0.5 })
    for (let i = -1; i <= 1; i++) {
      const s = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.28, 1.36, 0.26)), stripeMat)
      s.position.set(i * 0.4, 0.85, 0)
      g.add(s)
    }
    const baseMat = this.mat(0x1f2937, {})
    const base = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.4, 0.16, 0.5)), baseMat)
    base.position.y = 0.08
    g.add(base)
    return g
  }

  private makeCoin(): THREE.Group {
    const g = new THREE.Group()
    const coin = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.27, 0.27, 0.07, 18)),
      this.mat(0xffd54a, { metalness: 0.85, roughness: 0.18, emissive: 0xff9f1c, emissiveIntensity: 0.55 })
    )
    coin.rotation.x = Math.PI / 2
    coin.castShadow = true
    g.add(coin)
    return g
  }

  private makePowerup(type: PowerupType): THREE.Group {
    const g = new THREE.Group()
    if (type === 'shield') {
      const m = this.mat(0x38bdf8, { emissive: 0x0ea5e9, emissiveIntensity: 0.8, metalness: 0.7, roughness: 0.2 })
      g.add(new THREE.Mesh(this.trackGeo(new THREE.OctahedronGeometry(0.42, 0)), m))
    } else if (type === 'magnet') {
      const m = this.mat(0xff2d95, { emissive: 0xd6006f, emissiveIntensity: 0.7, metalness: 0.7, roughness: 0.25 })
      const ring = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(0.36, 0.13, 8, 20, Math.PI)), m)
      g.add(ring)
      const poleMatN = this.mat(0xef4444, { emissive: 0xef4444, emissiveIntensity: 0.6 })
      const poleMatS = this.mat(0x3b82f6, { emissive: 0x3b82f6, emissiveIntensity: 0.6 })
      const pn = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.16, 0.22, 0.16)), poleMatN)
      pn.position.set(0.36, 0, 0)
      const ps = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.16, 0.22, 0.16)), poleMatS)
      ps.position.set(-0.36, 0, 0)
      g.add(pn, ps)
    } else if (type === 'double') {
      const canvas = document.createElement('canvas')
      canvas.width = 128
      canvas.height = 128
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#052e16'
      ctx.fillRect(0, 0, 128, 128)
      ctx.fillStyle = '#4ade80'
      ctx.font = 'bold 74px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('x2', 64, 68)
      const tex = new THREE.CanvasTexture(canvas)
      tex.colorSpace = THREE.SRGBColorSpace
      const m = new THREE.MeshStandardMaterial({
        map: tex,
        emissive: 0x22c55e,
        emissiveIntensity: 0.7,
        side: THREE.DoubleSide,
      })
      this.sharedMats.push(m)
      g.add(new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.78, 0.78, 0.12)), m))
    } else {
      const m = this.mat(0xff7a18, { emissive: 0xff5a00, emissiveIntensity: 0.85, metalness: 0.5, roughness: 0.3 })
      const cone = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(0.36, 0.8, 6)), m)
      cone.rotation.x = Math.PI
      g.add(cone)
    }
    return g
  }

  // ---------------------------------------------------------------- 轨道 / 城市
  private setupTrack() {
    this.sleeperGeo = this.trackGeo(new THREE.BoxGeometry(2.0, 0.09, 0.36))
    this.sleeperMat = this.mat(0x6b4f3a, { roughness: 0.95 })
    for (let i = 0; i < TRACK_COUNT; i++) {
      const seg = this.makeTrackSegment()
      seg.position.z = TRACK_LEN / 2 - i * TRACK_LEN
      this.scene.add(seg)
      this.tracks.push(seg)
    }
  }

  private makeTrackSegment(): THREE.Group {
    const g = new THREE.Group()
    const perLane = 20
    const inst = new THREE.InstancedMesh(this.sleeperGeo, this.sleeperMat, perLane * LANE_X.length)
    inst.receiveShadow = true
    const m = new THREE.Matrix4()
    let idx = 0
    for (const lx of LANE_X) {
      for (let i = 0; i < perLane; i++) {
        m.makeTranslation(lx, 0.06, -TRACK_LEN / 2 + i * (TRACK_LEN / perLane))
        inst.setMatrixAt(idx++, m)
      }
    }
    inst.instanceMatrix.needsUpdate = true
    g.add(inst)
    return g
  }

  private setupCity() {
    const palette = [0x8fa4b8, 0xb0bcc9, 0x9fb0c4, 0x7f93a8]
    for (const base of palette) {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 128
      const ctx = canvas.getContext('2d')!
      const hex = '#' + base.toString(16).padStart(6, '0')
      ctx.fillStyle = hex
      ctx.fillRect(0, 0, 64, 128)
      for (let y = 6; y < 122; y += 12) {
        for (let x = 5; x < 60; x += 12) {
          ctx.fillStyle = Math.random() < 0.55 ? '#ffe9a8' : 'rgba(20,32,48,0.55)'
          ctx.fillRect(x, y, 7, 6)
        }
      }
      const tex = new THREE.CanvasTexture(canvas)
      tex.colorSpace = THREE.SRGBColorSpace
      const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 })
      this.sharedMats.push(mat)
      this.buildingMats.push(mat)
    }

    for (let i = 0; i < CITY_COUNT; i++) {
      const seg = this.makeCitySegment()
      seg.position.z = TRACK_LEN / 2 - i * TRACK_LEN
      this.scene.add(seg)
      this.citySegs.push(seg)
    }
  }

  private makeCitySegment(): THREE.Group {
    const g = new THREE.Group()
    for (const side of [-1, 1]) {
      let z = -TRACK_LEN / 2
      while (z < TRACK_LEN / 2 - 3) {
        const w = rand(4, 9)
        const d = rand(5, 9)
        const h = rand(9, 30)
        const b = new THREE.Mesh(this.unitBox, pick(this.buildingMats))
        b.scale.set(w, h, d)
        b.position.set(side * rand(9.5, 13) + side * (w / 2), h / 2, z + d / 2)
        b.castShadow = false
        b.receiveShadow = true
        g.add(b)
        z += d + rand(1, 4)
      }
    }

    // 龙门架，增加纵深与速度感
    const poleMat = this.mat(0x3f4a56, { metalness: 0.6, roughness: 0.5 })
    for (const x of [-5.6, 5.6]) {
      const pole = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.34, 7.4, 0.34)), poleMat)
      pole.position.set(x, 3.7, 0)
      g.add(pole)
    }
    const beam = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(11.6, 0.42, 0.5)), poleMat)
    beam.position.set(0, 7.3, 0)
    g.add(beam)
    const lampMat = this.mat(0xfff4c2, { emissive: 0xffe08a, emissiveIntensity: 1.1 })
    for (const x of [-2.4, 0, 2.4]) {
      const lamp = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.5, 0.12, 0.3)), lampMat)
      lamp.position.set(x, 7.02, 0)
      g.add(lamp)
    }
    return g
  }

  private setupStreaks() {
    this.streakMat = new THREE.MeshBasicMaterial({
      color: 0xdff3ff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    })
    this.sharedMats.push(this.streakMat)
    const geo = this.trackGeo(new THREE.BoxGeometry(0.045, 0.045, 6))
    for (let i = 0; i < 26; i++) {
      const mesh = new THREE.Mesh(geo, this.streakMat)
      mesh.position.set(rand(-9, 9), rand(1.2, 7), rand(-90, -6))
      mesh.visible = false
      this.scene.add(mesh)
      this.streaks.push(mesh)
    }
  }

  // ---------------------------------------------------------------- 输入
  private bindInput() {
    const onKey = (e: KeyboardEvent) => {
      if (this.state !== 'playing') return
      switch (e.key) {
        case 'ArrowLeft':
        case 'a':
        case 'A':
          e.preventDefault()
          this.changeLane(-1)
          break
        case 'ArrowRight':
        case 'd':
        case 'D':
          e.preventDefault()
          this.changeLane(1)
          break
        case 'ArrowUp':
        case ' ':
        case 'Spacebar':
          e.preventDefault()
          this.doJump()
          break
        case 'ArrowDown':
        case 's':
        case 'S':
          e.preventDefault()
          this.doSlide()
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', onKey)
    this.keyHandler = onKey

    const el = this.renderer.domElement
    let sx = 0
    let sy = 0
    let tracking = false
    const down = (e: PointerEvent) => {
      sx = e.clientX
      sy = e.clientY
      tracking = true
      el.setPointerCapture?.(e.pointerId)
    }
    const up = (e: PointerEvent) => {
      if (!tracking || this.state !== 'playing') {
        tracking = false
        return
      }
      tracking = false
      const dx = e.clientX - sx
      const dy = e.clientY - sy
      const threshold = 26
      if (Math.abs(dx) > Math.abs(dy)) {
        if (Math.abs(dx) > threshold) this.changeLane(dx > 0 ? 1 : -1)
      } else if (Math.abs(dy) > threshold) {
        if (dy < 0) this.doJump()
        else this.doSlide()
      }
    }
    const cancel = () => {
      tracking = false
    }
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)

    this.pointerHandlers = { el, down, up, cancel }

    this.resizeObserver = new ResizeObserver(() => this.onResize())
    this.resizeObserver.observe(this.container)
    this.onResize()
  }

  private keyHandler: ((e: KeyboardEvent) => void) | null = null
  private pointerHandlers: {
    el: HTMLCanvasElement
    down: (e: PointerEvent) => void
    up: (e: PointerEvent) => void
    cancel: () => void
  } | null = null

  private onResize() {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  // ---------------------------------------------------------------- 操作
  private changeLane(dir: number) {
    const next = clamp(this.lane + dir, 0, 2)
    if (next !== this.lane) {
      this.lane = next
      gameAudio.play('click')
    }
  }

  private doJump() {
    if (this.onGround || this.coyote > 0) {
      this.vy = C.jumpVelocity
      this.onGround = false
      this.coyote = 0
      this.jumpBuffer = 0
      this.sliding = false
      this.slideTimer = 0
      gameAudio.play('jump')
    } else {
      this.jumpBuffer = 0.14
    }
  }

  private doSlide() {
    if (!this.onGround) {
      // 空中下滑：加速坠落，落地后保持滑铲
      this.vy = Math.min(this.vy, -16)
      this.jumpBuffer = 0
    }
    this.sliding = true
    this.slideTimer = 0.62
  }

  // ---------------------------------------------------------------- 主循环
  private loop = () => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.loop)
    const dt = Math.min(this.clock.getDelta(), 0.04)

    if (this.state === 'playing') {
      this.update(dt)
    } else if (this.state === 'dying') {
      this.updateDeath(dt)
    } else if (this.state === 'ready') {
      this.updateIdle(dt)
    }
    this.renderer.render(this.scene, this.camera)
  }

  private updateIdle(dt: number) {
    this.player.root.position.set(0, 0, 0)
    this.player.root.rotation.set(0, 0, 0)
    this.player.root.scale.set(1, 1, 1)

    if (this.mixer) {
      // 外部模型：播放待机动画
      this.setHeroAction('Idle')
      this.player.body.position.y = 0
      this.mixer.update(dt)
    } else {
      // 待机时原地小跑，让画面不呆板
      this.legPhase += dt * 7
      const s = Math.sin(this.legPhase)
      this.player.legL.rotation.x = s * 0.35
      this.player.legR.rotation.x = -s * 0.35
      this.player.armL.rotation.x = -s * 0.3
      this.player.armR.rotation.x = s * 0.3
    }

    this.camX = damp(this.camX, 0, 4, dt)
    this.camY = damp(this.camY, 4.3, 4, dt)
    this.camera.position.set(this.camX, this.camY, 7.6)
    this.camera.fov = damp(this.camera.fov, 62, 4, dt)
    this.camera.updateProjectionMatrix()
    this.camera.lookAt(0, 1.2, -9)
    this.streakMat.opacity = damp(this.streakMat.opacity, 0, 6, dt)
    for (const s of this.streaks) s.visible = false
    this.particles.update(dt, 0)
  }

  private update(dt: number) {
    const data = this.data

    data.statTimer += dt
    // 计时
    for (const key of ['shield', 'magnet', 'doubleScore', 'speed'] as const) {
      if (data.powerups[key] > 0) data.powerups[key] = Math.max(0, data.powerups[key] - dt)
    }
    if (data.comboTimer > 0) {
      data.comboTimer -= dt
      if (data.comboTimer <= 0) {
        data.comboTimer = 0
        data.combo = 0
      }
    }

    // 速度随距离提升（速度道具额外加成）
    data.speed = Math.min(C.startSpeed + data.distance * C.speedPerMeter, C.maxSpeed)
    const moveSpeed = data.speed * (data.powerups.speed > 0 ? C.boostMultiplier : 1)
    const move = moveSpeed * dt
    const mult = data.powerups.doubleScore > 0 ? 2 : 1

    data.distance += move
    data.score += move * mult

    // 先推进世界，再用最新位置处理玩家支撑与碰撞
    this.lastMove = move
    this.moveWorld(move, dt)
    this.updatePlayer(dt)
    this.checkCollisions(move, mult, dt)
    this.updateFx(dt, move)
    this.updateCamera(dt)

    if (data.statTimer >= 0.1) {
      data.statTimer = 0
      this.emitStats()
    }
  }

  private updatePlayer(dt: number) {
    // 横向移动
    const targetX = LANE_X[this.lane]
    this.px = damp(this.px, targetX, C.laneLambda, dt)
    this.lean = damp(this.lean, clamp((targetX - this.px) * 0.55, -0.32, 0.32), 10, dt)

    // 跳跃缓冲 / 土狼时间
    if (this.jumpBuffer > 0) this.jumpBuffer = Math.max(0, this.jumpBuffer - dt)
    if (this.onGround) this.coyote = 0.1
    else this.coyote = Math.max(0, this.coyote - dt)

    const support = this.getSupportY()

    if (this.onGround) {
      if (support > this.py - 0.06 && support < this.py + 0.06) {
        this.py = support
      } else {
        // 脚下支撑消失（跑出车顶 / 车尾），开始下落
        this.onGround = false
        this.vy = Math.min(this.vy, 0)
      }
    }

    if (!this.onGround) {
      const prevY = this.py
      this.vy -= C.gravity * dt
      this.py += this.vy * dt
      const sup = this.getSupportY()
      if (this.vy <= 0 && prevY >= sup - 0.02 && this.py <= sup) {
        this.py = sup
        this.vy = 0
        this.onGround = true
        if (this.jumpBuffer > 0) {
          this.jumpBuffer = 0
          this.vy = C.jumpVelocity
          this.onGround = false
        }
      }
      if (this.py <= 0) {
        this.py = 0
        this.vy = 0
        this.onGround = true
      }
    }

    // 滑铲计时
    if (this.sliding) {
      this.slideTimer -= dt
      if (this.slideTimer <= 0) this.sliding = false
    }

    // 视觉
    const root = this.player.root
    root.position.set(this.px, this.py, 0)
    root.rotation.z = -this.lean
    root.rotation.x = damp(root.rotation.x, this.sliding ? -0.22 : 0, 12, dt)
    root.scale.y = damp(root.scale.y, this.sliding ? 0.55 : 1, 16, dt)

    this.legPhase += dt * (this.onGround ? Math.max(8, this.data.speed * 0.95) : 10)
    if (this.mixer) {
      // 使用外部模型的骨骼动画
      this.setHeroAction(!this.onGround ? 'Jump' : 'Running')
      if (this.heroActionName === 'Running' && this.heroAction) {
        this.heroAction.setEffectiveTimeScale(0.85 + this.data.speed / 42)
      }
      this.mixer.update(dt)
      this.player.body.position.y =
        this.onGround && !this.sliding ? Math.abs(Math.sin(this.legPhase * 2)) * 0.03 : 0
    } else if (this.sliding) {
      this.player.legL.rotation.x = -1.15
      this.player.legR.rotation.x = -0.9
      this.player.armL.rotation.x = 1.1
      this.player.armR.rotation.x = 1.3
      this.player.body.position.y = 0
    } else if (!this.onGround) {
      this.player.legL.rotation.x = -0.55
      this.player.legR.rotation.x = 0.7
      this.player.armL.rotation.x = -1.5
      this.player.armR.rotation.x = -1.5
      this.player.body.position.y = 0
    } else {
      const s = Math.sin(this.legPhase)
      this.player.legL.rotation.x = s * 0.95
      this.player.legR.rotation.x = -s * 0.95
      this.player.armL.rotation.x = -s * 0.75
      this.player.armR.rotation.x = s * 0.75
      this.player.body.position.y = Math.abs(Math.sin(this.legPhase * 2)) * 0.045
    }

    // 护盾视觉效果
    const shieldObj = this.player.body.getObjectByName('shield')
    if (shieldObj) {
      shieldObj.visible = this.data.powerups.shield > 0
      if (shieldObj.visible) {
        shieldObj.rotation.y += dt * 1.8
        shieldObj.rotation.x += dt * 0.7
      }
    }
  }

  /** 玩家脚下的支撑高度（地面 0 / 车顶 2.2） */
  private getSupportY(): number {
    let best = 0
    const swept = this.lastMove
    for (const obs of this.obstacles) {
      const meta = obs.userData.meta as ObstacleMeta
      if (meta.roofY == null) continue
      if (!this.sweptZOverlap(obs.position.z, meta.hd, swept)) continue
      if (Math.abs(obs.position.x - this.px) > meta.hw + C.playerHalfW * 0.55) continue
      if (meta.roofY > best) best = meta.roofY
    }
    return best
  }

  private lastMove = 0

  private sweptZOverlap(z: number, hd: number, move: number) {
    const prev = z - move
    return z + hd > -C.playerHalfD && prev - hd < C.playerHalfD
  }

  private moveWorld(move: number, dt: number) {
    this.lastMove = move

    for (const o of this.obstacles) o.position.z += move
    for (const o of this.coins) o.position.z += move
    for (const o of this.powerups) o.position.z += move

    // 摆动障碍
    for (const o of this.obstacles) {
      const meta = o.userData.meta as ObstacleMeta
      if (meta.kind === 'sweeper' && meta.baseX != null) {
        meta.movePhase = (meta.movePhase ?? 0) + dt * (meta.moveSpeed ?? 1.6)
        o.position.x = meta.baseX + Math.sin(meta.movePhase) * (meta.moveRange ?? 1.2)
      }
      if (meta.kind === 'barrel') {
        o.children[0].rotation.x += dt * this.data.speed * 1.6
      }
    }

    // 轨道循环
    for (const seg of this.tracks) {
      seg.position.z += move
      if (seg.position.z > TRACK_LEN + 6) seg.position.z -= TRACK_LEN * TRACK_COUNT
    }
    // 城市循环
    for (const seg of this.citySegs) {
      seg.position.z += move
      if (seg.position.z > TRACK_LEN + 6) seg.position.z -= TRACK_LEN * CITY_COUNT
    }

    // 前方持续生成
    this.frontierZ += move
    let guard = 0
    while (this.frontierZ > -C.spawnAhead && guard++ < 4) {
      const res = this.spawnPattern(this.frontierZ)
      this.frontierZ -= res.len + this.safeGap()
    }

    // 回收
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i]
      const meta = o.userData.meta as ObstacleMeta
      if (o.position.z - meta.hd > 14) {
        this.scene.remove(o)
        this.obstacles.splice(i, 1)
      }
    }
    for (let i = this.coins.length - 1; i >= 0; i--) {
      if (this.coins[i].position.z > 14) {
        this.scene.remove(this.coins[i])
        this.coins.splice(i, 1)
      }
    }
    for (let i = this.powerups.length - 1; i >= 0; i--) {
      if (this.powerups[i].position.z > 14) {
        this.scene.remove(this.powerups[i])
        this.powerups.splice(i, 1)
      }
    }
  }

  private safeGap() {
    return 13 + this.data.speed * 0.9
  }

  // ---------------------------------------------------------------- 碰撞
  private checkCollisions(move: number, mult: number, dt: number) {
    const pTop = this.py + (this.sliding ? C.slideHeight : C.standHeight)

    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const obs = this.obstacles[i]
      const meta = obs.userData.meta as ObstacleMeta
      if (!this.sweptZOverlap(obs.position.z, meta.hd, move)) continue
      if (Math.abs(obs.position.x - this.px) > meta.hw + C.playerHalfW) continue

      // 车顶：从上方落下时站上车顶，而不是撞击
      if (meta.roofY != null) {
        if (this.py >= meta.roofY - 0.08 && this.py <= meta.roofY + 0.65 && this.vy <= 0.1) {
          continue
        }
      }

      if (pTop <= meta.yMin || this.py >= meta.yMax) continue

      // 命中
      if (this.data.powerups.shield > 0) {
        this.data.powerups.shield = 0
        this.particles.burst(obs.position.x, Math.max(0.8, this.py + 0.9), 0, 0x38bdf8, 26, 4)
        this.scene.remove(obs)
        this.obstacles.splice(i, 1)
        gameAudio.play('shield')
        this.shake = Math.max(this.shake, 0.55)
        continue
      }

      this.crash(obs.position.x, Math.max(0.6, this.py + 0.8))
      return
    }

    // 金币
    for (let i = this.coins.length - 1; i >= 0; i--) {
      const coin = this.coins[i]

      if (this.data.powerups.magnet > 0) {
        const dx = this.px - coin.position.x
        const dy = this.py + 0.9 - coin.position.y
        const dz = -coin.position.z
        const dist = Math.hypot(dx, dy, dz)
        if (dist < C.magnetRange && dist > 0.05) {
          const pull = Math.min(0.4, 9 * dt)
          coin.position.x += dx * pull
          coin.position.y += dy * pull
          coin.position.z += dz * pull
        }
      }

      if (!this.sweptZOverlap(coin.position.z, 0.5, move)) continue
      if (Math.abs(coin.position.x - this.px) > 0.72) continue
      const centerY = this.py + (this.sliding ? 0.45 : 0.9)
      if (Math.abs(coin.position.y - centerY) > 1.05) continue

      this.scene.remove(coin)
      this.coins.splice(i, 1)
      this.data.coins++
      this.data.score += C.coinValue * mult
      this.data.combo++
      this.data.comboTimer = 1.1
      this.particles.burst(coin.position.x, coin.position.y, coin.position.z, 0xffd54a, 7, 2.4)
      gameAudio.play('coin')
    }

    // 道具
    for (let i = this.powerups.length - 1; i >= 0; i--) {
      const pw = this.powerups[i]
      if (!this.sweptZOverlap(pw.position.z, 0.7, move)) continue
      if (Math.abs(pw.position.x - this.px) > 0.85) continue
      const centerY = this.py + (this.sliding ? 0.5 : 0.95)
      if (Math.abs(pw.position.y - centerY) > 1.15) continue

      const type = pw.userData.powerupType as PowerupType
      if (type === 'shield') {
        this.data.powerups.shield = 9
        gameAudio.play('shield')
      } else if (type === 'magnet') {
        this.data.powerups.magnet = 8
        gameAudio.play('magnet')
      } else if (type === 'double') {
        this.data.powerups.doubleScore = 9
        gameAudio.play('double')
      } else {
        this.data.powerups.speed = 5
        gameAudio.play('magnet')
      }
      this.cb.onPowerup(type)
      this.particles.burst(pw.position.x, pw.position.y, pw.position.z, 0x9ae6ff, 14, 3)
      this.scene.remove(pw)
      this.powerups.splice(i, 1)
    }
  }

  private crash(x: number, y: number) {
    if (this.state !== 'playing') return
    this.state = 'dying'
    this.deathT = 0
    this.shake = 1
    this.particles.burst(x, y, 0.2, 0xff6b6b, 30, 4.5)
    this.cb.onState('dying')
    gameAudio.stopBGM()
    gameAudio.play('hit')
    this.emitStats()
  }

  private updateDeath(dt: number) {
    this.deathT += dt
    if (this.mixer) {
      // 外部模型：播放死亡动画（只播一次并停在末帧）
      this.setHeroAction('Death', true)
      if (this.heroAction) {
        this.heroAction.setLoop(THREE.LoopOnce, 1)
        this.heroAction.clampWhenFinished = true
      }
      this.mixer.update(dt)
    } else {
      const root = this.player.root
      root.rotation.x += dt * 7
      root.rotation.z += dt * 2.5
      root.position.y += dt * 1.6
      root.scale.multiplyScalar(1 - Math.min(0.5, dt * 1.4))
    }

    this.shake = Math.max(0, this.shake - dt * 2)
    this.camera.position.set(
      this.camX + (Math.random() - 0.5) * this.shake * 0.5,
      this.camY + (Math.random() - 0.5) * this.shake * 0.35,
      7.6
    )
    this.particles.update(dt, 0)

    if (this.deathT > 0.9) {
      this.state = 'gameover'
      gameAudio.play('gameover')
      this.cb.onState('gameover')
      this.emitStats()
    }
  }

  // ---------------------------------------------------------------- 特效 / 相机
  private updateFx(dt: number, move: number) {
    // 速度线
    const fast = this.data.powerups.speed > 0 || this.data.speed > 31
    this.streakMat.opacity = damp(this.streakMat.opacity, fast ? 0.55 : 0, 5, dt)
    if (this.streakMat.opacity > 0.01) {
      for (const s of this.streaks) {
        s.visible = true
        s.position.z += move * 2.1 + dt * 24
        if (s.position.z > 10) {
          s.position.z = rand(-90, -60)
          s.position.x = rand(-9, 9)
          s.position.y = rand(1.2, 7)
        }
      }
    } else {
      for (const s of this.streaks) s.visible = false
    }

    // 金币旋转 / 道具漂浮
    for (const c of this.coins) c.rotation.y += dt * 4.5
    for (const p of this.powerups) {
      p.rotation.y += dt * 2.2
      p.position.y = (p.userData.baseY as number) + Math.sin(performance.now() * 0.003 + (p.userData.phase as number)) * 0.12
    }

    this.particles.update(dt, move)
  }

  private updateCamera(dt: number) {
    const camTargetX = this.px * 0.34
    const camTargetY = 4.35 + Math.min(this.py, C.trainRoof) * 0.08
    this.camX = damp(this.camX, camTargetX, 7, dt)
    this.camY = damp(this.camY, camTargetY, 7, dt)

    const shake = this.shake
    this.shake = Math.max(0, this.shake - dt * 2.2)
    this.camera.position.set(
      this.camX + (Math.random() - 0.5) * shake * 0.35,
      this.camY + (Math.random() - 0.5) * shake * 0.25,
      7.6
    )
    this.camera.lookAt(this.px * 0.26, 1.28 + this.py * 0.22, -9)

    const ratio = clamp((this.data.speed - C.startSpeed) / (C.maxSpeed - C.startSpeed), 0, 1)
    this.camera.fov = damp(this.camera.fov, 62 + ratio * 10, 4, dt)
    this.camera.updateProjectionMatrix()
  }

  // ---------------------------------------------------------------- 生成
  private addObstacle(kind: ObstacleKind, lane: number, zStart: number, length = 0): THREE.Group {
    let templateKey = kind as string
    let hw = 1.0
    let hd = 0.3
    let yMin = 0
    let yMax = 1.0

    if (kind === 'train') {
      templateKey = `train${length}`
      hw = 1.13
      hd = length / 2
      yMax = C.trainRoof
    } else if (kind === 'high') {
      hw = 1.06
      hd = 0.36
      yMin = 1.36
      yMax = 3.18
    } else if (kind === 'barrel') {
      hw = 0.62
      hd = 0.58
      yMax = 1.12
    } else if (kind === 'sweeper') {
      hw = 0.7
      hd = 0.3
      yMax = 1.62
    } else if (kind === 'wide') {
      hw = 2.3
      hd = 0.32
    }

    const tpl = this.templates.get(templateKey)
    if (!tpl) return new THREE.Group()
    const obs = tpl.clone(true)
    const zCenter = kind === 'train' ? zStart - length / 2 : zStart
    obs.position.set(LANE_X[lane], 0, zCenter)
    obs.userData.meta = {
      kind,
      hw,
      hd,
      yMin,
      yMax,
      roofY: kind === 'train' ? C.trainRoof : undefined,
      baseX: LANE_X[lane],
      movePhase: 0,
      moveRange: kind === 'sweeper' ? 0.95 : 0,
      moveSpeed: kind === 'sweeper' ? rand(1.1, 1.7) : 0,
    } satisfies ObstacleMeta
    this.scene.add(obs)
    this.obstacles.push(obs)
    return obs
  }

  private addWideBarrier(startLane: number, z: number) {
    const tpl = this.templates.get('wide')
    if (!tpl) return
    const obs = tpl.clone(true)
    obs.position.set((LANE_X[startLane] + LANE_X[startLane + 1]) / 2, 0, z)
    obs.userData.meta = {
      kind: 'wide',
      hw: 2.3,
      hd: 0.32,
      yMin: 0,
      yMax: 1.0,
    } satisfies ObstacleMeta
    this.scene.add(obs)
    this.obstacles.push(obs)
  }

  private spawnCoins(lane: number, zStart: number, zEnd: number, y = 0.95, spacing = 1.9) {
    const tpl = this.templates.get('coin')
    if (!tpl) return
    for (let z = zStart; z > zEnd; z -= spacing) {
      const coin = tpl.clone(true)
      coin.position.set(LANE_X[lane], y, z)
      this.scene.add(coin)
      this.coins.push(coin)
    }
  }

  private spawnCoinArc(lane: number, zStart: number, length: number, height = 2.0) {
    const tpl = this.templates.get('coin')
    if (!tpl) return
    const count = Math.max(3, Math.round(length / 1.6))
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1)
      const coin = tpl.clone(true)
      coin.position.set(LANE_X[lane], 0.95 + Math.sin(Math.PI * t) * height, zStart - t * length)
      this.scene.add(coin)
      this.coins.push(coin)
    }
  }

  private spawnPowerup(lane: number, z: number) {
    const types: PowerupType[] = ['shield', 'magnet', 'double', 'speed']
    const type = pick(types)
    const tpl = this.templates.get(`pw_${type}`)
    if (!tpl) return
    const pw = tpl.clone(true)
    const baseY = 1.35
    pw.position.set(LANE_X[lane], baseY, z)
    pw.userData.powerupType = type
    pw.userData.baseY = baseY
    pw.userData.phase = rand(0, Math.PI * 2)
    this.scene.add(pw)
    this.powerups.push(pw)
  }

  private spawnPattern(z: number): { len: number; free: number[] } {
    const d = clamp(this.data.distance / 1500, 0, 1)
    const pool: Array<() => { len: number; free: number[] }> = [
      () => this.patLow(z, d),
      () => this.patLow(z, d),
      () => this.patHigh(z, d),
      () => this.patTrain(z, d),
    ]
    if (d > 0.12) pool.push(() => this.patBarrels(z))
    if (d > 0.22) pool.push(() => this.patMixed(z, d))
    if (d > 0.3) pool.push(() => this.patZigzag(z))
    if (d > 0.36) pool.push(() => this.patDoubleTrain(z))
    if (d > 0.45) pool.push(() => this.patTunnel(z))
    if (d > 0.52) pool.push(() => this.patJumpRow(z))
    if (d > 0.58) pool.push(() => this.patSweeper(z))

    const res = pick(pool)()
    this.patternCount++
    if (res.free.length > 0 && this.patternCount % 3 === 0) {
      this.spawnPowerup(pick(res.free), z - Math.min(res.len * 0.55, 10))
    }
    return res
  }

  private patLow(z: number, d: number): { len: number; free: number[] } {
    // 高难度下偶尔出现两车道障碍，永远留一条通路
    if (d > 0.55 && Math.random() < 0.18) {
      const start = Math.random() < 0.5 ? 0 : 1
      this.addWideBarrier(start, z)
      const free = [start === 0 ? 2 : 0]
      this.spawnCoins(free[0], z - 1, z - 9)
      return { len: 10, free }
    }
    const used = shuffle([0, 1, 2]).slice(0, d > 0.3 && Math.random() < 0.5 ? 2 : 1)
    const free = [0, 1, 2].filter((l) => !used.includes(l))
    for (const l of used) this.addObstacle('low', l, z)
    this.spawnCoins(free[0], z - 1, z - 9)
    return { len: 10, free }
  }

  private patHigh(z: number, d: number): { len: number; free: number[] } {
    const used = shuffle([0, 1, 2]).slice(0, d > 0.35 && Math.random() < 0.45 ? 2 : 1)
    const free = [0, 1, 2].filter((l) => !used.includes(l))
    for (const l of used) this.addObstacle('high', l, z)
    this.spawnCoins(free[0], z - 1, z - 9)
    return { len: 10, free }
  }

  private patTrain(z: number, d: number): { len: number; free: number[] } {
    const lane = randInt(3)
    const len = d > 0.5 ? pick([16, 20]) : pick([12, 16])
    this.addObstacle('train', lane, z, len)
    const free = [0, 1, 2].filter((l) => l !== lane)
    // 车顶金币：鼓励跳上车顶跑酷
    this.spawnCoins(lane, z - 1.6, z - len + 1.6, C.trainRoof + 0.85)
    this.spawnCoins(pick(free), z - 1, z - 8)
    return { len, free }
  }

  private patDoubleTrain(z: number): { len: number; free: number[] } {
    const used = shuffle([0, 1, 2]).slice(0, 2)
    const len = pick([12, 16])
    for (const l of used) this.addObstacle('train', l, z, len)
    const free = [0, 1, 2].filter((l) => !used.includes(l))
    this.spawnCoins(free[0], z - 1, z - len + 1)
    return { len, free }
  }

  private patMixed(z: number, d: number): { len: number; free: number[] } {
    const lanes = shuffle([0, 1, 2])
    const len = d > 0.5 ? pick([16, 20]) : 12
    this.addObstacle('train', lanes[0], z, len)
    this.addObstacle('low', lanes[1], z)
    this.spawnCoins(lanes[2], z - 1, z - len + 1)
    return { len, free: [lanes[2]] }
  }

  private patZigzag(z: number): { len: number; free: number[] } {
    const order = shuffle([0, 1, 2])
    const stages = [0, 1, 0]
    for (let i = 0; i < 3; i++) {
      this.addObstacle('low', order[stages[i]], z - i * 10)
      this.spawnCoins(order[2], z - i * 10 - 1, z - i * 10 - 7, 0.95, 2.2)
    }
    return { len: 24, free: [order[2]] }
  }

  private patTunnel(z: number): { len: number; free: number[] } {
    // 全宽高栏杆：必须滑铲
    const tpl = this.templates.get('high')
    if (!tpl) return { len: 8, free: [] }
    for (const lane of [0, 1, 2]) this.addObstacle('high', lane, z, 0)
    this.spawnCoins(1, z - 1.5, z - 7, 0.42, 1.7)
    return { len: 9, free: [] }
  }

  private patJumpRow(z: number): { len: number; free: number[] } {
    for (const lane of [0, 1, 2]) this.addObstacle('low', lane, z, 0)
    this.spawnCoinArc(1, z + 1, 11, 2.1)
    return { len: 10, free: [] }
  }

  private patBarrels(z: number): { len: number; free: number[] } {
    const used = shuffle([0, 1, 2]).slice(0, Math.random() < 0.4 ? 2 : 1)
    const free = [0, 1, 2].filter((l) => !used.includes(l))
    for (const l of used) this.addObstacle('barrel', l, z)
    this.spawnCoins(free[0], z - 1, z - 8)
    return { len: 9, free }
  }

  private patSweeper(z: number): { len: number; free: number[] } {
    const lane = randInt(3)
    this.addObstacle('sweeper', lane, z, 0)
    const free = [0, 1, 2].filter((l) => l !== lane)
    this.spawnCoins(pick(free), z - 1, z - 10)
    return { len: 12, free }
  }

  // ---------------------------------------------------------------- 状态
  start() {
    this.reset()
    this.state = 'playing'
    this.cb.onState('playing')
    gameAudio.init()
    gameAudio.resume()
    gameAudio.startBGM()
    this.emitStats()
  }

  reset() {
    this.clearEntities()
    this.state = 'ready'
    this.cb.onState('ready')

    this.lane = 1
    this.px = 0
    this.py = 0
    this.vy = 0
    this.onGround = true
    this.sliding = false
    this.slideTimer = 0
    this.jumpBuffer = 0
    this.coyote = 0
    this.legPhase = 0
    this.lean = 0
    this.shake = 0
    this.deathT = 0
    this.lastMove = 0

    this.player.root.position.set(0, 0, 0)
    this.player.root.rotation.set(0, 0, 0)
    this.player.root.scale.set(1, 1, 1)
    this.player.body.position.y = 0

    // 重开时让外部模型回到待机动画（死亡动作可能还停在末帧）
    if (this.mixer) {
      this.setHeroAction('Idle', true)
      if (this.heroAction) this.heroAction.setLoop(THREE.LoopRepeat, Infinity)
    }

    this.camX = 0
    this.camY = 4.3
    this.camera.position.set(0, 4.3, 7.6)
    this.camera.fov = 62
    this.camera.updateProjectionMatrix()
    this.camera.lookAt(0, 1.28, -9)

    this.data = {
      score: 0,
      distance: 0,
      speed: C.startSpeed,
      coins: 0,
      combo: 0,
      comboTimer: 0,
      statTimer: 0,
      powerups: { shield: 0, magnet: 0, doubleScore: 0, speed: 0 },
    }

    this.streakMat.opacity = 0
    for (const s of this.streaks) s.visible = false

    // 重新铺设前方赛道上的关卡
    this.frontierZ = C.initialFrontierZ
    this.patternCount = 0
    let guard = 0
    while (this.frontierZ > -C.spawnAhead && guard++ < 8) {
      const res = this.spawnPattern(this.frontierZ)
      this.frontierZ -= res.len + this.safeGap()
    }
  }

  resetRun() {
    this.reset()
  }

  private clearEntities() {
    for (const o of this.obstacles) this.scene.remove(o)
    for (const o of this.coins) this.scene.remove(o)
    for (const o of this.powerups) this.scene.remove(o)
    this.obstacles = []
    this.coins = []
    this.powerups = []
  }

  gameOver() {
    if (this.state === 'playing' || this.state === 'dying') {
      this.state = 'gameover'
      this.cb.onState('gameover')
      this.emitStats()
    }
  }

  private emitStats() {
    const d = this.data
    this.cb.onStats({
      score: Math.floor(d.score),
      distance: Math.floor(d.distance),
      speed: d.speed,
      coins: d.coins,
      combo: d.combo,
      powerups: { ...d.powerups },
    })
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.resizeObserver?.disconnect()
    if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler)
    if (this.pointerHandlers) {
      const { el, down, up, cancel } = this.pointerHandlers
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
    }
    gameAudio.stopBGM()
    this.particles.dispose()

    // 释放外部模型资源
    this.mixer?.stopAllAction()
    this.mixer = null
    this.heroActions = {}
    this.heroAction = null
    this.heroActionName = ''
    if (this.heroModel) {
      this.heroModel.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose()
          const mat = o.material
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
          else mat.dispose()
        }
      })
      this.heroModel.removeFromParent()
      this.heroModel = null
    }

    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
    for (const g of this.sharedGeos) g.dispose()
    for (const m of this.sharedMats) m.dispose()
    if (this.scene.background instanceof THREE.Texture) this.scene.background.dispose()
  }
}

// ==================== React 包装 ====================
interface SubwaySurferGameProps {
  onGameStateChange?: (state: GameState) => void
  onStatsUpdate?: (stats: GameStats) => void
  onPowerupPickup?: (type: PowerupType) => void
}

export default function SubwaySurferGame({
  onGameStateChange,
  onStatsUpdate,
  onPowerupPickup,
}: SubwaySurferGameProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const cbRef = useRef({ onGameStateChange, onStatsUpdate, onPowerupPickup })
  cbRef.current = { onGameStateChange, onStatsUpdate, onPowerupPickup }

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const game = new RunnerGame(el, {
      onState: (s) => cbRef.current.onGameStateChange?.(s),
      onStats: (s) => cbRef.current.onStatsUpdate?.(s),
      onPowerup: (t) => cbRef.current.onPowerupPickup?.(t),
    })
    ;(window as any).__subwaySurfer = {
      start: () => game.start(),
      reset: () => game.reset(),
      gameOver: () => game.gameOver(),
    }
    return () => {
      delete (window as any).__subwaySurfer
      game.dispose()
    }
  }, [])

  return <div ref={containerRef} className="w-full h-full" style={{ touchAction: 'none' }} />
}
