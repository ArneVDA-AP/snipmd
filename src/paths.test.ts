import { describe, it, expect } from 'vitest';
import { dirname, isWebUrl, normPath, samePath } from './paths';

describe('isWebUrl', () => {
  it('accepts remote http(s) URLs', () => {
    expect(isWebUrl('https://example.com/a.png')).toBe(true);
    expect(isWebUrl('http://example.com')).toBe(true);
  });
  it('refuses app-served hosts however they are spelled', () => {
    for (const u of [
      'http://asset.localhost/C%3A%5Cx.png',
      'http://asset.localhost:80/C%3A%5Cx.png',
      'http://ASSET.localhost./C%3A%5Cx.png',
      'http:\\\\asset.localhost\\C%3A%5Cx.png',
      'http://asset.local\nhost/C%3A%5Cx.png',
      'https://tauri.localhost/',
      'http://ipc.localhost/cmd',
      'asset://localhost/%2Fetc%2Fpasswd',
      'http://x@asset.localhost/x',
      'http://asset%2Elocalhost/x',
      'http://asset.localhost../x',
      'http:asset.localhost/x',
      'http:/asset.localhost/x',
      ' \u0001http://asset.localhost/x',
      'javascript:alert(1)',
      'not a url',
      'http://',
      'https:'
    ]) {
      expect(isWebUrl(u), u).toBe(false);
    }
  });
});

describe('dirname', () => {
  it('the folder of a file in a drive root keeps its slash', () => {
    expect(dirname('E:/x.md')).toBe('E:/');
    expect(dirname('E:\\x.md')).toBe('E:/');
    expect(dirname('C:/n/x.md')).toBe('C:/n');
    expect(dirname('//srv/share/x.md')).toBe('//srv/share');
    expect(dirname('/x.md')).toBe('/');
    // The first save builds its target from the folder; the path it holds must match the claimed one.
    expect(samePath(`${dirname('E:/x.md')}/y.md`, 'E:/y.md')).toBe(true);
  });
});

describe('normPath', () => {
  it('keeps a UNC prefix and collapses other duplicate slashes', () => {
    expect(normPath('\\\\srv\\share\\\\n.md')).toBe('//srv/share/n.md');
    expect(normPath('C:\\a\\\\b\\')).toBe('C:/a/b');
  });

  it('resolves . and .. the way Windows does, never above the drive or the share', () => {
    expect(normPath('C:\\notes\\.\\x.md')).toBe('C:/notes/x.md');
    expect(normPath('C:/work/../notes/x.md')).toBe('C:/notes/x.md');
    expect(normPath('C:/../x.md')).toBe('C:/x.md');
    expect(normPath('//srv/share/../x.md')).toBe('//srv/share/x.md');
    expect(normPath('/notes/./a/../x.md')).toBe('/notes/x.md');
    expect(normPath('C:/n/..md/x..md')).toBe('C:/n/..md/x..md');
  });
});
