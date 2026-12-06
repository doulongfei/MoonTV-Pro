import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';

import {
  getAllPlayRecords,
  undoPlayRecordPresentation,
  updatePlayRecordPresentation,
} from '@/lib/db.client';
import type { PlayRecord } from '@/lib/types';

import ContinueWatching from '../ContinueWatching';

jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({
    title,
    statusLabel,
    description,
    onRemove,
    onToggleComplete,
    completed,
    sourceCount,
  }: {
    title: string;
    statusLabel: string;
    description: string;
    onRemove: () => Promise<void>;
    onToggleComplete: () => Promise<void>;
    completed: boolean;
    sourceCount: number;
  }) => (
    <article>
      <h3>{title}</h3>
      <p>{statusLabel}</p>
      <p>{description}</p>
      <p>{sourceCount} 条线路</p>
      <button onClick={onRemove}>移出</button>
      <button onClick={onToggleComplete}>{completed ? '更正' : '看完'}</button>
    </article>
  ),
}));
let mockUpdate: ((value: Record<string, PlayRecord>) => void) | undefined;
jest.mock('@/lib/db.client', () => ({
  getAllPlayRecords: jest.fn(),
  getPlayRecordsSnapshot: () => null,
  updatePlayRecordPresentation: jest.fn(),
  undoPlayRecordPresentation: jest.fn(),
  subscribeToDataUpdates: (
    _name: string,
    callback: (value: Record<string, PlayRecord>) => void
  ) => {
    mockUpdate = callback;
    return () => undefined;
  },
}));
const record: PlayRecord = {
  title: '测试剧',
  source_name: 'A',
  year: '2026',
  cover: '',
  index: 2,
  total_episodes: 2,
  play_time: 45,
  total_time: 300,
  save_time: 10,
  search_title: '',
  episode_title: '大结局',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdate = undefined;
});

it('shows one work with exact episode/time, and never infers completion from being on the last episode', async () => {
  (getAllPlayRecords as jest.Mock).mockResolvedValue({
    'a+one': record,
    'b+two': { ...record, save_time: 20 },
  });
  render(<ContinueWatching />);
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  expect(screen.getByText('2 条线路')).toBeTruthy();
  expect(screen.getByText('大结局 · 0:45 · 本集剩余 4:15')).toBeTruthy();
  expect(screen.getByRole('button', { name: '看完' })).toBeTruthy();
  expect(screen.queryByText('已看完现有集数')).toBeNull();
});

it('keeps an undo action after hiding the last visible card and restores the card', async () => {
  (getAllPlayRecords as jest.Mock).mockResolvedValue({ 'a+one': record });
  (updatePlayRecordPresentation as jest.Mock).mockImplementation(
    async (key: string) => {
      mockUpdate?.({ 'a+one': { ...record, hidden_from_continue: true } });
      return {
        key,
        owner: 'localstorage',
        before: {},
        after: { hidden_from_continue: true },
      };
    }
  );
  (undoPlayRecordPresentation as jest.Mock).mockImplementation(async () => {
    mockUpdate?.({ 'a+one': record });
    return true;
  });
  render(<ContinueWatching />);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '移出' })).toBeTruthy()
  );
  fireEvent.click(screen.getByRole('button', { name: '移出' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '撤销' })).toBeTruthy()
  );
  expect(screen.queryByRole('article')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  await waitFor(() => expect(screen.getByRole('article')).toBeTruthy());
  expect(undoPlayRecordPresentation).toHaveBeenCalledTimes(1);
});

it('keeps read errors visible with a retry instead of silently removing the whole section', async () => {
  (getAllPlayRecords as jest.Mock).mockRejectedValue(new Error('读取失败'));
  await act(async () => render(<ContinueWatching />));
  expect(screen.getByRole('alert').textContent).toContain('读取失败');
  expect(screen.getByRole('button', { name: '重试观看记录' })).toBeTruthy();
});
