import { useParams, Link } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Download,
  ExternalLink,
  Globe,
} from 'lucide-react'
import { useI18n } from '@/context/I18nContext'
import works from '@/data/works.json'
import { useResetScroll } from '@/hooks/useResetScroll'

// 点阵背景：轻微的技术感，不抢内容
const GRID_BACKDROP = {
  backgroundImage:
    'radial-gradient(circle at 1px 1px, rgba(140, 162, 181, 0.18) 1px, transparent 0)',
  backgroundSize: '22px 22px',
}

export default function GameDetail() {
  const { id } = useParams<{ id: string }>()
  const { t, lang } = useI18n()
  const currentLang = lang

  useResetScroll()

  const game = works.games.find((g) => g.id === id) as
    | ((typeof works.games)[number] & {
        engineUpdates?: { tech: string; from: string; to: string }[]
        links?: { type: string; url: string; code?: string }[]
      })
    | undefined
  const gameIndex = works.games.findIndex((g) => g.id === id) + 1

  if (!game) {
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

  const links: { type: string; url: string; code?: string }[] = game.links ?? []
  const updates: { tech: string; from: string; to: string }[] = game.engineUpdates ?? []
  const hasLinks = links.length > 0
  const hasEngineUpdates = updates.length > 0
  const hasRail = hasLinks || hasEngineUpdates
  const downloadCode = links.find((l) => l.type === 'download')?.code
  const statusLabel = game.status === 'completed' ? t('detail.completed') : game.status

  const getLinkMeta = (type: string) => {
    switch (type) {
      case 'official':
        return { Icon: Globe, label: t('detail.visitOfficial') }
      case 'download':
        return { Icon: Download, label: t('detail.download') }
      case 'bilibili':
        return { Icon: ExternalLink, label: t('detail.watchBilibili') }
      default:
        return null
    }
  }

  const facts = [
    { label: t('detail.status'), value: statusLabel || '—' },
    { label: t('detail.techStack'), value: game.tech.join(' · ') },
    {
      label: t('detail.engineUpdates'),
      value: hasEngineUpdates ? updates.map((u) => u.tech).join(' · ') : '—',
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
          <div className="absolute -top-44 left-[-8%] h-[460px] w-[460px] rounded-full bg-secondary/10 blur-[130px]" />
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
              G—{String(gameIndex).padStart(2, '0')}
            </span>
          </div>

          <div className="mt-10 grid items-center gap-10 lg:grid-cols-[minmax(0,480px)_minmax(0,1fr)] lg:gap-16">
            {/* 封面 */}
            <div className="relative">
              <div
                aria-hidden
                className="absolute -inset-4 rounded-[36px] bg-gradient-to-tr from-secondary/15 via-transparent to-transparent blur-2xl"
              />
              <div className="relative overflow-hidden rounded-3xl border border-theme-color bg-theme-card">
                <div className="aspect-[4/3] w-full overflow-hidden">
                  <img
                    src={`/${game.thumbnail}`}
                    alt={game.title[currentLang]}
                    className="h-full w-full object-cover transition-transform duration-700 hover:scale-[1.03]"
                  />
                </div>
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent"
                />
                <div className="absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/40 px-3 py-1 font-mono text-[10px] uppercase tracking-[0.2em] text-white/90 backdrop-blur">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {statusLabel}
                </div>
              </div>
            </div>

            <div>
              <p className="mb-5 inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.3em] text-secondary">
                <span className="h-1.5 w-1.5 rounded-full bg-secondary" />
                {t('games.title')}
              </p>
              <h1 className="font-display font-bold text-4xl leading-[1.05] tracking-tight text-theme-primary md:text-6xl">
                {game.title[currentLang]}
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-theme-secondary">
                {game.description[currentLang]}
              </p>

              <div className="mt-8 flex flex-wrap gap-2">
                {game.tech.map((tech) => (
                  <span
                    key={tech}
                    className="rounded-md border border-theme-color bg-theme-card px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-theme-secondary"
                  >
                    {tech}
                  </span>
                ))}
              </div>

              {hasLinks && (
                <div className="mt-10 flex flex-wrap items-center gap-3">
                  {links.map((link, index) => {
                    const meta = getLinkMeta(link.type)
                    if (!meta) return null
                    const { Icon, label } = meta
                    return (
                      <a
                        key={link.type}
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={
                          index === 0
                            ? 'group inline-flex items-center gap-2 rounded-full bg-gradient-primary px-6 py-3 text-sm font-semibold btn-primary-text transition-transform hover:-translate-y-0.5'
                            : 'group inline-flex items-center gap-2 rounded-full border border-theme-color bg-theme-card/50 px-6 py-3 text-sm font-medium text-theme-primary transition-colors hover:border-secondary/50 hover:text-secondary'
                        }
                      >
                        <Icon className="h-4 w-4" />
                        {label}
                        <ArrowUpRight className="h-4 w-4 opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                      </a>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 规格栏 */}
          <dl
            className="mt-16 grid grid-cols-1 gap-px border-y border-theme-color sm:grid-cols-3"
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

      {/* 正文 + 侧栏 */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 pb-20">
        <div
          className={
            hasRail
              ? 'grid gap-14 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-20'
              : 'max-w-3xl'
          }
        >
          <article>
            <div className="mb-8 flex items-baseline gap-4">
              <span className="font-mono text-[11px] tracking-[0.3em] text-secondary">01</span>
              <h2 className="font-display font-bold text-2xl text-theme-primary md:text-3xl">
                {t('detail.aboutGame')}
              </h2>
            </div>
            <div className="space-y-5">{formatDescription(game.fullDescription[currentLang])}</div>
          </article>

          {hasRail && (
            <aside className="space-y-6 lg:sticky lg:top-24 lg:self-start">
              {hasLinks && (
                <div className="overflow-hidden rounded-2xl border border-theme-color bg-theme-card">
                  <div className="border-b border-theme-color px-5 py-5">
                    <p className="font-mono text-[10px] uppercase tracking-[0.28em] text-theme-tertiary">
                      {t('detail.links')}
                    </p>
                  </div>
                  {links.map((link, index) => {
                    const meta = getLinkMeta(link.type)
                    if (!meta) return null
                    const { Icon, label } = meta
                    return (
                      <a
                        key={link.type}
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`group flex items-center gap-3 px-5 py-4 transition-colors hover:bg-theme-hover ${
                          index > 0 ? 'border-t border-theme-color' : ''
                        }`}
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-theme-color bg-theme-primary text-theme-secondary transition-colors group-hover:border-secondary/60 group-hover:text-secondary">
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-theme-primary">
                          {label}
                        </span>
                        <ArrowUpRight className="h-4 w-4 shrink-0 text-theme-tertiary opacity-0 transition-all group-hover:opacity-100 group-hover:text-secondary" />
                      </a>
                    )
                  })}
                  {downloadCode && (
                    <p className="border-t border-theme-color px-5 py-3 font-mono text-[11px] text-theme-tertiary">
                      {t('detail.downloadCode', { code: downloadCode })}
                    </p>
                  )}
                </div>
              )}

              {hasEngineUpdates && (
                <div className="overflow-hidden rounded-2xl border border-theme-color bg-theme-card">
                  <div className="border-b border-theme-color px-5 py-5">
                    <p className="font-mono text-[10px] uppercase tracking-[0.28em] text-theme-tertiary">
                      {t('detail.engineUpdates')}
                    </p>
                  </div>
                  {updates.map((update, index) => (
                    <div
                      key={update.tech}
                      className={`px-5 py-4 ${index > 0 ? 'border-t border-theme-color' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-sm font-semibold text-theme-primary">{update.tech}</span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-secondary" />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs">
                        <span className="text-theme-tertiary line-through">{update.from}</span>
                        <span className="text-theme-tertiary">→</span>
                        <span className="font-semibold text-secondary">{update.to}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          )}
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
