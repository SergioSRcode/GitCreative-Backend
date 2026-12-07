import request from 'supertest';
import type { Express } from 'express';

// Helper — register a user, return the auth token for use in requests
export async function createAuthedUser(email: string, app: Express) {
  const res = await request(app).post('/api/auth/register').send({
    email, password: 'password123', displayName: 'Test User',
  })
  return res.body.token as string
}