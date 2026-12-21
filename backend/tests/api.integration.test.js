import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import request from 'supertest'

// Set safe test environment variables before importing app/env
process.env.NODE_ENV = 'test'
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/goodthings_test'
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret-at-least-32-chars-long!'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-at-least-32-chars-long!'
process.env.CLIENT_URL = 'http://localhost:5173'
process.env.SERVE_CLIENT = 'false'
process.env.AWS_REGION = 'ap-southeast-2'
process.env.AWS_S3_BUCKET = 'goodthings-uploads'
process.env.AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'
process.env.AWS_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'

const { createApp } = await import('../app.js')
const app = createApp()

describe('API Integration Tests (supertest)', () => {
  it('GET /api/health/live returns 200 and liveness envelope', async () => {
    const res = await request(app).get('/api/health/live')
    assert.equal(res.status, 200)
    assert.equal(res.body.success, true)
    assert.equal(res.body.data.status, 'ok')
  })

  it('GET /api/health returns structured readiness status even when DB is disconnected', async () => {
    const res = await request(app).get('/api/health')
    assert.ok([200, 503].includes(res.status))
    assert.equal(typeof res.body.success, 'boolean')
    assert.ok('database' in res.body.data)
    assert.ok('uptimeSeconds' in res.body.data)
  })

  it('GET /api/csrf-token issues a CSRF token and sets cookie', async () => {
    const res = await request(app).get('/api/csrf-token')
    assert.equal(res.status, 200)
    assert.equal(res.body.success, true)
    assert.equal(typeof res.body.data.csrfToken, 'string')
    assert.ok(res.body.data.csrfToken.length > 10)
    assert.ok(res.headers['set-cookie'])
  })

  it('POST /api/uploads/presigned-url rejects requests missing CSRF token with 403', async () => {
    const res = await request(app)
      .post('/api/uploads/presigned-url')
      .send({ contentType: 'image/jpeg', fileSize: 1024 })

    assert.equal(res.status, 403)
    assert.equal(res.body.success, false)
  })

  it('POST /api/uploads/presigned-url generates a valid 60s S3 signed URL when CSRF is valid', async () => {
    const agent = request.agent(app)
    const csrfRes = await agent.get('/api/csrf-token')
    const csrfToken = csrfRes.body.data.csrfToken

    const res = await agent
      .post('/api/uploads/presigned-url')
      .set('X-CSRF-Token', csrfToken)
      .send({ contentType: 'image/png', fileSize: 204800 })

    assert.equal(res.status, 200)
    assert.equal(res.body.success, true)
    assert.match(res.body.data.key, /^products\/.*\.png$/)
    assert.match(res.body.data.uploadUrl, /goodthings-uploads\.s3\.ap-southeast-2\.amazonaws\.com/)
    assert.equal(res.body.data.expiresIn, 60)
  })

  it('POST /api/uploads/presigned-url rejects disallowed file types with 400', async () => {
    const agent = request.agent(app)
    const csrfRes = await agent.get('/api/csrf-token')
    const csrfToken = csrfRes.body.data.csrfToken

    const res = await agent
      .post('/api/uploads/presigned-url')
      .set('X-CSRF-Token', csrfToken)
      .send({ contentType: 'application/x-msdownload', fileSize: 1024 })

    assert.equal(res.status, 400)
    assert.equal(res.body.success, false)
  })

  it('GET /api/non-existent-route returns 404 JSON error envelope', async () => {
    const res = await request(app).get('/api/this-route-does-not-exist')
    assert.equal(res.status, 404)
    assert.equal(res.body.success, false)
  })
})
