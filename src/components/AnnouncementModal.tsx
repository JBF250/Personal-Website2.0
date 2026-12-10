import { useEffect, useRef, useState } from 'react'
import { Download, FileText, X } from 'lucide-react'
import { useI18n } from '@/context/I18nContext'

// 临时公告：只在北京时间指定日期当天显示，过期后自动不再出现。
// 需要下线时把日期改成别的日期，或直接移除 App.tsx 里的 <AnnouncementModal />。
const ANNOUNCEMENT_DATE = '2026-12-11'

const ANNOUNCEMENT_FILES = [
  { href: '/downloads/homework-1.dwg', name: '第一次作业.dwg' },
  { href: '/downloads/homework-2.dwg', name: '第二次作业.dwg' },
]

function isAnnouncementDay(): boolean {
  const shanghaiDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  return shanghaiDate === ANNOUNCEMENT_DATE
}

export default function AnnouncementModal() {
  const { t } = useI18n()
  const [open, setOpen] = useState(isAnnouncementDay)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open) closeRef.current?.focus()
  }, [open])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center px-4 py-8">
      <div aria-hidden className="absolute inset-0 bg-black/70 backdrop-blur-sm" />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="announcement-title"
        className="relative w-full max-w-md overflow-hidden rounded-2xl border border-theme-color bg-theme-card shadow-2xl"
      >
        <div
          aria-hidden
          className="h-px w-full bg-gradient-to-r from-transparent via-secondary/70 to-transparent"
        />
        <div className="p-6 md:p-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.28em] text-secondary">
                {t('announcement.label')}
              </p>
              <h2
                id="announcement-title"
                className="mt-2 font-display text-xl font-bold text-theme-primary"
              >
                {t('announcement.title')}
              </h2>
            </div>
            <button
              ref={closeRef}
              onClick={() => setOpen(false)}
              aria-label={t('announcement.close')}
              className="shrink-0 rounded-lg p-2 text-theme-secondary transition-colors hover:bg-theme-hover hover:text-theme-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary/60"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <p className="mt-3 text-sm leading-relaxed text-theme-secondary">
            {t('announcement.body')}
          </p>

          <div className="mt-5 space-y-2">
            {ANNOUNCEMENT_FILES.map((file) => (
              <a
                key={file.href}
                href={file.href}
                download={file.name}
                className="group flex items-center gap-3 rounded-xl border border-theme-color bg-theme-primary px-4 py-3 transition-colors hover:border-secondary/60 hover:bg-theme-hover"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-theme-color bg-theme-card text-theme-secondary transition-colors group-hover:border-secondary/60 group-hover:text-secondary">
                  <FileText className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-theme-primary">
                  {file.name}
                </span>
                <Download className="h-4 w-4 shrink-0 text-theme-tertiary transition-colors group-hover:text-secondary" />
              </a>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
