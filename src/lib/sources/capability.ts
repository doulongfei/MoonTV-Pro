import type {
  SourceCompatibility,
  SourceImportMetadata,
  SourceState,
} from './types';

export type { SourceCompatibility, SourceCompatibilityKind } from './types';

/** Browser-safe format classification. HTTP metadata still needs a real check. */
export function analyzeSourceCompatibility(api: string): SourceCompatibility {
  if (typeof api !== 'string' || !api.trim()) {
    return {
      kind: 'missing-address',
      supported: false,
      title: '缺少接口地址',
      description: '这条来源没有提供可读取的 HTTP(S) 接口地址。',
      nextStep: '补充原始配置中的接口地址；仅凭来源名称无法恢复接口。',
      endpointLabel: '接口地址',
    };
  }
  const input = api.trim();
  const spider: SourceCompatibility = {
    kind: 'tvbox-spider',
    supported: false,
    title: '需要 TVBox 爬虫',
    description:
      '这是 TVBox 爬虫标识或 JAR 配置，需要对应运行时和原始扩展规则，不能作为影片接口直接读取。',
    nextStep:
      '保留原配置；获取同一资源站公开的 MacCMS JSON/XML 接口后再导入检查。缺失的 ext 不能从名称还原。',
    endpointLabel: '爬虫标识或 JAR 地址',
  };
  const script: SourceCompatibility = {
    kind: 'script',
    supported: false,
    title: '需要执行脚本',
    description:
      '这个地址指向脚本文件，需要执行脚本才能获取影片；当前播放器只读取 JSON/XML 元数据，不执行第三方脚本。',
    nextStep:
      '使用该站公开的 MacCMS JSON/XML 接口，或保留此配置供兼容的客户端使用。',
    endpointLabel: '脚本地址',
  };
  if (/^(?:csp_|spider(?:[:_]|$)|jar:)/i.test(input)) return spider;
  if (/^(?:javascript|python):/i.test(input)) return script;

  if (!/^https?:\/\//i.test(input)) {
    if (/\.(?:m?js|cjs|py)(?:[?#]|$)/i.test(input)) return script;
    if (/\.jar(?:[?#]|$)/i.test(input)) return spider;
    if (/^(?:\.{0,2}\/|[\w.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$))/i.test(input)) {
      return {
        kind: 'relative-address',
        supported: false,
        title: '地址不完整',
        description: '这是相对地址或缺少协议的地址，无法确定要请求的完整接口。',
        nextStep:
          '从原始配置确认完整 HTTP(S) 接口地址；不会自动猜测域名或补全路径。',
        endpointLabel: '相对或不完整地址',
      };
    }
    return {
      kind: 'invalid-address',
      supported: false,
      title: '接口地址无效',
      description: '当前仅支持完整的 HTTP(S) JSON/XML 接口地址。',
      nextStep: '检查地址格式，填写可直接返回影片元数据的 HTTP(S) 接口。',
      endpointLabel: '接口地址',
    };
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return {
      kind: 'invalid-address',
      supported: false,
      title: '接口地址无效',
      description: '接口地址无法解析为有效的 HTTP(S) URL。',
      nextStep: '检查域名、端口和地址格式后重新预览。',
      endpointLabel: '接口地址',
    };
  }
  if (url.username || url.password) {
    return {
      kind: 'credential-url',
      supported: false,
      title: '地址包含登录凭据',
      description: '接口地址不能在 URL 用户信息中包含用户名或密码。',
      nextStep: '使用不含登录凭据的公开接口地址。',
      endpointLabel: '接口地址',
    };
  }
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* Keep the literal path. */
  }
  if (/\.jar(?:\/|$)/i.test(path)) return spider;
  if (/\.(?:m?js|cjs|py)\/?$/i.test(path)) return script;
  let xml =
    /\.xml\/?$/i.test(path) || /\/(?:at|format|output)\/xml\/?$/i.test(path);
  url.searchParams.forEach((value, key) => {
    if (
      /^(?:at|format|output)$/i.test(key) &&
      /^(?:(?:application|text)\/)?xml$/i.test(value.trim())
    )
      xml = true;
  });
  return {
    kind: 'http-api',
    supported: true,
    title: xml ? 'XML 接口 · 待验证' : 'HTTP 接口 · 待验证',
    description: xml
      ? '这是可检查的 XML 地址；需验证其返回 MacCMS 影片列表、搜索和详情。'
      : '地址可由 HTTP 元数据链路读取；仍需检查是否返回兼容的影片列表、搜索和详情。',
    nextStep: '运行服务端检查；检查通过后仍需在浏览器验证实际播放。',
    endpointLabel: '接口地址',
    protocol: xml ? 'maccms-xml' : 'maccms-json',
  };
}

/** Does not alter manual state or infer health from a URL. */
export function isSourceSearchable(source: {
  api: string;
  state: SourceState;
  importMetadata?: SourceImportMetadata;
}): boolean {
  return (
    source.state === 'active' &&
    analyzeImportedSourceCompatibility(source.api, source.importMetadata)
      .supported
  );
}

/** Compatibility wrapper for existing search, worker and import callers. */
export function unsupportedSourceReason(api: string): string | undefined {
  const result = analyzeSourceCompatibility(api);
  return result.supported ? undefined : result.description;
}

/** A TVBox type is a format hint, never permission to execute its adapter. */
export function analyzeImportedSourceCompatibility(
  api: string,
  metadata?: SourceImportMetadata
): SourceCompatibility {
  const compatibility = analyzeSourceCompatibility(api);
  if (!metadata || !compatibility.supported) return compatibility;
  if (![0, 1, '0', '1'].includes(metadata.type)) {
    return {
      kind: 'tvbox-spider',
      supported: false,
      title: '需要 TVBox 运行时',
      description:
        '原始配置将此条目标记为自定义接口或爬虫，不能仅凭 HTTP 地址当作 MacCMS 接口接入。',
      nextStep:
        '保留原配置；获取并单独导入公开的 MacCMS JSON/XML 接口后检查，不执行或猜测 ext 规则。',
      endpointLabel: '原始适配器地址',
    };
  }
  if (compatibility.supported && [0, '0'].includes(metadata.type)) {
    return {
      ...compatibility,
      title: 'XML 接口 · 待验证',
      description:
        '原始配置标记为 XML 接口；需验证其实际返回 MacCMS 影片列表、搜索和详情。',
      protocol: 'maccms-xml',
    };
  }
  return compatibility;
}
