import {
  getContinuousBufferSeconds,
  measureFragment,
  RecoveryBudget,
} from '@/lib/player/metrics';

function ranges(values: Array<[number, number]>): TimeRanges {
  return {
    length: values.length,
    start: (index) => values[index][0],
    end: (index) => values[index][1],
  };
}

describe('continuous playable buffer', () => {
  it('does not count a later buffered island across a gap', () => {
    const buffered = ranges([
      [0, 10],
      [20, 60],
    ]);
    expect(getContinuousBufferSeconds(buffered, 8)).toBe(2);
    expect(getContinuousBufferSeconds(buffered, 15)).toBe(0);
    expect(getContinuousBufferSeconds(buffered, 25)).toBe(35);
  });

  it('tolerates sub-frame boundary rounding but never a meaningful gap', () => {
    expect(getContinuousBufferSeconds(ranges([[10.02, 20]]), 10)).toBe(10);
    expect(getContinuousBufferSeconds(ranges([[10.2, 20]]), 10)).toBe(0);
  });
});

describe('fragment network measurements', () => {
  it('separates request TTFB from transfer throughput', () => {
    expect(
      measureFragment({
        loaded: 1_000_000,
        loading: { start: 100, first: 1100, end: 2100 },
      })
    ).toEqual({
      fragmentLoadMs: 2000,
      fragmentTtfbMs: 1000,
      throughputMbps: 8,
    });
  });

  it('does not invent infinite or negative transfer rates', () => {
    expect(
      measureFragment({
        loaded: 1000,
        loading: { start: 100, first: 200, end: 200 },
      })?.throughputMbps
    ).toBeNull();
    expect(
      measureFragment({
        loaded: 1000,
        loading: { start: 100, first: 80, end: 200 },
      })
    ).toBeNull();
  });
});

describe('bounded recovery episode', () => {
  it('includes in-flight loader time and grants only one application recovery', () => {
    const budget = new RecoveryBudget();
    budget.begin(8000, 1000);
    expect(budget.remaining(8000)).toBe(13000);
    expect(budget.recover(8000)).toBe(true);
    expect(budget.recover(9000)).toBe(false);
    expect(budget.remaining(21000)).toBe(0);
  });

  it('preserves the attempt and elapsed budget across a brief recovery', () => {
    const budget = new RecoveryBudget();
    budget.begin(0);
    budget.recover(2000);
    budget.progress(5000);
    budget.progress(15000);
    budget.begin(16000);
    expect(budget.recover(17000)).toBe(false);
    expect(budget.remaining(18000)).toBe(13000);
  });

  it('only re-arms after 30 seconds of continuous healthy progress', () => {
    const budget = new RecoveryBudget();
    budget.begin(0);
    budget.recover(2000);
    budget.progress(5000);
    budget.progress(34999);
    expect(budget.attempts).toBe(1);
    budget.progress(35000);
    budget.begin(36000);
    expect(budget.recover(37000)).toBe(true);
  });

  it('does not count a paused interval as healthy playback', () => {
    const budget = new RecoveryBudget();
    budget.begin(0);
    budget.recover(1000);
    budget.progress(2000);
    budget.pause(3000);
    budget.progress(60000);
    expect(budget.attempts).toBe(1);
  });

  it('breaks the healthy window on buffering without pausing an active fault', () => {
    const budget = new RecoveryBudget();
    budget.begin(0);
    budget.recover(1000);
    budget.progress(2000);
    budget.interruptHealthyWindow();
    budget.progress(60000);
    expect(budget.attempts).toBe(1);
    budget.begin(61000);
    budget.interruptHealthyWindow();
    expect(budget.elapsed(62000)).toBe(3000);
  });
});
