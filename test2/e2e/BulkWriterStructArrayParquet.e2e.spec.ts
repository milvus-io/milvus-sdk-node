import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BulkWriter, DataType, FieldType, ImportState } from '../../milvus';
import { TestS3Client } from '../fixtures/s3';
import { expectSuccess, step, withCollection } from '../support/scenario';
import { waitFor } from '../support/wait';

const bucket = 'a-bucket';
const minio = new TestS3Client({
  endPoint: process.env.MINIO_ADDRESS || '127.0.0.1',
  port: 9000,
  useSSL: false,
  accessKey: 'minioadmin',
  secretKey: 'minioadmin',
});

describe('BulkWriter Parquet StructArray E2E', () => {
  it.each([true, false])(
    'preserves child nulls and element positions with parent nullable=%s',
    nullable =>
      withCollection(async (client, collection_name) => {
        const fields: FieldType[] = [
          { name: 'id', data_type: DataType.Int64, is_primary_key: true },
          { name: 'vector', data_type: DataType.FloatVector, dim: 4 },
          {
            name: 'items',
            data_type: DataType.Array,
            element_type: DataType.Struct,
            max_capacity: 4,
            nullable,
            fields: [
              { name: 'label', data_type: DataType.VarChar, max_length: 16 },
              { name: 'count', data_type: DataType.Int64, nullable: true },
              {
                name: 'embedding',
                data_type: DataType.FloatVector,
                dim: 4,
                nullable: true,
              },
              {
                name: 'codes',
                data_type: DataType.Array,
                element_type: DataType.Int64,
                max_capacity: 3,
                nullable: true,
                element_nullable: true,
              },
            ],
          },
        ];
        const vector = [1, 0, 0, 0];
        const items = [
          { label: 'missing' },
          {
            label: 'present',
            count: '9007199254740993',
            embedding: vector,
            codes: [BigInt('9007199254740995'), null, '-9007199254740997'],
          },
          { label: 'empty', count: null, embedding: null, codes: [] },
          { label: 'null', count: null, embedding: null, codes: null },
        ];
        const rows = [
          { id: 1, vector, items },
          { id: 2, vector, items: [] },
          { id: 3, vector, items: [{ label: 'all_missing' }] },
          ...(nullable
            ? [
                { id: 4, vector, items: null },
                { id: 5, vector },
              ]
            : []),
        ];

        await step('create and index the collection', async () => {
          expectSuccess(
            await client.createCollection({
              collection_name,
              consistency_level: 'Strong',
              fields,
            })
          );
          expectSuccess(
            await client.createIndex([
              {
                collection_name,
                field_name: 'vector',
                index_type: 'FLAT',
                metric_type: 'L2',
              },
              {
                collection_name,
                field_name: 'items[embedding]',
                index_type: 'HNSW',
                metric_type: 'COSINE',
              },
            ])
          );
        });

        await step('write and import Parquet via MinIO', async () => {
          const localPath = fs.mkdtempSync(
            path.join(os.tmpdir(), 'bw-struct-')
          );
          const remotePath = `test_bulkwriter_pq/${collection_name}/data.parquet`;
          try {
            const writer = new BulkWriter({
              schema: { fields },
              localPath,
              format: 'parquet',
            });
            for (const row of rows) await writer.append(row);
            const [[file]] = await writer.close();
            await minio.fPutObject(bucket, remotePath, file);
            const imported = await client.bulkInsert({
              collection_name,
              files: [remotePath],
            });
            expectSuccess(imported);
            expect(imported.tasks).toHaveLength(1);
            await waitFor(
              'Parquet import',
              async () => {
                const state = await client.getImportState({
                  task: imported.tasks[0],
                });
                expectSuccess(state);
                if (
                  state.state === ImportState.ImportFailed ||
                  state.state === ImportState.ImportFailedAndCleaned
                ) {
                  throw new Error(JSON.stringify(state.infos));
                }
                return state;
              },
              state => state.state === ImportState.ImportCompleted,
              { timeout: 60_000, interval: 1000 }
            );
          } finally {
            fs.rmSync(localPath, { recursive: true, force: true });
            await minio.removeObject(bucket, remotePath);
          }
        });

        await step(
          'query every imported parent and child position',
          async () => {
            expectSuccess(await client.loadCollectionSync({ collection_name }));
            const result = await client.query({
              collection_name,
              filter: 'id > 0',
              output_fields: ['id', 'items'],
            });
            expectSuccess(result);
            expect(
              Object.fromEntries(
                result.data.map(row => [String(row.id), row.items])
              )
            ).toEqual({
              '1': [
                { label: 'missing', count: null, embedding: null, codes: null },
                {
                  ...items[1],
                  codes: ['9007199254740995', null, '-9007199254740997'],
                },
                items[2],
                items[3],
              ],
              '2': [],
              '3': [
                {
                  label: 'all_missing',
                  count: null,
                  embedding: null,
                  codes: null,
                },
              ],
              ...(nullable ? { '4': null, '5': null } : {}),
            });
          }
        );

        await step(
          'search the vector child at its original position',
          async () => {
            const found = await client.search({
              collection_name,
              anns_field: 'items[embedding]',
              data: vector,
              filter: 'element_filter(items, $[label] == "present")',
              output_fields: ['id'],
              limit: 4,
            });
            expectSuccess(found);
            expect(
              found.results.map(hit => [String(hit.id), Number(hit.offset)])
            ).toEqual([['1', 1]]);
          }
        );
      }),
    120000
  );
});
