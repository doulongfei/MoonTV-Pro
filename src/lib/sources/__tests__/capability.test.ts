import {
  analyzeSourceCompatibility,
  isSourceSearchable,
  unsupportedSourceReason,
} from '../capability';

describe('conservative browser-safe source capabilities', () => {
  it.each([
    '',
    '   ',
    'csp_Bili',
    'CSP_XPath',
    'jar:https://files.example/spider.jar',
    'ftp://api.example/catalog',
    'file:///local/catalog',
    '/relative/api',
    'https:/missing-slash.example/api',
    'https://files.example/spider.jar?token=keep',
    'https://files.example/spider%2Ejar',
    'https://raw.githubusercontent.com/team/repo/main/script.js',
    'https://files.example/adapter%2Epy?token=keep',
  ])('explains the explicitly unsupported input %j', (api) => {
    expect(unsupportedSourceReason(api)).toEqual(expect.any(String));
  });

  it.each([
    'https://api.example',
    'http://api.example/api.php/provide/vod/',
    'https://unknown.example/unfamiliar/path?token=keep',
    'https://raw.githubusercontent.com/team/repo/main/catalog.json',
    'https://page.example/index.html',
    'https://api.example/csp_proxy?at=json',
    'https://api.example/vod?format=json&file=plugin.jar',
    'https://api.example/vod?token=xml',
  ])(
    'leaves an HTTP address %j to real diagnosis instead of guessing from its host or path',
    (api) => {
      expect(unsupportedSourceReason(api)).toBeUndefined();
    }
  );

  it('handles missing legacy values without throwing', () => {
    expect(unsupportedSourceReason(null as never)).toEqual(expect.any(String));
  });

  it.each([
    'https://api.example/vod?ac=list&at=xml',
    'https://api.example/vod?FORMAT=%78%6D%6C',
    'https://api.example/vod?output=application%2Fxml',
    'https://api.example/feed.xml',
    'https://api.example/provide/vod/at/xml',
  ])(
    'allows an XML endpoint %j to be checked without claiming it works',
    (api) => {
      expect(analyzeSourceCompatibility(api)).toMatchObject({
        kind: 'http-api',
        supported: true,
        protocol: 'maccms-xml',
        title: expect.stringContaining('待验证'),
        nextStep: expect.stringContaining('浏览器验证'),
      });
      expect(unsupportedSourceReason(api)).toBeUndefined();
    }
  );

  it.each([
    ['', 'missing-address'],
    ['csp_XPath', 'tvbox-spider'],
    ['https://files.example/spider.jar', 'tvbox-spider'],
    ['https://files.example/adapter.js', 'script'],
    ['./adapter.py', 'script'],
    ['/relative/api', 'relative-address'],
    ['api.example/api.php', 'relative-address'],
    ['https:/missing-slash.example/api', 'invalid-address'],
    ['https://user:password@api.example/vod', 'credential-url'],
  ])('gives input %j a specific reason and repair action', (api, kind) => {
    expect(analyzeSourceCompatibility(api)).toMatchObject({
      kind,
      supported: false,
      title: expect.any(String),
      description: expect.any(String),
      nextStep: expect.any(String),
      endpointLabel: expect.any(String),
    });
  });

  it('counts searchable sources from support and manual state rather than the stored active flag alone', () => {
    expect(isSourceSearchable({ state: 'active', api: 'csp_Legacy' })).toBe(
      false
    );
    expect(
      isSourceSearchable({
        state: 'active',
        api: 'https://api.example/vod?at=xml',
      })
    ).toBe(true);
    expect(
      isSourceSearchable({
        state: 'active',
        api: 'https://unknown.example/anything',
      })
    ).toBe(true);
    expect(
      isSourceSearchable({
        state: 'active',
        api: 'https://api.example/vod',
        importMetadata: { type: 3 },
      })
    ).toBe(false);
    expect(
      isSourceSearchable({ state: 'paused', api: 'https://api.example/vod' })
    ).toBe(false);
    expect(
      isSourceSearchable({ state: 'archived', api: 'https://api.example/vod' })
    ).toBe(false);
  });
});
