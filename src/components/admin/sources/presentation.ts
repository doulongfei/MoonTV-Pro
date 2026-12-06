import {
  analyzeImportedSourceCompatibility,
  isSourceSearchable,
} from '@/lib/sources/capability';
import type { ManagedSource } from '@/lib/sources/types';

export type SourceIssue =
  | 'extension'
  | 'address'
  | 'network'
  | 'check'
  | 'unverified';
export const sourceIssueLabels: Record<SourceIssue, string> = {
  extension: 'TVBox / 脚本扩展',
  address: '地址待处理',
  network: '连接待确认',
  check: '其他检查异常',
  unverified: '待检查 / 复查',
};

/** Format support, inspection evidence and manual intent are independent. */
export function sourceIssue(source: ManagedSource): SourceIssue | null {
  if (source.state === 'archived') return null;
  const capability = analyzeImportedSourceCompatibility(
    source.api,
    source.importMetadata
  );
  if (!capability.supported) {
    return capability.kind === 'tvbox-spider' || capability.kind === 'script'
      ? 'extension'
      : 'address';
  }
  const diagnostic = source.diagnostic;
  if (
    !diagnostic ||
    diagnostic.version !== source.version ||
    diagnostic.expiresAt <= Date.now()
  )
    return 'unverified';
  if (diagnostic.status === 'passed') return null;
  const connection = diagnostic.stages.find(
    (stage) => stage.stage === 'connection'
  );
  return connection && connection.status !== 'passed' ? 'network' : 'check';
}

export function sourceSearchLabel(source: ManagedSource): string {
  if (isSourceSearchable(source)) return '参与搜索';
  if (source.state === 'archived') return '不参与搜索（已归档）';
  if (source.state === 'paused') return '不参与搜索（暂停推荐）';
  return '暂不参与搜索';
}

export function sourceFormatLabel(source: ManagedSource): string {
  const capability = analyzeImportedSourceCompatibility(
    source.api,
    source.importMetadata
  );
  if (!capability.supported) return capability.title;
  const observed =
    source.diagnostic?.version === source.version
      ? source.diagnostic.protocol
      : undefined;
  if (observed)
    return `MacCMS ${
      observed === 'maccms-xml' ? 'XML' : 'JSON'
    }（接口检查识别）`;
  return capability.protocol === 'maccms-xml'
    ? 'XML 接口地址（按地址识别）'
    : 'HTTP 接口地址（响应格式待检查）';
}
