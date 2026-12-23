import { AsyncLocalStorage } from 'node:async_hooks';
import {
  CoreSQLCon,
  type CoreTransactions,
  type ICoreCache,
  type ICoreClient,
  type ICoreKernel,
  type ICoreKernelModule,
  type ICorePresenter,
  type IDataBase,
  type RawQuery,
  type RawQueryResult,
  type SQLOptions,
  toSQLName,
} from '@grandlinex/core';
import type { Pool, PoolConnection, UpsertResult } from 'mariadb';
import { mariadbDialect } from '../util/index.js';
import MariaSchema from './MariaSchema.js';
import {
  isTableChange,
  openPool,
  releasePool,
  transactionsOf,
} from './MariaPool.js';

/** The rows of a query, or the number of rows it has changed */
export type MariaResult = any[] | UpsertResult;

/** Information about the last query without its rows */
export type MariaMeta = UpsertResult | null;

/**
 * Connection to MariaDB.
 *
 * All connections of a kernel share one pool and one database. It has the name in the
 * setting `MARIADB_DATABASE`, or else in `DB_SCHEMA`, or else of the `appCode`.
 *
 * MariaDB cannot undo changes of tables. An update that fails continues with the next
 * start, see `once` of `CoreDBUpdate`.
 */
export default class MariaCon<
    K extends ICoreKernel<any> = ICoreKernel<any>,
    T extends IDataBase<any, any> | null = any,
    P extends ICoreClient | null = any,
    C extends ICoreCache | null = any,
    X extends ICorePresenter<any> | null = any,
  >
  extends CoreSQLCon<Pool, MariaResult, MariaMeta, K, T, P, C, X>
  implements IDataBase<Pool, MariaResult, MariaMeta, K, T, P, C, X>
{
  /** The pool of the kernel, other modules use it as well */
  db: Pool | null = null;

  printLog: boolean;

  readonly dialect = mariadbDialect;

  readonly schemaDriver = new MariaSchema(this);

  private readonly updating = new AsyncLocalStorage<boolean>();

  constructor(
    module: ICoreKernelModule<any, any, any, any, any>,
    dbVersion: string,
    options: SQLOptions = {},
  ) {
    super(dbVersion, module, options, MariaCon.getDatabaseName(module));
    this.printLog = options.printLog ?? false;
  }

  private static getDatabaseName(
    module: ICoreKernelModule<any, any, any, any, any>,
  ): string {
    const own = module.getKernel().getConfigStore().get('MARIADB_DATABASE');
    if (!own) {
      return CoreSQLCon.getSchemaName(module);
    }
    if (toSQLName(own) !== own.toLowerCase()) {
      throw new Error(`MARIADB_DATABASE is not a valid name: ${own}`);
    }
    return own;
  }

  protected getTransactions(): CoreTransactions<PoolConnection> {
    return transactionsOf(this.getPool(), this);
  }

  // eslint-disable-next-line class-methods-use-this
  protected affectedRows(result: MariaResult): number {
    return Array.isArray(result) ? result.length : result.affectedRows;
  }

  /** True even if there was nothing to delete */
  // eslint-disable-next-line class-methods-use-this
  protected isDeleted(): boolean {
    return true;
  }

  async connect(): Promise<boolean> {
    const store = this.getConfigStore();
    const host = store.get('MARIADB_HOST');
    const port = store.get('MARIADB_PORT');
    const user = store.get('MARIADB_USER');
    const password = store.get('MARIADB_PASSWORD');
    const maxCon = store.get('MARIADB_MAX_CON');
    if (!host || !port || !user || !password) {
      this.error('NO MARIADB CONFIG FOUND');
      return false;
    }
    this.db = await openPool(this, {
      host,
      port: Number(port),
      user,
      password,
      database: this.schemaName,
      connectionLimit: maxCon ? parseInt(maxCon, 10) : undefined,
    });
    try {
      await this.prepareTables();
    } catch (e) {
      await this.disconnect();
      throw e;
    }
    this.setConnected();
    this.log('DB Connected');
    return true;
  }

  /** There was no version 3 for MariaDB */
  // eslint-disable-next-line class-methods-use-this
  protected async findOldTables(): Promise<string | null> {
    return null;
  }

  protected async moveOldTables(): Promise<void> {
    this.debug('nothing to move');
  }

  /** Changes of tables are allowed here, although they cannot be undone */
  async updateTransaction<E>(fn: () => Promise<E>): Promise<E> {
    return this.updating.run(true, () => super.updateTransaction(fn));
  }

  /**
   * The pool of the kernel. Its queries do not belong to a transaction. Do not end
   * it, other modules use it as well.
   */
  getRawDBObject(): Pool | null {
    return this.db;
  }

  /**
   * Runs the queries one after another. If one fails, the error is logged and
   * thrown, and the queries after it do not run. Those before it stay, unless they
   * run in a {@link transaction}.
   */
  async runScripts(...list: RawQuery[]): Promise<MariaResult[]> {
    const output: MariaResult[] = [];
    for (const el of list) {
      output.push(await this.run(el));
    }
    return output;
  }

  async queryScript<E>(query: RawQuery): Promise<RawQueryResult<E, MariaMeta>> {
    const result = await this.run(query);
    return Array.isArray(result)
      ? { rows: result, meta: null }
      : { rows: [], meta: result };
  }

  /**
   * The pool is closed as soon as no module of the kernel uses it any more
   */
  async disconnect(): Promise<boolean> {
    this.unregister();
    this.db = null;
    return releasePool(this);
  }

  private getPool(): Pool {
    if (!this.db) {
      throw this.lError('Not connected to the database');
    }
    return this.db;
  }

  private async run(query: RawQuery): Promise<MariaResult> {
    if (this.printLog) {
      this.verbose(query.exec, query.param);
    }
    try {
      const pool = this.getPool();
      return await this.getTransactions().statement(
        (connection) => this.runInTransaction(connection, query),
        () => MariaCon.send(pool, query),
      );
    } catch (e) {
      this.error(e);
      throw e;
    }
  }

  private async runInTransaction(
    connection: PoolConnection,
    query: RawQuery,
  ): Promise<MariaResult> {
    if (!isTableChange(query.exec)) {
      return MariaCon.send(connection, query);
    }
    if (!this.updating.getStore()) {
      this.warn(
        'MariaDB cannot undo changes of tables, everything in this transaction so far is saved',
      );
    }
    try {
      return await MariaCon.send(connection, query);
    } finally {
      // The transaction is over, also after an error. What follows needs a new one.
      await connection.query('START TRANSACTION');
    }
  }

  /** Values are sent apart from the SQL, the server puts them in */
  private static async send(
    target: Pool | PoolConnection,
    { exec, param }: RawQuery,
  ): Promise<MariaResult> {
    const result =
      param.length > 0
        ? await target.execute(exec, param.map(mariadbDialect.toParam))
        : await target.query(exec);
    // Without the metadata that the driver adds to the list
    return Array.isArray(result) ? [...result] : result;
  }
}
