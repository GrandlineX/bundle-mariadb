import {
  checkSQL,
  columnList,
  columnSQL,
  constraintName,
  type ForeignKeyState,
  foreignKeySQL,
  type OnDelete,
  type SQLSchemaDriver,
  type TableState,
  uniqueSQL,
} from '@grandlinex/core';
import { mariadbDialect } from '../util/index.js';
import type MariaCon from './MariaCon.js';

const deleteRules: Record<string, OnDelete> = {
  CASCADE: 'cascade',
  'SET NULL': 'set null',
};

/** Other names of a type */
const synonyms: Record<string, string> = {
  integer: 'int',
  bool: 'tinyint(1)',
  boolean: 'tinyint(1)',
  json: 'longtext',
  numeric: 'decimal',
  dec: 'decimal',
  real: 'double',
  'double precision': 'double',
};

/** Those of the first list that are not in the second one */
const without = <E extends { name: string }>(a: E[], b: E[]) =>
  a.filter((el) => !b.some((other) => other.name === el.name));

/** MariaDB keeps the index that it added to a foreign key */
const dropKeyIndexes = (removed: ForeignKeyState[]) =>
  removed.map(({ name }) => `DROP INDEX IF EXISTS ${name}`);

/**
 * A foreign key needs an index. Give it one of its own if the one that it uses may be
 * deleted.
 */
const keepKeyIndexes = (
  { foreignKeys }: TableState,
  removed: { columns: string[] }[],
) =>
  foreignKeys
    .filter((key) => removed.some((el) => el.columns[0] === key.columns[0]))
    .map(
      ({ name, columns }) =>
        `ADD INDEX IF NOT EXISTS ${name} (${columnList(mariadbDialect, columns)})`,
    );

/** Reads and changes tables in MariaDB */
export default class MariaSchema implements SQLSchemaDriver {
  private readonly db: MariaCon<any, any, any, any, any>;

  constructor(db: MariaCon<any, any, any, any, any>) {
    this.db = db;
  }

