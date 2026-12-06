import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';

import type {
  ImportPlan,
  SourceCommand,
  SourceManagerResponse,
} from '@/lib/sources/types';

import { VideoSourceConfig } from '@/components/admin/VideoSourceConfig';

import { SourceTasks } from '../SourceTasks';
import {
  candidate,
  diagnostic,
  response,
  snapshot,
  source,
} from '../testing/fixtures';

describe('video source workbench', () => {
  const originalFetch = global.fetch;
  beforeAll(() => {
    // Layout observation is supplied by browsers; no layout-dependent behavior is asserted here.
    global.ResizeObserver = class ResizeObserver {
      observe() {
        /* jsdom has no layout */
      }
      unobserve() {
        /* jsdom has no layout */
      }
      disconnect() {
        /* jsdom has no layout */
      }
    };
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('shows a friendly forbidden terminal state', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(response({ error: 'forbidden' }, 403));
    render(<VideoSourceConfig />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '此页面仅供管理员使用'
    );
    expect(screen.queryByText('正在载入视频源…')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute(
      'href',
      '/'
    );
  });

  it('shows the current inspection protocol instead of guessing JSON from an HTTP URL', async () => {
    const data = snapshot();
    data.catalog.sources[0].diagnostic = {
      ...diagnostic(),
      protocol: 'maccms-xml',
    };
    global.fetch = jest.fn().mockResolvedValue(response(data));
    render(<VideoSourceConfig />);
    fireEvent.click(await screen.findByRole('button', { name: '来源A' }));
    expect(
      await screen.findByText('MacCMS XML（接口检查识别）')
    ).toBeInTheDocument();
  });

  it('defaults to supported addresses and separates many extensions, missing addresses and temporary connection errors', async () => {
    const data = snapshot();
    const healthy = { ...source('a'), diagnostic: diagnostic() };
    const network = {
      ...source('b'),
      diagnostic: {
        ...diagnostic(),
        status: 'unknown' as const,
        stages: [
          {
            stage: 'connection' as const,
            status: 'unknown' as const,
            message: '请求超时',
          },
        ],
      },
    };
    const missing = { ...source('missing'), api: '' };
    const extensions = Array.from({ length: 210 }, (_, index) => ({
      ...source(`legacy${index}`),
      api: `csp_Legacy${index}`,
    }));
    data.catalog.sources = [healthy, network, missing, ...extensions];
    global.fetch = jest.fn().mockResolvedValue(response(data));
    render(<VideoSourceConfig />);
    expect(
      await screen.findByRole('button', { name: '可检查接口（2）' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: '待处理（212）' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '来源LEGACY0' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '来源B' })).toBeInTheDocument();
    expect(
      screen.getByText(
        '这里只按地址格式判断是否可检查，不保证搜索成功或视频可播放。管理设置与实际参与搜索分别显示。'
      )
    ).toBeInTheDocument();
    const networkRow = screen
      .getByRole('button', { name: '来源B' })
      .closest('tr') as HTMLTableRowElement;
    expect(within(networkRow).getByText('连接待确认')).toBeInTheDocument();
    expect(within(networkRow).getByText('参与搜索')).toBeInTheDocument();
    expect(
      within(networkRow).getByRole('button', { name: '检查来源B接口' })
    ).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '连接待确认（1）' }));
    expect(
      screen.queryByRole('button', { name: /归档此范围内不支持的来源/ })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择来源来源B' }));
    fireEvent.click(screen.getByRole('button', { name: '地址待处理（1）' }));
    expect(
      screen.queryByRole('button', { name: '检查所选' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '来源MISSING' }));
    const dialog = await screen.findByRole('dialog', { name: '来源MISSING' });
    expect(
      within(dialog).getByRole('heading', { name: '缺少接口地址' })
    ).toBeInTheDocument();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '补充接口地址' })
    );
    expect(screen.getByLabelText('接口地址（修改为兼容接口地址）')).toHaveValue(
      ''
    );
    expect(
      (global.fetch as jest.Mock).mock.calls.every(
        ([, init]) => init.method === 'GET'
      )
    ).toBe(true);
  });

  it('respects an imported TVBox type even when its address is HTTP', async () => {
    const data = snapshot();
    data.catalog.sources[0] = { ...source('a'), importMetadata: { type: 3 } };
    global.fetch = jest.fn().mockResolvedValue(response(data));
    render(<VideoSourceConfig />);
    expect(
      await screen.findByRole('button', { name: '可检查接口（1）' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '来源A' })
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'TVBox / 脚本扩展（1）' })
    );
    expect(screen.getByRole('button', { name: '来源A' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '检查来源A接口' })
    ).toBeDisabled();
    expect(screen.getByText('暂不参与搜索')).toBeInTheDocument();
  });

  it('looks for replacements only in discovery and keeps the original identity untouched', async () => {
    const data = snapshot();
    data.catalog.sources[0] = { ...source('a'), api: 'csp_Original' };
    data.catalog.candidates = [candidate()];
    global.fetch = jest.fn().mockResolvedValue(response(data));
    render(<VideoSourceConfig />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'TVBox / 脚本扩展（1）' })
    );
    fireEvent.click(screen.getByRole('button', { name: '来源A' }));
    fireEvent.click(
      await screen.findByRole('button', { name: '去发现查找替代' })
    );
    expect(screen.getByRole('tab', { name: '发现' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('searchbox', { name: '搜索候选' })).toHaveValue(
      '来源A'
    );
    expect(
      screen.getByText(/仅在现有候选与已设置渠道中查找替代接口/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看全部候选' }));
    expect(
      await screen.findByRole('heading', { name: '候选来源' })
    ).toBeInTheDocument();
    expect(
      (global.fetch as jest.Mock).mock.calls.every(
        ([, init]) => init.method === 'GET'
      )
    ).toBe(true);
    expect(data.catalog.sources[0]).toMatchObject({
      key: 'a',
      api: 'csp_Original',
      state: 'active',
    });
  });

  it('archives only unsupported members of a mixed group above 200 and offers paused restoration on undo', async () => {
    let current = snapshot();
    const legacy = Array.from({ length: 205 }, (_, index) => ({
      ...source(`legacy${index}`),
      api: `csp_Legacy${index}`,
    }));
    current.catalog.sources = [
      { ...source('a'), diagnostic: diagnostic() },
      {
        ...source('network'),
        diagnostic: {
          ...diagnostic(),
          status: 'unknown',
          stages: [
            { stage: 'connection', status: 'unknown', message: '连接超时' },
          ],
        },
      },
      ...legacy,
    ];
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return response(current);
      const command: SourceCommand = JSON.parse(init.body as string);
      writes.push(command);
      if (command.action === 'state') {
        const operation = {
          id: command.operationId as string,
          action: 'state',
          at: 1,
          actor: 'admin',
          summary: '已归档 205 项',
          affectedKeys: legacy.map((item) => item.key),
          undoable: true,
          before: legacy,
        };
        current = {
          ...current,
          operation,
          catalog: {
            ...current.catalog,
            revision: 2,
            schemaRevision: 2,
            sources: current.catalog.sources.map((item) =>
              (command.keys as string[]).includes(item.key)
                ? { ...item, state: 'archived', version: 2 }
                : item
            ),
            operations: [operation],
          },
        };
      } else if (command.action === 'undo') {
        current = {
          ...current,
          operation: {
            id: command.operationId as string,
            action: 'undo',
            at: 2,
            actor: 'admin',
            summary: '归档已撤销',
            affectedKeys: [],
            undoable: false,
          },
          catalog: {
            ...current.catalog,
            revision: 3,
            schemaRevision: 3,
            sources: current.catalog.sources.map((item) =>
              legacy.some((entry) => entry.key === item.key)
                ? { ...item, state: 'paused', version: 3 }
                : item
            ),
            operations: current.catalog.operations.map((operation) => ({
              ...operation,
              undoneAt: 2,
            })),
          },
        };
      }
      return response(current);
    });
    render(<VideoSourceConfig />);
    fireEvent.click(
      await screen.findByRole('button', { name: '待处理（206）' })
    );
    expect(
      screen.getByRole('button', { name: '来源NETWORK' })
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: '归档此范围内不支持的来源（205）…' })
    );
    const dialog = await screen.findByRole('dialog', { name: '确认归档来源' });
    expect(
      within(dialog).getByText(
        /当前待处理范围：全部原因；仅归档格式不支持的来源，共 205 项/
      )
    ).toBeInTheDocument();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(205);
    expect(within(dialog).queryByText('来源NETWORK')).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
    fireEvent.click(
      within(dialog).getByRole('button', { name: '确认归档 205 项' })
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      action: 'state',
      state: 'archived',
      keys: legacy.map((item) => item.key),
    });
    expect(
      await screen.findByText('可撤销归档。恢复后先暂停推荐，原观看记录保留。')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '撤销这次修改' }));
    await waitFor(() =>
      expect(writes[1]).toMatchObject({
        action: 'undo',
        targetOperationId: writes[0].operationId,
      })
    );
    expect(
      await screen.findByText(
        '归档已撤销，来源已恢复到列表；原先允许推荐的来源先暂停推荐，可检查后再恢复。'
      )
    ).toBeInTheDocument();
    expect(
      current.catalog.sources.filter((item) => item.state === 'paused')
    ).toHaveLength(205);
    expect(current.catalog.sources[0]).toMatchObject({
      key: 'a',
      state: 'active',
    });
    expect(
      current.catalog.sources.find((item) => item.key === 'network')
    ).toMatchObject({ state: 'active' });
  });

  it('explains an incompatible legacy interface and disables checks without changing its manual state', async () => {
    const data = snapshot();
    data.catalog.sources[0] = {
      ...source('a'),
      api: 'csp_LegacySpider',
      unsupportedReason: '此地址需要专用爬虫，当前仅支持 HTTP(S) JSON 接口。',
    };
    global.fetch = jest.fn().mockResolvedValue(response(data));
    render(<VideoSourceConfig />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'TVBox / 脚本扩展（1）' })
    );
    expect(await screen.findByText('需要 TVBox 爬虫')).toBeInTheDocument();
    expect(screen.getByText('暂不参与搜索')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '检查来源A接口' })
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择来源来源A' }));
    expect(
      screen.getByRole('button', { name: '检查所选兼容来源（0 项）' })
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '来源A' }));
    const dialog = await screen.findByRole('dialog', { name: '来源A' });
    expect(
      within(dialog).getByRole('heading', { name: '管理设置：允许推荐' })
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/这是 TVBox 爬虫标识或 JAR 配置/)
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: '检查接口' })
    ).toBeDisabled();
    expect(
      within(dialog).getByRole('button', { name: '编辑来源' })
    ).toBeEnabled();
    expect(
      within(dialog).getByRole('button', { name: '暂停推荐' })
    ).toBeEnabled();
    expect(
      within(dialog).getByRole('button', { name: '归档来源' })
    ).toBeEnabled();
    expect(
      (global.fetch as jest.Mock).mock.calls.every(
        ([, init]) => init.method === 'GET'
      )
    ).toBe(true);
  });

  it('excludes incompatible interfaces from all-source and selected-source checks', async () => {
    const data = snapshot();
    data.catalog.sources[0] = {
      ...source('a'),
      api: 'csp_LegacySpider',
      unsupportedReason: '不支持的接口',
    };
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') writes.push(JSON.parse(init.body as string));
      return response(data);
    });
    render(<VideoSourceConfig />);
    await screen.findByRole('button', { name: '添加来源' });
    fireEvent.change(screen.getByRole('combobox', { name: '状态' }), {
      target: { value: 'all' },
    });
    fireEvent.click(screen.getByText('更多操作'));
    fireEvent.click(screen.getByRole('button', { name: '检查全部兼容来源' }));
    await waitFor(() =>
      expect(writes[0]).toMatchObject({ action: 'check', keys: ['b'] })
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '检查来源B接口' })
      ).toBeEnabled()
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: '全选当前列表（2 项）' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: '检查所选兼容来源（1 项）' })
    );
    await waitFor(() =>
      expect(writes[1]).toMatchObject({ action: 'check', keys: ['b'] })
    );
  });

  it('explains upstream renaming and removal without changing a connected source', async () => {
    const data = snapshot();
    data.catalog.sources[0].origins = [
      {
        kind: 'subscription',
        name: '公开目录',
        seenAt: 1,
        sourceName: '上游新名称',
        missingSince: 2,
      },
    ];
    global.fetch = jest.fn().mockResolvedValue(response(data));
    render(<VideoSourceConfig />);
    fireEvent.click(await screen.findByRole('button', { name: '来源A' }));
    const dialog = await screen.findByRole('dialog', { name: '来源A' });
    expect(
      within(dialog).getByText('订阅名称“上游新名称”，保留本地名称。')
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('上游目录已移除，本地来源保留。')
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('heading', { name: '管理设置：允许推荐' })
    ).toBeInTheDocument();
    expect(
      (global.fetch as jest.Mock).mock.calls.every(
        ([, init]) => init.method === 'GET'
      )
    ).toBe(true);
  });

  it('preserves candidate names and explains subscription differences in discovery', async () => {
    const data = snapshot();
    const item = candidate();
    item.origins = [
      {
        kind: 'subscription',
        name: '公开目录',
        seenAt: 1,
        sourceName: '上游候选名称',
        missingSince: 2,
      },
    ];
    data.catalog.candidates = [item];
    global.fetch = jest.fn().mockResolvedValue(response(data));
    render(<VideoSourceConfig />);
    fireEvent.click(await screen.findByRole('tab', { name: '发现' }));
    expect(
      await screen.findByRole('heading', { name: '候选来源' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('公开目录：订阅名称“上游候选名称”，保留当前候选名称。')
    ).toBeInTheDocument();
    expect(
      screen.getByText('公开目录：上游目录已移除，候选记录保留。')
    ).toBeInTheDocument();
    expect(
      (global.fetch as jest.Mock).mock.calls.every(
        ([, init]) => init.method === 'GET'
      )
    ).toBe(true);
  });

  it('retains failed input after closing and reopening the actual dialog', async () => {
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'POST'
        ? response({ error: '当前地址不是兼容接口' }, 422)
        : response(snapshot())
    );
    render(<VideoSourceConfig />);
    fireEvent.click(await screen.findByRole('button', { name: '添加来源' }));
    const dialog = await screen.findByRole('dialog', { name: '添加来源' });
    fireEvent.change(within(dialog).getByLabelText('接口地址'), {
      target: { value: 'https://example.com/my-draft' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '检查并预览' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '当前地址不是兼容接口'
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: '关闭并保留草稿' })
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: '添加来源' }));
    expect(await screen.findByLabelText('接口地址')).toHaveValue(
      'https://example.com/my-draft'
    );
  });

  it('previews all classifications, schedules checks, and enables only a current passed candidate', async () => {
    let current = snapshot();
    const item = candidate();
    const extension = {
      ...candidate('http-extension'),
      name: 'HTTP爬虫候选',
      state: 'ready' as const,
      importMetadata: { type: 3 },
      diagnostic: diagnostic(),
    };
    const plan: ImportPlan = {
      id: 'plan-one',
      createdAt: Date.now(),
      expiresAt: Date.now() + 3600000,
      revision: 1,
      format: 'text',
      entries: [
        {
          entryId: 'one',
          name: item.name,
          api: item.api,
          kind: 'new',
          candidateId: item.id,
          candidateVersion: 1,
        },
        {
          entryId: 'two',
          name: '重复来源',
          api: current.catalog.sources[0].api,
          kind: 'duplicate',
          existingKey: 'a',
        },
        {
          entryId: 'three',
          name: '旧式接口',
          api: 'https://old.example.com/xml',
          kind: 'unsupported',
          reason: '暂不支持此格式',
        },
        {
          entryId: 'four',
          name: '无效输入',
          api: '',
          kind: 'invalid',
          reason: '地址无效',
        },
        {
          entryId: 'five',
          name: extension.name,
          api: extension.api,
          kind: 'new',
          candidateId: extension.id,
          candidateVersion: 1,
          importMetadata: extension.importMetadata,
          diagnostic: extension.diagnostic,
        },
      ],
    };
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return response(current);
      const command: SourceCommand = JSON.parse(init.body as string);
      writes.push(command);
      if (command.action === 'preview') {
        current = {
          ...current,
          catalog: {
            ...current.catalog,
            schemaRevision: 2,
            candidates: [item, extension],
            plans: [plan],
          },
          plan,
        };
      } else if (command.action === 'check') {
        current = {
          ...current,
          catalog: { ...current.catalog, schemaRevision: 3 },
        };
      } else if (command.action === 'commit') {
        current = {
          ...current,
          catalog: {
            ...current.catalog,
            revision: 2,
            schemaRevision: 5,
            candidates: [
              { ...item, state: 'connected', diagnostic: diagnostic() },
            ],
            sources: [...current.catalog.sources, source('c')],
          },
        };
      }
      return response(current);
    });
    render(<VideoSourceConfig />);
    fireEvent.click(await screen.findByRole('button', { name: '添加来源' }));
    fireEvent.click(screen.getByRole('radio', { name: '批量内容' }));
    fireEvent.change(screen.getByRole('textbox', { name: '批量内容' }), {
      target: { value: 'public data' },
    });
    fireEvent.click(screen.getByRole('button', { name: '检查并预览' }));
    await waitFor(() =>
      expect(writes.map((write) => write.action)).toEqual(['preview', 'check'])
    );
    const dialog = await screen.findByRole('dialog', {
      name: '检查与接入预览',
    });
    expect(within(dialog).getByText('重复来源')).toBeInTheDocument();
    expect(within(dialog).getByText('暂不支持此格式')).toBeInTheDocument();
    expect(within(dialog).getByText('地址无效')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: '接入并启用 0 项' })
    ).toBeDisabled();
    expect(writes[1].candidateIds).toEqual([item.id]);
    current = {
      ...current,
      catalog: {
        ...current.catalog,
        schemaRevision: 4,
        candidates: [{ ...item, state: 'ready', diagnostic: diagnostic() }],
      },
    };
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const connect = await within(dialog).findByRole('button', {
      name: '接入并启用 1 项',
    });
    expect(connect).toBeEnabled();
    expect(
      within(dialog).getByText('接口检查通过，播放尚未验证。')
    ).toBeInTheDocument();
    fireEvent.click(connect);
    await waitFor(() =>
      expect(writes[2]).toMatchObject({
        action: 'commit',
        planId: 'plan-one',
        entryIds: ['one'],
        state: 'active',
        expectedRevision: 1,
      })
    );
  });

  it('keeps keyboard ordering through check updates and view changes and submits every key', async () => {
    let current = snapshot();
    current.catalog.sources = [
      source('a'),
      source('x', 'archived'),
      source('b'),
    ];
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return response(current);
      const command: SourceCommand = JSON.parse(init.body as string);
      writes.push(command);
      if (command.action === 'check')
        current = {
          ...current,
          catalog: {
            ...current.catalog,
            schemaRevision: 2,
            sources: [...current.catalog.sources, source('c')],
          },
        };
      if (command.action === 'reorder')
        current = {
          ...current,
          catalog: { ...current.catalog, schemaRevision: 3, revision: 2 },
        };
      return response(current);
    });
    render(<VideoSourceConfig />);
    await screen.findByRole('button', { name: '添加来源' });
    fireEvent.click(screen.getByText('更多操作'));
    fireEvent.click(screen.getByRole('button', { name: '调整搜索优先级' }));
    fireEvent.click(screen.getByRole('button', { name: '上移来源B' }));
    fireEvent.click(screen.getByRole('button', { name: '检查来源A接口' }));
    await screen.findByRole('button', { name: '上移来源C' });
    fireEvent.click(screen.getByRole('tab', { name: '发现' }));
    expect(screen.getByText('有未保存的搜索优先顺序。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '已接入' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(
      rows.map(
        (row) =>
          within(row).getByRole('button', { name: /^来源[A-C]$/ }).textContent
      )
    ).toEqual(['来源B', '来源A', '来源C']);
    fireEvent.click(screen.getByRole('button', { name: '保存顺序' }));
    await waitFor(() =>
      expect(writes[1]).toMatchObject({
        action: 'reorder',
        keys: ['b', 'x', 'a', 'c'],
      })
    );
  });

  it('preserves an address edit across conflict and requires identity confirmation before paused replacement', async () => {
    let current = snapshot();
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return response(current);
      const command: SourceCommand = JSON.parse(init.body as string);
      writes.push(command);
      if (writes.length === 1) {
        current = {
          ...snapshot(2),
          catalog: {
            ...snapshot(2).catalog,
            sources: [
              { ...source('a'), name: '其他管理员的名称' },
              source('b'),
            ],
          },
        };
        return response({ error: 'conflict', code: 'REVISION_CONFLICT' }, 409);
      }
      current = {
        ...snapshot(3),
        catalog: {
          ...snapshot(3).catalog,
          sources: [
            {
              ...source('a'),
              api: command.api as string,
              state: 'paused',
              requiresCheck: true,
            },
            source('b'),
          ],
        },
      };
      return response(current);
    });
    render(<VideoSourceConfig />);
    fireEvent.click(await screen.findByRole('button', { name: '来源A' }));
    fireEvent.click(await screen.findByRole('button', { name: '编辑来源' }));
    fireEvent.change(screen.getByLabelText('接口地址'), {
      target: { value: 'https://new.example.com/api' },
    });
    expect(
      screen.getByRole('button', { name: '替换地址并暂停推荐' })
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: '我已确认是同一提供方，使用相同的影片编号。',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: '替换地址并暂停推荐' }));
    await screen.findByText(
      '配置已更新，你的修改已保留。请比较当前保存的值后继续。'
    );
    expect(screen.getByLabelText('接口地址')).toHaveValue(
      'https://new.example.com/api'
    );
    expect(
      screen.getByRole('button', { name: '替换地址并暂停推荐' })
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole('button', { name: '保留草稿，按最新配置继续' })
    );
    fireEvent.click(screen.getByRole('button', { name: '替换地址并暂停推荐' }));
    await waitFor(() =>
      expect(writes[1]).toMatchObject({
        action: 'edit',
        key: 'a',
        api: 'https://new.example.com/api',
        state: 'paused',
        expectedRevision: 2,
      })
    );
    expect(
      await screen.findByText(
        '地址已替换，当前暂停推荐。请检查新接口后再明确恢复推荐。'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '恢复推荐' })).toBeDisabled();
  });

  it('shows unavailable automation honestly and retains an unsuccessful channel draft', async () => {
    const data = snapshot();
    data.automation.reason = 'internal Vercel setting';
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'POST'
        ? response({ error: '这个订阅暂时无法读取' }, 422)
        : response(data)
    );
    render(<VideoSourceConfig />);
    fireEvent.click(await screen.findByRole('button', { name: '发现设置' }));
    fireEvent.click(screen.getByRole('button', { name: '维护计划与用量' }));
    expect(
      screen.getByRole('checkbox', { name: '每天检查发现渠道的更新' })
    ).toBeDisabled();
    expect(screen.queryByText(/internal Vercel/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '发现渠道' }));
    fireEvent.click(screen.getByRole('button', { name: '添加发现渠道' }));
    fireEvent.change(screen.getByLabelText('渠道名称'), {
      target: { value: '我的公开目录' },
    });
    fireEvent.change(screen.getByLabelText('公开链接'), {
      target: { value: 'https://directory.example.com/list.json' },
    });
    expect(
      screen.getByRole('checkbox', {
        name: '允许这个渠道自动接入检查通过的新来源',
      })
    ).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存发现渠道' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '这个订阅暂时无法读取'
    );
    fireEvent.click(screen.getByRole('button', { name: '关闭发现设置' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: '发现设置' }));
    expect(await screen.findByLabelText('渠道名称')).toHaveValue(
      '我的公开目录'
    );
  });

  it('restores an archived source into paused recommendation', async () => {
    const data = snapshot();
    data.catalog.sources = [source('a'), source('x', 'archived')];
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') writes.push(JSON.parse(init.body as string));
      return response(data);
    });
    render(<VideoSourceConfig />);
    await screen.findByRole('button', { name: '添加来源' });
    fireEvent.change(screen.getByRole('combobox', { name: '状态' }), {
      target: { value: 'archived' },
    });
    fireEvent.click(screen.getByRole('button', { name: '恢复归档' }));
    await waitFor(() =>
      expect(writes[0]).toMatchObject({
        action: 'state',
        keys: ['x'],
        state: 'paused',
      })
    );
  });

  it('requires an explicit decision before pausing the final recommended source', async () => {
    const data = snapshot();
    data.catalog.sources = [
      source('a'),
      { ...source('legacy'), api: 'csp_LegacySpider' },
    ];
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') writes.push(JSON.parse(init.body as string));
      return response(data);
    });
    render(<VideoSourceConfig />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: '选择来源来源A' })
    );
    fireEvent.click(screen.getByRole('button', { name: '暂停推荐' }));
    expect(
      await screen.findByText(/这是最后一批参与推荐的来源/)
    ).toBeInTheDocument();
    expect(writes).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '确认暂停推荐 1 项' }));
    await waitFor(() =>
      expect(writes[0]).toMatchObject({
        action: 'state',
        keys: ['a'],
        state: 'paused',
      })
    );
  });

  it('keeps partial results visible and sends stop/retry commands for the specific job', () => {
    const job: SourceManagerResponse['catalog']['jobs'][number] = {
      id: 'job-one',
      type: 'check',
      state: 'running',
      targets: [
        { id: 'a', kind: 'source', version: 1, label: '来源A' },
        { id: 'b', kind: 'source', version: 1, label: '来源B' },
      ],
      results: [
        { targetId: 'a', status: 'passed', message: '接口兼容', at: 1 },
      ],
      total: 2,
      completed: 1,
      createdAt: 1,
      updatedAt: 1,
      cancelRequested: false,
      actor: 'admin',
    };
    const onCommand = jest.fn();
    const { rerender } = render(
      <SourceTasks jobs={[job]} busy={false} onCommand={onCommand} />
    );
    fireEvent.click(screen.getByRole('button', { name: '停止本次检查' }));
    expect(onCommand).toHaveBeenCalledWith('job-one', 'cancel');
    rerender(
      <SourceTasks
        jobs={[{ ...job, state: 'cancelled' }]}
        busy={false}
        onCommand={onCommand}
      />
    );
    fireEvent.click(screen.getByText('查看任务明细与近期记录'));
    expect(screen.getByText(/接口兼容/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /重试.*未完成项/ }));
    expect(onCommand).toHaveBeenLastCalledWith('job-one', 'retry');
    expect(
      screen.getAllByText(
        '已停止，已处理 1 / 2 项，剩余 1 项；通过 1 项，异常 0 项。已有结果已保留。'
      )
    ).toHaveLength(2);
  });
});
