import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { DataSource, type DataSourceOptions } from 'typeorm';
import type { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver';
import { databaseEntities } from './database/entities';

// Extraer la factory real evita importar AppModule y ejecutar ConfigModule.forRoot().
function connectionOptions(): DataSourceOptions {
  const source = ts.createSourceFile(
    'app.module.ts',
    readFileSync(join(__dirname, 'app.module.ts'), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const factories: ts.ArrowFunction[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === 'TypeOrmModule.forRootAsync'
    ) {
      const options = node.arguments[0];
      if (options && ts.isObjectLiteralExpression(options)) {
        for (const property of options.properties) {
          if (
            ts.isPropertyAssignment(property) &&
            property.name.getText(source) === 'useFactory' &&
            ts.isArrowFunction(property.initializer)
          ) {
            factories.push(property.initializer);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(factories).toHaveLength(1);
  const javascript = ts.transpileModule(
    `const factory = ${factories[0].getText(source)}; factory;`,
    { compilerOptions: { target: ts.ScriptTarget.ES2023 } },
  ).outputText;
  const factory = runInNewContext(javascript, {
    databaseEntities,
  }) as (config: {
    get: (key: string) => string | undefined;
  }) => DataSourceOptions;
  const values: Record<string, string> = {
    DB_HOST: 'localhost',
    DB_PORT: '5432',
    DB_USERNAME: 'offline_only',
    DB_PASSWORD: 'offline_only',
    DB_DATABASE: 'offline_only',
  };
  return factory({ get: (key) => values[key] });
}

describe('AppModule database startup configuration without PostgreSQL', () => {
  afterEach(() => jest.restoreAllMocks());

  it('disables automatic schema changes in the actual connection factory', () => {
    const options = connectionOptions();
    expect(options.type).toBe('postgres');
    expect(options.entities).toBe(databaseEntities);
    expect(options.synchronize).toBe(false);
    expect(options.migrationsRun ?? false).toBe(false);
    expect(options.dropSchema ?? false).toBe(false);
    expect(options).toHaveProperty('installExtensions', false);
  });

  it('does not install extensions, synchronize, drop or migrate during TypeORM initialization', async () => {
    const source = new DataSource(connectionOptions());
    const driver = source.driver as PostgresDriver;
    driver.version = '18.3';
    const query = jest.fn(() => {
      throw new Error('Unexpected offline SQL');
    });
    const release = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(driver, 'connect').mockResolvedValue(undefined);
    jest.spyOn(driver, 'disconnect').mockResolvedValue(undefined);
    jest
      .spyOn(driver, 'obtainMasterConnection')
      .mockResolvedValue([{ query }, release]);
    const synchronize = jest
      .spyOn(source, 'synchronize')
      .mockResolvedValue(undefined);
    const migrate = jest.spyOn(source, 'runMigrations').mockResolvedValue([]);
    const drop = jest
      .spyOn(source, 'dropDatabase')
      .mockResolvedValue(undefined);
    try {
      await source.initialize();
      expect(source.entityMetadatas).toHaveLength(12);
      expect(
        source.entityMetadatas.some((entity) => entity.exclusions.length > 0),
      ).toBe(true);
      expect(query).not.toHaveBeenCalled();
      expect(synchronize).not.toHaveBeenCalled();
      expect(migrate).not.toHaveBeenCalled();
      expect(drop).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      if (source.isInitialized) await source.destroy();
    }
  });
});
