import request from 'supertest'
import { createApp } from '../app'
import { pool } from '../db'
import { 
  createAuthedUser, createTestProject, createTestCommit, 
  writeTestQuickSave, listObjectsUnderPrefix 
} from '../test-helpers';
import type { TestProject, TestCommit } from '../test-helpers';

const app = createApp()

// Clean the users table before each test so tests don't interfere with each other
beforeEach(async () => {
  await pool.query('DELETE FROM users')
})

// Close the DB pool after all tests finish, so Vitest can exit cleanly
afterAll(async () => {
  await pool.end()
})

describe('POST /api/auth/register', () => {
  it('creates a new user and returns a token', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'test@example.com',
        password: 'password123',
        displayName: 'Test User',
      })

    expect(res.status).toBe(201)
    expect(res.body.token).toBeDefined()
    expect(res.body.user.email).toBe('test@example.com')
  })

  it('rejects a duplicate email with 409', async () => {
    await request(app).post('/api/auth/register').send({
      email: 'dupe@example.com', password: 'password123', displayName: 'First',
    })

    const res = await request(app).post('/api/auth/register').send({
      email: 'dupe@example.com', password: 'password123', displayName: 'Second',
    })

    expect(res.status).toBe(409)
  })

  it('rejects a password shorter than 8 characters', async () => {
    const res = await request(app).post('/api/auth/register').send({
      email: 'short@example.com', password: 'abc', displayName: 'Test',
    })

    expect(res.status).toBe(400)
  })
})

describe('POST /api/auth/login', () => {
  beforeEach(async () => {
    await request(app).post('/api/auth/register').send({
      email: 'login@example.com', password: 'password123', displayName: 'Test',
    })
  })

  it('logs in with correct credentials', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: 'login@example.com', password: 'password123',
    })

    expect(res.status).toBe(200)
    expect(res.body.token).toBeDefined()
  })

  it('rejects an incorrect password with 401', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: 'login@example.com', password: 'wrongpassword',
    })

    expect(res.status).toBe(401)
  })

  it('gives the same error for wrong email and wrong password (no user enumeration)', async () => {
    const wrongEmail = await request(app).post('/api/auth/login').send({
      email: 'doesnotexist@example.com', password: 'password123',
    })
    const wrongPassword = await request(app).post('/api/auth/login').send({
      email: 'login@example.com', password: 'wrongpassword',
    })

    expect(wrongEmail.body.error).toBe(wrongPassword.body.error)
  })
})

