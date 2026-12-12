import request from 'supertest'
import { createApp } from '../app'
import { pool } from '../db'
import { 
  createAuthedUser, createTestProject, createTestCommit, 
  writeTestQuickSave, listObjectsUnderPrefix 
} from '../test-helpers';
import type { TestProject } from '../test-helpers';

const app = createApp()

beforeEach(async () => {
  await pool.query('DELETE FROM users');
});

afterAll(async () => {
  await pool.end();
});

describe('POST /api/projects', () => {
  it('creates a project with an automatic main branch', async () => {
    const token = await createAuthedUser('owner@example.com', app)

    const res = await request(app)
      .post('/api/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'My Painting', width: 1920, height: 1080 })

    expect(res.status).toBe(201)
    expect(res.body.projectId).toBeDefined()
    expect(res.body.branchId).toBeDefined()

    const branchCheck = await pool.query(
      'SELECT name FROM branches WHERE id = $1', [res.body.branchId]
    )
    expect(branchCheck.rows[0].name).toBe('main')
  })

  it('rejects a request with no auth token', async () => {
    const res = await request(app)
      .post('/api/projects')
      .send({ name: 'No Auth', width: 100, height: 100 })

    expect(res.status).toBe(401)
  })
})

describe('project ownership', () => {
  it('prevents one user from seeing another user\'s projects', async () => {
    const tokenA = await createAuthedUser('userA@example.com', app)
    const tokenB = await createAuthedUser('userB@example.com', app)

    await request(app)
      .post('/api/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'User A Project', width: 100, height: 100 })

    const resB = await request(app)
      .get('/api/projects')
      .set('Authorization', `Bearer ${tokenB}`)

    expect(resB.body.projects.length).toBe(0)
  })

  it('prevents one user from deleting another user\'s project', async () => {
    const tokenA = await createAuthedUser('ownerA@example.com', app)
    const tokenB = await createAuthedUser('attackerB@example.com', app)

    const createRes = await request(app)
      .post('/api/projects')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Protected Project', width: 100, height: 100 })

    const deleteRes = await request(app)
      .delete(`/api/projects/${createRes.body.projectId}`)
      .set('Authorization', `Bearer ${tokenB}`)

    expect(deleteRes.status).toBe(404) // not "403 forbidden" — we don't reveal it exists at all
  })
})

describe('branch protection rules', () => {
  it('refuses to delete the main branch', async () => {
    const token = await createAuthedUser('mainprotect@example.com', app)

    const { body: project } = await request(app)
      .post('/api/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Protect Main', width: 100, height: 100 })

    const res = await request(app)
      .delete(`/api/projects/${project.projectId}/branches/${project.branchId}`)
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(403)
  })

  it('allows deleting a non-main branch created from a commit', async () => {
    const token = await createAuthedUser('branchdelete@example.com', app)

    const { body: project } = await request(app)
      .post('/api/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Branch Delete Test', width: 100, height: 100 })

    // A commit is required as a branch starting point — create a minimal one
    const commitRes = await request(app)
      .post(`/api/projects/${project.projectId}/commits`)
      .query({ message: 'first', branchId: project.branchId })
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('fake-snapshot-data'))

    const newBranchRes = await request(app)
      .post(`/api/projects/${project.projectId}/branches`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'experiment', fromCommitId: commitRes.body.commitId })

    const deleteRes = await request(app)
      .delete(`/api/projects/${project.projectId}/branches/${newBranchRes.body.branchId}`)
      .set('Authorization', `Bearer ${token}`)

    expect(deleteRes.status).toBe(200)
  });
});

