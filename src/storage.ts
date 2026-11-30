import { Client } from 'minio';

const useSSL = process.env.MINIO_USE_SSL !== 'false'; // defaults to true, override for local dev

export const minioClient = new Client({
  endPoint: process.env.MINIO_ENDPOINT || 'localhost',
  port: Number(process.env.MINIO_PORT) || 9000,
  useSSL,
  accessKey: process.env.MINIO_ACCESS_KEY  || 'minioadmin',
  secretKey: process.env.MINIO_SECRET_KEY || 'minioadmin',
});

export const BUCKET = process.env.MINIO_BUCKET || 'gitcreative-snapshots';

// ensures the bucket exists on startup - creates one if missing
export async function ensureBucket() {
  if (process.env.NODE_ENV === 'production') return;  // no need to creat bucket locally, is created in prod via R2

  const exists = await minioClient.bucketExists(BUCKET);
  if (!exists) {
    await minioClient.makeBucket(BUCKET);
    console.log(`Created MinIO bucket: ${BUCKET}`);
  }
}

// uploads a binary buffer as an object and returns its key
export async function uploadSnapshot(
  projectId: string,
  commitId: string,
  data: Buffer
): Promise<string> {
  const key = `snapshots/${projectId}/${commitId}.gitcreative`;

  await minioClient.putObject(BUCKET, key, data, data.length, { 'Content-Type': 'application/octet-stream', });

  return key;
}

// downloads a snapshot by its key and returns a buffer
export async function downloadSnapshot(key: string): Promise<Buffer> {
  const stream = await minioClient.getObject(BUCKET, key);

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];

    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

export async function uploadSnapshotToKey(key: string, data: Buffer): Promise<string> {
  await minioClient.putObject(BUCKET, key, data, data.length, {
    'Content-Type': 'application/octet-stream',
  });

  return key;
}

/* 
DELETE all objects from 1 project (commits, quicksaves and the projects itself)

INPUT: string (project id)
OUTPUT: boolean (true/false)

R&R
- Removes every obj under the projects prefix
  - Key layout: gitcreative-snapshots/snapshots/projectID/...
  - bucket: gitcreative-snapshots/
  - prefix: snapshots/projectID/
- if the prefix doesn't exist or doesn't contain a commit, nothing happens
- On failure, return false, else true.

MM: 
Given a projectID, get a list of all objects it contains.


*/


export function deleteAllObjectsFromProject(projectId: string): Promise<void> {
  const PREFIX = `snapshots/${projectId}/`;

  return new Promise((resolve, reject) => {
    const objectsList: string[] = [];
    const stream = minioClient.listObjects(BUCKET, PREFIX, true); 

    stream.on('data', (obj) => {
      if (obj.name) objectsList.push(obj.name);
    });
    stream.on('end', async () => {
      if (objectsList.length === 0) {
        resolve();
      } else {
        try {
          const responseList = await minioClient.removeObjects(BUCKET, objectsList);
          const errorList = responseList.filter(val => val?.Error);

          if (errorList.length > 0) {
            const firstErr = errorList[0]!.Error;
            reject(new Error(`${errorList.length} errors upon deletion. \nFirst error: Key = ${firstErr?.Key}, Message = "${firstErr?.Message}"`));
          } else {
            resolve();
          }
        } catch (err) {
          reject(err);
        }
      }
    });
    stream.on('error', reject);
  });
}

// deleteAllObjectsFromProject('505446b9-3cc4-4117-a196-2dcf102d5ea0').then(result => console.log('resolved')).catch(err => console.log('rejected'));
// deleteAllObjectsFromProject('0ff4df86-1475-4543-87d3-39a6d53a02c0').then(result => console.log('resolved')).catch(err => console.log('rejected'));
// deleteAllObjectsFromProject('c5765928-7abb-427b-9397-036c9d3075cd');