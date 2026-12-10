import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Clock, Crosshair, LogIn, Play, RotateCcw, Target, Zap, Trophy } from 'lucide-react'
import { useI18n } from '@/context/I18nContext'
import { useAuth } from '@/context/AuthContext'
import { LabLayout } from './LabLayout'
import { Leaderboard } from './Leaderboard'
import { submitScore } from '@/lib/leaderboard'
import { GameFullscreenButton, FullscreenHint, useFullscreen } from './GameFullscreenButton'
import AimTrainerGame, {
  type AimConfig,
  type AimMode,
  type AimResult,
  type AimState,
  type AimStats,
  type AimTrainerHandle,
} from './AimTrainerGame'

const EMPTY_STATS: AimStats = {
  score: 0,
  hits: 0,
  shots: 0,
  accuracy: 0,
  combo: 0,
  bestCombo: 0,
  timeLeft: 60,
  ammo: 12,
  magSize: 12,
  reloading: false,
  reloadProgress: 0,
  ads: false,
}

const MODES: { id: AimMode; icon: typeof Target; titleKey: string; descKey: string; accent: string }[] = [
  { id: 'static', icon: Target, titleKey: 'lab.games.aimTrainer.static', descKey: 'lab.games.aimTrainer.staticDesc', accent: 'cyan' },
  { id: 'moving', icon: Zap, titleKey: 'lab.games.aimTrainer.moving', descKey: 'lab.games.aimTrainer.movingDesc', accent: 'indigo' },
  { id: 'precision', icon: Crosshair, titleKey: 'lab.games.aimTrainer.precision', descKey: 'lab.games.aimTrainer.precisionDesc', accent: 'orange' },
]

const DURATION = 60