describe('DELETE /api/projects/:id', () => {
  it("proves deleting a project doesn't affect any other projects of the same user", async () => {
    const testEmail = 'singleProjectDeleted@example.com';
    const token = await createAuthedUser(testEmail, app);
    const project1: TestProject = await createTestProject(token, app);
    const project2: TestProject = await createTestProject(token, app);

    const user = await pool.query(
      'SELECT id FROM users WHERE email = $1', [testEmail]
    );
    const userId = user.rows[0].id;

    await createTestCommit(project1, token, app);
    await writeTestQuickSave(project1, token, app);
    await createTestCommit(project2, token, app);
    await writeTestQuickSave(project2, token, app);

    const objectList1 = await listObjectsUnderPrefix(`snapshots/${project1.projectId}/`);
    expect(objectList1.length).toBe(2);
    const objectList2 = await listObjectsUnderPrefix(`snapshots/${project2.projectId}/`);
    expect(objectList2.length).toBe(2);

    const projects = await pool.query(
      'SELECT id FROM projects WHERE user_id = $1', [userId]
    );
    expect(projects.rows.length).toBe(2);

    const project1Commits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [project1.projectId]
    );
    expect(project1Commits.rows.length).toBe(1);

    const project1Branches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [project1.projectId]
    );
    expect(project1Branches.rows.length).toBe(1);

    const res = await request(app)
          .delete(`/api/projects/${project1.projectId}`)
          .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(200);

    // project 1 is completely deleted from the db
    const deletedProject = await pool.query(
      'SELECT id FROM projects WHERE id = $1', [project1.projectId]
    );
    expect(deletedProject.rows.length).toBe(0);

    // all commits on project 1 are deleted too
    const deletedCommits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [project1.projectId]
    );
    expect(deletedCommits.rows.length).toBe(0);

    // all branches on project 1 are deleted too
    const deletedBranches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [project1.projectId]
    );
    expect(deletedBranches.rows.length).toBe(0);

    // all objects on project 1 are deleted from the object store
    const deletedObjectList1 = await listObjectsUnderPrefix(`snapshots/${project1.projectId}/`);
    expect(deletedObjectList1.length).toBe(0);

    // project 2 is untouched
    const keptProject = await pool.query(
      'SELECT id FROM projects WHERE id = $1', [project2.projectId]
    );
    expect(keptProject.rows.length).toBe(1);

    const keptCommits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [project2.projectId]
    );
    expect(keptCommits.rows.length).toBe(1);

    const keptBranches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [project2.projectId]
    );
    expect(keptBranches.rows.length).toBe(1);

    const keptObjectList2 = await listObjectsUnderPrefix(`snapshots/${project2.projectId}/`);
    expect(keptObjectList2.length).toBe(2);
  });

  it("proves that userA cannot delete userB's project", async () => {
    const emailA = 'userA@example.com';
    const emailB = 'userB@example.com';
    const tokenA = await createAuthedUser(emailA, app);
    const tokenB = await createAuthedUser(emailB, app);
    const projectB: TestProject = await createTestProject(tokenB, app);

    const userB = await pool.query(
      'SELECT id FROM users WHERE email = $1', [emailB]
    );
    const userBId = userB.rows[0].id;
    
    await createTestCommit(projectB, tokenB, app);
    await writeTestQuickSave(projectB, tokenB, app);

    const objectList = await listObjectsUnderPrefix(`snapshots/${projectB.projectId}/`);
    expect(objectList.length).toBe(2);

    const projects = await pool.query(
      'SELECT id FROM projects WHERE user_id = $1', [userBId]
    );
    expect(projects.rows.length).toBe(1);

    const projectBCommits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [projectB.projectId]
    );
    expect(projectBCommits.rows.length).toBe(1);

    const projectBBranches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [projectB.projectId]
    );
    expect(projectBBranches.rows.length).toBe(1);

    // userA tries to delete projectB (from userB)
    const res = await request(app)
      .delete(`/api/projects/${projectB.projectId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('project not found');

    const existingObjectList = await listObjectsUnderPrefix(`snapshots/${projectB.projectId}/`);
    expect(existingObjectList.length).toBe(2);

    const existingProjects = await pool.query(
      'SELECT id FROM projects WHERE user_id = $1', [userBId]
    );
    expect(existingProjects.rows.length).toBe(1);

    const existingProjectBCommits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [projectB.projectId]
    );
    expect(existingProjectBCommits.rows.length).toBe(1);

    const existingProjectBBranches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [projectB.projectId]
    );
    expect(existingProjectBBranches.rows.length).toBe(1);
  });
});