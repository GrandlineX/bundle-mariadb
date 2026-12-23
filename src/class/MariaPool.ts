import {
  type CoreElement,
  CoreTransactions,
  type ILogChannel,
} from '@grandlinex/core';
import {
  createConnection,
  createPool,
  type Pool,
  type PoolConfig,
  type PoolConnection,
  type TypeCastFunction,
} from 'mariadb';

interface SharedPool {
  pool: Promise<Pool>;
  users: Set<CoreElement>;
}

const pools = new WeakMap<object, SharedPool>();

const transactions = new WeakMap<Pool, CoreTransactions<PoolConnection>>();

/** Settings that make MariaDB behave like the other databases */
const session = {
  // || connects texts, and a backslash is a normal character
  sql_mode:
    'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION,PIPES_AS_CONCAT,NO_BACKSLASH_ESCAPES',
};

/** The driver reads dates in the time zone of the process, also with `timezone` */
const typeCast: TypeCastFunction = (column, next) => {
  if (column.type !== 'DATETIME' && column.type !== 'TIMESTAMP') {
    return next();
  }
  const text = column.string();
  return text === null ? null : new Date(`${text.replace(' ', 'T')}Z`);
};

/** MariaDB saves an open transaction before it changes a table */
const changesTables = /^\s*(CREATE|ALTER|DROP|RENAME|TRUNCATE)\b/i;

export const isTableChange = (sql: string) => changesTables.test(sql);

async function create(user: CoreElement, config: PoolConfig): Promise<Pool> {
  const { database, ...server } = config;
  const connection = await createConnection({
    host: server.host,
    port: server.port,
    user: server.user,
    password: server.password,
  });
  try {
    const found = await connection.query(
      'SELECT 1 FROM information_schema.schemata WHERE schema_name = ?',
      [database],
    );
    if (found.length === 0) {
      await connection.query(
        `CREATE DATABASE IF NOT EXISTS ${database} CHARACTER SET utf8mb4 COLLATE utf8mb4_nopad_bin`,
      );
    }
  } finally {
    await connection.end();
  }
  const pool = createPool({
    ...config,
    sessionVariables: session,
    // As a variable it would only apply to the next transaction
    initSql: 'SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED',
    // Dates are written and read in UTC, whatever the time zone of the process is
    timezone: 'Z',
    typeCast,
    // `core` converts them, it knows the type of the field
    autoJsonMap: false,
    jsonStrings: true,
    logger: {
      error: (e) => user.error('MariaDB', e),
    },
  });
  return pool;
}

/**
 * Get the pool of the kernel. The first connection opens it with its config.
 */
export async function openPool(
  user: CoreElement,
  config: PoolConfig,
): Promise<Pool> {
  const kernel = user.getKernel();
  let shared = pools.get(kernel);
  if (!shared) {
    shared = { pool: create(user, config), users: new Set() };
    pools.set(kernel, shared);
  }
  const { users, pool } = shared;
  users.add(user);
  try {
    return await pool;
  } catch (e) {
    users.delete(user);
    if (pools.get(kernel) === shared) {
      pools.delete(kernel);
    }
    throw e;
  }
}

/**
 * Give the pool back. The last connection closes it.
 * @returns false if the connection did not use the pool
 */
export async function releasePool(user: CoreElement): Promise<boolean> {
  const kernel = user.getKernel();
  const shared = pools.get(kernel);
  if (!shared?.users.delete(user)) {
    return false;
  }
  if (shared.users.size === 0) {
    pools.delete(kernel);
    await (await shared.pool).end();
  }
  return true;
}

/**
 * The transactions of a pool, all modules that use the pool share them
 */
export function transactionsOf(
  pool: Pool,
  log: ILogChannel,
): CoreTransactions<PoolConnection> {
  const known = transactions.get(pool);
  if (known) {
    return known;
  }
  const created = new CoreTransactions<PoolConnection>({
    async begin() {
      const connection = await pool.getConnection();
      try {
        await connection.query('START TRANSACTION');
      } catch (e) {
        connection.destroy();
        throw e;
      }
      return connection;
    },
    async commit(connection) {
      await connection.query('COMMIT');
    },
    async rollback(connection) {
      await connection.query('ROLLBACK');
    },
    async execute(connection, sql) {
      try {
        await connection.query(sql);
      } catch (e) {
        // A change of a table has saved everything and removed the savepoints
        const isGone = (e as { errno?: number }).errno === 1305;
        if (!isGone || !sql.startsWith('RELEASE')) {
          throw e;
        }
      }
    },
    async end(connection, broken) {
      if (broken) {
        connection.destroy();
      } else {
        await connection.release();
      }
    },
    onError: (message, error) => log.error(message, error),
  });
  transactions.set(pool, created);
  return created;
}
