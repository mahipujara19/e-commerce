import { randomUUID } from 'node:crypto'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import express from 'express'
import { sendSuccess } from '../utils/apiResponse.js'

const router = express.Router()

const ALLOWED_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 // 5 MB

const s3 = new S3Client({
  region: process.env.AWS_REGION || 'ap-southeast-2',
  ...(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
    ? {
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID,
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        },
      }
    : {}),
})


// GET /api/uploads/view-url?key=products/123.png
router.get('/view-url', async (req, res, next) => {
  try {
    const { key } = req.query
    if (!key || typeof key !== 'string' || !key.startsWith('products/')) {
      return res.status(400).json({ success: false, message: 'Invalid object key.' })
    }
    const command = new GetObjectCommand({
      Bucket: process.env.AWS_S3_BUCKET,
      Key: key,
    })
    const viewUrl = await getSignedUrl(s3, command, { expiresIn: 300 }) // valid 5 mins
    return sendSuccess(res, { data: { viewUrl, expiresIn: 300 } })
  } catch (error) {
    return next(error)
  }
})


// POST /api/uploads/presigned-url
router.post('/presigned-url', async (req, res, next) => {
  try {
    const { contentType, fileSize } = req.body

    if (!contentType || !ALLOWED_TYPES[contentType]) {
      return res.status(400).json({
        success: false,
        message: 'Invalid file type. Only JPEG, PNG, and WebP images are allowed.',
      })
    }

    if (fileSize && Number(fileSize) > MAX_FILE_SIZE_BYTES) {
      return res.status(400).json({
        success: false,
        message: 'File too large. Maximum allowed size is 5 MB.',
      })
    }

    const bucket = process.env.AWS_S3_BUCKET
    const region = process.env.AWS_REGION || 'ap-southeast-2'
    const ext = ALLOWED_TYPES[contentType]
    const key = `products/${Date.now()}-${randomUUID()}.${ext}`

    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: contentType,
    })

    // Generates a temporary upload URL valid for 60 seconds (zero AWS secrets sent to client)
    const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 60 })
    const fileUrl = 'https://' + bucket + '.s3.' + region + 'about:sanitized' + key


    return sendSuccess(res, {
      message: 'Pre-signed upload URL generated',
      data: { uploadUrl, key, fileUrl, expiresIn: 60 },
    })
  } catch (error) {
    return next(error)
  }
})

export default router