describe('POST /api/auth/delete-account', () => {
  it('rejects an incorrect password with 403', async () => {
    const testEmail = 'test@example.com';
    const token = await createAuthedUser(testEmail, app);

    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'wrongpassword' });

    const user = await pool.query(
      'SELECT email FROM users WHERE email = $1', [testEmail]
    );

    expect(res.status).toBe(403);
    expect(user.rows.length).toBe(1);
  });

  it('rejects at an empty token with 401', async () => {
    const testEmail = 'noToken@example.com';
    await createAuthedUser(testEmail, app);

    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer `)
      .send({ password: 'password123' });

    const user = await pool.query(
      'SELECT email FROM users WHERE email = $1', [testEmail]
    );

    expect(res.status).toBe(401);
    expect(user.rows.length).toBe(1);
  });

  it('rejects at a missing Authorization header with 401', async () => {
    const testEmail = 'noToken@example.com';
    await createAuthedUser(testEmail, app);

    const res = await request(app)
      .post('/api/auth/delete-account')
      .send({ password: 'password123' });

    const user = await pool.query(
      'SELECT email FROM users WHERE email = $1', [testEmail]
    );

    expect(res.status).toBe(401);
    expect(user.rows.length).toBe(1);
  });

  it('rejects at a empty password with 400', async () => {
    const testEmail = 'noPassword@example.com';
    const token = await createAuthedUser(testEmail, app);

    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: '' });

    const user = await pool.query(
      'SELECT email FROM users WHERE email = $1', [testEmail]
    );

    expect(res.status).toBe(400);
    expect(user.rows.length).toBe(1);
  });

  it('rejects at a non string password with 400', async () => {
    const testEmail = 'noStringPassword@example.com';
    const token = await createAuthedUser(testEmail, app);

    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 123456789 });

    const user = await pool.query(
      'SELECT email FROM users WHERE email = $1', [testEmail]
    );

    expect(res.status).toBe(400);
    expect(user.rows.length).toBe(1);
  });

  it('deletes user by using the correct password with 200', async () => {
    const testEmail = 'deletionTest@example.com';
    const token = await createAuthedUser(testEmail, app);

    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'password123' });

    const user = await pool.query(
      'SELECT email FROM users WHERE email = $1', [testEmail]
    );

    expect(res.status).toBe(200);
    expect(user.rows.length).toBe(0);
  });

  it('rejects a delete request from a deleted user with 401', async () => {
    const testEmail = 'badToken@example.com';
    const token = await createAuthedUser(testEmail, app);

    await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'password123' });

    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'password123' });

    expect(res.status).toBe(401);
  });

  it('confirms objects and database entries are deleted', async () => {
    const testEmail = 'allDeleted@example.com';
    const token = await createAuthedUser(testEmail, app);
    const project: TestProject = await createTestProject(token, app);
    
    await createTestCommit(project, token, app);
    await writeTestQuickSave(project, token, app);

    // DB check whether user exists
    const user = await pool.query(
      'SELECT id FROM users WHERE email = $1', [testEmail]
    );
    expect(user.rows.length).toBeGreaterThan(0);
    const userId = user.rows[0].id;

    // DB check whether user has projects
    const projects = await pool.query(
      'SELECT id FROM projects WHERE user_id = $1', [userId]
    );
    expect(projects.rows.length).toBeGreaterThan(0);
    const projectId = projects.rows[0].id;
    expect(projectId).toBe(project.projectId);

    // DB check whether project has commits
    const commits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [projectId]
    );
    expect(commits.rows.length).toBeGreaterThan(0);

    // DB check whether project has branches
    const branches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [projectId]
    );
    expect(branches.rows.length).toBeGreaterThan(0);

    // checks the object store whether the project has objects (commits/quicksaves)
    const objectList = await listObjectsUnderPrefix(`snapshots/${projectId}/`);
    expect(objectList.length).toBe(2);
    
    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'password123' });

    expect(res.status).toBe(200);
    
    const deletedUser = await pool.query(
      'SELECT id FROM users WHERE id = $1', [userId]
    );
    expect(deletedUser.rows.length).toBe(0);

    const deletedProjects = await pool.query(
      'SELECT id FROM projects WHERE user_id = $1', [userId]
    );
    expect(deletedProjects.rows.length).toBe(0);

    const deletedCommits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [projectId]
    );
    expect(deletedCommits.rows.length).toBe(0);

    const deletedBranches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [projectId]
    );
    expect(deletedBranches.rows.length).toBe(0);

    const deletedObjectList = await listObjectsUnderPrefix(`snapshots/${projectId}/`);
    expect(deletedObjectList.length).toBe(0);
  });

  it('confirms deleting a user does not affect other users', async () => {
    const emailA = 'deleteUser@example.com';
    const emailB = 'keepUser@example.com';
    const tokenA = await createAuthedUser(emailA, app);
    const tokenB = await createAuthedUser(emailB, app);
    const projectA: TestProject = await createTestProject(tokenA, app);
    const projectB: TestProject = await createTestProject(tokenB, app);
    
    await createTestCommit(projectA, tokenA, app);
    await createTestCommit(projectB, tokenB, app);
    await writeTestQuickSave(projectA, tokenA, app);
    await writeTestQuickSave(projectB, tokenB, app);

    const userA = await pool.query(
      'SELECT id FROM users WHERE email = $1', [emailA]
    );
    expect(userA.rows.length).toBe(1);

    const userB = await pool.query(
      'SELECT id FROM users WHERE email = $1', [emailB]
    );
    expect(userB.rows.length).toBe(1);
    const userBId = userB.rows[0].id;
    
    const res = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ password: 'password123' });

    expect(res.status).toBe(200);

    const deletedUser = await pool.query(
      'SELECT id FROM users WHERE email = $1', [emailA]
    );
    expect(deletedUser.rows.length).toBe(0);

    const keptUser = await pool.query(
      'SELECT id FROM users WHERE email = $1', [emailB]
    );
    expect(keptUser.rows.length).toBe(1);

    const keptProjects = await pool.query(
      'SELECT id FROM projects WHERE user_id = $1', [userBId]
    );
    expect(keptProjects.rows.length).toBe(1);

    const keptCommits = await pool.query(
      'SELECT id FROM commits WHERE project_id = $1', [projectB.projectId]
    );
    expect(keptCommits.rows.length).toBe(1);

    const keptBranches = await pool.query(
      'SELECT id FROM branches WHERE project_id = $1', [projectB.projectId]
    );
    expect(keptBranches.rows.length).toBe(1);

    const deletedObjectList = await listObjectsUnderPrefix(`snapshots/${projectA.projectId}/`);
    expect(deletedObjectList.length).toBe(0);
    
    const keptObjectList = await listObjectsUnderPrefix(`snapshots/${projectB.projectId}/`);
    expect(keptObjectList.length).toBe(2);
  });
});

