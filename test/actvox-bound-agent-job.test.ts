import { expect, test } from 'bun:test';

import { opAllowedForBoundClient } from '../src/core/ops/context.ts';
import { operations } from '../src/core/operations.ts';

const op = (name: string) => {
  const found = operations.find(o => o.name === name);
  if (!found) throw new Error(`no operation ${name}`);
  return found;
};
const bound = { boundSlugPrefixes: ['notes/example/*'] };

test('a client with write folders may read the result of its own agent job', () => {
  expect(opAllowedForBoundClient(bound, op('get_agent_job'))).toBe(true);
  // An unreadable fence and an explicit list of operations still refuse it.
  expect(opAllowedForBoundClient({ ...bound, fenceProjectionDegraded: true }, op('get_agent_job'))).toBe(false);
  expect(opAllowedForBoundClient({ ...bound, allowedOperations: ['search'] }, op('get_agent_job'))).toBe(false);
});

test('the other job reads and controls stay closed to such a client', () => {
  for (const name of ['get_job', 'list_jobs', 'cancel_job']) {
    const found = operations.find(o => o.name === name);
    if (found) expect(opAllowedForBoundClient(bound, found), name).toBe(false);
  }
});
