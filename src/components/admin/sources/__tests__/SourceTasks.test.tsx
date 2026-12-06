import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

import type { SourceJob, SourceJobResult } from '@/lib/sources/types';

import { SourceTasks } from '../SourceTasks';

function jobWithResults(
  statuses: SourceJobResult['status'][],
  overrides: Partial<SourceJob> = {}
): SourceJob {
  const total = overrides.total ?? statuses.length;
  return {
    id: 'health-check',
    type: 'check',
    state: 'partial',
    targets: Array.from({ length: total }, (_, index) => ({
      id: `source-${index}`,
      kind: 'source' as const,
      version: 1,
      label: `来源 ${index + 1}`,
    })),
    results: statuses.map((status, index) => ({
      targetId: `source-${index}`,
      status,
      message: `检查结果 ${index + 1}`,
      at: 1,
    })),
    total,
    completed: statuses.length,
    createdAt: 1,
    updatedAt: 1,
    cancelRequested: false,
    actor: 'admin',
    ...overrides,
  };
}

describe('source maintenance task summary', () => {
  it('reports all 52 completed checks and mixed outcomes despite the partial task state', () => {
    const onCommand = jest.fn();
    const job = jobWithResults([
      ...Array<SourceJobResult['status']>(26).fill('passed'),
      ...Array<SourceJobResult['status']>(26).fill('failed'),
    ]);
    render(<SourceTasks jobs={[job]} busy={false} onCommand={onCommand} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      '检查已完成，共 52 项：通过 26 项，异常 26 项。'
    );
    expect(screen.queryByText(/部分检查已完成/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('查看任务明细与近期记录'));
    fireEvent.click(screen.getByRole('button', { name: /重试.*未完成项/ }));
    expect(onCommand).toHaveBeenCalledWith(job.id, 'retry');
  });

  it('shows remaining work and the daily-limit reason without opening task details', () => {
    const message = '已达到每日检查上限，已完成结果保留；明日可重试剩余项';
    const job = jobWithResults(['passed', 'failed'], { total: 5, message });
    render(<SourceTasks jobs={[job]} busy={false} onCommand={jest.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      '本轮检查未全部完成，已处理 2 / 5 项，剩余 3 项；通过 1 项，异常 1 项。已有结果已保留。'
    );
    const visibleReason = screen
      .getAllByText(message)
      .find((element) => !element.closest('details'));
    expect(visibleReason).toBeInTheDocument();
  });

  it('retains cancelled progress and separates skipped entries from successful checks', () => {
    const job = jobWithResults(['passed', 'skipped'], {
      state: 'cancelled',
      total: 5,
      cancelRequested: true,
    });
    render(<SourceTasks jobs={[job]} busy={false} onCommand={jest.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      '已停止，已处理 2 / 5 项，剩余 3 项；通过 1 项，异常 0 项，跳过 1 项。已有结果已保留。'
    );
    expect(
      screen.queryByRole('button', { name: '停止本次检查' })
    ).not.toBeInTheDocument();
  });

  it('does not count a skipped source as checked or passed when all items are processed', () => {
    const job = jobWithResults(['passed', 'skipped'], { state: 'completed' });
    render(<SourceTasks jobs={[job]} busy={false} onCommand={jest.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      '本轮检查已结束，共 2 项：通过 1 项，异常 0 项，跳过 1 项。'
    );
  });
});
