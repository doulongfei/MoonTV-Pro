import { parser as createParser } from 'sax';

/** These bounds apply before constructing application data, independently of HTTP limits. */
export const MACCMS_XML_LIMITS = {
  bytes: 2 * 1024 * 1024,
  depth: 16,
  nodes: 50000,
  videos: 1000,
  groupsPerVideo: 100,
  attributes: 16,
  attributeLength: 4096,
  textLength: 512 * 1024,
} as const;

export class MacCmsXmlError extends Error {
  constructor(message: string, public readonly blockFallback = false) {
    super(message);
    this.name = 'MacCmsXmlError';
  }
}

type Video = {
  fields: Map<string, string>;
  groups: { name: string; text: string }[];
  hasGroups: boolean;
};
type Frame = {
  name: string;
  kind:
    | 'root'
    | 'list'
    | 'class'
    | 'video'
    | 'groups'
    | 'field'
    | 'group'
    | 'ignored';
  chunks?: string[];
  length?: number;
  groupName?: string;
};

const fieldMap: Record<string, string> = {
  id: 'vod_id',
  name: 'vod_name',
  pic: 'vod_pic',
  year: 'vod_year',
  des: 'vod_content',
  type: 'type_name',
  class: 'vod_class',
  douban_id: 'vod_douban_id',
};
function hasInvalidCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      code >= 0xfffd
    )
      return true;
  }
  return false;
}
const unpairedSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const declaration =
  /^\s*version\s*=\s*(?:"1\.0"|'1\.0')(?:\s+encoding\s*=\s*(?:"[Uu][Tt][Ff]-?8"|'[Uu][Tt][Ff]-?8'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?\s*$/;

/**
 * A narrow RSS adapter, not a general XML-to-object converter. Text and CDATA
 * retain XML semantics; no DTD, entity resolver, schema, XInclude or URL is loaded.
 */
export function parseMacCmsXml(text: string): {
  list: Record<string, unknown>[];
  pagecount?: string;
} {
  const fail = (message: string, blockFallback = false): never => {
    throw new MacCmsXmlError(message, blockFallback);
  };
  if (
    text.length > MACCMS_XML_LIMITS.bytes ||
    Buffer.byteLength(text, 'utf8') > MACCMS_XML_LIMITS.bytes
  )
    fail('XML 内容超过 2 MB 上限，已停止解析', true);
  if (hasInvalidCharacters(text) || unpairedSurrogate.test(text))
    fail('XML 含有无效字符或非 UTF-8 文本，已停止解析', true);

  const list: Record<string, unknown>[] = [];
  const stack: Frame[] = [];
  let currentVideo: Video | null = null;
  let pagecount: string | undefined;
  let rootSeen = false;
  let listSeen = false;
  let classSeen = false;
  let declarationSeen = false;
  let ended = false;
  let nodes = 0;
  let videos = 0;
  const countNode = () => {
    if (++nodes > MACCMS_XML_LIMITS.nodes)
      fail('XML 节点数量超过上限，已停止解析', true);
  };
  const video = (): Video => currentVideo || fail('XML 影片结构不正确');
  const appendText = (value: string) => {
    countNode();
    if (hasInvalidCharacters(value)) fail('XML 含有无效字符，已停止解析', true);
    const frame = stack[stack.length - 1];
    if (!frame || !['field', 'group', 'ignored'].includes(frame.kind)) {
      if (value.trim()) fail('XML 结构包含无法识别的文本');
      return;
    }
    if (frame.kind === 'ignored') return;
    frame.length = (frame.length || 0) + value.length;
    if (frame.length > MACCMS_XML_LIMITS.textLength)
      fail('XML 字段长度超过上限，已停止解析', true);
    frame.chunks?.push(value);
  };
  // @types/sax predates strictEntities; keeping the documented runtime option
  // in a variable avoids weakening the parser to match those older definitions.
  const parserOptions = {
    strictEntities: true,
    trim: false,
    normalize: false,
    xmlns: true,
    unquotedAttributeValues: false,
  };
  const parser = createParser(true, parserOptions);
  let attributes: Record<string, string> = Object.create(null);
  parser.onopentagstart = () => {
    attributes = Object.create(null);
  };
  parser.onattribute = (attribute) => {
    // Namespace mode emits every attribute, including duplicates that sax's
    // non-namespace mode would silently drop. The adapter accepts no namespaces.
    const key = attribute.name;
    if (Object.prototype.hasOwnProperty.call(attributes, key))
      fail('XML 元素包含重复的属性');
    if (Object.keys(attributes).length >= MACCMS_XML_LIMITS.attributes)
      fail('XML 属性数量超过上限，已停止解析', true);
    if (key === 'xmlns' || key.startsWith('xmlns:'))
      fail('暂不支持带命名空间的 MacCMS XML');
    if (
      key.length > 128 ||
      attribute.value.length > MACCMS_XML_LIMITS.attributeLength
    )
      fail('XML 属性长度超过上限，已停止解析', true);
    if (
      hasInvalidCharacters(attribute.value) ||
      unpairedSurrogate.test(attribute.value)
    )
      fail('XML 属性包含无效字符', true);
    attributes[key] = attribute.value;
  };
  parser.onerror = () => fail('XML 格式不正确，无法读取 MacCMS 影片列表', true);
  parser.ondoctype = () => fail('XML 不允许 DTD 或外部实体声明', true);
  parser.onsgmldeclaration = () => fail('XML 不允许实体或 SGML 声明', true);
  parser.onprocessinginstruction = (instruction) => {
    countNode();
    if (instruction.name !== 'xml' || declarationSeen || rootSeen)
      fail('XML 不允许额外的处理指令', true);
    const encoding = instruction.body.match(
      /(?:^|\s)encoding\s*=\s*(['"])([^'"]*)\1/
    );
    if (encoding && !/^utf-?8$/i.test(encoding[2]))
      fail('当前仅支持 UTF-8 编码的 MacCMS XML 接口', true);
    if (!declaration.test(instruction.body))
      fail('XML 声明无效，当前仅支持 UTF-8 XML 1.0');
    declarationSeen = true;
  };
  parser.oncomment = countNode;
  parser.ontext = appendText;
  parser.oncdata = appendText;
  parser.onopentag = (node) => {
    countNode();
    if (stack.length >= MACCMS_XML_LIMITS.depth)
      fail('XML 嵌套层级超过上限，已停止解析', true);
    const name = node.name;
    if (name.length > 128 || name.includes(':'))
      fail('XML 元素不属于支持的 MacCMS RSS 格式');
    const parent = stack[stack.length - 1];
    const frame: Frame = { name, kind: 'ignored' };
    if (!parent) {
      if (rootSeen || name !== 'rss') fail('XML 不是标准 MacCMS RSS 影片接口');
      rootSeen = true;
      frame.kind = 'root';
    } else if (parent.kind === 'root') {
      if (name === 'list' && !listSeen) {
        listSeen = true;
        frame.kind = 'list';
        if (attributes.pagecount !== undefined) {
          if (!/^\d{1,9}$/.test(attributes.pagecount)) fail('XML 分页信息无效');
          pagecount = attributes.pagecount;
        }
      } else if (name === 'class' && !classSeen) {
        classSeen = true;
        frame.kind = 'class';
      } else fail('XML 不是标准 MacCMS RSS 影片列表结构');
    } else if (parent.kind === 'list') {
      if (name !== 'video') fail('XML 影片列表包含不支持的条目结构');
      if (++videos > MACCMS_XML_LIMITS.videos)
        fail('XML 单页影片数量超过上限，已停止解析', true);
      currentVideo = { fields: new Map(), groups: [], hasGroups: false };
      frame.kind = 'video';
    } else if (parent.kind === 'video') {
      const current = video();
      if (name === 'dl') {
        if (current.hasGroups) fail('XML 影片包含重复的播放组容器');
        current.hasGroups = true;
        frame.kind = 'groups';
      } else if (Object.prototype.hasOwnProperty.call(fieldMap, name)) {
        // Older official feeds can repeat <type> with a numeric category after
        // the human-readable value. Keep the first; identities remain strict.
        if (current.fields.has(name)) {
          if (name !== 'type') fail('XML 影片包含重复的关键字段');
        } else frame.kind = 'field';
      } else if (['rss', 'list', 'video', 'dd'].includes(name))
        fail('XML 影片字段的层级不正确');
    } else if (parent.kind === 'groups') {
      if (name !== 'dd') fail('XML 播放组结构不正确');
      if (video().groups.length >= MACCMS_XML_LIMITS.groupsPerVideo)
        fail('XML 单片播放组数量超过上限，已停止解析', true);
      const flag = attributes.flag?.trim();
      const from = attributes.from?.trim();
      if (flag && from && flag !== from) fail('XML 播放组标识存在冲突');
      frame.groupName = flag || from || '';
      if (frame.groupName.includes('$$$')) fail('XML 播放组标识包含无效分隔符');
      frame.kind = 'group';
    } else if (parent.kind === 'field' || parent.kind === 'group')
      fail('XML 影片字段应为文本或 CDATA，不能嵌入元素');
    if (frame.kind === 'field' || frame.kind === 'group') frame.chunks = [];
    stack.push(frame);
  };
  parser.onclosetag = (name) => {
    const frame = stack.pop() || fail('XML 元素没有正确闭合');
    if (frame.name !== name) fail('XML 元素没有正确闭合');
    const value = frame.chunks?.join('') || '';
    if (unpairedSurrogate.test(value)) fail('XML 字段包含无效字符', true);
    if (frame.kind === 'field') video().fields.set(name, value);
    if (frame.kind === 'group') {
      if (value.includes('$$$')) fail('XML 播放组内容包含无法确认的组分隔符');
      video().groups.push({ name: frame.groupName || '', text: value.trim() });
    }
    if (frame.kind === 'video') {
      const current = video();
      const item: Record<string, unknown> = {};
      current.fields.forEach((value, key) => {
        item[fieldMap[key]] = ['name', 'des'].includes(key)
          ? value
          : value.trim();
      });
      if (current.groups.length) {
        item.vod_play_from = current.groups
          .map((group) => group.name)
          .join('$$$');
        item.vod_play_url = current.groups
          .map((group) => group.text)
          .join('$$$');
      }
      list.push(item);
      currentVideo = null;
    }
  };
  parser.onend = () => {
    ended = true;
  };
  try {
    parser.write(text).close();
  } catch (error) {
    if (error instanceof MacCmsXmlError) throw error;
    fail('XML 格式不正确，无法读取 MacCMS 影片列表');
  }
  if (!ended || stack.length || !rootSeen || !listSeen)
    fail('XML 缺少完整的 MacCMS 影片列表');
  return { list, ...(pagecount !== undefined ? { pagecount } : {}) };
}
