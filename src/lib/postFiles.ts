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
 * 上传附件到 Supabase Storage（不走 R2）。
 * 与图片共用 blog-images 桶，放在 files/ 子目录下。
 */
export async function uploadPostFiles(files: File[], userId: string): Promise<PostFile[]> {
  const uploaded: PostFile[] = []

  for (const file of files) {
    // 去掉存储路径里不安全的字符，保留中文和扩展名
    const safeName = file.name.replace(/[\\/:*?"<>|#%]/g, '_').slice(-80)
    const path = `files/${userId}_${Date.now()}_${safeName}`

    const { error } = await supabase.storage.from('blog-images').upload(path, file, {
      cacheControl: '3600',
      upsert: false,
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
