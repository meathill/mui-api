/**
 * 测试用的 D1 替身：用 node:sqlite（真实 SQLite）实现 drizzle-orm/d1 和手写 SQL 用到的那部分
 * D1Database 接口，并可直接执行仓库里的真实 migration。
 * 这样原子 claim、唯一索引、重复投递这类依赖真实 SQL 语义的逻辑能被如实验证，而不是只断言 mock 调用。
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

type Row = Record<string, unknown>;

interface D1Meta {
  changes: number;
  last_row_id: number;
}

function toInputValue(value: unknown): SQLInputValue {
  if (value === undefined) {
    return null;
  }
  return value as SQLInputValue;
}

class SqliteD1Statement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]): SqliteD1Statement {
    return new SqliteD1Statement(this.db, this.sql, params);
  }

  private values(): SQLInputValue[] {
    return this.params.map(toInputValue);
  }

  async run() {
    const result = this.db.prepare(this.sql).run(...this.values());
    const meta: D1Meta = {
      changes: Number(result.changes),
      last_row_id: Number(result.lastInsertRowid),
    };
    return { meta, results: [], success: true };
  }

  async all() {
    const results = this.db.prepare(this.sql).all(...this.values()) as Row[];
    return { meta: { changes: 0, last_row_id: 0 }, results, success: true };
  }

  async first(column?: string) {
    const row = this.db.prepare(this.sql).get(...this.values()) as Row | undefined;
    if (!row) {
      return null;
    }
    return column ? (row[column] ?? null) : row;
  }

  async raw() {
    const statement = this.db.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.values()) as unknown as unknown[][];
  }
}

export interface SqliteD1 {
  /** 供 vi.mock 的 getCloudflareContext 返回的 env.DB，以及 drizzle(d1) 使用 */
  d1: D1Database;
  /** 直接访问底层 SQLite，便于测试里造数据 / 断言 */
  raw: DatabaseSync;
}

/** 创建内存数据库并依次执行给定的 migration 文件（绝对路径）。 */
export function createSqliteD1(migrationFiles: string[]): SqliteD1 {
  const raw = new DatabaseSync(':memory:');
  for (const file of migrationFiles) {
    raw.exec(readFileSync(file, 'utf8'));
  }

  const d1 = {
    async batch(statements: SqliteD1Statement[]) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
    prepare(sql: string) {
      return new SqliteD1Statement(raw, sql);
    },
  } as unknown as D1Database;

  return { d1, raw };
}
