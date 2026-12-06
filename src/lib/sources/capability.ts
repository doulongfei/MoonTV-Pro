/** Browser-safe, conservative format check. A valid HTTP endpoint still needs diagnosis. */
export function unsupportedSourceReason(api: string): string | undefined {
  if (typeof api !== 'string' || !api.trim()) {
    return '缺少可用的 HTTP(S) JSON 接口地址';
  }
  const input = api.trim();
  if (/^(?:csp_|spider(?:[:_]|$)|jar:)/i.test(input)) {
    return '暂不支持 TVBox 自定义爬虫或 JAR 接口';
  }
  if (!/^https?:\/\//i.test(input)) {
    return '当前仅支持完整的 HTTP(S) JSON 接口地址';
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return '接口地址格式无效，请填写完整的 HTTP(S) 地址';
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) {
    return '当前仅支持完整的 HTTP(S) JSON 接口地址';
  }
  if (url.username || url.password) {
    return '接口地址不能包含登录凭据';
  }
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* Keep the literal path. */
  }
  if (/\.jar(?:\/|$)/i.test(path)) {
    return '暂不支持 TVBox 自定义爬虫或 JAR 接口';
  }
  let xml =
    /\.xml\/?$/i.test(path) || /\/(?:at|format|output)\/xml\/?$/i.test(path);
  url.searchParams.forEach((value, key) => {
    if (
      /^(?:at|format|output)$/i.test(key) &&
      /^(?:(?:application|text)\/)?xml$/i.test(value.trim())
    )
      xml = true;
  });
  if (xml) return '当前仅支持 MacCMS JSON 接口，暂不支持显式 XML 接口';
  return undefined;
}
