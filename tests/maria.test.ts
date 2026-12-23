/* eslint-disable max-classes-per-file */
import {
  Column,
  type CoreDBCon,
  CoreDBUpdate,
  CoreEntity,
  Entity,
  Unique,
} from '@grandlinex/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { MariaCon } from '../src/index.js';
import { createKernel, drop, Mod } from './helper.js';

@Unique<Item>(['order', 'group'])
@Entity('Item')
class Item extends CoreEntity {
  @Column({ dataType: 'string', unique: true })
  code: string;

  // Words of SQL
  @Column({ dataType: 'int' })
  order: number;

  @Column({ dataType: 'int' })
  group: number;

  @Column({ dataType: 'text' })
  text: string;

  @Column({ dataType: 'date', canBeNull: true })
  created: Date | null;

  @Column({ dataType: 'double' })
  price: number;

  constructor(code = '', order = 0, text = '') {
    super();
    this.code = code;
    this.order = order;
    this.group = 1;
    this.text = text;
    this.created = null;
    this.price = 0;
  }
}

@Entity('Item')
class ItemOld extends CoreEntity {
  @Column({ dataType: 'string', unique: true })
  code: string;

  constructor(code = '') {
    super();
    this.code = code;
  }
}

const run = `m${Date.now().toString(36)}`;
const open: MariaCon[] = [];
let count = 0;

const nextName = () => {
  count += 1;
  return `${run}_${count}`;
};

function create(
  name = nextName(),
  {
    kernel = createKernel(),
    version = '0',
    entity = new Item() as CoreEntity,
  } = {},
) {
  const db = new MariaCon(new Mod(name, kernel), version);
  const items = db.registerEntity(entity) as any;
  open.push(db);
  return { db, items, name, kernel };
}

async function started(...args: Parameters<typeof create>) {
  const result = create(...args);
  await result.db.start();
  return result;
}

const one = async (db: MariaCon, exec: string, param: unknown[] = []) =>
  (await db.queryScript<any>({ exec, param })).rows[0];

afterEach(async () => {
  for (const db of open.splice(0)) {
    if (db.getRawDBObject()) {
      await drop(db);
      await db.disconnect();
    }
  }
});

describe('pool', () => {
  test('modules share it, the last one closes it', async () => {
    const { db: first, kernel } = await started();
    const { db: second } = await started(undefined, { kernel });
    const pool = first.getRawDBObject()!;
    expect(second.getRawDBObject()).toBe(pool);
    const end = vi.spyOn(pool, 'end');
    await drop(first);
    await first.disconnect();
    expect(end).not.toHaveBeenCalled();
    expect(await second.configExist('dbversion')).toBe(true);
    await drop(second);
    await second.disconnect();
    expect(end).toHaveBeenCalledTimes(1);
  });

  test('MARIADB_MAX_CON is the number of connections', async () => {
    const kernel = createKernel();
    kernel.getConfigStore().set('MARIADB_MAX_CON', '2');
    const { db } = await started(undefined, { kernel });
    await Promise.all(
      Array.from({ length: 8 }, () => one(db, 'SELECT SLEEP(0.01) AS x')),
    );
    expect(db.getRawDBObject()!.totalConnections()).toBe(2);
  });

  test('a wrong password is an error, the next try works', async () => {
    const kernel = createKernel();
    const store = kernel.getConfigStore();
    const password = store.get('MARIADB_PASSWORD');
    store.set('MARIADB_PASSWORD', 'wrong');
    const { db } = create(undefined, { kernel });
    await expect(db.connect()).rejects.toThrow('Access denied');
    store.set('MARIADB_PASSWORD', password!);
    await db.start();
    expect(await db.getCurrenDBVersion()).toBe('0');
  });

  test('the name of the database has to be valid', () => {
    const kernel = createKernel();
    kernel.getConfigStore().set('MARIADB_DATABASE', 'a; DROP');
    expect(() => create(undefined, { kernel })).toThrow('not a valid name');
  });

  test('connections have the settings of the other databases', async () => {
    const { db } = await started();
    const row = await one(
      db,
      `SELECT @@tx_isolation AS isolation, 'a' || 'b' AS text, 'a\\b' AS slash`,
    );
    expect(row).toEqual({
      isolation: 'READ-COMMITTED',
      text: 'ab',
      slash: 'a\\b',
    });
  });
});

