import 'dotenv/config';
import { DataSource } from 'typeorm';
import { databaseEntities } from './database/entities';

export const AppDataSource = new DataSource({
  type: 'postgres',

  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),

  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,

  entities: databaseEntities,

  migrations: [__dirname + '/migrations/*{.ts,.js}'],

  synchronize: false,
  installExtensions: false,
});
