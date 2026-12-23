import { CoreKernelModule, type ICoreKernel } from '@grandlinex/core';
import { TestKernel } from '@grandlinex/core/dev';
import type { MariaCon } from '../src/index.js';

export class Mod extends CoreKernelModule<
  ICoreKernel<any>,
  any,
  null,
  null,
  null
> {
  async initModule(): Promise<void> {
    this.debug('init');
  }
}

export const createKernel = () =>
  new TestKernel('TestKernel', 'tkernel', import.meta.dirname);

/** Other tests use the same database at the same time */
export const drop = async (db: any) => {
  const con = db as MariaCon;
  const connection = await con.getRawDBObject()!.getConnection();
  try {
    const rows = await connection.query(
      `SELECT table_name AS name FROM information_schema.tables
       WHERE table_schema = ? AND left(table_name, ?) = ?;`,
      [con.schemaName, con.prefix.length + 1, `${con.prefix}_`],
    );
    await connection.query('SET foreign_key_checks = 0;');
    for (const { name } of rows) {
      await connection.query(`DROP TABLE ${con.schemaName}.${name};`);
    }
  } finally {
    await connection.query('SET foreign_key_checks = 1;');
    await connection.release();
  }
};
