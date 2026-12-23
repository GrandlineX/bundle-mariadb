import { CoreModule } from '@grandlinex/core';
import {
  setupDevKernel,
  TestContext,
  TestKernel,
  TestLib,
} from '@grandlinex/core/dev';
import { beforeAll } from 'vitest';
import { MariaCon } from '../src/index.js';
import { createKernel, drop, Mod } from './helper.js';

// The tests need empty tables, those of the last run are still there
beforeAll(async () => {
  const other = createKernel();
  for (const name of ['core', 'testModule']) {
    const db = new MariaCon(new Mod(name, other), '0');
    await db.connect();
    await drop(db);
    await db.disconnect();
  }
});

const [kernel] = TestContext.getEntity({
  kernel: new TestKernel('TestKernel', 'tkernel', import.meta.dirname),
  cleanUp: true,
});

setupDevKernel(kernel, (mod) => ({ db: new MariaCon(mod, '0') }));

kernel.setBaseModule(new CoreModule(kernel, (mod) => new MariaCon(mod, '0')));
TestLib.testStart();
TestLib.testCore();
TestLib.testDb();
TestLib.testEnd();
TestLib.testOrm();