  async inspect(tables: string[]): Promise<Map<string, TableState>> {
    const out = new Map<string, TableState>();
    if (tables.length === 0) {
      return out;
    }
    const names = tables.map(() => '?').join(', ');
    const param = [this.db.schemaName, ...tables];
    const query = async (exec: string) =>
      (await this.db.queryScript<any>({ exec, param })).rows;

    const columns = await query(
      `SELECT c.table_name AS table_name, c.column_name AS name, c.column_type AS type,
         c.is_nullable AS nullable, c.column_default AS default_value, c.extra AS extra
       FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
       WHERE c.table_schema = ? AND c.table_name IN (${names}) AND t.table_type = 'BASE TABLE'
       ORDER BY c.table_name, c.ordinal_position;`,
    );
    columns.forEach((row) => {
      if (!out.has(row.table_name)) {
        out.set(row.table_name, {
          name: row.table_name,
          columns: [],
          primaryKey: [],
          unique: [],
          indexes: [],
          foreignKeys: [],
          checks: [],
        });
      }
      const counts = String(row.extra).toLowerCase().includes('auto_increment');
      out.get(row.table_name)!.columns.push({
        name: row.name,
        type: counts ? `${row.type} auto_increment` : row.type,
        nullable: row.nullable === 'YES',
        // A column that can be null has the text NULL
        default:
          row.default_value === null || row.default_value === 'NULL'
            ? undefined
            : row.default_value,
      });
    });
    if (out.size === 0) {
      return out;
    }

    const keys = await query(
      `SELECT k.table_name AS table_name, k.constraint_name AS name, k.column_name AS column_name,
         k.referenced_table_schema AS target_schema, k.referenced_table_name AS target,
         k.referenced_column_name AS target_column, r.delete_rule AS on_delete
       FROM information_schema.key_column_usage k
       JOIN information_schema.referential_constraints r
         ON r.constraint_schema = k.constraint_schema AND r.constraint_name = k.constraint_name
           AND r.table_name = k.table_name
       WHERE k.table_schema = ? AND k.table_name IN (${names}) AND k.referenced_table_name IS NOT NULL
       ORDER BY k.constraint_name, k.ordinal_position;`,
    );
    keys.forEach((row) => {
      const { foreignKeys } = out.get(row.table_name)!;
      const known = foreignKeys.find((el) => el.name === row.name);
      if (known) {
        known.columns.push(row.column_name);
        known.references.push(row.target_column);
        return;
      }
      foreignKeys.push({
        name: row.name,
        columns: [row.column_name],
        table: row.target,
        schema:
          row.target_schema === this.db.schemaName
            ? undefined
            : row.target_schema,
        references: [row.target_column],
        // RESTRICT is the same as no rule, and there is nothing else to see
        onDelete: deleteRules[row.on_delete],
      });
    });

    const indexes = await query(
      `SELECT table_name AS table_name, index_name AS name, non_unique AS non_unique,
         column_name AS column_name, sub_part AS sub_part
       FROM information_schema.statistics
       WHERE table_schema = ? AND table_name IN (${names})
       ORDER BY table_name, index_name, seq_in_index;`,
    );
    const grouped = new Map<string, any[]>();
    indexes.forEach((row) => {
      const key = `${row.table_name}.${row.name}`;
      grouped.set(key, [...(grouped.get(key) ?? []), row]);
    });
    grouped.forEach((rows) => {
      const [{ name, table_name: table, non_unique: many }] = rows;
      const state = out.get(table)!;
      const fields = rows.map((el) => el.column_name);
      const special = rows.some((el) => el.sub_part !== null);
      if (name === 'PRIMARY') {
        state.primaryKey = fields;
      } else if (Number(many) === 0 && !special) {
        state.unique.push({ name, columns: fields });
      } else if (!state.foreignKeys.some((el) => el.name === name)) {
        // Indexes that MariaDB adds to a foreign key have its name, and are left out
        state.indexes.push({
          name,
          columns: fields,
          unique: Number(many) === 0,
          special,
        });
      }
    });

    const checks = await query(
      `SELECT table_name AS table_name, constraint_name AS name, check_clause AS expression
       FROM information_schema.check_constraints
       WHERE constraint_schema = ? AND table_name IN (${names}) AND level = 'Table'
       ORDER BY constraint_name;`,
    );
    checks.forEach((row) => {
      out
        .get(row.table_name)!
        .checks.push({ name: row.name, expression: row.expression });
    });
    return out;
  }

  /**
   * As a single statement, which MariaDB runs as a whole or not at all. Only a foreign
   * key that keeps its name has to be deleted before.
   */
  async change(before: TableState, after: TableState): Promise<void> {
    const { dialect, schemaName } = this.db;
    const changed = MariaSchema.changedKeys(before, after);
    const removed = without<ForeignKeyState>(
      before.foreignKeys,
      after.foreignKeys,
    );
    const actions = [
      ...removed.map(({ name }) => `DROP FOREIGN KEY ${name}`),
      ...dropKeyIndexes(removed),
      ...keepKeyIndexes(after, without(before.unique, after.unique)),
      ...without(before.unique, after.unique).map(
        ({ name }) => `DROP INDEX ${name}`,
      ),
      ...without(before.checks, after.checks).map(
        ({ name }) => `DROP CONSTRAINT ${name}`,
      ),
      ...after.columns.flatMap((column) => {
        const old = before.columns.find((el) => el.name === column.name);
        const same =
          !old ||
          (old.type === column.type &&
            old.default === column.default &&
            old.nullable === column.nullable);
        return same ? [] : [`MODIFY COLUMN ${columnSQL(dialect, column)}`];
      }),
      ...without(after.unique, before.unique).map(
        (el) => `ADD ${uniqueSQL(dialect, el)}`,
      ),
      ...without(after.checks, before.checks).map(
        (el) => `ADD ${checkSQL(el)}`,
      ),
      ...[...without(after.foreignKeys, before.foreignKeys), ...changed].map(
        (el) => `ADD ${foreignKeySQL(dialect, schemaName, el)}`,
      ),
    ];
    const table = `${schemaName}.${after.name}`;
    if (changed.length > 0) {
      await this.run(
        `ALTER TABLE ${table} ${changed.map(({ name }) => `DROP FOREIGN KEY ${name}`).join(', ')};`,
      );
    }
    if (actions.length > 0) {
      await this.run(`ALTER TABLE ${table} ${actions.join(', ')};`);
    }
  }

