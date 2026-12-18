import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule, type MongooseModuleOptions } from '@nestjs/mongoose';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { CronModule } from './cronJob/cronJob.module';
import { GameModule } from './games/games.module';
import { TeamModule } from './teams/teams.module';

const DEFAULT_LOCAL_DATABASE_URI = 'mongodb://localhost:27017/sportSchedule';
const DEFAULT_DATABASE_NAME = 'sportSchedule';

const parseBooleanEnv = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return false;
  return value.trim().toLowerCase() === 'true';
};

/**
 * Resolves Mongoose connection options from environment configuration.
 * `USE_LOCAL_DATA` is honored only when `NODE_ENV === 'development'`:
 * - `true`: connects to `DATABASE_URI_LOCAL` (defaulting to local MongoDB)
 * - absent / `false` (or outside development): connects to `DATABASE_URI`
 */
export const resolveDatabaseConfig = (
  configService: ConfigService,
): MongooseModuleOptions => {
  const nodeEnv = configService.get<string>('NODE_ENV')?.trim();
  const isLocalDev = nodeEnv === 'development';
  const useLocalData =
    isLocalDev && parseBooleanEnv(configService.get<string>('USE_LOCAL_DATA'));

  const dbName =
    (useLocalData
      ? configService.get<string>('DATABASE_NAME_LOCAL')?.trim()
      : undefined) ||
    configService.get<string>('DATABASE_NAME')?.trim() ||
    DEFAULT_DATABASE_NAME;

  const username =
    (useLocalData
      ? configService.get<string>('DATABASE_USER_LOCAL')?.trim()
      : undefined) ||
    configService.get<string>('DATABASE_USER')?.trim() ||
    '';

  const password =
    (useLocalData
      ? configService.get<string>('DATABASE_PASS_LOCAL')?.trim()
      : undefined) ||
    configService.get<string>('DATABASE_PASS')?.trim() ||
    '';

  const rawUri = useLocalData
    ? configService.get<string>('DATABASE_URI_LOCAL')?.trim() ||
      DEFAULT_LOCAL_DATABASE_URI
    : configService.get<string>('DATABASE_URI')?.trim() ||
      DEFAULT_LOCAL_DATABASE_URI;

  const uri = rawUri.replace(/<db_user>:<db_password>@/g, '');

  console.info(
    `[Database] Connecting to ${useLocalData ? 'local (USE_LOCAL_DATA=true)' : 'default (DATABASE_URI)'} MongoDB (${dbName}).`,
  );

  return {
    uri,
    dbName,
    useBigInt64: true,
    ...(username || password ? { auth: { username, password } } : {}),
  };
};

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true, // Makes the config available everywhere without re-importing ConfigModule
    }),
    CronModule,
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        resolveDatabaseConfig(configService),
    }),
    TeamModule,
    GameModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
