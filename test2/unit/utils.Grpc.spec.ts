import path from 'path';
import {
  InterceptingCall,
  Metadata,
  status as grpcStatus,
} from '@grpc/grpc-js';
import {
  getGRPCService,
  getMetaInterceptor,
  getRequestMetadataInterceptor,
  getRetryInterceptor,
  logger,
  LOADER_OPTIONS,
} from '../../milvus';
// mock
jest.mock('@grpc/grpc-js', () => {
  const actual = jest.requireActual(`@grpc/grpc-js`);

  return {
    InterceptingCall: jest.fn(),
    Metadata: actual.Metadata,
    loadPackageDefinition: actual.loadPackageDefinition,
    ServiceClientConstructor: actual.ServiceClientConstructor,
    GrpcObject: actual.GrpcObject,
    status: actual.status,
  };
});

describe(`utils/grpc`, () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const createRetryCall = (
    methodName: string,
    message: any = {},
    maxRetries = 3
  ) => {
    let retryListener: any;
    const nextCall = jest.fn(() => ({
      start: jest.fn(),
      sendMessage: jest.fn(),
    }));
    const startNext = jest.fn((_metadata: Metadata, listener: any) => {
      retryListener = listener;
    });

    (InterceptingCall as any).mockImplementationOnce(
      (call: any, requester: any) => ({
        call,
        start: requester.start,
        sendMessage: requester.sendMessage,
      })
    );

    const interceptor = getRetryInterceptor({
      maxRetries,
      retryDelay: 0,
      clientId: 'test-client',
    });
    const interceptedCall = interceptor(
      {
        method_definition: {
          path: `/milvus.proto.milvus.MilvusService/${methodName}`,
        },
        deadline: new Date(Date.now() + 1000),
      },
      nextCall
    ) as any;

    interceptedCall.start(new Metadata(), jest.fn(), startNext);
    interceptedCall.sendMessage(message, jest.fn());

    return { nextCall, retryListener };
  };

  it('skips serialization of requests, retries and responses until debug is enabled', () => {
    jest.useFakeTimers();
    const enabled = jest.spyOn(logger, 'isDebugEnabled').mockReturnValue(false);
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => logger);
    const toJSON = jest.fn(() => 'payload');
    try {
      const { retryListener } = createRetryCall('Search', { toJSON }, 1);
      retryListener.onReceiveMessage({ toJSON }, jest.fn());
      retryListener.onReceiveStatus(
        { code: grpcStatus.UNAVAILABLE, details: 'retry', toJSON },
        jest.fn()
      );
      jest.runOnlyPendingTimers();
      retryListener.onReceiveStatus(
        { code: grpcStatus.OK, details: '' },
        jest.fn()
      );
      expect(toJSON).not.toHaveBeenCalled();
      enabled.mockReturnValue(true);
      const { retryListener: listener } = createRetryCall('Search', { toJSON });
      listener.onReceiveMessage({ toJSON }, jest.fn());
      listener.onReceiveStatus({ code: grpcStatus.OK, details: '' }, jest.fn());
      expect(toJSON).toHaveBeenCalledTimes(2);
      expect(debug).toHaveBeenCalledWith(expect.stringContaining('payload'));
    } finally {
      enabled.mockRestore();
      debug.mockRestore();
      jest.useRealTimers();
    }
  });

  it.each([
    grpcStatus.UNAVAILABLE,
    grpcStatus.UNIMPLEMENTED,
    grpcStatus.INTERNAL,
  ])(
    'propagates conditional upsert transport status %i without replay',
    code => {
      const { nextCall, retryListener } = createRetryCall('Upsert', {
        write_condition: { field: 'revision', op: 'GT' },
      });
      const status = { code, details: 'call failed', metadata: new Metadata() };
      const done = jest.fn();
      retryListener.onReceiveStatus(status, done);
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ code }));
      expect(nextCall).toHaveBeenCalledTimes(1);
    }
  );

  it('retains the ordinary upsert transport retry', () => {
    jest.useFakeTimers();
    try {
      const request = { collection_name: 'books' };
      const { nextCall, retryListener } = createRetryCall('Upsert', request, 1);
      retryListener.onReceiveStatus(
        {
          code: grpcStatus.UNAVAILABLE,
          details: 'unavailable',
          metadata: new Metadata(),
        },
        jest.fn()
      );
      jest.runOnlyPendingTimers();
      expect(nextCall.mock.results[1].value.sendMessage).toHaveBeenCalledWith(
        request
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    'CreateCredential',
    'UpdateCredential',
    'BackupRBAC',
    'RestoreRBAC',
  ])('should omit %s payloads from initial and retry logs', methodName => {
    jest.useFakeTimers();
    const enabled = jest.spyOn(logger, 'isDebugEnabled').mockReturnValue(true);
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => logger);
    try {
      const request = {
        username: 'security-test-user',
        password: 'encoded-password-sentinel',
        oldPassword: 'encoded-old-password-sentinel',
        newPassword: 'encoded-new-password-sentinel',
        RBAC_meta: { users: [{ password: 'rbac-password-sentinel' }] },
      };
      const response = {
        error_code: 'Success',
        RBAC_meta: { users: [{ password: 'response-password-sentinel' }] },
      };
      const { nextCall, retryListener } = createRetryCall(
        methodName,
        request,
        1
      );
      const messageNext = jest.fn();
      const statusNext = jest.fn();
      retryListener.onReceiveMessage(response, messageNext);
      retryListener.onReceiveStatus(
        {
          code: grpcStatus.UNAVAILABLE,
          details: 'retry-status-sentinel',
          metadata: new Metadata(),
        },
        statusNext
      );
      jest.runOnlyPendingTimers();
      retryListener.onReceiveStatus(
        {
          code: grpcStatus.UNAVAILABLE,
          details: 'final-status-sentinel',
          metadata: new Metadata(),
        },
        statusNext
      );

      const logs = debug.mock.calls.map(([message]) => message).join('\n');
      expect(logs).toContain(methodName);
      expect(logs).toContain('[REDACTED]');
      expect(logs).not.toContain('sentinel');
      expect(logs).not.toContain('security-test-user');
      expect(nextCall).toHaveBeenCalledTimes(2);
      expect(nextCall.mock.results[1].value.sendMessage).toHaveBeenCalledWith(
        request
      );
      expect(messageNext).toHaveBeenCalledWith(response);
    } finally {
      enabled.mockRestore();
      debug.mockRestore();
      jest.useRealTimers();
    }
  });

  it(`should return a service client constructor`, () => {
    const protoPath = path.resolve(__dirname, '../../proto/proto/milvus.proto');
    const proto = {
      protoPath,
      serviceName: `milvus.proto.milvus.MilvusService`,
    };
    const service = getGRPCService(proto, LOADER_OPTIONS);
    expect(service).toBeDefined();
  });

  it(`should throw an error if the service object is invalid`, () => {
    const protoPath = path.resolve(__dirname, '../../proto/proto/milvus.proto');
    const proto = {
      protoPath,
      serviceName: `milvus.proto.milvus.MilvusService2`,
    };
    expect(() => getGRPCService(proto, LOADER_OPTIONS)).toThrowError();
  });

  it('should add an authorization header to the metadata of a gRPC call', () => {
    const username = 'testuser';
    const password = 'testpassword';
    const metadata = {
      add: jest.fn(),
    };
    const mockListener = jest.fn();
    const listener = jest.fn();
    const next = jest.fn();
    const nextCall = jest.fn(() => ({
      start: (metadata: any, listener: any, next: any) => {
        next(metadata, listener);
      },
    }));
    (InterceptingCall as any).mockImplementationOnce(
      (call: any, options: any) => {
        return {
          call,
          options,
          start: options.start,
        };
      }
    );

    const interceptor = getMetaInterceptor(mockListener, [
      { username, password },
    ]);
    const interceptedCall = interceptor({}, nextCall);

    (interceptedCall.start as any)(metadata, listener, next);

    expect(metadata.add).toHaveBeenCalledWith('username', 'testuser');
    expect(metadata.add).toHaveBeenCalledWith('password', 'testpassword');
    expect(mockListener).toHaveBeenCalledTimes(1);
    expect(mockListener).toHaveBeenCalledWith(metadata);
  });

  it('should add client-request-unixmsec to metadata', () => {
    const metadata = new Metadata();
    const listener = jest.fn();
    const next = jest.fn();
    const nextCall = jest.fn(() => ({
      start: (metadata: any, listener: any, next: any) => {
        next(metadata, listener);
      },
    }));
    (InterceptingCall as any).mockImplementationOnce(
      (call: any, options: any) => {
        return {
          call,
          options,
          start: options.start,
        };
      }
    );

    const interceptor = getRequestMetadataInterceptor();
    const interceptedCall = interceptor({}, nextCall);

    (interceptedCall.start as any)(metadata, listener, next);

    // Should have added client-request-unixmsec
    const unixmsecValues = metadata.get('client-request-unixmsec');
    expect(unixmsecValues.length).toBeGreaterThan(0);
    expect(typeof unixmsecValues[0]).toBe('string');
    // Should be a valid timestamp (numeric string)
    expect(Number(unixmsecValues[0])).toBeGreaterThan(0);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('should preserve client-request-id if provided in metadata', () => {
    const metadata = new Metadata();
    metadata.add('client-request-id', 'test-trace-id-123');
    const listener = jest.fn();
    const next = jest.fn();
    const nextCall = jest.fn(() => ({
      start: (metadata: any, listener: any, next: any) => {
        next(metadata, listener);
      },
    }));
    (InterceptingCall as any).mockImplementationOnce(
      (call: any, options: any) => {
        return {
          call,
          options,
          start: options.start,
        };
      }
    );

    const interceptor = getRequestMetadataInterceptor();
    const interceptedCall = interceptor({}, nextCall);

    (interceptedCall.start as any)(metadata, listener, next);

    // Should preserve client-request-id
    const requestIdValues = metadata.get('client-request-id');
    expect(requestIdValues.length).toBeGreaterThan(0);
    expect(requestIdValues[0]).toBe('test-trace-id-123');
    // Should also have added client-request-unixmsec
    const unixmsecValues = metadata.get('client-request-unixmsec');
    expect(unixmsecValues.length).toBeGreaterThan(0);
  });

  it.each(['Connect', 'CreateSnapshot'])(
    'should retain the existing UNIMPLEMENTED compatibility for %s',
    methodName => {
      const { nextCall, retryListener } = createRetryCall(methodName);
      const messageNext = jest.fn();
      const statusNext = jest.fn();

      retryListener.onReceiveMessage(
        { reason: `${methodName} is not implemented` },
        messageNext
      );
      retryListener.onReceiveStatus(
        {
          code: grpcStatus.UNIMPLEMENTED,
          details: `${methodName} is not implemented`,
          metadata: new Metadata(),
        },
        statusNext
      );

      expect(messageNext).toHaveBeenCalledWith({});
      expect(statusNext).toHaveBeenCalledWith(
        expect.objectContaining({ code: grpcStatus.OK })
      );
      expect(nextCall).toHaveBeenCalledTimes(1);
    }
  );

  it('should propagate UNIMPLEMENTED from AlterCollectionSchema without retrying', () => {
    const { nextCall, retryListener } = createRetryCall(
      'AlterCollectionSchema'
    );
    const messageNext = jest.fn();
    const statusNext = jest.fn();

    retryListener.onReceiveStatus(
      {
        code: grpcStatus.UNIMPLEMENTED,
        details: 'AlterCollectionSchema is not implemented',
        metadata: new Metadata(),
      },
      statusNext
    );

    expect(statusNext).toHaveBeenCalledWith(
      expect.objectContaining({ code: grpcStatus.UNIMPLEMENTED })
    );
    expect(nextCall).toHaveBeenCalledTimes(1);
    expect(messageNext).not.toHaveBeenCalled();
  });
});
