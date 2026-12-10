import { useCallback, useEffect, useState, type RefObject } from 'react'
import { Maximize, Minimize } from 'lucide-react'
import { useI18n } from '@/context/I18nContext'

/**
 * 管理指定容器的全屏状态。
 * 注意：F11 是浏览器原生全屏，ESC 只能退出 requestFullscreen 进入的全屏。
 */
export function useFullscreen(targetRef: RefObject<HTMLElement | null>) {
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    const onChange = () => {
      setIsFullscreen(!!document.fullscreenElement && document.fullscreenElement === targetRef.current)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [targetRef])

  const toggle = useCallback(async () => {
    const el = targetRef.current
    if (!el) return
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
      } else if (el.requestFullscreen) {
        await el.requestFullscreen()
      }
    } catch {
      /* 浏览器拒绝或用户取消，忽略 */
    }
  }, [targetRef])

  return { isFullscreen, toggle }
}

interface GameFullscreenButtonProps {
  isFullscreen: boolean
  onToggle: () => void
  className?: string
}

export function GameFullscreenButton({ isFullscreen, onToggle, className = '' }: GameFullscreenButtonProps) {
  const { t } = useI18n()
  const Icon = isFullscreen ? Minimize : Maximize
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`inline-flex items-center gap-1.5 rounded-lg bg-theme-tertiary px-3 py-1.5 text-sm font-medium text-theme-secondary hover:text-theme-on-surface hover:bg-theme-quaternary transition-colors ${className}`}
      title={isFullscreen ? t('lab.games.exitFullscreen') : t('lab.games.fullscreen')}
    >
      <Icon className="w-4 h-4" />
      <span className="hidden sm:inline">
        {isFullscreen ? t('lab.games.exitFullscreen') : t('lab.games.fullscreen')}
      </span>
    </button>
  )
}

/** 放在全屏容器内部的退出提示，避免全屏时被裁掉 */
export function FullscreenHint({ show }: { show: boolean }) {
  const { t } = useI18n()
  if (!show) return null
  return (
    <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-[60] rounded-full bg-black/65 px-4 py-1.5 text-xs sm:text-sm text-white/85 backdrop-blur-md border border-white/10">
      {t('lab.games.fullscreenHint')}
    </div>
  )
}
