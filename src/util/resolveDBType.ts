import type { DataType } from '@grandlinex/core';

/**
 * Column type of a data type. MariaDB cannot use long texts in a key or an index, they
 * are limited to 255 characters there.
 */
export default function resolveDBType(dType: DataType, isKey = false): string {
  switch (dType) {
    case 'int':
      return 'INT';
    case 'serial':
      return 'INT AUTO_INCREMENT';
    case 'long':
      return 'BIGINT';
    case 'double':
      return 'DOUBLE';
    case 'float':
      return 'FLOAT';
    case 'blob':
      return 'LONGBLOB';
    case 'uuid':
      return 'VARCHAR(255)';
    case 'string':
    case 'text':
      return isKey ? 'VARCHAR(255)' : 'LONGTEXT';
    case 'boolean':
      return 'BOOLEAN';
    case 'date':
      return 'DATETIME(3)';
    case 'json':
      return 'JSON';
    default:
      throw Error('TypeNotSupported');
  }
}
