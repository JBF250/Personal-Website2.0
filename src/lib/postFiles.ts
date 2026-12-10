import { supabase, type PostFile } from './supabase'

// 帖子附件：总大小上限（所有附件合计）
export const MAX_FILES_TOTAL_SIZE = 10 * 1024 * 1024

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 让 Supabase 以附件形式下载，而不是在浏览器里直接打开 */
export function getFileDownloadUrl(file: PostFile): string {
  const separator = file.url.includes('?') ? '&' : '?'
  return `${file.url}${separator}download=${encodeURIComponent(file.name)}`
}

/**
 * Supabase Storage 的 object key 只接受 ASCII 字符，中文/空格等会返回
 * "Invalid key"，所以存储路径用净化后的名字，展示名仍保留原始文件名。
 */
function buildStoragePath(file: File, userId: string): string {
  const dot = file.name.lastIndexOf('.')
  const ext = (dot > 0 ? file.name.slice(dot + 1) : '')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 12)
  const base =
    (dot > 0 ? file.name.slice(0, dot) : file.name)
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'file'
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  return `files/${userId}_${unique}_${base}${ext ? `.${ext}` : ''}`
}

/**
 * 上传附件到 Supabase Storage（不走 R2）。
 * 与图片共用 blog-images 桶，放在 files/ 子目录下。
 */
export async function uploadPostFiles(files: File[], userId: string): Promise<PostFile[]> {
  const uploaded: PostFile[] = []

  for (const file of files) {
    const path = buildStoragePath(file, userId)

    const { error } = await supabase.storage.from('blog-images').upload(path, file, {
      cacheControl: '3600',
      upsert: false,
      contentType: file.type || 'application/octet-stream',
    })
    if (error) throw error

    const { data } = supabase.storage.from('blog-images').getPublicUrl(path)
    uploaded.push({
      name: file.name,
      url: data.publicUrl,
      size: file.size,
      type: file.type,
    })
  }

  return uploaded
}