describe('values', () => {
  test('texts are compared exactly', async () => {
    const { items } = await started();
    const codes = ['a', 'A', 'a ', 'ä', 'á', '😀', "it's \\ %_"];
    for (const [i, code] of codes.entries()) {
      await items.createObject(new Item(code, i));
    }
    for (const code of codes) {
      const found = await items.getObjList({ search: { code } });
      expect(found.map((el: Item) => el.code)).toEqual([code]);
    }
    await expect(items.createObject(new Item('a', 99))).rejects.toThrow(
      'Duplicate',
    );
  });

  test('long texts fit, in a key they are refused and not cut off', async () => {
    const { items } = await started();
    const text = 'ä'.repeat(100_000);
    const { e_id: id } = await items.createObject(new Item('x', 1, text));
    expect((await items.getObjById(id)).text).toBe(text);
    await expect(
      items.createObject(new Item('y'.repeat(256), 2)),
    ).rejects.toThrow('too long');
  });

  test('dates are in UTC, also in SQL of your own', async () => {
    const { db, items } = await started();
    const created = new Date('2026-07-01T10:20:30.123Z');
    const item = new Item('x', 1);
    item.created = created;
    const { e_id: id } = await items.createObject(item);
    expect((await items.getObjById(id)).created).toEqual(created);
    const table = db.getSchema().tableName('Item');
    const row = await one(
      db,
      `SELECT CAST(created AS CHAR) AS text, created FROM ${table} WHERE created = ?`,
      [created],
    );
    expect(row).toEqual({ text: '2026-07-01 10:20:30.123', created });
  });
});

describe('changes', () => {
  test('upsert does not touch another row', async () => {
    const { items } = await started();
    await items.createObject(new Item('a', 1, 'first'));
    const second = await items.createObject(new Item('b', 2, 'second'));
    // The same "order" and "group" as "a", but the row is looked up by "code"
    await expect(
      items.upsert({ code: 'c' }, new Item('c', 1, 'changed')),
    ).rejects.toThrow();
    const texts = async () =>
      (await items.getObjList({ order: [{ key: 'code', order: 'ASC' }] })).map(
        (el: Item) => [el.code, el.text],
      );
    expect(await texts()).toEqual([
      ['a', 'first'],
      ['b', 'second'],
    ]);
    const result = await items.upsert({ code: 'b' }, new Item('b', 3, 'new'));
    expect(result.e_id).toBe(second.e_id);
    expect(await texts()).toEqual([
      ['a', 'first'],
      ['b', 'new'],
    ]);
  });

  test('upsert without anything to change', async () => {
    @Entity('Pair')
    class Pair extends CoreEntity {
      @Column({ dataType: 'string', unique: true })
      code: string;

      constructor(code = '') {
        super();
        this.code = code;
      }
    }
    const { items } = await started(undefined, { entity: new Pair() });
    const first = await items.upsert({ code: 'a' }, new Pair('a'));
    const again = await items.upsert({ code: 'a' }, new Pair('a'));
    expect(again.e_id).toBe(first.e_id);
    // Another code with the same id is not the same object
    const other = new Pair('b');
    other.e_id = first.e_id;
    await expect(items.upsert({ code: 'b' }, other)).rejects.toThrow();
    expect((await items.getObjList()).map((el: Pair) => el.code)).toEqual([
      'a',
    ]);
  });

  test('many at the same time', async () => {
    const { items } = await started();
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        items.upsert({ code: `c${i % 3}` }, new Item(`c${i % 3}`, i % 3)),
      ),
    );
    const list: Item[] = await items.getObjList();
    expect(list.map((el) => el.code).sort()).toEqual(['c0', 'c1', 'c2']);
    const [{ e_id: id }] = list as [Item];
    const results = await Promise.all(
      Array.from({ length: 30 }, () => items.increment(id, 'price', 0.5)),
    );
    expect(new Set(results).size).toBe(30);
    expect((await items.getObjById(id)).price).toBe(15);
  });
});

