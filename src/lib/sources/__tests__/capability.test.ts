import { unsupportedSourceReason } from '../capability';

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
    'https://api.example/vod?ac=list&at=xml',
    'https://api.example/vod?FORMAT=%78%6D%6C',
    'https://api.example/vod?output=application%2Fxml',
    'https://api.example/feed.xml',
    'https://api.example/provide/vod/at/xml',
  ])('explains the explicitly unsupported input %j', (api) => {
    expect(unsupportedSourceReason(api)).toEqual(expect.any(String));
  });

  it.each([
    'https://api.example',
    'http://api.example/api.php/provide/vod/',
    'https://unknown.example/unfamiliar/path?token=keep',
    'https://raw.githubusercontent.com/team/repo/main/catalog.json',
    'https://raw.githubusercontent.com/team/repo/main/script.js',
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
});
