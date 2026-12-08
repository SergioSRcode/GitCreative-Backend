import request from 'supertest';
import type { Express } from 'express';
import { minioClient, BUCKET } from './storage';

export type TestProject = { projectId: string, branchId: string };
export type TestCommit = { commitId: string, snapshotKey: string };


// quick helper for checking for failed responses
function throwOnInvalidRes(res: request.Response, expectedCode: number) {
  if (res.status !== expectedCode) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
}

// Helper — register a user, return the auth token for use in requests
export async function createAuthedUser(email: string, app: Express) {
  const res = await request(app).post('/api/auth/register').send({
    email, password: 'password123', displayName: 'Test User',
  });

  throwOnInvalidRes(res, 201);

  return res.body.token as string
}

export async function createTestProject(token: string, app: Express): Promise<TestProject> {
  const res = await request(app)
    .post('/api/projects')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'User Project', width: 100, height: 100 });

  throwOnInvalidRes(res, 201);

  return res.body;
}

export async function createTestCommit(project: TestProject, token: string, app: Express): Promise<TestCommit> {
  const res = await request(app)
    .post(`/api/projects/${project.projectId}/commits`)
    .query({ message: 'test', branchId: project.branchId })
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/octet-stream')
    .send(Buffer.from('fake-snapshot-data'));

  throwOnInvalidRes(res, 201);
  
  return res.body;
}

export async function writeTestQuickSave(project: TestProject, token: string, app: Express): Promise<void> {
  const res = await request(app)
    .put(`/api/projects/${project.projectId}/branches/${project.branchId}/save`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/octet-stream')
    .send(Buffer.from('fake-snapshot-data'));

  throwOnInvalidRes(res, 200);
}

export function listObjectsUnderPrefix(prefix: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const objectsList: string[] = [];
    const stream = minioClient.listObjects(BUCKET, prefix, true); 

    stream.on('data', (obj) => {
      if (obj.name) objectsList.push(obj.name);
    });

    stream.on('end', () => {
      resolve(objectsList);
    });
 
    stream.on('error', (err) => {
      reject(err);
    })
  });
}

export function objectCleanUp(): Promise<void> {
  const PREFIX = `snapshots/`;

  return new Promise((resolve, reject) => {
    // IMPORTANT: Only ever use with the test bucket, never in prod!!
    if(!BUCKET.includes('test')) {
      reject(new Error("Wrong bucket"));
      return;
    }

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