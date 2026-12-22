import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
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
const { default: mongoose } = await import('mongoose')
const { default: User } = await import('../models/User.js')
const { generateAccessToken } = await import('../utils/generateTokens.js')
const app = createApp()

// Tokens for fake accounts; User.findById is stubbed below so no database is needed.
const fakeUsers = {
  '64b000000000000000000001': { role: 'admin' },
  '64b000000000000000000002': { role: 'customer' },
}
const tokenFor = (id) => generateAccessToken({ id, role: fakeUsers[id].role })
const ADMIN_TOKEN = tokenFor('64b000000000000000000001')
const CUSTOMER_TOKEN = tokenFor('64b000000000000000000002')

const csrfAgent = async () => {
  const agent = request.agent(app)
  const csrfRes = await agent.get('/api/csrf-token')
  return { agent, csrfToken: csrfRes.body.data.csrfToken }
}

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

  it('GET /api/non-existent-route returns 404 JSON error envelope', async () => {
    const res = await request(app).get('/api/this-route-does-not-exist')
    assert.equal(res.status, 404)
    assert.equal(res.body.success, false)
  })
})

describe('S3 upload routes: authentication, authorization and validation', () => {
  let previousState
  let findById
  before(() => {
    // requireDb sees a connected database (mongoose's own backing field, so no real connection or events);
    // protect loads the fake account for the token's subject.
    previousState = mongoose.connection._readyState
    mongoose.connection._readyState = 1
    findById = mock.method(User, 'findById', async (id) => {
      const user = fakeUsers[String(id)]
      return user ? { ...user, id: String(id), _id: String(id) } : null
    })
  })
  after(() => {
    findById.mock.restore()
    mongoose.connection._readyState = previousState
  })

  const presign = async (token, payload) => {
    const { agent, csrfToken } = await csrfAgent()
    const req = agent.post('/api/uploads/presigned-url').set('X-CSRF-Token', csrfToken)
    if (token) req.set('Authorization', `Bearer ${token}`)
    return req.send(payload)
  }

  it('rejects anonymous upload requests with 401', async () => {
    const res = await presign(null, { contentType: 'image/png', fileSize: 1024 })
    assert.equal(res.status, 401)
  })

  it('rejects customers with 403', async () => {
    const res = await presign(CUSTOMER_TOKEN, { contentType: 'image/png', fileSize: 1024 })
    assert.equal(res.status, 403)
  })

  it('gives admins a 60s URL that signs the declared type and size', async () => {
    const res = await presign(ADMIN_TOKEN, { contentType: 'image/png', fileSize: 204800 })
    assert.equal(res.status, 200)
    assert.equal(res.body.success, true)
    assert.match(res.body.data.key, /^products\/\d{13}-[0-9a-f-]{36}\.png$/)
    assert.match(res.body.data.uploadUrl, /goodthings-uploads\.s3\.ap-southeast-2\.amazonaws\.com/)
    assert.equal(res.body.data.fileUrl, `https://goodthings-uploads.s3.ap-southeast-2.amazonaws.com/${res.body.data.key}`)
    assert.equal(res.body.data.expiresIn, 60)
    const signed = new URL(res.body.data.uploadUrl).searchParams.get('X-Amz-SignedHeaders').split(';')
    assert.ok(signed.includes('content-length'))
    assert.ok(signed.includes('content-type'))
  })

  it('rejects disallowed file types with 400', async () => {
    const res = await presign(ADMIN_TOKEN, { contentType: 'application/x-msdownload', fileSize: 1024 })
    assert.equal(res.status, 400)
    assert.equal(res.body.success, false)
  })

  it('rejects a missing or oversized fileSize with 400', async () => {
    assert.equal((await presign(ADMIN_TOKEN, { contentType: 'image/png' })).status, 400)
    assert.equal((await presign(ADMIN_TOKEN, { contentType: 'image/png', fileSize: 6 * 1024 * 1024 })).status, 400)
  })

  it('view-url requires an admin and only accepts keys this API generated', async () => {
    const key = 'products/1766400000000-0f8fad5b-d9cb-469f-a165-70867728950e.png'
    assert.equal((await request(app).get(`/api/uploads/view-url?key=${key}`)).status, 401)
    const asAdmin = (k) => request(app).get(`/api/uploads/view-url?key=${encodeURIComponent(k)}`).set('Authorization', `Bearer ${ADMIN_TOKEN}`)

    const ok = await asAdmin(key)
    assert.equal(ok.status, 200)
    assert.match(ok.body.data.viewUrl, /response-content-type=image%2Fpng/)

    for (const bad of ['products/../private/secret.png', 'products/anything.png', 'invoices/1.pdf']) {
      assert.equal((await asAdmin(bad)).status, 400, bad)
    }
  })
})
