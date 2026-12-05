/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { probePlaybackUrl } from '@/lib/player/probe';

/**
 * 获取图片代理 URL 设置
 */
export function getImageProxyUrl(): string | null {
  if (typeof window === 'undefined') return null;

  // 本地未开启图片代理，则不使用代理
  const enableImageProxy = localStorage.getItem('enableImageProxy');
  if (enableImageProxy !== null) {
    if (!JSON.parse(enableImageProxy) as boolean) {
      return null;
    }
  }

  const localImageProxy = localStorage.getItem('imageProxyUrl');
  if (localImageProxy != null) {
    return localImageProxy.trim() ? localImageProxy.trim() : null;
  }

  // 如果未设置，则使用全局对象
  const serverImageProxy = (window as any).RUNTIME_CONFIG?.IMAGE_PROXY;
  return serverImageProxy && serverImageProxy.trim()
    ? serverImageProxy.trim()
    : null;
}

/**
 * 处理图片 URL，如果设置了图片代理则使用代理
 */
export function processImageUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;

  const proxyUrl = getImageProxyUrl();

  // 针对豆瓣图片，如果没有配置全局代理，则强制使用内置代理以解决 418 防盗链问题
  if (!proxyUrl && originalUrl.includes('doubanio.com')) {
    return `/api/image-proxy?url=${encodeURIComponent(originalUrl)}`;
  }

  if (!proxyUrl) return originalUrl;

  return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
}

export function cleanHtmlTags(text: string): string {
  if (!text) return '';
  return text
    .replace(/<[^>]+>/g, '\n') // 将 HTML 标签替换为换行
    .replace(/\n+/g, '\n') // 将多个连续换行合并为一个
    .replace(/[ \t]+/g, ' ') // 将多个连续空格和制表符合并为一个空格，但保留换行符
    .replace(/^\n+|\n+$/g, '') // 去掉首尾换行
    .replace(/&nbsp;/g, ' ') // 将 &nbsp; 替换为空格
    .trim(); // 去掉首尾空格
}

/**
 * @deprecated 使用 player/probe 的可取消检测。保留给尚未迁移的调用方，
 * 不在通用工具模块静态加载 HLS；pingTime 兼容字段表示清单耗时，并非网络 ping。
 */
export async function getVideoResolutionFromM3u8(
  m3u8Url: string,
  options: { signal?: AbortSignal } = {}
): Promise<{ quality: string; loadSpeed: string; pingTime: number }> {
  const result = await probePlaybackUrl(m3u8Url, options);
  const bytesPerSecond = result.throughputBytesPerSecond;
  const loadSpeed =
    bytesPerSecond === null
      ? '未知'
      : bytesPerSecond >= 1024 * 1024
      ? `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`
      : `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return {
    quality: result.quality,
    loadSpeed,
    pingTime:
      result.manifestLoadMs === null ? 0 : Math.round(result.manifestLoadMs),
  };
}
