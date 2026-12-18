# File: `backend/src/app.module.ts`

## Purpose

The root NestJS application module wires all backend features together and initializes the MongoDB connection.

## Key Features

- **Global config** — loads environment variables through `ConfigModule`
- **Database bootstrap** — connects to MongoDB asynchronously via `MongooseModule.forRootAsync()` using `resolveDatabaseConfig(configService)`
- **Local dev database switch** — when `NODE_ENV === 'development'` and `USE_LOCAL_DATA=true`, connects to `DATABASE_URI_LOCAL` (defaulting to `mongodb://localhost:27017/sportSchedule`, with optional `DATABASE_NAME_LOCAL`, `DATABASE_USER_LOCAL`, `DATABASE_PASS_LOCAL` overrides falling back to `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASS`); when `USE_LOCAL_DATA` is absent or `false` (or outside development), connects to `DATABASE_URI`
- **Feature module registration** — imports the cron scheduler, team module and game module
- **Controller/provider registration** — exposes `AppController` and `AppService`

## Key Components

- `ConfigModule.forRoot({ isGlobal: true })`
- `resolveDatabaseConfig(configService)`
- `MongooseModule.forRootAsync({ imports: [ConfigModule], inject: [ConfigService], useFactory })`
- `CronModule`
- `TeamModule`
- `GameModule`

## Data Flow

1. The application starts and loads `.env` / environment variables through `ConfigModule`.
2. `resolveDatabaseConfig` checks `NODE_ENV === 'development'` and `USE_LOCAL_DATA` to pick either the local MongoDB configuration (`DATABASE_URI_LOCAL`) when `true`, or the default/online configuration (`DATABASE_URI`) when absent or `false`.
3. Outside `development`, `USE_LOCAL_DATA` is ignored so deployed environments always use `DATABASE_URI`.
4. NestJS registers the cron service and all business modules.
5. The app is ready to serve requests and background refresh jobs.
