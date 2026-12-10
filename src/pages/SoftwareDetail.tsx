import { useEffect, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowUpRight,
  Download,
  FileDown,
  Info,
  ShieldCheck,
} from 'lucide-react'
import { useI18n } from '@/context/I18nContext'
import works from '@/data/works.json'
import { useResetScroll } from '@/hooks/useResetScroll'
import { getDownloadCount, recordDownload } from '@/lib/downloads'

// 点阵背景：轻微的技术感，不抢内容
const GRID_BACKDROP = {
  backgroundImage:
    'radial-gradient(circle at 1px 1px, rgba(140, 162, 181, 0.18) 1px, transparent 0)',
  backgroundSize: '22px 22px',
}

export default function SoftwareDetail() {
  const { id } = useParams<{ id: string }>()
  const { t, lang } = useI18n()
  const currentLang = lang

  useResetScroll()

  const software = works.software.find((s) => s.id === id)
  const softwareIndex = works.software.findIndex((s) => s.id === id) + 1

  const [iconFailed, setIconFailed] = useState(false)
  const [downloadCount, setDownloadCount] = useState<number | null>(null)

  useEffect(() => {
    setIconFailed(false)
    setDownloadCount(null)
    if (id) {
      getDownloadCount(id).then(setDownloadCount)
    }
  }, [id])

  if (!software) {
    return (
      <div className="min-h-screen bg-theme-primary flex items-center justify-center px-4">
        <div className="text-center">
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-theme-tertiary mb-4">404</p>
          <p className="text-theme-secondary mb-8">{t('detail.back')}</p>
          <Link
            to="/"
            className="inline-flex items-center gap-2 px-6 py-3 bg-gradient-primary btn-primary-text font-medium rounded-xl hover:opacity-90 transition-opacity"
          >
            <ArrowLeft className="w-5 h-5" />
            {t('detail.back')}
          </Link>
        </div>
      </div>
    )
  }

  const downloads = software.downloads ?? []
  const primaryDownload = downloads[0]
  const statusLabel =
    software.status === 'completed' ? t('detail.completed') : software.status

  const facts = [
    { label: t('detail.platform'), value: 'Windows 10 / 11' },
    { label: t('detail.arch'), value: downloads.map((d) => d.arch).join(' / ') || '—' },
    { label: t('detail.status'), value: statusLabel || '—' },
    {
      label: t('detail.downloadCount'),
      value: downloadCount === null ? '—' : downloadCount.toLocaleString(),
    },
  ]

  const formatDescription = (text: string) =>
    text
      .split('\n')
      .filter((paragraph) => paragraph.trim())
      .map((paragraph, index) => (
        <p key={index} className="text-[15px] leading-8 text-theme-secondary">
          {paragraph}
        </p>
      ))

  return (
    <div className="min-h-screen bg-theme-primary">
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="absolute inset-0" style={GRID_BACKDROP} />
          <div className="absolute -top-44 right-[-8%] h-[460px] w-[460px] rounded-full bg-secondary/10 blur-[130px]" />
          <div className="absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-[var(--bg-primary)] to-transparent" />
        </div>

        <div className="relative mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 pt-10 pb-14 md:pt-14 md:pb-16">
          <div className="flex items-center justify-between">
            <Link
              to="/"
              className="inline-flex items-center gap-2 text-sm text-theme-secondary hover:text-theme-primary transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              {t('detail.back')}
            </Link>
            <span className="font-mono text-[11px] uppercase tracking-[0.28em] text-theme-tertiary">
              S—{String(softwareIndex).padStart(2, '0')}
            </span>
          </div>

          <div className="mt-10 grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)] lg:gap-16">
            <div>
              <p className="mb-5 inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.3em] text-secondary">
                <span className="h-1.5 w-1.5 rounded-full bg-secondary" />
                {t('software.title')}
              </p>
              <h1 className="font-display font-bold text-4xl leading-[1.05] tracking-tight text-theme-primary md:text-6xl">
                {software.title[currentLang]}
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-theme-secondary">
                {software.description[currentLang]}
              </p>

              <div className="mt-8 flex flex-wrap gap-2">
                {software.tech.map((tech) => (
                  <span
                    key={tech}
                    className="rounded-md border border-theme-color bg-theme-card px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-theme-secondary"
                  >
                    {tech}
                  </span>
                ))}
              </div>

              {primaryDownload && (
                <div className="mt-10 flex flex-wrap items-center gap-5">
                  <a
                    href={primaryDownload.url}
                    onClick={() => recordDownload(software.id, primaryDownload.arch)}
                    className="group inline-flex items-center gap-2.5 rounded-full bg-gradient-primary px-7 py-3.5 text-sm font-semibold btn-primary-text transition-transform hover:-translate-y-0.5"
                  >
                    <Download className="w-4 h-4" />
                    {t('detail.downloadFor', { label: primaryDownload.label })}
                    <ArrowUpRight className="w-4 h-4 opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </a>
                  {downloads.length > 1 && (
                    <a
                      href="#downloads"
                      className="text-sm text-theme-secondary underline-offset-4 transition-colors hover:text-theme-primary hover:underline"
                    >
                      {t('detail.chooseBuild')}
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* 应用图标展示板 */}
            <div className="relative mx-auto w-full max-w-[320px] lg:max-w-none">
              <div aria-hidden className="absolute inset-8 rounded-full bg-secondary/20 blur-[70px]" />
              <div className="relative aspect-square overflow-hidden rounded-[32px] border border-theme-color bg-theme-card backdrop-blur-sm">
                <div aria-hidden className="absolute inset-0 opacity-70" style={GRID_BACKDROP} />
                <div
                  aria-hidden
                  className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-secondary/60 to-transparent"
                />
                <div className="relative flex h-full items-center justify-center p-12">
                  {software.thumbnail && !iconFailed ? (
                    <img
                      src={`/${software.thumbnail}`}
                      alt={software.title[currentLang]}
                      onError={() => setIconFailed(true)}
                      className="max-h-[168px] max-w-[168px] object-contain drop-shadow-[0_18px_36px_rgba(0,0,0,0.45)]"
                    />
                  ) : (
                    <svg
                      width="72"
                      height="72"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      className="text-theme-tertiary"
                    >
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                      <path d="M3 9h18" />
                      <path d="M9 21V9" />
                    </svg>
                  )}
                </div>
              </div>
              <div className="absolute -bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-theme-color bg-theme-primary px-3.5 py-1 font-mono text-[10px] uppercase tracking-[0.2em] text-theme-secondary">
                Windows 10 / 11
              </div>
            </div>
          </div>

          {/* 规格栏 */}
          <dl
            className="mt-16 grid grid-cols-2 gap-px border-y border-theme-color md:grid-cols-4"
            style={{ backgroundColor: 'var(--border-color)' }}
          >
            {facts.map((fact) => (
              <div key={fact.label} className="bg-theme-primary px-5 py-5">
                <dt className="font-mono text-[10px] uppercase tracking-[0.22em] text-theme-tertiary">
                  {fact.label}
                </dt>
                <dd className="mt-2 text-sm font-medium text-theme-primary">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* 正文 + 下载面板 */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 pb-20">
        <div className="grid gap-14 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-20">
          <article>
            <div className="mb-8 flex items-baseline gap-4">
              <span className="font-mono text-[11px] tracking-[0.3em] text-secondary">01</span>
              <h2 className="font-display font-bold text-2xl text-theme-primary md:text-3xl">
                {t('detail.aboutSoftware')}
              </h2>
            </div>
            <div className="space-y-5">{formatDescription(software.fullDescription[currentLang])}</div>
          </article>

          <aside id="downloads" className="scroll-mt-28 lg:sticky lg:top-24 lg:self-start">
            <div className="overflow-hidden rounded-2xl border border-theme-color bg-theme-card">
              <div className="border-b border-theme-color px-5 py-5">
                <p className="font-mono text-[10px] uppercase tracking-[0.28em] text-theme-tertiary">
                  {t('detail.download')}
                </p>
                <h3 className="mt-1.5 font-display font-bold text-lg text-theme-primary">
                  {t('detail.chooseBuild')}
                </h3>
              </div>

              {downloads.map((item, index) => (
                <a
                  key={item.arch}
                  href={item.url}
                  onClick={() => recordDownload(software.id, item.arch)}
                  className={`group flex items-center gap-3 px-5 py-4 transition-colors hover:bg-theme-hover ${
                    index > 0 ? 'border-t border-theme-color' : ''
                  }`}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-theme-color bg-theme-primary text-theme-secondary transition-colors group-hover:border-secondary/60 group-hover:text-secondary">
                    <FileDown className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-theme-primary">
                      {item.label}
                    </span>
                    <span className="block font-mono text-[11px] uppercase tracking-[0.16em] text-theme-tertiary">
                      {item.arch}
                    </span>
                  </span>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-theme-tertiary opacity-0 transition-all group-hover:opacity-100 group-hover:text-secondary" />
                </a>
              ))}

              <div className="border-t border-theme-color px-5 py-4">
                <p className="flex items-start gap-2 text-xs leading-relaxed text-theme-tertiary">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {software.requirements?.[currentLang] ?? t('detail.requirements')}
                </p>
                {software.privacyUrl && (
                  <a
                    href={software.privacyUrl}
                    target="_blank"
                    rel="noopener"
                    className="mt-3 inline-flex items-center gap-1.5 text-xs text-theme-secondary underline decoration-[var(--border-color)] underline-offset-4 transition-colors hover:text-theme-primary"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    {t('detail.privacyPolicy')}
                  </a>
                )}
              </div>
            </div>
          </aside>
        </div>

        <div className="mt-16 border-t border-theme-color pt-10">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm text-theme-secondary transition-colors hover:text-theme-primary"
          >
            <ArrowLeft className="w-4 h-4" />
            {t('detail.back')}
          </Link>
        </div>
      </section>
    </div>
  )
}
