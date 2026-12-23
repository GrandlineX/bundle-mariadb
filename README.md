# GrandLineX MariaDB Bundle

> MariaDB for the entities of GrandLineX

[![npm](https://img.shields.io/npm/v/@grandlinex/bundle-mariadb?logo=npm)](https://www.npmjs.com/package/@grandlinex/bundle-mariadb)
[![GitHub](https://img.shields.io/badge/GitHub-bundle--mariadb-181717?logo=github)](https://github.com/GrandlineX/bundle-mariadb)
[![License](https://img.shields.io/npm/l/@grandlinex/bundle-mariadb)](LICENSE)

[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=GrandlineX_bundle-mariadb&metric=alert_status)](https://sonarcloud.io/summary/overall?id=GrandlineX_bundle-mariadb)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=GrandlineX_bundle-mariadb&metric=coverage)](https://sonarcloud.io/summary/overall?id=GrandlineX_bundle-mariadb)
[![Reliability](https://sonarcloud.io/api/project_badges/measure?project=GrandlineX_bundle-mariadb&metric=reliability_rating)](https://sonarcloud.io/summary/overall?id=GrandlineX_bundle-mariadb)
[![Security](https://sonarcloud.io/api/project_badges/measure?project=GrandlineX_bundle-mariadb&metric=security_rating)](https://sonarcloud.io/summary/overall?id=GrandlineX_bundle-mariadb)
[![Maintainability](https://sonarcloud.io/api/project_badges/measure?project=GrandlineX_bundle-mariadb&metric=sqale_rating)](https://sonarcloud.io/summary/overall?id=GrandlineX_bundle-mariadb)

**[Documentation](https://www.grandlinex.com/docs/packages/bundle-mariadb/)** · [API reference](https://www.grandlinex.com/bundle-mariadb/) · [Changelog](CHANGELOG.md)

Part of [GrandLineX](https://www.grandlinex.com/), a modular TypeScript framework for servers and desktop apps.

> **Version 4 is an alpha version.** Install it with the tag `alpha`, without it npm installs
> the latest stable version. All GrandLineX packages need the same major and minor version.

## Install

```sh
npm install @grandlinex/core@alpha @grandlinex/bundle-mariadb@alpha
```

## Usage

```ts
import { CoreKernel, CoreModule } from '@grandlinex/core';
import { MariaCon } from '@grandlinex/bundle-mariadb';

class Shop extends CoreKernel<any> {
  constructor() {
    super({ appName: 'Shop', appCode: 'shop' });
    this.setBaseModule(new CoreModule(this, (mod) => new MariaCon(mod, '0')));
  }
}

await new Shop().start();
```

| Setting | |
| --- | --- |
| `MARIADB_HOST` | Host of the server |
| `MARIADB_PORT` | Port of the server, usually 3306 |
| `MARIADB_USER` | Name of the user |
| `MARIADB_PASSWORD` | Password of the user |
| `MARIADB_DATABASE` | Name of the database. Without it `DB_SCHEMA`, or else the `appCode` |
| `MARIADB_MAX_CON` | Most connections at the same time, 10 by default |

All modules of an app share one database and one pool, the tables start with the name of
their module. A missing database is created if the user is allowed to.

Tested with MariaDB 11.8. MySQL is not supported.

## Differences to the other databases

- **Changes of tables cannot be undone.** MariaDB saves an open transaction before it
  changes a table. An update that fails starts again from its beginning with the next
  start. The functions of `CoreDBUpdate` skip what is done already. Put your own changes
  of values into `once`:

  ```ts
  async perform() {
    await this.addColumn('Product', 'price', { fill: 0 });
    await this.once('double-prices', async () => {
      await this.sql`UPDATE ${this.table('Product')} SET price = price * 2`;
    });
    return true;
  }
  ```

- **Texts in keys have at most 255 characters.** Fields with the `dataType` `string` or
  `text` have no limit, unless they are part of a key, a constraint or an index. Longer
  values are refused there, they are not cut off.
- **Words of SQL need quotes in your own SQL**, for example `` `order` ``. The functions
  of the entities do that for you.
- Your own SQL returns `BIGINT` and `COUNT(*)` as `bigint`, and `DECIMAL` as text. Fields
  of entities are always numbers.
- A foreign key always has an index, also with `index: false`.

As with the other databases, texts are compared exactly, `||` connects texts and dates are
stored in UTC.

## Development

The tests need a database, Docker starts one on port 3307:

```sh
cp .env.example .env
cp .env.example tests/.env
docker compose up -d --wait
npm test
```

`docker compose down -v` stops it and deletes its data.

## License

[BSD-3-Clause](LICENSE)
