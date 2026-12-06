import {
  completeSourceOrder,
  moveSourceOrder,
  reconcileSourceOrder,
} from '../order';

describe('source order drafts', () => {
  it('preserves unsaved priority across refreshed observations and new sources', () => {
    const draft = ['b', 'a'];
    expect(reconcileSourceOrder(draft, ['a', 'b', 'c'])).toEqual([
      'b',
      'a',
      'c',
    ]);
    expect(draft).toEqual(['b', 'a']);
  });

  it('removes archived sources without resetting other draft positions', () => {
    expect(reconcileSourceOrder(['c', 'b', 'a'], ['a', 'c', 'd'])).toEqual([
      'c',
      'a',
      'd',
    ]);
  });

  it('supports bounded keyboard moves without changing the saved list', () => {
    const saved = ['a', 'b', 'c'];
    expect(moveSourceOrder(saved, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveSourceOrder(saved, 'a', -1)).toEqual(saved);
    expect(moveSourceOrder(saved, 'c', 1)).toEqual(saved);
    expect(moveSourceOrder(saved, 'missing', 1)).toEqual(saved);
    expect(saved).toEqual(['a', 'b', 'c']);
  });

  it('sends all identities while leaving archived slots intact', () => {
    expect(
      completeSourceOrder(
        ['b', 'a'],
        [
          { key: 'a', state: 'active' },
          { key: 'archive', state: 'archived' },
          { key: 'b', state: 'paused' },
          { key: 'new', state: 'active' },
        ]
      )
    ).toEqual(['b', 'archive', 'a', 'new']);
  });
});
