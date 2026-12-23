import type { SQLDialect } from '@grandlinex/core';
import resolveDBType from './resolveDBType.js';

/** MariaDB needs a limit to use an offset */
const NO_LIMIT = '18446744073709551615';

/** The driver returns BIGINT as bigint and DECIMAL as text to keep them exact */
function toNumber(value: unknown, whole: boolean): unknown {
  if (value === null || typeof value === 'number') {
    return value;
  }
  const number = Number(value);
  if (whole && !Number.isSafeInteger(number)) {
    throw new Error(`${value} is too large for a number`);
  }
  return number;
}

/** A date as MariaDB writes it, always in UTC */
const toDateTime = (value: Date | string) =>
  new Date(value).toISOString().replace('T', ' ').replace('Z', '');

const mariadbDialect: SQLDialect = {
  name: 'mariadb',

  crossSchema: true,

  forwardReferences: false,

  transactionalDDL: false,

  inlineIndexes: true,

  serialIndex: true,

  // Compares texts exactly, like the other databases
  tableOptions:
    'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin',

  updateReturning: false,

  exactConflict: false,

  restrictIsDefault: true,

  isDeadlock: (error) => {
    const { errno } = error as { errno?: number };
    // Deadlock, or the row has changed since it was read
    return errno === 1213 || errno === 1020;
  },

  quote: (column) => `\`${column.replaceAll('`', '``')}\``,

  placeholder: () => '?',

  type: resolveDBType,

  toDb: (meta, value) => {
    if (value === null || value === undefined) {
      return null;
    }
    switch (meta.dataType) {
      case 'date':
        return toDateTime(value as Date | string);
      case 'json':
        return JSON.stringify(value);
      default:
        return value;
    }
  },

  fromDb: (meta, value) => {
    if (value === null) {
      return null;
    }
    switch (meta.dataType) {
      case 'json':
        return typeof value === 'string' ? JSON.parse(value) : value;
      case 'boolean':
        return !!value;
      case 'int':
      case 'long':
      case 'serial':
        return toNumber(value, true);
      case 'float':
      case 'double':
        return toNumber(value, false);
      default:
        return value;
    }
  },

  toParam: (value) => (value instanceof Date ? toDateTime(value) : value),

  // AUTO_INCREMENT does it
  nextSerial: () => undefined,

  oneOf: (column, values, add) =>
    `${column} IN (${values.map(add).join(', ')})`,

  onConflict: (unique, update) => {
    const changes = update.map((el) => `${el} = VALUES(${el})`);
    // The row may have been found by another constraint, do not change its key
    return `ON DUPLICATE KEY UPDATE ${changes.join(', ') || `${unique[0]} = ${unique[0]}`}`;
  },

  sortBy: (column, order, canBeNull) =>
    canBeNull
      ? `${column} IS NULL ${order}, ${column} ${order}`
      : `${column} ${order}`,

  range: (limit, offset) => {
    if (offset !== undefined) {
      return `LIMIT ${limit ?? NO_LIMIT} OFFSET ${offset}`;
    }
    return limit !== undefined ? `LIMIT ${limit}` : '';
  },

  createIndex: (schema, table, name, columns) =>
    `CREATE INDEX ${name} ON ${schema}.${table} (${columns.join(', ')});`,

  dropIndex: (schema, table, name) =>
    `DROP INDEX ${name} ON ${schema}.${table};`,
};

export default mariadbDialect;
