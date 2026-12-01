import { createClient } from '../support/client';
import { expectHttpSuccess, expectSuccess } from '../support/assertions';
import { waitFor } from '../support/wait';
import {
  BulkWriter,
  DataType,
  ErrorCode,
  FunctionType,
  HttpClient,
  IndexType,
  MetricType,
  MilvusClient,
  RefreshExternalCollectionState,
  sleep,
} from '../../milvus';
import { GENERATE_NAME, IP } from '../fixtures';
import { TestS3Client } from '../fixtures/s3';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.setTimeout(180000);

const milvusClient = createClient({
  address: IP,
  username: process.env.MILVUS_USERNAME || 'root',
  password: process.env.MILVUS_PASSWORD || 'Milvus',
  logLevel: 'info',
});

const DEFAULT_EXTERNAL_SOURCE = 's3://test-bucket/data/';
const DEFAULT_EXTERNAL_SPEC = JSON.stringify({
  format: 'parquet',
  extfs: {
    access_key_id: 'dummy',
    access_key_value: 'dummy',
    region: 'us-east-1',
    cloud_provider: 'aws',
  },
});

const MINIO_ADDRESS = process.env.MINIO_ADDRESS || '127.0.0.1';
const MINIO_BUCKET = process.env.EXTERNAL_COLLECTION_MINIO_BUCKET || 'a-bucket';
const MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'minioadmin';
const MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || 'minioadmin';
const MILVUS_MINIO_ADDRESS =
  process.env.EXTERNAL_COLLECTION_MINIO_ADDRESS || 'minio:9000';

const minioClient = new TestS3Client({
  endPoint: MINIO_ADDRESS,
  port: 9000,
  useSSL: false,
  accessKey: MINIO_ACCESS_KEY,
  secretKey: MINIO_SECRET_KEY,
});

const buildMinioExternalSpec = () =>
  JSON.stringify({
    format: 'parquet',
    extfs: {
      cloud_provider: 'minio',
      region: 'us-east-1',
      access_key_id: MINIO_ACCESS_KEY,
      access_key_value: MINIO_SECRET_KEY,
      use_ssl: 'false',
    },
  });

const waitForExternalRefresh = async (jobId: string) => {
  for (let attempt = 0; attempt < 120; attempt++) {
    const progress = await milvusClient.getRefreshExternalCollectionProgress({
      job_id: jobId,
    });
    expectSuccess(progress.status);

    if (
      progress.job_info.state ===
      RefreshExternalCollectionState.RefreshCompleted
    ) {
      return;
    }
    if (
      progress.job_info.state === RefreshExternalCollectionState.RefreshFailed
    ) {
      throw new Error(progress.job_info.reason || 'External refresh failed');
    }

    await sleep(1000);
  }

  throw new Error('External collection refresh timed out');
};