  /** The table gets its name last, so that a new try finds everything */
  async rename(table: TableState, name: string): Promise<void> {
    const { schemaName, dialect } = this.db;
    // Otherwise they would be in the way of a new table with the old name
    const start = `${table.name}_`;
    const rename = (old: string) => `${name}_${old.substring(start.length)}`;
    const own = (el: { name: string }) =>
      el.name.startsWith(start) && rename(el.name).length <= 63;
    const keys = table.foreignKeys.filter(own);
    const actions = [
      ...keys.map((el) => `DROP FOREIGN KEY ${el.name}`),
      ...dropKeyIndexes(keys),
      ...table.checks.filter(own).map((el) => `DROP CONSTRAINT ${el.name}`),
      ...[...table.unique, ...table.indexes]
        .filter(own)
        .map((el) => `RENAME INDEX ${el.name} TO ${rename(el.name)}`),
      ...table.checks
        .filter(own)
        .map((el) => `ADD ${checkSQL({ ...el, name: rename(el.name) })}`),
      ...keys.map(
        (el) =>
          `ADD ${foreignKeySQL(dialect, schemaName, { ...el, name: rename(el.name) })}`,
      ),
    ];
    const old = `${schemaName}.${table.name}`;
    if (actions.length > 0) {
      await this.run(`ALTER TABLE ${old} ${actions.join(', ')};`);
    }
    await this.run(`ALTER TABLE ${old} RENAME TO ${schemaName}.${name};`);
  }

  // eslint-disable-next-line class-methods-use-this
  async normalizeTypes(types: string[]): Promise<string[]> {
    return types.map((el) => {
      const type = el.trim().toLowerCase().replaceAll(/\s+/g, ' ');
      const [, name = type, size = '', rest = ''] =
        /^([a-z ]+?) ?(\([^)]*\))?( .*)?$/.exec(type) ?? [];
      const [first = name, ...words] = synonyms[name]
        ? [name]
        : name.split(' ');
      const base = synonyms[first] ?? first;
      // The width of a whole number is only for its display
      const isWhole = /^(tiny|small|medium|big)?int$/.test(base);
      const width =
        isWhole && !(base === 'tinyint' && size === '(1)')
          ? ''
          : size.replaceAll(' ', '');
      return [`${base}${width}`, ...words, rest.trim()]
        .filter(Boolean)
        .join(' ');
    });
  }

  /** A foreign key needs an index, MariaDB does not delete the last one */
  async dropIndex(table: TableState, name: string): Promise<void> {
    const { schemaName } = this.db;
    const index = table.indexes.find((el) => el.name === name);
    const actions = [
      ...(index ? keepKeyIndexes(table, [index]) : []),
      `DROP INDEX ${name}`,
    ];
    await this.run(
      `ALTER TABLE ${schemaName}.${table.name} ${actions.join(', ')};`,
    );
  }

  async fillSerial(table: string, column: string): Promise<void> {
    const { schemaName, dialect } = this.db;
    const name = dialect.quote!(column);
    await this.run(
      `ALTER TABLE ${schemaName}.${table} ADD COLUMN ${name} ${dialect.type('serial')} NOT NULL,
       ADD INDEX ${constraintName(table, [column], 'idx')} (${name});`,
    );
  }

  async convertToUTC(table: TableState): Promise<void> {
    this.db.debug(`${table.name}: MariaDB always stores dates in UTC`);
  }

  /** Foreign keys with the same name and another target or rule */
  private static changedKeys(
    before: TableState,
    after: TableState,
  ): ForeignKeyState[] {
    const text = (el: ForeignKeyState) =>
      JSON.stringify([el.table, el.schema, el.references, el.onDelete]);
    return after.foreignKeys.filter((el) =>
      before.foreignKeys.some(
        (old) => old.name === el.name && text(old) !== text(el),
      ),
    );
  }

  private async run(exec: string): Promise<void> {
    await this.db.runScripts({ exec, param: [] });
  }
}
