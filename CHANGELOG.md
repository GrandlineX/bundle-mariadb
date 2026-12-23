# Changelog
All notable changes to this project will be documented in this file.

## [Unreleased]
### Changed
- The npm package no longer contains `CHANGELOG.md`, it is in the repository

## [4.0.0-alpha.1] - Unreleased
First version, with the functions of the other database bundles of version 4.
### Added
- `MariaCon`: connection to MariaDB for entities, queries, transactions and updates, see the changelog of `core`
- Settings `MARIADB_HOST`, `MARIADB_PORT`, `MARIADB_USER`, `MARIADB_PASSWORD`, `MARIADB_DATABASE` and `MARIADB_MAX_CON`
- `docker-compose.yml` with a database for the tests
