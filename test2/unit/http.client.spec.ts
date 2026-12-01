import { default as nodeFetch } from 'node-fetch';
import {
  HttpClient,
  DEFAULT_DB,
  DEFAULT_HTTP_TIMEOUT,
  DEFAULT_HTTP_ENDPOINT_VERSION,
} from '../../milvus';

describe(`HTTP Client test`, () => {
  const baseURL = 'http://192.168.0.1:19530';
  const username = 'user';
  const password = 'pass';
  const token = 'token';
  const database = 'db';
  const timeout = 5000;

  it.each([
    ['insert', { writeCondition: { field: 'revision', op: 'gt' } }],
    ['insert', { write_condition: { field: 'revision', op: 'gt' } }],
    ['upsert', { write_condition: { field: 'revision', op: 'gt' } }],
    ['upsert', { writeCondition: null }],
    [
      'upsert',
      { writeCondition: { field: 'revision', op: 'gt', on_missing: 'skip' } },
    ],
    ['upsert', { writeCondition: { field: '', op: 'gt' } }],
    ['upsert', { writeCondition: { field: 'revision', op: 'eq' } }],
    [
      'upsert',
      { writeCondition: { field: 'revision', op: 'gt', onMissing: null } },
    ],
  ] as const)(
    'rejects invalid REST %s condition %j before sending',
    async (method, guard) => {
      const client = new HttpClient({ baseURL });
      const post = jest.spyOn(client, 'POST');
      await expect(
        client[method]({
          collectionName: 'books',
          data: [{ id: 1 }],
          ...guard,
        } as any)
      ).rejects.toThrow(/writeCondition/);
      expect(post).not.toHaveBeenCalled();
    }
  );

  it('passes the REST write condition and original successful indexes through', async () => {
    const client = new HttpClient({ baseURL });
    const response = {
      code: 0,
      data: { upsertCount: 1, upsertIds: [2], succIndex: [1] },
    };
    const post = jest.spyOn(client, 'POST').mockResolvedValue(response);
    const request = {
      collectionName: 'books',
      data: [
        { id: 1, revision: 3 },
        { id: 2, revision: 4 },
      ],
      writeCondition: { field: 'revision', op: 'gt', onMissing: 'skip' },
    } as const;
    const result = await client.upsert({ ...request, data: [...request.data] });
    expect(post).toHaveBeenCalledWith(
      '/vectordb/entities/upsert',
      request,
      undefined
    );
    expect(result).toEqual(response);
  });

  it('should return the correct baseURL', () => {
    // Mock configuration object
    const config = {
      baseURL,
    };

    // Create an instance of HttpBaseClient with the mock configuration
    const client = new HttpClient(config);
    expect(client.baseURL).toBe(baseURL);
  });

  it('should return the correct baseURL if only provide endpoint', () => {
    // Mock configuration object
    const config = {
      endpoint: baseURL,
    };

    // Create an instance of HttpBaseClient with the mock configuration
    const client = new HttpClient(config);
    expect(client.baseURL).toBe(
      `${config.endpoint}/${DEFAULT_HTTP_ENDPOINT_VERSION}`
    );
  });

  it.each(['array', 'base64'] as const)(
    'requests %s float vector output',
    floatVectorEncoding => {
      const client = new HttpClient({ baseURL, floatVectorEncoding });
      expect(client.headers['Accept-Type-Float-Vector-Encoding']).toBe(
        floatVectorEncoding
      );
    }
  );

  it('omits the encoding header when explicitly unset', () => {
    const client = new HttpClient({ baseURL, floatVectorEncoding: undefined });
    expect(client.headers).not.toHaveProperty(
      'Accept-Type-Float-Vector-Encoding'
    );
  });

  it.each([null, '', 'BASE64'])(
    'rejects invalid encoding %p before sending',
    value => {
      const client = new HttpClient({
        baseURL,
        floatVectorEncoding: value as 'base64',
      });
      expect(() => client.headers).toThrow(
        "floatVectorEncoding must be 'array' or 'base64'"
      );
    }
  );

  it('should return the correct authorization header', () => {
    // Mock configuration object
    const config = {
      baseURL,
      username,
      password,
      acceptInt64: true,
    };

    // Create an instance of HttpBaseClient with the mock configuration
    const client = new HttpClient(config);
    const expectedAuthorization = `Bearer ${config.username}:${config.password}`;
    expect(client.authorization).toBe(expectedAuthorization);
    expect(client.headers).toEqual({
      Authorization: expectedAuthorization,
      Accept: 'application/json',
      ContentType: 'application/json',
      'Accept-Type-Allow-Int64': 'true',
    });

    const config2 = {
      baseURL,
      token,
    };

    const client2 = new HttpClient(config2);
    const expectedAuthorization2 = `Bearer ${config2.token}`;
    expect(client2.authorization).toBe(expectedAuthorization2);
  });

  it('should return the correct database', () => {
    // Mock configuration object
    const config = {
      baseURL,
    };

    // Create an instance of HttpBaseClient with the mock configuration
    const client = new HttpClient(config);
    expect(client.database).toBe(DEFAULT_DB);
    // Mock configuration object
    const config2 = {
      baseURL,
      database,
    };

    // Create an instance of HttpBaseClient with the mock configuration
    const client2 = new HttpClient(config2);
    expect(client2.database).toBe(database);
  });

  it('should return the correct timeout', () => {
    // Mock configuration object
    const config = {
      baseURL,
    };

    // Create an instance of HttpBaseClient with the mock configuration
    const client = new HttpClient(config);
    expect(client.timeout).toBe(DEFAULT_HTTP_TIMEOUT);
    // Mock configuration object
    const config2 = {
      baseURL,
      timeout,
    };

    // Create an instance of HttpBaseClient with the mock configuration
    const client2 = new HttpClient(config2);
    expect(client2.timeout).toBe(timeout);
  });

  it('should using the correct fetch', () => {
    const config = {
      baseURL,
      fetch: nodeFetch,
    };
    const client = new HttpClient(config);
    expect(client.fetch).toEqual(nodeFetch);

    const config2 = {
      baseURL,
    };
    const client2 = new HttpClient(config2);
    expect(client2.fetch).toEqual(fetch);
  });
});