export default function AimTrainerPage() {
  const { t } = useI18n()
  const { user } = useAuth()
  const gameRef = useRef<AimTrainerHandle>(null)
  const hitMarkerRef = useRef<HTMLDivElement>(null)
  const hitTimerRef = useRef<number | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen(stageRef)

  const [mode, setMode] = useState<AimMode>(() => {
    const saved = localStorage.getItem('aim_mode')
    return saved === 'moving' || saved === 'precision' ? saved : 'static'
  })
  const [sensitivity, setSensitivity] = useState(() => Number(localStorage.getItem('aim_sensitivity') || 1))
  const [fov, setFov] = useState(() => Number(localStorage.getItem('aim_fov') || 80))
  const [gameState, setGameState] = useState<AimState>('idle')
  const [stats, setStats] = useState<AimStats>(EMPTY_STATS)
  const [result, setResult] = useState<AimResult | null>(null)
  const [bestScore, setBestScore] = useState(() => Number(localStorage.getItem(`aim_best_${mode}`) || 0))
  const [isRecord, setIsRecord] = useState(false)
  const [runMode, setRunMode] = useState<AimMode>(mode)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState(0)

  useEffect(() => {
    localStorage.setItem('aim_mode', mode)
    setBestScore(Number(localStorage.getItem(`aim_best_${mode}`) || 0))
  }, [mode])
  useEffect(() => {
    localStorage.setItem('aim_sensitivity', String(sensitivity))
  }, [sensitivity])
  useEffect(() => {
    localStorage.setItem('aim_fov', String(fov))
  }, [fov])

  useEffect(() => {
    return () => {
      if (hitTimerRef.current) window.clearTimeout(hitTimerRef.current)
    }
  }, [])

  const config: AimConfig = useMemo(
    () => ({ mode, duration: DURATION, sensitivity, fov }),
    [mode, sensitivity, fov]
  )

  const handleStateChange = useCallback((s: AimState) => {
    setGameState(s)
  }, [])

  const handleStats = useCallback((s: AimStats) => {
    setStats(s)
  }, [])

  const handleHit = useCallback((perfect: boolean) => {
    const el = hitMarkerRef.current
    if (!el) return
    el.style.opacity = '1'
    el.style.color = perfect ? '#fbbf24' : '#67e8f9'
    el.style.transform = `translate(-50%, -50%) scale(${perfect ? 1.45 : 1})`
    if (hitTimerRef.current) window.clearTimeout(hitTimerRef.current)
    hitTimerRef.current = window.setTimeout(() => {
      if (el) {
        el.style.opacity = '0'
        el.style.transform = 'translate(-50%, -50%) scale(0.9)'
      }
    }, 110)
  }, [])

  const handleFinish = useCallback(
    (r: AimResult) => {
      setResult(r)
      const key = `aim_best_${mode}`
      const prev = Number(localStorage.getItem(key) || 0)
      if (r.score > prev) {
        localStorage.setItem(key, String(r.score))
        setBestScore(r.score)
        setIsRecord(true)
      } else {
        setBestScore(prev)
        setIsRecord(false)
      }
    },
    [mode]
  )

  const start = useCallback(() => {
    setResult(null)
    setIsRecord(false)
    setSubmitted(false)
    setSubmitting(false)
    setRunMode(mode)
    setStats(EMPTY_STATS)
    gameRef.current?.start()
  }, [mode])

  const resume = useCallback(() => {
    gameRef.current?.resume()
  }, [])

  const submitScoreHandler = async () => {
    if (!user || !result || submitted || result.score <= 0) return
    setSubmitting(true)
    const res = await submitScore('aimtrainer', result.score)
    setSubmitting(false)
    if (res.success) {
      setSubmitted(true)
      setLeaderboardRefreshKey((k) => k + 1)
    }
  }

  const isPlaying = gameState === 'playing'

  return (
    <LabLayout title={t('lab.games.aimTrainer.title')} description={t('lab.games.aimTrainer.desc')}>
      <div className="space-y-4">
        {/* HUD */}
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          <div className="bg-theme-tertiary rounded-lg px-3 sm:px-4 py-1.5 sm:py-2 text-center min-w-[70px]">
            <p className="text-xs text-theme-secondary">{t('lab.games.score')}</p>
            <p className="text-lg sm:text-xl font-bold text-primary">{stats.score.toLocaleString()}</p>
          </div>
          <div className="bg-theme-tertiary rounded-lg px-3 sm:px-4 py-1.5 sm:py-2 text-center min-w-[70px]">
            <p className="text-xs text-theme-secondary">{t('lab.games.aimTrainer.accuracy')}</p>
            <p className="text-lg sm:text-xl font-bold text-cyan-400">{Math.round(stats.accuracy)}%</p>
          </div>
          <div className="bg-theme-tertiary rounded-lg px-3 sm:px-4 py-1.5 sm:py-2 text-center min-w-[60px]">
            <p className="text-xs text-theme-secondary">{t('lab.games.aimTrainer.combo')}</p>
            <p className="text-lg sm:text-xl font-bold text-yellow-400">x{stats.combo}</p>
          </div>
          <div className="bg-theme-tertiary rounded-lg px-3 sm:px-4 py-1.5 sm:py-2 text-center min-w-[60px]">
            <p className="text-xs text-theme-secondary">{t('lab.games.aimTrainer.timeLeft')}</p>
            <p className={`text-lg sm:text-xl font-bold ${stats.timeLeft <= 10 && isPlaying ? 'text-red-400' : 'text-green-400'}`}>
              {Math.ceil(stats.timeLeft)}s
            </p>
          </div>
          <div className="bg-theme-tertiary rounded-lg px-3 sm:px-4 py-1.5 sm:py-2 text-center min-w-[70px]">
            <p className="text-xs text-theme-secondary">{t('lab.games.aimTrainer.bestScore')}</p>
            <p className="text-lg sm:text-xl font-bold text-fuchsia-400">{bestScore.toLocaleString()}</p>
          </div>
          <div className="bg-theme-tertiary rounded-lg px-3 sm:px-4 py-1.5 sm:py-2 text-center min-w-[84px]">
            <p className="text-xs text-theme-secondary">{t('lab.games.aimTrainer.ammo')}</p>
            <p
              className={`text-lg sm:text-xl font-bold ${
                stats.reloading
                  ? 'text-amber-400'
                  : stats.ammo <= 3
                    ? 'text-red-400'
                    : 'text-emerald-400'
              }`}
            >
              {stats.reloading
                ? t('lab.games.aimTrainer.reloading')
                : `${stats.ammo} / ${stats.magSize}`}
            </p>
          </div>
        </div>

        <p className="text-center text-[11px] sm:text-xs text-theme-secondary">
          {t('lab.games.aimTrainer.controls')}
        </p>

        {/* 游戏容器 */}
        <div className="flex justify-end">
          <GameFullscreenButton isFullscreen={isFullscreen} onToggle={toggleFullscreen} />
        </div>
        <div
          ref={stageRef}
          className="relative w-full h-[440px] sm:h-[540px] md:h-[640px] rounded-xl overflow-hidden bg-slate-950 select-none [&:fullscreen]:h-screen [&:fullscreen]:w-screen [&:fullscreen]:rounded-none"
        >
          <FullscreenHint show={isFullscreen} />
          <AimTrainerGame
            ref={gameRef}
            config={config}
            onStateChange={handleStateChange}
            onStatsUpdate={handleStats}
            onHit={handleHit}
            onFinish={handleFinish}
          />

          {/* 准星（开镜时隐藏，改用红点镜的红点作为弹着点） */}
          {isPlaying && !stats.ads && (
            <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
              <div className="relative w-7 h-7">
                <span className="absolute left-1/2 top-0 -translate-x-1/2 w-[2px] h-2 bg-cyan-300/90" />
                <span className="absolute left-1/2 bottom-0 -translate-x-1/2 w-[2px] h-2 bg-cyan-300/90" />
                <span className="absolute top-1/2 left-0 -translate-y-1/2 w-2 h-[2px] bg-cyan-300/90" />
                <span className="absolute top-1/2 right-0 -translate-y-1/2 w-2 h-[2px] bg-cyan-300/90" />
                <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[3px] h-[3px] rounded-full bg-cyan-200" />
              </div>
            </div>
          )}

          {/* 游戏内 HUD：弹药 / 换弹进度 / 连击 */}
          {isPlaying && (
            <div className="pointer-events-none absolute inset-0 z-[5]">
              {stats.reloading && (
                <div className="absolute left-1/2 top-[60%] -translate-x-1/2 text-center">
                  <p className="text-xs sm:text-sm tracking-[0.32em] text-amber-300/90">
                    {t('lab.games.aimTrainer.reloading')}
                  </p>
                  <div className="mt-1.5 h-1 w-40 overflow-hidden rounded-full bg-white/15">
                    <div
                      className="h-full rounded-full bg-amber-400 transition-[width] duration-75"
                      style={{ width: `${stats.reloadProgress * 100}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="absolute bottom-3 right-3 rounded-lg border border-white/10 bg-slate-950/55 px-3 py-2 backdrop-blur-sm">
                <div className="flex items-baseline gap-1">
                  <span
                    className={`text-3xl font-black tabular-nums leading-none ${
                      stats.reloading
                        ? 'text-amber-300'
                        : stats.ammo <= 3
                          ? 'text-red-400'
                          : 'text-white'
                    }`}
                  >
                    {stats.ammo}
                  </span>
                  <span className="text-sm text-white/45">/ {stats.magSize}</span>
                </div>
                <p className="mt-1 text-[10px] leading-none text-white/40">
                  {stats.reloading ? `${Math.round(stats.reloadProgress * 100)}%` : 'R'}
                </p>
              </div>

              {stats.combo > 1 && (
                <div className="absolute bottom-3 left-3 rounded-lg border border-white/10 bg-slate-950/55 px-3 py-2 backdrop-blur-sm">
                  <p className="text-[10px] leading-none text-white/40">COMBO</p>
                  <p className="mt-1 text-xl font-black leading-none text-yellow-400">x{stats.combo}</p>
                </div>
              )}
            </div>
          )}

          {/* 命中标记 */}
          <div
            ref={hitMarkerRef}
            className="pointer-events-none absolute left-1/2 top-1/2 opacity-0 transition-all duration-100"
            style={{ transform: 'translate(-50%, -50%) scale(0.9)' }}
          >
            <div className="relative w-6 h-6">
              <span className="absolute left-1/2 top-1/2 w-[2px] h-3 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-current" />
              <span className="absolute left-1/2 top-1/2 w-[2px] h-3 -translate-x-1/2 -translate-y-1/2 -rotate-45 bg-current" />
            </div>
          </div>

          {/* 开始 / 设置遮罩 */}
          {gameState === 'idle' && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-3 overflow-auto">
              <div className="w-full max-w-lg space-y-4">
                <div className="text-center">
                  <h2 className="text-xl sm:text-2xl font-bold text-white mb-1">
                    {t('lab.games.aimTrainer.title')}
                  </h2>
                  <p className="text-white/60 text-sm">{t('lab.games.aimTrainer.instructions')}</p>
                </div>

                <div>
                  <p className="text-xs uppercase tracking-wider text-white/50 mb-2">
                    {t('lab.games.aimTrainer.mode')}
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {MODES.map((m) => {
                      const Icon = m.icon
                      const active = mode === m.id
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setMode(m.id)}
                          className={`rounded-lg border p-2.5 text-left transition-all ${
                            active
                              ? 'border-cyan-400 bg-cyan-400/15 shadow-[0_0_20px_rgba(34,211,238,0.25)]'
                              : 'border-white/10 bg-white/5 hover:border-white/25'
                          }`}
                        >
                          <Icon className={`w-4 h-4 mb-1.5 ${active ? 'text-cyan-300' : 'text-white/60'}`} />
                          <p className={`text-sm font-semibold ${active ? 'text-cyan-200' : 'text-white/85'}`}>
                            {t(m.titleKey)}
                          </p>
                          <p className="text-[11px] leading-tight text-white/45 mt-0.5">{t(m.descKey)}</p>
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <label className="block">
                    <span className="text-xs text-white/60 flex justify-between mb-1">
                      {t('lab.games.aimTrainer.sensitivity')}
                      <b className="text-cyan-300">{sensitivity.toFixed(2)}</b>
                    </span>
                    <input
                      type="range"
                      min={0.2}
                      max={3}
                      step={0.05}
                      value={sensitivity}
                      onChange={(e) => setSensitivity(Number(e.target.value))}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-white/60 flex justify-between mb-1">
                      {t('lab.games.aimTrainer.fov')}
                      <b className="text-cyan-300">{fov}</b>
                    </span>
                    <input
                      type="range"
                      min={65}
                      max={100}
                      step={1}
                      value={fov}
                      onChange={(e) => setFov(Number(e.target.value))}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                </div>

                <button
                  type="button"
                  onClick={start}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold py-2.5 transition-colors"
                >
                  <Play className="w-4 h-4" />
                  {t('lab.games.aimTrainer.startTraining')}
                </button>
                <p className="text-center text-[11px] text-white/35">{t('lab.games.aimTrainer.clickToAim')}</p>
                <p className="text-center text-[11px] text-yellow-300/70">{t('lab.games.aimTrainer.mechanics')}</p>
              </div>
            </div>
          )}

          {/* 暂停遮罩：可直接调整设置 */}
          {gameState === 'paused' && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-3 overflow-auto">
              <div className="w-full max-w-lg space-y-4">
                <div className="text-center">
                  <h2 className="text-xl sm:text-2xl font-bold text-white mb-1">
                    {t('lab.games.aimTrainer.pausedTitle')}
                  </h2>
                  <p className="text-white/60 text-sm">{t('lab.games.aimTrainer.pausedHint')}</p>
                </div>

                <div>
                  <p className="text-xs uppercase tracking-wider text-white/50 mb-2">
                    {t('lab.games.aimTrainer.mode')}
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {MODES.map((m) => {
                      const Icon = m.icon
                      const active = mode === m.id
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setMode(m.id)}
                          className={`rounded-lg border p-2.5 text-left transition-all ${
                            active
                              ? 'border-cyan-400 bg-cyan-400/15 shadow-[0_0_20px_rgba(34,211,238,0.25)]'
                              : 'border-white/10 bg-white/5 hover:border-white/25'
                          }`}
                        >
                          <Icon className={`w-4 h-4 mb-1.5 ${active ? 'text-cyan-300' : 'text-white/60'}`} />
                          <p className={`text-sm font-semibold ${active ? 'text-cyan-200' : 'text-white/85'}`}>
                            {t(m.titleKey)}
                          </p>
                          <p className="text-[11px] leading-tight text-white/45 mt-0.5">{t(m.descKey)}</p>
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <label className="block">
                    <span className="text-xs text-white/60 flex justify-between mb-1">
                      {t('lab.games.aimTrainer.sensitivity')}
                      <b className="text-cyan-300">{sensitivity.toFixed(2)}</b>
                    </span>
                    <input
                      type="range"
                      min={0.2}
                      max={3}
                      step={0.05}
                      value={sensitivity}
                      onChange={(e) => setSensitivity(Number(e.target.value))}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-white/60 flex justify-between mb-1">
                      {t('lab.games.aimTrainer.fov')}
                      <b className="text-cyan-300">{fov}</b>
                    </span>
                    <input
                      type="range"
                      min={65}
                      max={100}
                      step={1}
                      value={fov}
                      onChange={(e) => setFov(Number(e.target.value))}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                </div>

                {mode !== runMode && (
                  <p className="text-center text-xs text-amber-300">{t('lab.games.aimTrainer.modeChanged')}</p>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={resume}
                    className="flex-1 flex items-center justify-center gap-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold py-2.5"
                  >
                    <Play className="w-4 h-4" />
                    {t('lab.games.aimTrainer.resume')}
                  </button>
                  <button
                    type="button"
                    onClick={start}
                    className="flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/20 text-white font-medium px-4 py-2.5"
                  >
                    <RotateCcw className="w-4 h-4" />
                    {t('lab.games.restart')}
                  </button>
                </div>
                <p className="text-center text-[11px] text-white/35">{t('lab.games.aimTrainer.mechanics')}</p>
              </div>
            </div>
          )}

          {/* 结算遮罩 */}
          {gameState === 'finished' && result && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-4">
              <div className="w-full max-w-md text-center space-y-4">
                <div>
                  <p className="text-white/60 text-sm">{t('lab.games.aimTrainer.trainingComplete')}</p>
                  <p className="text-5xl font-black text-white mt-1">{result.score.toLocaleString()}</p>
                  {isRecord && (
                    <p className="text-yellow-400 font-bold mt-1 animate-pulse">
                      {t('lab.games.aimTrainer.newRecord')}
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { label: t('lab.games.aimTrainer.accuracy'), value: `${Math.round(result.accuracy)}%` },
                    { label: t('lab.games.aimTrainer.hits'), value: `${result.hits}/${result.shots}` },
                    { label: t('lab.games.aimTrainer.avgReaction'), value: `${Math.round(result.avgReaction * 1000)}ms` },
                    { label: t('lab.games.aimTrainer.combo'), value: `x${result.bestCombo}` },
                  ].map((item) => (
                    <div key={item.label} className="rounded-lg bg-white/5 border border-white/10 px-2 py-2">
                      <p className="text-[11px] text-white/45">{item.label}</p>
                      <p className="text-base font-bold text-white">{item.value}</p>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2 justify-center flex-wrap">
                  <button
                    type="button"
                    onClick={start}
                    className="flex items-center gap-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold px-5 py-2"
                  >
                    <RotateCcw className="w-4 h-4" />
                    {t('lab.games.playAgain')}
                  </button>
                  {user ? (
                    <button
                      type="button"
                      onClick={submitScoreHandler}
                      disabled={submitting || submitted || result.score <= 0}
                      className="flex items-center gap-2 rounded-lg bg-yellow-500 hover:bg-yellow-600 text-slate-950 font-bold px-5 py-2 disabled:opacity-50"
                    >
                      <Trophy className="w-4 h-4" />
                      {submitted ? t('lab.games.submitted') : t('lab.games.submitScore')}
                    </button>
                  ) : (
                    <Link
                      to="/login"
                      className="flex items-center gap-2 rounded-lg bg-blue-500 hover:bg-blue-600 text-white font-medium px-5 py-2"
                    >
                      <LogIn className="w-4 h-4" />
                      {t('lab.games.loginToSubmit')}
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={() => setGameState('idle')}
                    className="flex items-center gap-2 rounded-lg bg-white/10 hover:bg-white/20 text-white font-medium px-4 py-2"
                  >
                    <Crosshair className="w-4 h-4" />
                    {t('lab.games.aimTrainer.changeMode')}
                  </button>
                </div>
                <p className="flex items-center justify-center gap-1 text-xs text-white/40">
                  <Trophy className="w-3.5 h-3.5" />
                  {t('lab.games.aimTrainer.bestScore')}: {bestScore.toLocaleString()}
                </p>
              </div>
            </div>
          )}

          {/* 游戏内左下角提示 */}
          {isPlaying && (
            <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2 rounded-md bg-black/35 px-2.5 py-1.5 text-[11px] text-white/60 backdrop-blur-sm">
              <Clock className="w-3.5 h-3.5" />
              {t('lab.games.aimTrainer.instructions')}
            </div>
          )}
        </div>

        {/* 说明 */}
        <div className="rounded-xl bg-theme-tertiary p-4 text-sm text-theme-secondary space-y-1">
          <p className="text-theme-on-surface font-medium">{t('lab.games.aimTrainer.instructions')}</p>
          <p>{t('lab.games.aimTrainer.tip')}</p>
        </div>

        <Leaderboard gameType="aimtrainer" refreshKey={leaderboardRefreshKey} />
      </div>
    </LabLayout>
  )
}