describe('changes of tables', () => {
  test('a warning says that they end a transaction', async () => {
    const { db, items } = await started();
    const warn = vi.spyOn(db, 'warn');
    const table = db.getSchema().tableName('extra');
    await expect(
      db.transaction(async () => {
        await items.createObject(new Item('before', 1));
        await db.runScripts({
          exec: `CREATE TABLE ${table} (id INT)`,
          param: [],
        });
        await items.createObject(new Item('after', 2));
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(warn.mock.calls.flat().join()).toContain('cannot undo');
    const list: Item[] = await items.getObjList();
    expect(list.map((el) => el.code)).toEqual(['before']);
  });

  test('an error in a nested transaction stays the same', async () => {
    const { db } = await started();
    const table = db.getSchema().tableName('extra');
    await expect(
      db.updateTransaction(async () => {
        await db.transaction(async () => {
          await db.runScripts({
            exec: `CREATE TABLE ${table} (id INT)`,
            param: [],
          });
          throw new Error('inner');
        });
      }),
    ).rejects.toThrow('inner');
    expect(await db.configExist('dbversion')).toBe(true);
  });

  test('a creation that was not finished continues', async () => {
    const { db, name } = create();
    vi.spyOn(db, 'initNewDB').mockRejectedValueOnce(new Error('stopped'));
    await expect(db.start()).rejects.toThrow('stopped');
    await db.disconnect();
    const { db: again, items } = await started(name);
    expect(await again.getSchema().compare()).toEqual([]);
    expect(await again.getCurrenDBVersion()).toBe('0');
    await items.createObject(new Item('a', 1));
  });

  test('an update that stopped in the middle continues', async () => {
    const { db: old, name } = create(undefined, { entity: new ItemOld() });
    await old.start();
    await old.getEntityWrapper<ItemOld>('Item').createObject(new ItemOld('a'));
    // The column is there, but without its value, NOT NULL and constraint
    await old.runScripts({
      exec: `ALTER TABLE ${old.getSchema().tableName('Item')} ADD COLUMN \`order\` INT`,
      param: [],
    });

    class Update extends CoreDBUpdate<CoreDBCon<any, any>> {
      constructor(db: MariaCon) {
        super('0', '1', db);
      }

      async perform() {
        await this.addColumn('Item', 'order', { fill: 5 });
        await this.addColumn('Item', 'group', { fill: 6 });
        await this.addColumn('Item', 'text', { fill: '' });
        await this.addColumn('Item', 'created');
        await this.addColumn('Item', 'price', { fill: 1.5 });
        await this.addUnique('Item', ['order', 'group']);
        return true;
      }
    }
    const { db, items } = create(name, { version: '1' });
    db.setUpdateChain(new Update(db));
    await db.start();
    expect(await db.getSchema().compare()).toEqual([]);
    expect(await items.getObjList()).toMatchObject([
      { code: 'a', order: 5, group: 6, price: 1.5 },
    ]);
  });

  test('a text changes its type to become part of a key', async () => {
    const { db } = await started();
    const schema = db.getSchema();
    const type = async () =>
      (
        await one(
          db,
          `SELECT column_type AS type FROM information_schema.columns
           WHERE table_schema = ? AND table_name = ? AND column_name = 'text'`,
          [db.schemaName, `${db.prefix}_item`],
        )
      ).type;
    expect(await type()).toBe('longtext');
    await schema.addIndex('Item', 'text');
    expect(await type()).toBe('varchar(255)');
    await schema.dropIndex('Item', 'text');
    expect(await type()).toBe('longtext');
    await schema.addUnique('Item', ['text', 'order']);
    expect(await type()).toBe('varchar(255)');
    await schema.dropUnique('Item', ['text', 'order']);
    expect(await schema.compare()).toEqual([]);
  });
});
