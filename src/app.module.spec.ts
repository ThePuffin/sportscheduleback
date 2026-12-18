import { ConfigService } from '@nestjs/config';
import { resolveDatabaseConfig } from './app.module';

const createConfigService = (values: Record<string, string | undefined>) =>
  ({
    get: (key: string) => values[key],
  }) as unknown as ConfigService;

describe('resolveDatabaseConfig', () => {
  beforeEach(() => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('connects to DATABASE_URI (online) when USE_LOCAL_DATA is absent in development', () => {
    const config = createConfigService({
      NODE_ENV: 'development',
      DATABASE_URI:
        'mongodb+srv://<db_user>:<db_password>@sportschedule.bpwwz.mongodb.net/?retryWrites=true&w=majority',
      DATABASE_URI_LOCAL: 'mongodb://localhost:27017/sportSchedule',
      DATABASE_NAME: 'sportSchedule',
      DATABASE_USER: 'onlineUser',
      DATABASE_PASS: 'onlinePass',
    });

    const options = resolveDatabaseConfig(config);

    expect(options).toEqual({
      uri: 'mongodb+srv://sportschedule.bpwwz.mongodb.net/?retryWrites=true&w=majority',
      dbName: 'sportSchedule',
      useBigInt64: true,
      auth: { username: 'onlineUser', password: 'onlinePass' },
    });
  });

  it('connects to DATABASE_URI (online) when USE_LOCAL_DATA is false in development', () => {
    const config = createConfigService({
      NODE_ENV: 'development',
      USE_LOCAL_DATA: 'false',
      DATABASE_URI: 'mongodb+srv://cluster.example.mongodb.net/',
      DATABASE_URI_LOCAL: 'mongodb://localhost:27017/sportSchedule',
      DATABASE_NAME: 'sportSchedule',
      DATABASE_USER: 'onlineUser',
      DATABASE_PASS: 'onlinePass',
    });

    const options = resolveDatabaseConfig(config);

    expect(options).toEqual({
      uri: 'mongodb+srv://cluster.example.mongodb.net/',
      dbName: 'sportSchedule',
      useBigInt64: true,
      auth: { username: 'onlineUser', password: 'onlinePass' },
    });
  });

  it('connects to DATABASE_URI_LOCAL when USE_LOCAL_DATA is true in development', () => {
    const config = createConfigService({
      NODE_ENV: 'development',
      USE_LOCAL_DATA: 'true',
      DATABASE_URI: 'mongodb+srv://cluster.example.mongodb.net/',
      DATABASE_URI_LOCAL: 'mongodb://localhost:27017/sportSchedule',
      DATABASE_NAME: 'sportSchedule',
      DATABASE_USER: 'localUser',
      DATABASE_PASS: 'localPass',
    });

    const options = resolveDatabaseConfig(config);

    expect(options).toEqual({
      uri: 'mongodb://localhost:27017/sportSchedule',
      dbName: 'sportSchedule',
      useBigInt64: true,
      auth: { username: 'localUser', password: 'localPass' },
    });
  });

  it('prefers *_LOCAL overrides and falls back to default localhost URI when USE_LOCAL_DATA is true', () => {
    const config = createConfigService({
      NODE_ENV: 'development',
      USE_LOCAL_DATA: 'true',
      DATABASE_URI: 'mongodb+srv://cluster.example.mongodb.net/',
      DATABASE_NAME: 'onlineDb',
      DATABASE_NAME_LOCAL: 'localDb',
      DATABASE_USER: 'onlineUser',
      DATABASE_USER_LOCAL: 'localUser',
      DATABASE_PASS: 'onlinePass',
      DATABASE_PASS_LOCAL: 'localPass',
    });

    const options = resolveDatabaseConfig(config);

    expect(options).toEqual({
      uri: 'mongodb://localhost:27017/sportSchedule',
      dbName: 'localDb',
      useBigInt64: true,
      auth: { username: 'localUser', password: 'localPass' },
    });
  });

  it('ignores USE_LOCAL_DATA outside development and keeps DATABASE_URI', () => {
    const config = createConfigService({
      NODE_ENV: 'production',
      USE_LOCAL_DATA: 'true',
      DATABASE_URI: 'mongodb+srv://prod.example.mongodb.net/sportSchedule',
      DATABASE_URI_LOCAL: 'mongodb://localhost:27017/sportSchedule',
      DATABASE_NAME: 'sportSchedule',
      DATABASE_USER: '',
      DATABASE_PASS: '',
    });

    const options = resolveDatabaseConfig(config);

    expect(options).toEqual({
      uri: 'mongodb+srv://prod.example.mongodb.net/sportSchedule',
      dbName: 'sportSchedule',
      useBigInt64: true,
    });
  });
});