describe('External Collection API', () => {
  const collectionName = GENERATE_NAME();

  afterAll(async () => {
    await milvusClient.dropCollection({ collection_name: collectionName });
  });

  it('creates, describes, and refreshes an external collection with external field mappings', async () => {
    const create = await milvusClient.createCollection({
      collection_name: collectionName,
      external_source:
        process.env.EXTERNAL_COLLECTION_SOURCE || DEFAULT_EXTERNAL_SOURCE,
      external_spec:
        process.env.EXTERNAL_COLLECTION_SPEC || DEFAULT_EXTERNAL_SPEC,
      fields: [
        {
          name: 'product_id',
          data_type: DataType.Int64,
          external_field: 'id',
        },
        {
          name: 'name',
          data_type: DataType.VarChar,
          max_length: 256,
          external_field: 'name',
        },
        {
          name: 'vec',
          data_type: DataType.FloatVector,
          dim: 4,
          external_field: 'vector',
        },
      ],
    });

    expectSuccess(create);

    const describe = await milvusClient.describeCollection({
      collection_name: collectionName,
    });

    expect(describe.schema.external_source).toBe(
      process.env.EXTERNAL_COLLECTION_SOURCE || DEFAULT_EXTERNAL_SOURCE
    );
    expect(describe.schema.external_spec).toBeTruthy();
    const externalSpec = JSON.parse(describe.schema.external_spec!);
    expect(externalSpec.format).toBe('parquet');
    const virtualPk = describe.schema.fields.find(
      field => field.name === '__virtual_pk__'
    );
    const productId = describe.schema.fields.find(
      field => field.name === 'product_id'
    );
    const name = describe.schema.fields.find(field => field.name === 'name');
    const vector = describe.schema.fields.find(field => field.name === 'vec');

    expect(virtualPk?.is_primary_key).toBe(true);
    expect(virtualPk?.autoID).toBe(true);
    expect(productId?.external_field).toBe('id');
    expect(name?.external_field).toBe('name');
    expect(vector?.external_field).toBe('vector');

    const refresh = await milvusClient.refreshExternalCollection({
      collection_name: collectionName,
    });
    expectSuccess(refresh.status);
    expect(refresh.job_id).toBeTruthy();

    const progress = await milvusClient.getRefreshExternalCollectionProgress({
      job_id: refresh.job_id,
    });
    expectSuccess(progress.status);
    expect(progress.job_info.collection_name).toBe(collectionName);

    const jobs = await milvusClient.listRefreshExternalCollectionJobs({
      collection_name: collectionName,
    });
    expectSuccess(jobs.status);
    expect(Array.isArray(jobs.jobs)).toBe(true);
  });

  it.each(['gRPC', 'REST'])(
    'projects renamed Arrow Struct and List<Struct> parents via %s',
    async transport => {
      const collection_name = GENERATE_NAME('external_struct');
      const base = { collection_name };
      const http = new HttpClient({ endpoint: `http://${IP}` });
      const prefix = `node-sdk-external/${collection_name}`;
      const object = `${prefix}/records.parquet`;
      const source = `s3://${MILVUS_MINIO_ADDRESS}/${MINIO_BUCKET}/${prefix}/`;
      const spec = buildMinioExternalSpec();
      const parents = [
        ['profile', 'raw_profile'],
        ['events', 'raw_events'],
      ];
      if (!(await minioClient.bucketExists(MINIO_BUCKET))) {
        await minioClient.makeBucket(MINIO_BUCKET, 'us-east-1');
      }
      await minioClient.fPutObject(
        MINIO_BUCKET,
        object,
        path.join(__dirname, '../fixtures/files/external-struct.parquet')
      );
      try {
        if (transport === 'gRPC') {
          expectSuccess(
            await milvusClient.createCollection({
              ...base,
              external_source: source,
              external_spec: spec,
              fields: [
                {
                  name: 'row_num',
                  data_type: DataType.Int32,
                  external_field: 'row_num',
                },
                {
                  name: 'vec',
                  data_type: DataType.FloatVector,
                  dim: 2,
                  external_field: 'vec',
                },
                ...parents.map(([name, external_field]) => ({
                  name,
                  external_field,
                  data_type: DataType.Array,
                  element_type: DataType.Struct,
                  nullable: true,
                  max_capacity: 4,
                  fields: [{ name: 'score', data_type: DataType.Int32 }],
                })),
              ],
            })
          );
        } else {
          expectHttpSuccess(
            await http.createCollection({
              collectionName: collection_name,
              schema: {
                externalSource: source,
                externalSpec: spec,
                fields: [
                  {
                    fieldName: 'row_num',
                    dataType: 'Int32',
                    externalField: 'row_num',
                  },
                  {
                    fieldName: 'vec',
                    dataType: 'FloatVector',
                    externalField: 'vec',
                    elementTypeParams: { dim: 2 },
                  },
                ],
                structFields: parents.map(([fieldName, externalField]) => ({
                  fieldName,
                  externalField,
                  nullable: true,
                  typeParams: { max_capacity: 4 },
                  fields: [
                    {
                      fieldName: 'score',
                      dataType: 'Array',
                      elementDataType: 'Int32',
                    },
                  ],
                })),
              },
            })
          );
        }
        const described = await milvusClient.describeCollection({
          ...base,
          cache: false,
        });
        expectSuccess(described);
        const rest = await http.describeCollection({
          collectionName: collection_name,
        });
        expectHttpSuccess(rest);
        for (const [name, sourceName] of parents) {
          expect(
            described.schema.fields.find(f => f.name === name)
          ).toMatchObject({
            external_field: sourceName,
            fields: [{ external_field: sourceName + '[score]' }],
          });
          expect(
            rest.data.structFields?.find(f => f.name === name)
          ).toMatchObject({
            externalField: sourceName,
            fields: [{ name: 'score', externalField: sourceName + '[score]' }],
          });
        }
        const refresh = await milvusClient.refreshExternalCollection(base);
        expectSuccess(refresh);
        await waitForExternalRefresh(refresh.job_id);
        expectSuccess(
          await milvusClient.createIndex({
            ...base,
            field_name: 'vec',
            index_type: 'FLAT',
            metric_type: 'L2',
          })
        );
        expectSuccess(await milvusClient.loadCollectionSync(base));
        const result = await milvusClient.query({
          ...base,
          filter: 'row_num > 0',
          output_fields: ['row_num', 'profile', 'events'],
        });
        expectSuccess(result);
        const httpRows = await http.query({
          collectionName: collection_name,
          filter: 'row_num > 0',
          outputFields: ['row_num', 'profile', 'events'],
        });
        expectHttpSuccess(httpRows);
        for (const rows of [result.data, httpRows.data]) {
          const projected = rows.map(({ row_num, profile, events }) => ({
            row_num,
            profile,
            events,
          }));
          expect(projected.sort((a, b) => a.row_num - b.row_num)).toEqual([
            {
              row_num: 1,
              profile: [{ score: 10 }],
              events: [{ score: 22 }, { score: 21 }],
            },
            { row_num: 2, profile: null, events: [] },
            { row_num: 3, profile: [{ score: 30 }], events: null },
          ]);
        }
      } finally {
        await milvusClient.dropCollection(base);
        await minioClient.removeObject(MINIO_BUCKET, object);
      }
    }
  );

  it('adds a nullable vector field to an external collection', async () => {
    const schemaEvolutionCollection = GENERATE_NAME();
    const nullableVectorField = 'nullable_vec';

    try {
      const create = await milvusClient.createCollection({
        collection_name: schemaEvolutionCollection,
        external_source:
          process.env.EXTERNAL_COLLECTION_SOURCE || DEFAULT_EXTERNAL_SOURCE,
        external_spec:
          process.env.EXTERNAL_COLLECTION_SPEC || DEFAULT_EXTERNAL_SPEC,
        fields: [
          {
            name: 'product_id',
            data_type: DataType.Int64,
            external_field: 'id',
          },
          {
            name: 'vec',
            data_type: DataType.FloatVector,
            dim: 4,
            external_field: 'vector',
          },
        ],
      });
      expectSuccess(create);

      const add = await milvusClient.addCollectionField({
        collection_name: schemaEvolutionCollection,
        field: {
          name: nullableVectorField,
          data_type: DataType.FloatVector,
          dim: 4,
          nullable: true,
          external_field: 'nullable_vector',
        },
      });
      expect(add).toEqual(
        expect.objectContaining({ error_code: ErrorCode.SUCCESS })
      );

      const describeAfterAdd = await milvusClient.describeCollection({
        collection_name: schemaEvolutionCollection,
        cache: false,
      });
      const addedField = describeAfterAdd.schema.fields.find(
        field => field.name === nullableVectorField
      );
      expect(addedField).toBeDefined();
      expect(addedField?.data_type).toEqual('FloatVector');
      expect(Number(addedField?.dim)).toEqual(4);
      expect(addedField?.nullable).toEqual(true);
      expect(addedField?.external_field).toEqual('nullable_vector');
    } finally {
      await milvusClient.dropCollection({
        collection_name: schemaEvolutionCollection,
      });
    }
  });

  describe('Function and text search', () => {
    const functionCollection = GENERATE_NAME('external_function');
    const objectPrefix = `node-sdk-external/${functionCollection}`;
    const uploadedObjects: string[] = [];
    const sourceFields = [
      { name: 'id', data_type: DataType.Int64 },
      {
        name: 'text',
        data_type: DataType.VarChar,
        max_length: 512,
      },
      {
        name: 'sparse',
        data_type: DataType.SparseFloatVector,
        is_function_output: true,
      },
    ];
    const rows = [
      { id: 0, text: 'apple banana' },
      { id: 1, text: 'banana pear' },
      { id: 2, text: 'fresh apple pie' },
      { id: 3, text: 'orange fruit' },
      { id: 4, text: 'apple orchard' },
      { id: 5, text: 'distributed vector database' },
    ];

    beforeAll(async () => {
      if (!(await minioClient.bucketExists(MINIO_BUCKET))) {
        await minioClient.makeBucket(MINIO_BUCKET, 'us-east-1');
      }

      const localDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'external-function-')
      );
      try {
        const writer = new BulkWriter({
          schema: { fields: sourceFields },
          localPath: localDir,
          format: 'parquet',
        });
        for (const row of rows) {
          await writer.append(row);
        }

        const files = (await writer.close()).flat();
        for (const localFile of files) {
          const objectName = `${objectPrefix}/${path.basename(localFile)}`;
          await minioClient.fPutObject(MINIO_BUCKET, objectName, localFile);
          uploadedObjects.push(objectName);
        }
      } finally {
        fs.rmSync(localDir, { recursive: true, force: true });
      }

      const create = await milvusClient.createCollection({
        collection_name: functionCollection,
        external_source: `s3://${MILVUS_MINIO_ADDRESS}/${MINIO_BUCKET}/${objectPrefix}/`,
        external_spec: buildMinioExternalSpec(),
        fields: [
          {
            name: 'id',
            data_type: DataType.Int64,
            external_field: 'id',
          },
          {
            name: 'text',
            data_type: DataType.VarChar,
            max_length: 512,
            enable_analyzer: true,
            enable_match: true,
            analyzer_params: {
              tokenizer: 'standard',
              filter: ['lowercase'],
            },
            external_field: 'text',
          },
          {
            name: 'sparse',
            data_type: DataType.SparseFloatVector,
            is_function_output: true,
          },
        ],
        functions: [
          {
            name: 'bm25',
            type: FunctionType.BM25,
            input_field_names: ['text'],
            output_field_names: ['sparse'],
            params: {},
          },
        ],
      });
      expectSuccess(create);

      const refresh = await milvusClient.refreshExternalCollection({
        collection_name: functionCollection,
      });
      expectSuccess(refresh.status);
      await waitForExternalRefresh(refresh.job_id);

      const index = await milvusClient.createIndex({
        collection_name: functionCollection,
        field_name: 'sparse',
        index_type: IndexType.SPARSE_INVERTED_INDEX,
        metric_type: MetricType.BM25,
      });
      expectSuccess(index);

      const load = await milvusClient.loadCollectionSync({
        collection_name: functionCollection,
      });
      expectSuccess(load);
    });

    afterAll(async () => {
      await milvusClient.dropCollection({
        collection_name: functionCollection,
      });
      for (const objectName of uploadedObjects) {
        try {
          await minioClient.removeObject(MINIO_BUCKET, objectName);
        } catch {
          // best-effort cleanup
        }
      }
    });

    it('refreshes MinIO data over REST and round-trips the refresh job ID', async () => {
      const http = new HttpClient({
        endpoint: `http://${IP}`,
        username: process.env.MILVUS_USERNAME || 'root',
        password: process.env.MILVUS_PASSWORD || 'Milvus',
      });
      const refresh = await http.refreshExternalCollection({
        collectionName: functionCollection,
      });
      expectHttpSuccess(refresh);
      const { jobId } = refresh.data;
      const job = await waitFor(
        'REST external collection refresh',
        async () => {
          const result = await http.getRefreshExternalCollectionProgress({
            jobId,
          });
          expectHttpSuccess(result);
          return result.data;
        },
        result =>
          result.state === RefreshExternalCollectionState.RefreshCompleted ||
          result.state === RefreshExternalCollectionState.RefreshFailed,
        { timeout: 90_000, interval: 500 }
      );
      expect(job).toMatchObject({
        jobId,
        collectionName: functionCollection,
        state: RefreshExternalCollectionState.RefreshCompleted,
      });

      const jobs = await http.listRefreshExternalCollectionJobs({
        collectionName: functionCollection,
      });
      expectHttpSuccess(jobs);
      expect(jobs.data.records.map(record => record.jobId)).toContain(jobId);
      expectHttpSuccess(await http.listRefreshExternalCollectionJobs());
    });

    it('exposes the BM25 function in the external collection schema', async () => {
      const describe = await milvusClient.describeCollection({
        collection_name: functionCollection,
        cache: false,
      });
      const bm25 = describe.schema.functions.find(
        functionSchema => functionSchema.name === 'bm25'
      );
      const sparse = describe.schema.fields.find(
        field => field.name === 'sparse'
      );

      expect(bm25).toEqual(
        expect.objectContaining({
          type: 'BM25',
          input_field_names: ['text'],
          output_field_names: ['sparse'],
        })
      );
      expect(sparse?.is_function_output).toEqual(true);
    });

    it('runs full-text search on the external BM25 function output', async () => {
      const search = await milvusClient.search({
        collection_name: functionCollection,
        data: 'apple',
        anns_field: 'sparse',
        limit: 3,
        output_fields: ['id', 'text'],
      });

      expectSuccess(search.status);
      expect(search.results).toHaveLength(3);
      expect(
        search.results.every(result => result.text.includes('apple'))
      ).toEqual(true);
    });

    it('filters external text fields with TEXT_MATCH', async () => {
      const query = await milvusClient.query({
        collection_name: functionCollection,
        filter: "TEXT_MATCH(text, 'apple')",
        output_fields: ['id', 'text'],
        limit: 10,
      });

      expectSuccess(query.status);
      expect(
        query.data.map(row => Number(row.id)).sort((a, b) => a - b)
      ).toEqual([0, 2, 4]);
      expect(query.data.every(row => row.text.includes('apple'))).toEqual(true);
    });
  });
});
