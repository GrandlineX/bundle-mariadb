import { TestLib } from '@grandlinex/core/dev';
import { MariaCon } from '../src/index.js';
import { createKernel, drop } from './helper.js';

const options: Parameters<typeof TestLib.testTransaction>[0] = {
  kernel: createKernel(),
  create: (mod, version) => new MariaCon(mod, version),
  cleanUp: drop,
  hasVersion3: false,
};
TestLib.testTransaction(options);
TestLib.testSQL(options);
TestLib.testQuery(options);
TestLib.testQueue(options);
TestLib.testSchema(options);
